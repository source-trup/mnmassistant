import {
  APPLY_LIMITS,
  EXPERIENCE,
  GAME_CLASSES,
  PLAY_TIMES,
  type Application,
  type ApplicationStatus,
  type ApplicationStep,
  type Experience,
  type PlayTime,
  type PublicGuild,
} from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { HttpError, badRequest, conflict, notFound, oneOf, requestId, text, whole } from './http.ts';
import { sha256 } from './crypto.ts';
import { allGuilds, guildById, need, type Member } from './members.ts';
import { esc, post } from './notify.ts';

/**
 * Applications to join a guild. Anyone can send one (no sign-in), so what's sent is checked closely, and kept to a few a
 * day from one place and a few dozen a day for a guild: each one mentions the ranks that review them in Discord.
 */

const DAY = 24 * 3_600_000;
/** Applications a day from one place (an internet connection), and for one guild. */
export const PER_SENDER = 3;
export const PER_GUILD = 30;

/** The guilds that can be applied to. */
export async function publicGuilds(ctx: Ctx): Promise<PublicGuild[]> {
  return (await allGuilds(ctx)).map((g) => ({ id: g.id, name: g.name }));
}

export async function apply(ctx: Ctx, req: Request, guildId: string, body: Record<string, unknown>): Promise<void> {
  const guild = await guildById(ctx, guildId);
  if (!guild) throw notFound('There is no such guild.');
  // A box people can't see: only bots fill it in. They're told it went, and nothing happens.
  if (typeof body['website'] === 'string' && body['website'].trim()) return;

  const rid = requestId(body['requestId']);
  const character = text(body['character'], "Your character's name", APPLY_LIMITS.name, true);
  const className = oneOf(body['className'], "Your character's class", GAME_CLASSES);
  const level = whole(body['level'], "Your character's level", 1, APPLY_LIMITS.level);
  const age = body['age'] === null || body['age'] === undefined || body['age'] === '' ? null : whole(body['age'], 'Your age', 1, APPLY_LIMITS.age);
  if (!Array.isArray(body['times']) || !body['times'].length) throw badRequest('Pick at least one of when you usually play.');
  const times = [...new Set(body['times'].map((t) => oneOf(t, 'When you play', Object.keys(PLAY_TIMES) as PlayTime[])))];
  const experience = oneOf(body['experience'], 'Your experience', Object.keys(EXPERIENCE) as Experience[]);
  const why = writing(body['why'], 'Why you want to join', APPLY_LIMITS.why, true);
  const comments = writing(body['comments'], 'Other comments', APPLY_LIMITS.comments);
  const discord = text(body['discord'], 'Your Discord name', APPLY_LIMITS.discord);

  const sender = await sha256(`${req.headers.get('cf-connecting-ip') ?? 'unknown'}|${ctx.env.STATE_SECRET ?? ''}`);
  const since = ctx.now - DAY;
  const counts = await ctx.db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM applications WHERE sender_hash = ?1 AND created_at > ?2) AS mine,
              (SELECT COUNT(*) FROM applications WHERE guild_id = ?3 AND created_at > ?2) AS guild,
              (SELECT COUNT(*) FROM applications WHERE guild_id = ?3 AND request_id = ?4) AS again`,
    )
    .bind(sender, since, guild.id, rid)
    .first<{ mine: number; guild: number; again: number }>();
  if (counts?.again) return; // sent twice: it's in
  if ((counts?.mine ?? 0) >= PER_SENDER) throw new HttpError(429, 'too-many', "You've sent a few applications today already. Please wait until tomorrow, or ask someone in the guild.");
  if ((counts?.guild ?? 0) >= PER_GUILD) throw new HttpError(429, 'too-many', `${guild.name} has had a lot of applications today. Please try again tomorrow.`);

  const id = crypto.randomUUID();
  const done = await ctx.db
    .prepare(
      `INSERT INTO applications (id, guild_id, request_id, character, class_name, level, age, times, experience, why, comments, discord, created_at, changed_at, sender_hash)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?14) ON CONFLICT (guild_id, request_id) DO NOTHING`,
    )
    .bind(id, guild.id, rid, character, className, level, age, JSON.stringify(times), experience, why, comments, discord, ctx.now, sender)
    .run();
  if (!done.meta.changes) return;

  // Only the name, level and class: the rest is for the site, where only reviewers can read it.
  post(ctx, guild.id, 'applications', `📝 New application to join: **${esc(character)}**, level ${level} ${className}.`, {
    roles: await reviewers(ctx, guild.id),
    link: { label: 'Read it', url: `${ctx.env.APP_URL}?panel=applications` },
  });
}

export async function listApplications(ctx: Ctx, me: Member): Promise<Application[]> {
  need(me, 'applications.review');
  const rows = await ctx.db
    .prepare(
      `SELECT id, character, class_name, level, age, times, experience, why, comments, discord, status, created_at FROM applications
       WHERE guild_id = ?1 ORDER BY status IN ('joined', 'declined'), created_at DESC LIMIT 300`,
    )
    .bind(me.guildId)
    .all<AppRow>();
  const steps = await ctx.db
    .prepare(
      `SELECT a.subject_id, a.action, COALESCE(m.name, 'Someone') AS by, a.at FROM audit_log a LEFT JOIN members m ON m.id = a.member_id
       WHERE a.guild_id = ?1 AND a.subject = 'application' ORDER BY a.id`,
    )
    .bind(me.guildId)
    .all<{ subject_id: string; action: ApplicationStep['action']; by: string; at: number }>();
  const history = new Map<string, ApplicationStep[]>();
  for (const s of steps.results) history.set(s.subject_id, [...(history.get(s.subject_id) ?? []), { action: s.action, by: s.by, at: s.at }]);
  return rows.results.map((r) => applicationOf(r, history.get(r.id) ?? []));
}

/**
 * Accepts (to invite, or already in), declines, marks someone accepted as joined, closes it when they never did, or opens
 * it again. `from` is the status it was seen at: if someone else has changed it since, nothing happens.
 */
const STEPS: Record<ApplicationStatus, Partial<Record<ApplicationStatus, ApplicationStep['action']>>> = {
  new: { invite: 'accepted', joined: 'joined', declined: 'declined' },
  invite: { joined: 'joined', declined: 'cancelled' },
  joined: { new: 'reopened' },
  declined: { new: 'reopened' },
};

export async function decide(ctx: Ctx, me: Member, id: string, body: Record<string, unknown>): Promise<void> {
  need(me, 'applications.review');
  const statuses = Object.keys(STEPS) as ApplicationStatus[];
  const from = oneOf(body['from'], 'from', statuses);
  const to = oneOf(body['status'], 'status', statuses);
  const action = STEPS[from][to];
  if (!action) throw badRequest(`An application can't go from ${from} to ${to}.`);
  // The change is stamped, and the record only written if this was the change that happened.
  const op = crypto.randomUUID();
  const [changed] = await ctx.db.batch([
    ctx.db.prepare('UPDATE applications SET status = ?1, changed_at = ?2, last_op = ?3 WHERE id = ?4 AND guild_id = ?5 AND status = ?6').bind(to, ctx.now, op, id, me.guildId, from),
    ctx.db
      .prepare(
        `INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at)
         SELECT ?1, 'application', ?2, ?3, ?4, ?5, ?6, 'web', ?7 WHERE EXISTS (SELECT 1 FROM applications WHERE id = ?2 AND last_op = ?8)`,
      )
      .bind(me.guildId, id, action, JSON.stringify({ status: from }), JSON.stringify({ status: to }), me.id, ctx.now, op),
  ]);
  if (!changed.meta.changes) {
    const now = await ctx.db.prepare('SELECT status FROM applications WHERE id = ?1 AND guild_id = ?2').bind(id, me.guildId).first<{ status: string }>();
    if (!now) throw notFound('That application is gone.');
    throw conflict('Someone else has just changed that application. Here it is as it is now.');
  }
}

