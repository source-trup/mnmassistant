import { LIMITS, type SharedTimer, type SharedTimerKind, type TimerState } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, forbidden, notFound, oneOf, requestId, text, whole } from './http.ts';
import { need, type Member } from './members.ts';

/** Countdowns members share. Every time is the server's, so it doesn't matter whose clock is wrong. */

const DAY = 24 * 3_600_000;

interface Row {
  id: string;
  kind: SharedTimerKind;
  owner_id: string;
  owner_name: string;
  name: string;
  duration_ms: number;
  ends_at: number | null;
  paused_ms: number | null;
  repeat: number;
  warn_ms: number | null;
  ph: number;
  named: number;
  ph_since: number;
  open: number;
  version: number;
  updated_at: number;
  updated_name: string;
}

const SELECT = `SELECT t.id, t.kind, t.owner_id, o.name AS owner_name, t.name, t.duration_ms, t.ends_at, t.paused_ms, t.repeat, t.warn_ms,
  t.ph, t.named, t.ph_since, t.open, t.version, t.updated_at, u.name AS updated_name
  FROM shared_timers t JOIN members o ON o.id = t.owner_id JOIN members u ON u.id = t.updated_by`;

function toTimer(r: Row): SharedTimer {
  return {
    id: r.id,
    kind: r.kind,
    owner: { id: r.owner_id, name: r.owner_name },
    name: r.name,
    durationMs: r.duration_ms,
    endsAt: r.ends_at,
    pausedMs: r.paused_ms,
    repeat: !!r.repeat,
    warnMs: r.warn_ms,
    ph: r.ph,
    named: r.named,
    phSince: r.ph_since,
    open: !!r.open,
    version: r.version,
    updatedAt: r.updated_at,
    updatedBy: r.updated_name,
  };
}

/** Every shared timer. Those you own come with the kills others pressed on them lately. */
export async function listTimers(ctx: Ctx, me: Member): Promise<SharedTimer[]> {
  if (!me.permissions.has('timers.use')) return [];
  const [rows, kills] = await ctx.db.batch([
    ctx.db.prepare(`${SELECT} WHERE t.guild_id = ?1 AND t.ended_at IS NULL ORDER BY t.name COLLATE NOCASE`).bind(me.guildId),
    ctx.db
      .prepare(
        `SELECT k.id, k.timer_id, k.type, k.at FROM shared_timer_kills k JOIN shared_timers t ON t.id = k.timer_id
         WHERE t.guild_id = ?1 AND t.owner_id = ?2 AND k.member_id <> ?2 AND t.ended_at IS NULL AND k.at > ?3 ORDER BY k.id LIMIT 500`,
      )
      .bind(me.guildId, me.id, ctx.now - 7 * DAY),
  ]);
  const mine = kills.results as unknown as { id: number; timer_id: string; type: 'ph' | 'named'; at: number }[];
  return (rows.results as unknown as Row[]).map((r) => {
    const t = toTimer(r);
    return t.owner.id === me.id ? { ...t, kills: mine.filter((k) => k.timer_id === t.id).map(({ id, type, at }) => ({ id, type, at })) } : t;
  });
}

async function timerById(ctx: Ctx, me: Member, id: string): Promise<SharedTimer> {
  need(me, 'timers.use');
  const row = await ctx.db.prepare(`${SELECT} WHERE t.guild_id = ?1 AND t.id = ?2 AND t.ended_at IS NULL`).bind(me.guildId, id).first<Row>();
  if (!row) throw notFound('That timer is no longer shared.');
  return toTimer(row);
}

