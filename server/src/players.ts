import { LIMITS, type GuildPlayer, type PlayerChange, type PlayerList } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { conflict, forbidden, keyOf, notFound, oneOf, requestId, text, whole } from './http.ts';
import { need, type Member } from './members.ts';

/**
 * The guild's naughty and nice lists. Anyone adds to them and it shows at once, marked as not reviewed until an officer
 * approves it. What's approved is what the officer saw: a later change by anyone else has to be reviewed again.
 *
 * And the banned (do not recruit) list: everyone sees it, and only officers change anything on it, whoever added the entry.
 */

const LISTS: readonly PlayerList[] = ['naughty', 'nice', 'banned'];
const BANNED = "Your rank can look at the Banned list, but can't change it.";

interface Row {
  id: string;
  name: string;
  list: PlayerList;
  reason: string;
  created_by: string;
  created_name: string;
  created_at: number;
  updated_at: number;
  reviewed_at: number | null;
  reviewed_name: string | null;
  banned_at: number | null;
  banned_name: string | null;
  version: number;
}

/** Which list an entry is on. */
export const ON_LIST = "CASE WHEN p.banned_at IS NULL THEN p.list ELSE 'banned' END AS list";
const SELECT = `SELECT p.id, p.name, ${ON_LIST}, p.reason, p.created_by, c.name AS created_name, p.created_at, p.updated_at, p.reviewed_at, r.name AS reviewed_name,
    p.banned_at, b.name AS banned_name, p.version
  FROM players p JOIN members c ON c.id = p.created_by LEFT JOIN members r ON r.id = p.reviewed_by LEFT JOIN members b ON b.id = p.banned_by`;

function toPlayer(r: Row, notes: GuildPlayer['notes'] = []): GuildPlayer {
  return {
    id: r.id,
    name: r.name,
    list: r.list,
    reason: r.reason,
    addedBy: { id: r.created_by, name: r.created_name },
    addedAt: r.created_at,
    updatedAt: r.updated_at,
    reviewed: r.reviewed_at === null ? null : { by: r.reviewed_name ?? '', at: r.reviewed_at },
    banned: r.banned_at === null ? null : { by: r.banned_name ?? '', at: r.banned_at },
    version: r.version,
    notes,
  };
}

type NoteRow = { id: string; player_id: string; member_id: string; member_name: string; note: string; at: number };
const NOTES = 'SELECT n.id, n.player_id, n.member_id, m.name AS member_name, n.note, n.at FROM player_notes n JOIN members m ON m.id = n.member_id';
const toNote = (n: NoteRow) => ({ id: n.id, by: { id: n.member_id, name: n.member_name }, note: n.note, at: n.at });

export async function listPlayers(ctx: Ctx, me: Member): Promise<GuildPlayer[]> {
  need(me, 'players.add');
  const [players, notes] = await ctx.db.batch([
    ctx.db.prepare(`${SELECT} WHERE p.guild_id = ?1 AND p.removed_at IS NULL ORDER BY p.key LIMIT 2000`).bind(me.guildId),
    ctx.db.prepare(`${NOTES} JOIN players p ON p.id = n.player_id WHERE n.guild_id = ?1 AND n.removed_at IS NULL AND p.removed_at IS NULL ORDER BY n.at, n.id`).bind(me.guildId),
  ]);
  const by = new Map<string, GuildPlayer['notes']>();
  for (const n of notes.results as unknown as NoteRow[]) by.set(n.player_id, [...(by.get(n.player_id) ?? []), toNote(n)]);
  return (players.results as unknown as Row[]).map((r) => toPlayer(r, by.get(r.id)));
}

/** Entries waiting for review (for those who review them). */
export async function countUnreviewed(ctx: Ctx, me: Member): Promise<number> {
  if (!me.permissions.has('players.manage')) return 0;
  const row = await ctx.db.prepare('SELECT COUNT(*) AS n FROM players WHERE guild_id = ?1 AND removed_at IS NULL AND reviewed_at IS NULL').bind(me.guildId).first<{ n: number }>();
  return row?.n ?? 0;
}

async function playerById(ctx: Ctx, me: Member, id: string): Promise<GuildPlayer> {
  need(me, 'players.add');
  const [rows, notes] = await ctx.db.batch([
    ctx.db.prepare(`${SELECT} WHERE p.guild_id = ?1 AND p.id = ?2 AND p.removed_at IS NULL`).bind(me.guildId, id),
    ctx.db.prepare(`${NOTES} WHERE n.guild_id = ?1 AND n.player_id = ?2 AND n.removed_at IS NULL ORDER BY n.at, n.id`).bind(me.guildId, id),
  ]);
  const row = (rows.results as unknown as Row[])[0];
  if (!row) throw notFound('That entry is no longer there.');
  return toPlayer(row, (notes.results as unknown as NoteRow[]).map(toNote));
}

