import { bankItemsQuery } from './bank-items.ts';
import { LIMITS, type Bank, type BankAction, type BankLocation, type BankMove, type BankMovesPage, type BankOp, type Source } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, contains, keyOf, notFound, oneOf, requestId, text, whole } from './http.ts';
import { timesQuery, withTimes, type MoveRow as TimedMove } from './bank-times.ts';
import { need, type Member } from './members.ts';
import { esc, notify } from './notify.ts';
import { ensureItem } from './sales.ts';

/** The guild bank: what's where, and a permanent history of every change. */

const PAGE = 50;
const ACTIONS: readonly BankAction[] = ['add', 'remove', 'move', 'set'];

/** What's where; and, for the app, what's known about each item. */
export async function getBank(ctx: Ctx, me: Member, withItems = false): Promise<Bank> {
  need(me, 'bank.view');
  const withAges = withItems && me.permissions.has('bank.times');
  const [locations, stock, items, last, moves] = await ctx.db.batch([
    ctx.db.prepare('SELECT id, name FROM bank_locations WHERE guild_id = ?1 AND archived_at IS NULL ORDER BY name COLLATE NOCASE').bind(me.guildId),
    ctx.db
      .prepare(
        `SELECT i.name AS item, s.location_id AS locationId, s.count FROM bank_stock s JOIN items i ON i.id = s.item_id
         WHERE s.guild_id = ?1 AND s.count > 0 ORDER BY i.name COLLATE NOCASE`,
      )
      .bind(me.guildId),
    ...(withItems ? [bankItemsQuery(ctx, me.guildId), ctx.db.prepare(`${LAST} WHERE v.guild_id = ?1 ORDER BY v.id DESC LIMIT 1`).bind(me.guildId)] : []),
    ...(withAges ? [timesQuery(ctx, me.guildId)] : []),
  ]);
  const counts = stock.results as unknown as Bank['stock'];
  return {
    locations: locations.results as unknown as Bank['locations'],
    stock: withAges ? withTimes(counts, moves.results as unknown as TimedMove[]) : counts,
    ...(withItems ? { items: items.results as unknown as Bank['items'], last: (last.results[0] as unknown as Bank['last']) ?? null } : {}),
  };
}

const LAST = 'SELECT i.name AS item, v.delta, m.name AS "by", v.at FROM bank_moves v JOIN items i ON i.id = v.item_id JOIN members m ON m.id = v.member_id';

type MoveRow = BankMove & { memberId: string; locationId: string };

/**
 * One change to the bank. The history rows and the counts change together or not at all: the database refuses a count
 * below zero, a "set" of a count that has since changed, and the same requestId twice.
 */