export async function shareTimer(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<SharedTimer> {
  need(me, 'timers.use');
  const rid = requestId(v['requestId']);
  const kind = oneOf(v['kind'], 'Kind', ['timer', 'camp'] as const);
  const s = state(ctx, v);
  const id = crypto.randomUUID();
  await ctx.db
    .prepare(
      `INSERT INTO shared_timers (id, guild_id, owner_id, kind, name, duration_ms, ends_at, paused_ms, repeat, warn_ms, ph, named, ph_since, open,
         created_at, updated_at, updated_by, request_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15, ?3, ?16) ON CONFLICT (guild_id, request_id) DO NOTHING`,
    )
    .bind(id, me.guildId, me.id, kind, s.name, s.durationMs, s.endsAt, s.pausedMs, s.repeat ? 1 : 0, s.warnMs, s.ph, s.named, s.phSince, v['open'] === false ? 0 : 1, ctx.now, rid)
    .run();
  const row = await ctx.db.prepare(`${SELECT} WHERE t.guild_id = ?1 AND t.request_id = ?2`).bind(me.guildId, rid).first<Row>();
  if (!row || row.owner_id !== me.id) throw conflict('That request was already used.');
  return toTimer(row);
}

/** The owner's own copy changed (or whether others may work it did). Refused if someone else changed it meanwhile. */
export async function updateTimer(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<SharedTimer> {
  const t = await timerById(ctx, me, id);
  if (t.owner.id !== me.id) throw forbidden('Only its owner can do that.');
  if (typeof v['open'] === 'boolean' && v['version'] === undefined) {
    await ctx.db
      .prepare('UPDATE shared_timers SET open = ?3, version = version + 1, updated_at = ?4, updated_by = ?5 WHERE guild_id = ?1 AND id = ?2')
      .bind(me.guildId, id, v['open'] ? 1 : 0, ctx.now, me.id)
      .run();
    return timerById(ctx, me, id);
  }
  const s = state(ctx, v);
  return write(ctx, me, t, whole(v['version'], 'version', 1, Number.MAX_SAFE_INTEGER), s);
}

/** Working a shared timer from its panel. */
export async function timerOp(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<SharedTimer> {
  const op = oneOf(v['op'], 'op', ['start', 'pause', 'resume', 'reset', 'adjust', 'left', 'ph', 'named'] as const);
  // Two people pressing at once: the second is worked out again on top of the first.
  for (let attempt = 0; ; attempt++) {
    const t = await timerById(ctx, me, id);
    if (t.owner.id !== me.id && !t.open) throw forbidden(`Only ${t.owner.name} can change this timer.`);
    if (op === 'ph' || op === 'named') {
      if (t.kind !== 'camp') throw badRequest('That timer has no kill counts.');
      const rid = requestId(v['requestId']);
      const had = await ctx.db.prepare('SELECT 1 FROM shared_timer_kills WHERE guild_id = ?1 AND request_id = ?2').bind(me.guildId, rid).first();
      if (had) return t;
      const next = { ...t, endsAt: ctx.now + t.durationMs, pausedMs: null, ph: t.ph + (op === 'ph' ? 1 : 0), named: t.named + (op === 'named' ? 1 : 0), phSince: op === 'ph' ? t.phSince + 1 : 0 };
      // The kill is logged only if this very change took effect.
      const change = crypto.randomUUID();
      const done = await tryWrite(ctx, me, t, t.version, next, change, [
        ctx.db
          .prepare(
            `INSERT INTO shared_timer_kills (guild_id, timer_id, type, at, member_id, request_id)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6 FROM shared_timers WHERE id = ?2 AND last_op = ?7`,
          )
          .bind(me.guildId, id, op, ctx.now, me.id, rid, change),
      ]);
      if (done) return done;
    } else {
      const done = await tryWrite(ctx, me, t, t.version, worked(ctx, t, op, v['ms']));
      if (done) return done;
    }
    if (attempt >= 4) throw conflict('Others are changing this timer. Try again.');
  }
}

/** Stops sharing it: its owner, or an officer. */
export async function endTimer(ctx: Ctx, me: Member, id: string): Promise<void> {
  const t = await timerById(ctx, me, id);
  if (t.owner.id !== me.id) need(me, 'timers.manage');
  await ctx.db.prepare('UPDATE shared_timers SET ended_at = ?3, ended_by = ?4, version = version + 1 WHERE guild_id = ?1 AND id = ?2 AND ended_at IS NULL').bind(me.guildId, id, ctx.now, me.id).run();
}

function worked(ctx: Ctx, t: SharedTimer, op: 'start' | 'pause' | 'resume' | 'reset' | 'adjust' | 'left', ms: unknown): TimerState {
  const running = t.endsAt !== null;
  switch (op) {
    case 'start':
      return { ...t, endsAt: ctx.now + t.durationMs, pausedMs: null };
    case 'pause':
      return running ? { ...t, endsAt: null, pausedMs: Math.max(0, t.endsAt! - ctx.now) } : t;
    case 'resume':
      return t.pausedMs !== null ? { ...t, endsAt: ctx.now + t.pausedMs, pausedMs: null } : t;
    case 'reset':
      return { ...t, endsAt: null, pausedMs: null };
    case 'adjust': {
      const d = whole(ms, 'Time', -LIMITS.timerMs, LIMITS.timerMs);
      if (t.pausedMs !== null) return { ...t, pausedMs: Math.max(0, t.pausedMs + d) };
      if (running) return { ...t, endsAt: Math.max(ctx.now, t.endsAt! + d) };
      return t;
    }
    case 'left': {
      const left = whole(ms, 'Time left', 1, LIMITS.timerMs);
      return t.pausedMs !== null ? { ...t, pausedMs: left } : { ...t, endsAt: ctx.now + left };
    }
  }
}

async function write(ctx: Ctx, me: Member, t: SharedTimer, version: number, s: TimerState): Promise<SharedTimer> {
  const done = await tryWrite(ctx, me, t, version, s);
  if (!done) throw conflict('Someone else changed this timer in the meantime.');
  return done;
}

/** Null when it has moved on from that version. */
async function tryWrite(ctx: Ctx, me: Member, t: SharedTimer, version: number, s: TimerState, change: string = crypto.randomUUID(), more: D1PreparedStatement[] = []): Promise<SharedTimer | null> {
  const [done] = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE shared_timers SET name = ?4, duration_ms = ?5, ends_at = ?6, paused_ms = ?7, repeat = ?8, warn_ms = ?9, ph = ?10, named = ?11, ph_since = ?12,
           version = version + 1, updated_at = ?13, updated_by = ?14, last_op = ?15
         WHERE guild_id = ?1 AND id = ?2 AND version = ?3 AND ended_at IS NULL`,
      )
      .bind(me.guildId, t.id, version, s.name, s.durationMs, s.endsAt, s.pausedMs, s.repeat ? 1 : 0, s.warnMs, s.ph, s.named, s.phSince, ctx.now, me.id, change),
    ...more,
  ]);
  return done.meta.changes ? timerById(ctx, me, t.id) : null;
}

function state(ctx: Ctx, v: Record<string, unknown>): TimerState {
  const maybe = (x: unknown, field: string, min: number, max: number) => (x === null || x === undefined ? null : whole(x, field, min, max));
  const endsAt = maybe(v['endsAt'], 'endsAt', 0, ctx.now + LIMITS.timerMs);
  const pausedMs = maybe(v['pausedMs'], 'pausedMs', 0, LIMITS.timerMs);
  if (endsAt !== null && pausedMs !== null) throw badRequest('A timer is running or paused, not both.');
  return {
    name: text(v['name'], 'Name', LIMITS.person, true),
    durationMs: whole(v['durationMs'], 'Duration', 1000, LIMITS.timerMs),
    endsAt,
    pausedMs,
    repeat: v['repeat'] === true,
    warnMs: maybe(v['warnMs'], 'Warn at', 1000, LIMITS.timerMs),
    ph: whole(v['ph'] ?? 0, 'PH', 0, LIMITS.quantity),
    named: whole(v['named'] ?? 0, 'Named', 0, LIMITS.quantity),
    phSince: whole(v['phSince'] ?? 0, 'PH since named', 0, LIMITS.quantity),
  };
}
