import type { Activity, ActivityItem, PlayerList } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { whole } from './http.ts';
import type { Member } from './members.ts';
import { ON_LIST } from './players.ts';

/**
 * What others in the guild have done lately: bank changes, notes, naughty and nice entries, and wishlists. Only what your rank may see,
 * and not your own doings. What you've looked at is remembered here, so it's the same on every computer.
 */

const BACK_MS = 14 * 24 * 3_600_000;
const SHOWN = 30;
const LIST_NAMES: Record<PlayerList, string> = { naughty: 'Naughty', nice: 'Nice', banned: 'Banned' };
/** One person's bank changes with no longer than this between them are one line. */
const TOGETHER_MS = 30 * 60_000;

type MoveRow = { id: number; at: number; by: string; member: string; action: string; item: string; delta: number; after: number };

export async function activity(ctx: Ctx, me: Member): Promise<Activity> {
  const since = ctx.now - BACK_MS;
  const none = ctx.db.prepare('SELECT 1 AS n WHERE 0');
  const sees = (p: 'bank.view' | 'notes.edit' | 'players.add' | 'wishlist.use', stmt: D1PreparedStatement) => (me.permissions.has(p) ? stmt : none);
  const [seen, moves, notes, players, said, wished, commented] = await ctx.db.batch([
    ctx.db.prepare('SELECT seen_at AS at FROM activity_seen WHERE guild_id = ?1 AND member_id = ?2').bind(me.guildId, me.id),
    sees(
      'bank.view',
      ctx.db
        .prepare(
          `SELECT v.id, v.at, m.name AS "by", v.member_id AS member, v.action, i.name AS item, v.delta, v.count_after AS "after"
           FROM bank_moves v JOIN items i ON i.id = v.item_id JOIN members m ON m.id = v.member_id
           WHERE v.guild_id = ?1 AND v.part = 0 AND v.at > ?2 AND v.member_id <> ?3 ORDER BY v.id DESC LIMIT 100`,
        )
        .bind(me.guildId, since, me.id),
    ),
    sees(
      'notes.edit',
      ctx.db
        .prepare(
          `SELECT n.id, n.title, n.version, n.updated_at AS at, m.name AS "by" FROM notes n JOIN members m ON m.id = n.updated_by
           WHERE n.guild_id = ?1 AND n.removed_at IS NULL AND n.updated_at > ?2 AND n.updated_by <> ?3 AND (n.scope = 'all' OR ?4 = 1) ORDER BY n.updated_at DESC LIMIT ${SHOWN}`,
        )
        .bind(me.guildId, since, me.id, me.permissions.has('notes.leaders') ? 1 : 0),
    ),
    sees(
      'players.add',
      ctx.db
        .prepare(
          // Someone banned is news when they were banned, by whoever did it.
          `SELECT p.id, p.name, ${ON_LIST}, COALESCE(p.banned_at, p.created_at) AS at, m.name AS "by" FROM players p JOIN members m ON m.id = COALESCE(p.banned_by, p.created_by)
           WHERE p.guild_id = ?1 AND p.removed_at IS NULL AND COALESCE(p.banned_at, p.created_at) > ?2 AND m.id <> ?3 ORDER BY 4 DESC LIMIT ${SHOWN}`,
        )
        .bind(me.guildId, since, me.id),
    ),
    sees(
      'players.add',
      ctx.db
        .prepare(
          `SELECT n.id, p.name, n.at, m.name AS "by" FROM player_notes n JOIN players p ON p.id = n.player_id JOIN members m ON m.id = n.member_id
           WHERE n.guild_id = ?1 AND n.removed_at IS NULL AND p.removed_at IS NULL AND n.at > ?2 AND n.member_id <> ?3 ORDER BY n.at DESC LIMIT ${SHOWN}`,
        )
        .bind(me.guildId, since, me.id),
    ),
    sees(
      'wishlist.use',
      ctx.db
        .prepare(
          `SELECT w.id, w.item, w.created_at AS at, w.member_id AS member, m.name AS "by" FROM wishes w JOIN members m ON m.id = w.member_id
           WHERE w.guild_id = ?1 AND w.removed_at IS NULL AND w.created_at > ?2 AND w.member_id <> ?3 ORDER BY w.created_at DESC LIMIT 100`,
        )
        .bind(me.guildId, since, me.id),
    ),
    sees(
      'wishlist.use',
      ctx.db
        .prepare(
          `SELECT c.id, w.item, w.member_id AS owner, o.name AS owner_name, c.at, m.name AS "by" FROM wish_comments c JOIN wishes w ON w.id = c.wish_id
           JOIN members m ON m.id = c.member_id JOIN members o ON o.id = w.member_id
           WHERE c.guild_id = ?1 AND c.removed_at IS NULL AND w.removed_at IS NULL AND c.at > ?2 AND c.member_id <> ?3 ORDER BY c.at DESC LIMIT ${SHOWN}`,
        )
        .bind(me.guildId, since, me.id),
    ),
  ]);

  const rows = <T>(r: { results: unknown[] }) => r.results as T[];
  const items: ActivityItem[] = [
    ...bankLines(rows<MoveRow>(moves)),
    ...rows<{ id: string; title: string; version: number; at: number; by: string }>(notes).map((n) => ({
      id: `note-${n.id}-${n.version}`,
      area: 'notes' as const,
      at: n.at,
      by: n.by,
      text: `${n.version === 1 ? 'wrote' : 'changed'} the note “${n.title}”`,
    })),
    ...rows<{ id: string; name: string; list: PlayerList; at: number; by: string }>(players).map((p) => ({
      id: `${p.list === 'banned' ? 'banned' : 'player'}-${p.id}`,
      area: 'players' as const,
      at: p.at,
      by: p.by,
      text: `put ${p.name} on the ${LIST_NAMES[p.list]} list`,
    })),
    ...wishLines(rows<WishRow>(wished)),
    ...rows<{ id: string; item: string; owner: string; owner_name: string; at: number; by: string }>(commented).map((c) => ({
      id: `wish-said-${c.id}`,
      area: 'wishlists' as const,
      at: c.at,
      by: c.by,
      text: `commented on ${c.owner === me.id ? 'your' : `${c.owner_name}’s`} ${c.item}`,
    })),
    ...rows<{ id: string; name: string; at: number; by: string }>(said).map((n) => ({ id: `said-${n.id}`, area: 'players' as const, at: n.at, by: n.by, text: `added a note about ${n.name}` })),
  ];
  items.sort((a, b) => b.at - a.at);

  let seenAt = rows<{ at: number }>(seen)[0]?.at;
  if (seenAt === undefined) {
    // The first time, nothing counts as new: it would be everything.
    seenAt = ctx.now;
    await markSeen(ctx, me, ctx.now);
  }
  return { items: items.slice(0, SHOWN), seenAt, now: ctx.now };
}

