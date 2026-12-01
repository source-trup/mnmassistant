import type { BankLot, BankStock } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';

/**
 * How long things have been in the bank, and where they are now. It's all in the permanent history, so it's worked out from
 * that: each lot put in has a time, and takes it along when it's moved. Things of the same name can't be told apart, so
 * whatever has been in the bank longest counts as taken (or moved) first.
 */

/** More lots than this in one place are shown as fewer: the newest are put together. */
const LOTS = 20;

export interface MoveRow {
  op: string;
  action: string;
  item: string;
  locationId: string;
  delta: number;
  at: number;
}

/** Every change to what the bank has now, oldest first. */
export function timesQuery(ctx: Ctx, guildId: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT v.op_id AS op, v.action, i.name AS item, v.location_id AS locationId, v.delta, v.at FROM bank_moves v JOIN items i ON i.id = v.item_id
       WHERE v.guild_id = ?1 AND v.item_id IN (SELECT item_id FROM bank_stock WHERE guild_id = ?1 AND count > 0) ORDER BY v.id`,
    )
    .bind(guildId);
}

/** The stock, with its lots. */
export function withTimes(stock: readonly BankStock[], moves: readonly MoveRow[]): BankStock[] {
  const at = new Map<string, BankLot[]>();
  const place = (m: { item: string; locationId: string }) => `${m.locationId}|${m.item}`;
  /** What a move has taken from one place and not put in the other yet. */
  const carried = new Map<string, BankLot[]>();
  for (const m of moves) {
    const lots = at.get(place(m)) ?? [];
    if (m.delta < 0) {
      const taken = take(lots, -m.delta);
      if (m.action === 'move') carried.set(`${m.op}|${m.item}`, taken);
    } else if (m.delta > 0) {
      const moved = m.action === 'move' ? carried.get(`${m.op}|${m.item}`) : undefined;
      lots.push(...(moved ?? [{ count: m.delta, since: m.at, here: m.at }]).map((l) => ({ ...l, here: m.at })));
      carried.delete(`${m.op}|${m.item}`);
      // The longest in the bank first.
      lots.sort((a, b) => a.since - b.since || a.here - b.here);
    }
    at.set(place(m), lots);
  }
  return stock.map((s) => ({ ...s, lots: fewer(at.get(place(s)) ?? []) }));
}

/** Takes some out of the lots, the longest there first. */
function take(lots: BankLot[], count: number): BankLot[] {
  const out: BankLot[] = [];
  while (count > 0 && lots.length) {
    const n = Math.min(count, lots[0].count);
    out.push({ ...lots[0], count: n });
    lots[0] = { ...lots[0], count: lots[0].count - n };
    if (!lots[0].count) lots.shift();
    count -= n;
  }
  return out;
}

/** The same times together; and never more than a few. */
function fewer(lots: readonly BankLot[]): BankLot[] {
  const out: BankLot[] = [];
  for (const l of lots) {
    const last = out.at(-1);
    if (last && ((last.since === l.since && last.here === l.here) || out.length >= LOTS)) last.count += l.count;
    else out.push({ ...l });
  }
  return out;
}