export async function bankOp(ctx: Ctx, me: Member, input: Record<string, unknown> | BankOp, source: Source): Promise<BankMove[]> {
  need(me, 'bank.edit');
  const v = input as Record<string, unknown>;
  const op = requestId(v['requestId']);
  const action = oneOf(v['action'], 'Action', ACTIONS);
  const item = text(v['item'], 'Item', LIMITS.item, true);
  const count = whole(v['count'], 'Count', action === 'set' ? 0 : 1, LIMITS.quantity);
  const from = text(v['locationId'], 'Location', 64, true);
  const to = action === 'move' ? text(v['toLocationId'], 'New location', 64, true) : '';
  if (to && to === from) throw badRequest("It's already there. Pick a different location.");
  const expected = action === 'set' && v['expected'] !== undefined ? whole(v['expected'], 'expected', 0, Number.MAX_SAFE_INTEGER) : null;
  const reason = text(v['reason'], 'Reason', LIMITS.note);

  const key = keyOf(item);
  const parts =
    action === 'move'
      ? [
          { location: from, amount: -count },
          { location: to, amount: count },
        ]
      : [{ location: from, amount: action === 'remove' ? -count : count }];
  // The same request again gets the same answer; someone else's, or one with different contents, is refused.
  const again = (moves: MoveRow[]): BankMove[] => {
    const same =
      moves.length === parts.length &&
      moves.every((m, i) => m.memberId === me.id && m.action === action && keyOf(m.item) === key && m.locationId === parts[i].location && (action === 'set' ? m.after === count : m.delta === parts[i].amount));
    if (!same) throw conflict('The first version of this was already entered. Check the history, then start again.');
    return publicMoves(moves);
  };
  const had = await movesOf(ctx, me, op);
  if (had.length) return again(had);

  const stmts: D1PreparedStatement[] = action === 'add' || action === 'set' ? [ensureItem(ctx, me.guildId, item)] : [];
  parts.forEach((p, part) => {
    stmts.push(
      ctx.db
        .prepare(
          `INSERT INTO bank_stock (guild_id, item_id, location_id, count)
           SELECT ?1, i.id, l.id, 0 FROM items i JOIN bank_locations l ON l.guild_id = ?1 AND l.id = ?3 WHERE i.guild_id = ?1 AND i.key = ?2
           ON CONFLICT DO NOTHING`,
        )
        .bind(me.guildId, key, p.location),
      // A missing item or location comes out null here, which the NOT NULL columns refuse, undoing the whole batch.
      ctx.db
        .prepare(
          `INSERT INTO bank_moves (guild_id, op_id, part, action, item_id, location_id, delta, count_before, count_after, expected, reason, member_id, source, at)
           SELECT ?1, ?2, ?3, ?4, item, loc, d, cur, cur + d, ?8, ?9, ?10, ?11, ?12 FROM (
             SELECT item, loc, cur, CASE ?4 WHEN 'set' THEN ?7 - cur ELSE ?7 END AS d FROM (
               SELECT (SELECT id FROM items WHERE guild_id = ?1 AND key = ?5) AS item,
                 (SELECT id FROM bank_locations WHERE guild_id = ?1 AND id = ?6 AND archived_at IS NULL) AS loc,
                 COALESCE((SELECT s.count FROM bank_stock s JOIN items i ON i.id = s.item_id
                   WHERE s.guild_id = ?1 AND s.location_id = ?6 AND i.key = ?5), 0) AS cur))`,
        )
        .bind(me.guildId, op, part, action, key, p.location, p.amount, expected, reason, me.id, source, ctx.now),
      ctx.db
        .prepare(
          `UPDATE bank_stock SET count = (SELECT count_after FROM bank_moves WHERE guild_id = ?1 AND op_id = ?2 AND part = ?3)
           WHERE guild_id = ?1 AND location_id = ?4 AND item_id = (SELECT id FROM items WHERE guild_id = ?1 AND key = ?5)`,
        )
        .bind(me.guildId, op, part, p.location, key),
    );
  });

  try {
    await ctx.db.batch(stmts);
  } catch (e) {
    const why = String((e as Error)?.message ?? e);
    if (/bank_not_enough|stock_not_negative/.test(why)) throw conflict(`There aren't that many ${item} there.`);
    if (/bank_changed/.test(why)) throw conflict(`The count of ${item} changed in the meantime. Look at it again and retry.`);
    if (/NOT NULL.*location_id/.test(why)) throw badRequest('That location is gone. Pick another.');
    if (/NOT NULL.*item_id/.test(why)) throw conflict(`There's no ${item} in the bank.`);
    if (/UNIQUE.*bank_moves/.test(why)) return again(await movesOf(ctx, me, op));
    throw e;
  }
  const done = publicMoves(await movesOf(ctx, me, op));
  notify(ctx, me.guildId, 'feed', `🏦 ${done.map((d) => `**${d.delta > 0 ? '+' : ''}${d.delta}** ${esc(d.item)} · ${esc(d.location)} (${d.before} → ${d.after})`).join(', ')} by ${esc(me.name)}${reason ? `: ${esc(reason)}` : ''}`);
  return done;
}

function publicMoves(moves: MoveRow[]): BankMove[] {
  return moves.map(({ memberId: _m, locationId: _l, ...m }) => m);
}

const MOVES = `SELECT v.id, v.op_id AS opId, v.action, i.name AS item, l.name AS location, v.delta, v.count_before AS "before", v.count_after AS "after",
  v.reason, m.name AS "by", v.member_id AS memberId, v.location_id AS locationId, v.source, v.at
  FROM bank_moves v JOIN items i ON i.id = v.item_id JOIN bank_locations l ON l.id = v.location_id JOIN members m ON m.id = v.member_id`;

async function movesOf(ctx: Ctx, me: Member, op: string): Promise<MoveRow[]> {
  return (await ctx.db.prepare(`${MOVES} WHERE v.guild_id = ?1 AND v.op_id = ?2 ORDER BY v.part`).bind(me.guildId, op).all<MoveRow>()).results;
}