export async function countApplications(ctx: Ctx, me: Member): Promise<number> {
  if (!me.permissions.has('applications.review')) return 0;
  const row = await ctx.db.prepare("SELECT COUNT(*) AS n FROM applications WHERE guild_id = ?1 AND status IN ('new', 'invite')").bind(me.guildId).first<{ n: number }>();
  return row?.n ?? 0;
}

/** Daily: where applications came from is only kept long enough to count them. */
export async function forgetSenders(ctx: Ctx): Promise<void> {
  await ctx.db.prepare('UPDATE applications SET sender_hash = NULL WHERE sender_hash IS NOT NULL AND created_at < ?1').bind(ctx.now - 2 * DAY).run();
}

// ---------- the rest ----------

/** Something written at length: line breaks and tabs stay, other control characters go. */
function writing(v: unknown, field: string, max: number, required = false): string {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw badRequest(`${field} should be text.`);
  const s = v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim();
  if (required && !s) throw badRequest(`${field} is missing.`);
  if (s.length > max) throw badRequest(`${field} is too long (at most ${max.toLocaleString('en-US')} characters).`);
  return s;
}

interface AppRow {
  id: string;
  character: string;
  class_name: string;
  level: number;
  age: number | null;
  times: string;
  experience: Experience;
  why: string;
  comments: string;
  discord: string;
  status: ApplicationStatus;
  created_at: number;
}

function applicationOf(r: AppRow, history: ApplicationStep[]): Application {
  return {
    id: r.id,
    character: r.character,
    className: r.class_name,
    level: r.level,
    age: r.age,
    times: JSON.parse(r.times) as PlayTime[],
    experience: r.experience,
    why: r.why,
    comments: r.comments,
    discord: r.discord,
    status: r.status,
    at: r.created_at,
    history,
  };
}

async function reviewers(ctx: Ctx, guildId: string): Promise<string[]> {
  const rows = await ctx.db.prepare("SELECT role_id FROM guild_permissions WHERE guild_id = ?1 AND permission = 'applications.review'").bind(guildId).all<{ role_id: string }>();
  return rows.results.map((r) => r.role_id);
}