const manages = (me: Member) => me.permissions.has('players.manage');
/** Only those who manage the lists change anything on the banned one. */
function mayTouch(me: Member, ...lists: PlayerList[]): void {
  if (lists.includes('banned') && !manages(me)) throw forbidden(BANNED);
}
/** What the list column holds: for someone banned, banned_at counts instead. */
const stored = (list: PlayerList) => (list === 'banned' ? 'naughty' : list);

/** Adds a player. Those who review entries needn't have their own reviewed. */
export async function addPlayer(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<GuildPlayer> {
  need(me, 'players.add');
  const rid = requestId(v['requestId']);
  const f = fields(v);
  mayTouch(me, f.list);
  const had = await ctx.db
    .prepare(`${SELECT} WHERE p.guild_id = ?1 AND p.key = ?2 AND p.removed_at IS NULL AND p.request_id <> ?3`)
    .bind(me.guildId, keyOf(f.name), rid)
    .first<Row>();
  if (had) throw conflict(`${had.name} is already on the ${had.list} list.${had.list !== 'banned' ? ' Add a note to that entry instead.' : manages(me) ? ' Change that entry instead.' : ''}`);
  const id = crypto.randomUUID();
  try {
    await ctx.db
      .prepare(
        `INSERT INTO players (id, guild_id, key, name, list, reason, created_by, created_at, updated_at, reviewed_at, reviewed_by, request_id, last_op, banned_at, banned_by)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10, ?11, ?1, ?12, ?13) ON CONFLICT (guild_id, request_id) DO NOTHING`,
      )
      .bind(
        id,
        me.guildId,
        keyOf(f.name),
        f.name,
        stored(f.list),
        f.reason,
        me.id,
        ctx.now,
        manages(me) ? ctx.now : null,
        manages(me) ? me.id : null,
        rid,
        f.list === 'banned' ? ctx.now : null,
        f.list === 'banned' ? me.id : null,
      )
      .run();
  } catch (e) {
    if (/UNIQUE/.test(String((e as Error)?.message))) throw conflict(`Someone just added ${f.name}. Add a note to that entry instead.`);
    throw e;
  }
  const row = await ctx.db.prepare('SELECT id, created_by FROM players WHERE guild_id = ?1 AND request_id = ?2').bind(me.guildId, rid).first<{ id: string; created_by: string }>();
  if (!row || row.created_by !== me.id) throw conflict('That request was already used.');
  return playerById(ctx, me, row.id);
}

/** Changes an entry: its author, or an officer. Only an officer's change counts as reviewed. */
export async function editPlayer(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<GuildPlayer> {
  const old = await playerById(ctx, me, id);
  if (old.addedBy.id !== me.id && !manages(me)) throw forbidden('You can only change entries you added.');
  const version = whole(v['version'], 'version', 1, Number.MAX_SAFE_INTEGER);
  const f = fields({ name: old.name, list: old.list, reason: old.reason, ...v });
  mayTouch(me, old.list, f.list);
  if (f.name === old.name && f.list === old.list && f.reason === old.reason && version === old.version) return old;
  const op = crypto.randomUUID();
  let done;
  try {
    [done] = await ctx.db.batch([
      ctx.db
        .prepare(
          `UPDATE players SET key = ?4, name = ?5, list = ?6, reason = ?7, updated_at = ?8, reviewed_at = ?9, reviewed_by = ?10, version = version + 1, last_op = ?11,
             banned_at = CASE WHEN ?12 = 1 THEN COALESCE(banned_at, ?8) END, banned_by = CASE WHEN ?12 = 1 THEN COALESCE(banned_by, ?13) END
           WHERE guild_id = ?1 AND id = ?2 AND version = ?3 AND removed_at IS NULL AND (banned_at IS NULL OR ?14 = 1)`,
        )
        .bind(
          me.guildId,
          id,
          version,
          keyOf(f.name),
          f.name,
          stored(f.list),
          f.reason,
          ctx.now,
          manages(me) ? ctx.now : null,
          manages(me) ? me.id : null,
          op,
          f.list === 'banned' ? 1 : 0,
          me.id,
          manages(me) ? 1 : 0,
        ),
      audit(ctx, me, id, op, 'edit', old, f),
    ]);
  } catch (e) {
    if (/UNIQUE/.test(String((e as Error)?.message))) throw conflict(`${f.name} already has an entry.`);
    throw e;
  }
  if (!done.meta.changes) throw conflict('Someone changed this entry in the meantime. Look at it again and retry.');
  return playerById(ctx, me, id);
}

/** Approves the entry as the officer saw it. */
export async function approvePlayer(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<GuildPlayer> {
  need(me, 'players.manage');
  const version = whole(v['version'], 'version', 1, Number.MAX_SAFE_INTEGER);
  const old = await playerById(ctx, me, id);
  if (old.version !== version) throw conflict('It was changed in the meantime. Look at it again.');
  if (old.reviewed) return old;
  const op = crypto.randomUUID();
  const [done] = await ctx.db.batch([
    ctx.db
      .prepare('UPDATE players SET reviewed_at = ?4, reviewed_by = ?5, last_op = ?6 WHERE guild_id = ?1 AND id = ?2 AND version = ?3 AND removed_at IS NULL AND reviewed_at IS NULL')
      .bind(me.guildId, id, version, ctx.now, me.id, op),
    audit(ctx, me, id, op, 'approve', old, null),
  ]);
  const now = await playerById(ctx, me, id);
  if (!done.meta.changes && !now.reviewed) throw conflict('It was changed in the meantime. Look at it again.');
  return now;
}

/** Takes it off the list: its author, or an officer. It's hidden, not erased. */
export async function removePlayer(ctx: Ctx, me: Member, id: string): Promise<void> {
  const old = await playerById(ctx, me, id);
  if (old.addedBy.id !== me.id && !manages(me)) throw forbidden('You can only remove entries you added.');
  mayTouch(me, old.list);
  const op = crypto.randomUUID();
  const [done] = await ctx.db.batch([
    ctx.db
      .prepare('UPDATE players SET removed_at = ?3, version = version + 1, last_op = ?4 WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NULL AND (banned_at IS NULL OR ?5 = 1)')
      .bind(me.guildId, id, ctx.now, op, manages(me) ? 1 : 0),
    audit(ctx, me, id, op, 'remove', old, null),
  ]);
  if (!done.meta.changes && !manages(me)) throw conflict('Someone changed this entry in the meantime. Look at it again.');
}

export async function addPlayerNote(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<GuildPlayer> {
  const p = await playerById(ctx, me, id);
  mayTouch(me, p.list);
  const rid = requestId(v['requestId']);
  const note = text(v['note'], 'Note', LIMITS.note, true);
  if (p.notes.length >= 50) throw conflict('That entry has 50 notes already.');
  await ctx.db
    .prepare('INSERT INTO player_notes (id, guild_id, player_id, member_id, note, at, request_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT (guild_id, request_id) DO NOTHING')
    .bind(crypto.randomUUID(), me.guildId, id, me.id, note, ctx.now, rid)
    .run();
  return playerById(ctx, me, id);
}

export async function removePlayerNote(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<GuildPlayer> {
  const p = await playerById(ctx, me, id);
  mayTouch(me, p.list);
  const n = p.notes.find((x) => x.id === v['noteId']);
  if (!n) throw notFound('That note is no longer there.');
  if (n.by.id !== me.id && !manages(me)) throw forbidden('You can only remove your own notes.');
  await ctx.db.prepare('UPDATE player_notes SET removed_at = ?3 WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NULL').bind(me.guildId, n.id, ctx.now).run();
  return playerById(ctx, me, id);
}

/** What was changed, and by whom (for those who review entries). */
export async function playerHistory(ctx: Ctx, me: Member, id: string): Promise<PlayerChange[]> {
  need(me, 'players.manage');
  await playerById(ctx, me, id);
  const rows = await ctx.db
    .prepare(
      `SELECT a.action, a.at, a.before, a.after, m.name AS "by" FROM audit_log a LEFT JOIN members m ON m.id = a.member_id
       WHERE a.guild_id = ?1 AND a.subject = 'player' AND a.subject_id = ?2 ORDER BY a.id DESC LIMIT 50`,
    )
    .bind(me.guildId, id)
    .all<{ action: string; at: number; before: string | null; after: string | null; by: string | null }>();
  return rows.results.map((r) => ({ action: r.action, at: r.at, by: r.by ?? '', before: r.before ? JSON.parse(r.before) : null, after: r.after ? JSON.parse(r.after) : null }));
}

function fields(v: Record<string, unknown>): { name: string; list: PlayerList; reason: string } {
  return { name: text(v['name'], 'Name', LIMITS.person, true), list: oneOf(v['list'], 'List', LISTS), reason: text(v['reason'], 'Reason', LIMITS.note, true) };
}

/** Written only if the change in the same batch took effect (it stamped the row with this op). */
function audit(ctx: Ctx, me: Member, id: string, op: string, action: string, before: GuildPlayer, after: { name: string; list: PlayerList; reason: string } | null): D1PreparedStatement {
  const was = { name: before.name, list: before.list, reason: before.reason };
  return ctx.db
    .prepare(
      `INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at)
       SELECT ?1, 'player', ?2, ?3, ?4, ?5, ?6, 'web', ?7 FROM players WHERE guild_id = ?1 AND id = ?2 AND last_op = ?8`,
    )
    .bind(me.guildId, id, action, JSON.stringify(was), after ? JSON.stringify(after) : null, me.id, ctx.now, op);
}