export async function bankMoves(
  ctx: Ctx,
  me: Member,
  f: { item?: string | null; locationId?: string | null; cursor?: string | null; limit?: number },
): Promise<BankMovesPage> {
  need(me, 'bank.view');
  const where = ['v.guild_id = ?'];
  const args: unknown[] = [me.guildId];
  if (f.item) {
    where.push("i.key LIKE ? ESCAPE '\\'");
    args.push(contains(f.item));
  }
  if (f.locationId) {
    where.push('v.location_id = ?');
    args.push(f.locationId);
  }
  if (f.cursor) {
    if (!/^\d{1,15}$/.test(f.cursor)) throw badRequest('cursor is not valid.');
    where.push('v.id < ?');
    args.push(Number(f.cursor));
  }
  const limit = Math.min(f.limit ?? PAGE, PAGE);
  const rows = (await ctx.db.prepare(`${MOVES} WHERE ${where.join(' AND ')} ORDER BY v.id DESC LIMIT ${limit + 1}`).bind(...args).all<MoveRow>()).results;
  const moves = publicMoves(rows.slice(0, limit));
  return { moves, next: rows.length > limit ? moves[moves.length - 1].id : null };
}

/** Adds a location, or brings back an archived one of the same name. */
export async function addLocation(ctx: Ctx, me: Member, v: Record<string, unknown>, source: Source): Promise<BankLocation> {
  need(me, 'bank.edit');
  const name = text(v['name'], 'Location', LIMITS.person, true);
  const had = await ctx.db
    .prepare('SELECT id, name, archived_at FROM bank_locations WHERE guild_id = ?1 AND key = ?2')
    .bind(me.guildId, keyOf(name))
    .first<{ id: string; name: string; archived_at: number | null }>();
  if (had && had.archived_at === null) return { id: had.id, name: had.name };
  const id = had?.id ?? crypto.randomUUID();
  await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT INTO bank_locations (id, guild_id, key, name) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (guild_id, key) DO UPDATE SET archived_at = NULL, name = excluded.name`,
      )
      .bind(id, me.guildId, keyOf(name), name),
    auditLocation(ctx, me, id, had ? 'restore' : 'add', null, { name }, source),
  ]);
  const row = await ctx.db.prepare('SELECT id, name FROM bank_locations WHERE guild_id = ?1 AND key = ?2').bind(me.guildId, keyOf(name)).first<BankLocation>();
  return row!;
}

export async function renameLocation(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>, source: Source): Promise<BankLocation> {
  need(me, 'bank.edit');
  const name = text(v['name'], 'Location', LIMITS.person, true);
  const old = await location(ctx, me, id);
  const clash = await ctx.db.prepare('SELECT id FROM bank_locations WHERE guild_id = ?1 AND key = ?2 AND id <> ?3').bind(me.guildId, keyOf(name), id).first();
  if (clash) throw conflict('Another location already has that name.');
  await ctx.db.batch([
    ctx.db.prepare('UPDATE bank_locations SET name = ?3, key = ?4 WHERE guild_id = ?1 AND id = ?2').bind(me.guildId, id, name, keyOf(name)),
    auditLocation(ctx, me, id, 'rename', { name: old.name }, { name }, source),
  ]);
  return { id, name };
}

/** Puts an empty location away. Its history stays. */
export async function archiveLocation(ctx: Ctx, me: Member, id: string, source: Source): Promise<void> {
  need(me, 'bank.edit');
  const old = await location(ctx, me, id);
  const [done] = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE bank_locations SET archived_at = ?3 WHERE guild_id = ?1 AND id = ?2
         AND NOT EXISTS (SELECT 1 FROM bank_stock WHERE guild_id = ?1 AND location_id = ?2 AND count > 0)`,
      )
      .bind(me.guildId, id, ctx.now),
    ctx.db
      .prepare(
        `INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at)
         SELECT ?1, 'location', ?2, 'archive', ?3, NULL, ?4, ?5, ?6 FROM bank_locations WHERE guild_id = ?1 AND id = ?2 AND archived_at = ?6`,
      )
      .bind(me.guildId, id, JSON.stringify({ name: old.name }), me.id, source, ctx.now),
  ]);
  if (!done.meta.changes) throw conflict('Empty that location first: move or remove what is in it.');
}

async function location(ctx: Ctx, me: Member, id: string): Promise<BankLocation> {
  const row = await ctx.db.prepare('SELECT id, name FROM bank_locations WHERE guild_id = ?1 AND id = ?2 AND archived_at IS NULL').bind(me.guildId, id).first<BankLocation>();
  if (!row) throw notFound('That location is gone.');
  return row;
}

function auditLocation(ctx: Ctx, me: Member, id: string, action: string, before: unknown, after: unknown, source: Source): D1PreparedStatement {
  return ctx.db
    .prepare(
      `INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at) VALUES (?1, 'location', ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
    .bind(me.guildId, id, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, me.id, source, ctx.now);
}