/** Everything up to then has been looked at. */
export async function seeActivity(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<void> {
  await markSeen(ctx, me, Math.min(ctx.now, whole(v['at'], 'at', 0, Number.MAX_SAFE_INTEGER)));
}

async function markSeen(ctx: Ctx, me: Member, at: number): Promise<void> {
  await ctx.db
    .prepare('INSERT INTO activity_seen (guild_id, member_id, seen_at) VALUES (?1, ?2, ?3) ON CONFLICT (guild_id, member_id) DO UPDATE SET seen_at = MAX(seen_at, excluded.seen_at)')
    .bind(me.guildId, me.id, at)
    .run();
}

type WishRow = { id: string; item: string; at: number; member: string; by: string };

/** Newest first. Several added by one person, with no longer than TOGETHER_MS between them, are one line. */
function wishLines(wishes: readonly WishRow[]): ActivityItem[] {
  const runs: WishRow[][] = [];
  for (const w of wishes) {
    const run = runs.at(-1);
    if (run && run[0].member === w.member && run.at(-1)!.at - w.at <= TOGETHER_MS) run.push(w);
    else runs.push([w]);
  }
  return runs.map((run) => {
    const more = run.length - 1;
    return { id: `wish-${run[0].id}`, area: 'wishlists', at: run[0].at, by: run[0].by, text: `added ${run[0].item} to their wishlist${more ? `, and ${more} more` : ''}` };
  });
}

/** Newest first. A run of changes by one person is one line. */
function bankLines(moves: readonly MoveRow[]): ActivityItem[] {
  const runs: MoveRow[][] = [];
  for (const m of moves) {
    const run = runs.at(-1);
    if (run && run[0].member === m.member && run.at(-1)!.at - m.at <= TOGETHER_MS) run.push(m);
    else runs.push([m]);
  }
  return runs.map((run) => {
    const more = run.length - 1;
    return { id: `bank-${run[0].id}`, area: 'bank', at: run[0].at, by: run[0].by, text: `${moveText(run[0])}${more ? `, and ${more} more bank ${more === 1 ? 'change' : 'changes'}` : ''}` };
  });
}

function moveText(m: MoveRow): string {
  const n = `${Math.abs(m.delta)}× ${m.item}`;
  if (m.action === 'add') return `added ${n} to the bank`;
  if (m.action === 'remove') return `took ${n} out of the bank`;
  if (m.action === 'move') return `moved ${n} within the bank`;
  return `corrected the bank’s ${m.item} to ${m.after}`;
}
