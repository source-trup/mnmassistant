import {
  LIMITS,
  LOOT_LIMITS,
  type LootItem,
  type LootKind,
  type LootLogEntry,
  type LootOut,
  type LootRoll,
  type LootSet,
  type LootSetInfo,
  type LootState,
} from '../../src/app/guild/shared/types.ts';
import { bankOp } from './bank.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, forbidden, keyOf, notFound, oneOf, requestId, text, whole } from './http.ts';
import { need, type Member } from './members.ts';
import { esc, post } from './notify.ts';

/**
 * Loot rolls: a giveaway of several items, or a quick roll-off of one. Members roll once per item (1 to 100, made here,
 * never by the app); a roll can be withdrawn while it's open. When it closes, ties are rolled off again, and whoever is
 * on top wins. In a one-each giveaway, someone on top of several items picks which one they want, and the others go to
 * the next in line. Everything is written to a permanent log.
 */

type Source = 'web' | 'discord' | 'auto';
const KINDS: readonly LootKind[] = ['set', 'quick'];
/** How long closed and cancelled ones stay in the list. */
const SHOWN_MS = 90 * 24 * 3_600_000;

/** A fair roll from 1 to 100. */
export function d100(): number {
  const a = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(a);
    if (a[0] < 4_294_967_200) return (a[0] % 100) + 1; // the largest multiple of 100 that fits, so each number is as likely
  }
}

// ---------- who wins ----------

/** A roll, as the working out needs it. */
export interface Ranked {
  id: string;
  itemId: string;
  memberId: string;
  roll: number;
  rerolls: number[];
  at: number;
  out: boolean;
  handed: boolean;
}

/** Best first: the roll, then the tie-breaking rolls in turn, then whoever rolled first. */
export function better(a: Ranked, b: Ranked): number {
  if (a.roll !== b.roll) return b.roll - a.roll;
  for (let i = 0; i < Math.max(a.rerolls.length, b.rerolls.length); i++) {
    const x = a.rerolls[i] ?? 0;
    const y = b.rerolls[i] ?? 0;
    if (x !== y) return y - x;
  }
  return a.at - b.at || (a.id < b.id ? -1 : 1);
}

export interface Standing {
  itemId: string;
  memberId: string;
  status: 'won' | 'choose';
}

/**
 * Who has won what. Each item goes to as many of its best rolls as there are of it. In a one-each giveaway, someone on
 * top of more than one must pick (the items wait for them), and someone already handed one item is out of the rest.
 */
export function standings(items: readonly { id: string; count: number }[], rolls: readonly Ranked[], oneEach: boolean): Standing[] {
  const handedItem = new Map<string, string>();
  if (oneEach) for (const r of rolls) if (r.handed && !r.out) handedItem.set(r.memberId, r.itemId);
  const tops = items.map((item) => ({
    item,
    top: rolls
      .filter((r) => r.itemId === item.id && !r.out && (!handedItem.has(r.memberId) || handedItem.get(r.memberId) === item.id))
      .sort(better)
      .slice(0, item.count),
  }));
  const many = new Map<string, number>();
  for (const { top } of tops) for (const r of top) many.set(r.memberId, (many.get(r.memberId) ?? 0) + 1);
  return tops.flatMap(({ item, top }) =>
    top.map((r) => ({ itemId: item.id, memberId: r.memberId, status: oneEach && (many.get(r.memberId) ?? 0) > 1 ? ('choose' as const) : ('won' as const) })),
  );
}

/** Rolls again for everyone tied with someone on the same item, and again for those still tied, until nobody is. */
export function breakTies(rolls: readonly Ranked[], roll = d100): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const settle = (group: { id: string; seq: number[] }[], depth: number) => {
    const buckets = new Map<number, { id: string; seq: number[] }[]>();
    for (const e of group) buckets.set(e.seq[depth], [...(buckets.get(e.seq[depth]) ?? []), e]);
    for (const tied of buckets.values()) {
      if (tied.length < 2 || depth > 20) continue;
      for (const e of tied) e.seq.push(roll());
      settle(tied, depth + 1);
    }
  };
  const byItem = new Map<string, { id: string; seq: number[] }[]>();
  for (const r of rolls) if (!r.out) byItem.set(r.itemId, [...(byItem.get(r.itemId) ?? []), { id: r.id, seq: [r.roll] }]);
  for (const group of byItem.values()) {
    settle(group, 0);
    for (const e of group) if (e.seq.length > 1) out.set(e.id, e.seq.slice(1));
  }
  return out;
}

// ---------- reading ----------

interface SetRow {
  id: string;
  kind: LootKind;
  name: string;
  state: LootState;
  one_each: number;
  announce: number;
  ends_at: number | null;
  created_by: string;
  created_name: string;
  created_at: number;
  closed_at: number | null;
  closed_name: string | null;
  settled: number;
  last_op: string;
}
interface ItemRow {
  id: string;
  item: string;
  count: number;
  location_id: string | null;
  location: string | null;
  classes: string;
  note: string;
}
interface RollRow {
  id: string;
  item_id: string;
  member_id: string;
  name: string;
  discord_id: string;
  roll: number;
  rolled_at: number;
  rerolls: string;
  out_at: number | null;
  out_how: LootOut | null;
  handed_at: number | null;
  handed_name: string | null;
}
interface WinRow {
  item_id: string;
  member_id: string;
  status: 'won' | 'choose';
}

const SET = `SELECT s.id, s.kind, s.name, s.state, s.one_each, s.announce, s.ends_at, s.created_by, c.name AS created_name, s.created_at, s.closed_at,
    x.name AS closed_name, s.settled, s.last_op
  FROM loot_sets s JOIN members c ON c.id = s.created_by LEFT JOIN members x ON x.id = s.closed_by`;

interface Loaded {
  set: SetRow;
  items: ItemRow[];
  rolls: RollRow[];
  wins: WinRow[];
}

async function load(ctx: Ctx, guildId: string, id: string): Promise<Loaded | null> {
  const [sets, items, rolls, wins] = await ctx.db.batch([
    ctx.db.prepare(`${SET} WHERE s.guild_id = ?1 AND s.id = ?2`).bind(guildId, id),
    ctx.db
      .prepare(
        `SELECT i.id, i.item, i.count, i.location_id, l.name AS location, i.classes, i.note FROM loot_items i LEFT JOIN bank_locations l ON l.id = i.location_id
         WHERE i.guild_id = ?1 AND i.set_id = ?2 ORDER BY i.pos`,
      )
      .bind(guildId, id),
    ctx.db
      .prepare(
        `SELECT r.id, r.item_id, r.member_id, m.name, m.discord_id, r.roll, r.rolled_at, r.rerolls, r.out_at, r.out_how, r.handed_at, h.name AS handed_name
         FROM loot_rolls r JOIN members m ON m.id = r.member_id LEFT JOIN members h ON h.id = r.handed_by WHERE r.guild_id = ?1 AND r.set_id = ?2`,
      )
      .bind(guildId, id),
    ctx.db.prepare('SELECT item_id, member_id, status FROM loot_winners WHERE guild_id = ?1 AND set_id = ?2').bind(guildId, id),
  ]);
  const set = sets.results[0] as unknown as SetRow | undefined;
  if (!set) return null;
  return { set, items: items.results as unknown as ItemRow[], rolls: rolls.results as unknown as RollRow[], wins: wins.results as unknown as WinRow[] };
}

const ranked = (r: RollRow): Ranked => ({
  id: r.id,
  itemId: r.item_id,
  memberId: r.member_id,
  roll: r.roll,
  rerolls: JSON.parse(r.rerolls) as number[],
  at: r.rolled_at,
  out: r.out_at !== null,
  handed: r.handed_at !== null,
});

function mayManage(me: Member, s: { kind: LootKind; created_by: string }): boolean {
  return me.permissions.has('loot.manage') || (s.kind === 'quick' && s.created_by === me.id && me.permissions.has('loot.quick'));
}

function info(me: Member, s: SetRow, counts: { items: number; rolls: number; myRolls: number; won: number; choose: number }): LootSetInfo {
  return {
    id: s.id,
    kind: s.kind,
    name: s.name,
    state: s.state,
    oneEach: !!s.one_each,
    endsAt: s.ends_at,
    createdAt: s.created_at,
    createdBy: { id: s.created_by, name: s.created_name },
    closedAt: s.closed_at,
    items: counts.items,
    rolls: counts.rolls,
    mine: { rolls: counts.myRolls, won: counts.won, choose: counts.choose > 0 },
    canManage: mayManage(me, s),
  };
}

function toSet(me: Member, l: Loaded): LootSet {
  const won = l.wins.filter((w) => w.member_id === me.id);
  const base = info(me, l.set, {
    items: l.items.length,
    rolls: l.rolls.length,
    myRolls: l.rolls.filter((r) => r.member_id === me.id).length,
    won: won.filter((w) => w.status === 'won').length,
    choose: won.filter((w) => w.status === 'choose').length,
  });
  const list: LootItem[] = l.items.map((i) => {
    const mine = l.rolls.filter((r) => r.item_id === i.id);
    const counting = mine.filter((r) => r.out_at === null).sort((a, b) => better(ranked(a), ranked(b)));
    const out = mine.filter((r) => r.out_at !== null).sort((a, b) => a.rolled_at - b.rolled_at);
    const wins = l.wins.filter((w) => w.item_id === i.id);
    return {
      id: i.id,
      item: i.item,
      count: i.count,
      location: i.location_id ? { id: i.location_id, name: i.location ?? '' } : null,
      classes: JSON.parse(i.classes) as string[],
      note: i.note,
      rolls: [...counting, ...out].map(
        (r): LootRoll => ({
          id: r.id,
          member: { id: r.member_id, name: r.name },
          roll: r.roll,
          at: r.rolled_at,
          rerolls: JSON.parse(r.rerolls) as number[],
          out: r.out_at === null ? null : { how: r.out_how ?? 'withdrew', at: r.out_at },
          handed: r.handed_at === null ? null : { at: r.handed_at, by: r.handed_name ?? '' },
        }),
      ),
      winners: wins.filter((w) => w.status === 'won').map((w) => w.member_id),
      waiting: wins.filter((w) => w.status === 'choose').map((w) => w.member_id),
    };
  });
  return { ...base, announce: !!l.set.announce, closedBy: l.set.closed_name, list };
}

async function visible(ctx: Ctx, me: Member, id: string): Promise<Loaded> {
  need(me, 'loot.roll');
  await settleDue(ctx, me.guildId);
  const l = await load(ctx, me.guildId, id);
  if (!l || (l.set.state === 'cancelled' && !mayManage(me, l.set))) throw notFound('That loot roll is no longer there.');
  return l;
}

export async function lootById(ctx: Ctx, me: Member, id: string): Promise<LootSet> {
  return toSet(me, await visible(ctx, me, id));
}

/** Open ones first, then the latest. Cancelled ones only for those who could have cancelled them. */
export async function listLoot(ctx: Ctx, me: Member): Promise<LootSetInfo[]> {
  need(me, 'loot.roll');
  await settleDue(ctx, me.guildId);
  const rows = await ctx.db
    .prepare(
      `${SET.replace(
        'FROM loot_sets s',
        `, (SELECT COUNT(*) FROM loot_items i WHERE i.set_id = s.id) AS n_items,
           (SELECT COUNT(*) FROM loot_rolls r WHERE r.set_id = s.id) AS n_rolls,
           (SELECT COUNT(*) FROM loot_rolls r WHERE r.set_id = s.id AND r.member_id = ?2) AS my_rolls,
           (SELECT COUNT(*) FROM loot_winners w WHERE w.set_id = s.id AND w.member_id = ?2 AND w.status = 'won') AS my_won,
           (SELECT COUNT(*) FROM loot_winners w WHERE w.set_id = s.id AND w.member_id = ?2 AND w.status = 'choose') AS my_choose
         FROM loot_sets s`,
      )} WHERE s.guild_id = ?1 AND (s.state = 'open' OR s.created_at > ?3 OR s.id IN (SELECT set_id FROM loot_winners WHERE guild_id = ?1 AND member_id = ?2 AND status = 'choose'))
       ORDER BY s.state = 'open' DESC, s.created_at DESC LIMIT 100`,
    )
    .bind(me.guildId, me.id, ctx.now - SHOWN_MS)
    .all<SetRow & { n_items: number; n_rolls: number; my_rolls: number; my_won: number; my_choose: number }>();
  return rows.results
    .filter((s) => s.state !== 'cancelled' || mayManage(me, s))
    .map((s) => info(me, s, { items: s.n_items, rolls: s.n_rolls, myRolls: s.my_rolls, won: s.my_won, choose: s.state === 'closed' ? s.my_choose : 0 }));
}

/** For the check-in every app makes: how many are open, and how many wait for you to pick. */
export async function lootPulse(ctx: Ctx, me: Member): Promise<{ open: number; choose: number } | undefined> {
  if (!me.permissions.has('loot.roll')) return undefined;
  await settleDue(ctx, me.guildId);
  const [open, choose] = await ctx.db.batch([
    ctx.db.prepare("SELECT COUNT(*) AS n FROM loot_sets WHERE guild_id = ?1 AND state = 'open'").bind(me.guildId),
    ctx.db
      .prepare(
        `SELECT COUNT(DISTINCT w.set_id) AS n FROM loot_winners w JOIN loot_sets s ON s.id = w.set_id
         WHERE w.guild_id = ?1 AND w.member_id = ?2 AND w.status = 'choose' AND s.state = 'closed'`,
      )
      .bind(me.guildId, me.id),
  ]);
  return { open: (open.results[0] as { n: number }).n, choose: (choose.results[0] as { n: number }).n };
}

/** What you have to pick between, everywhere: for /loot choose. */
export async function myChoices(ctx: Ctx, me: Member): Promise<{ set: { id: string; name: string }; items: { id: string; item: string }[] }[]> {
  need(me, 'loot.roll');
  await settleDue(ctx, me.guildId);
  const rows = await ctx.db
    .prepare(
      `SELECT s.id AS set_id, s.name, i.id, i.item FROM loot_winners w JOIN loot_sets s ON s.id = w.set_id JOIN loot_items i ON i.id = w.item_id
       WHERE w.guild_id = ?1 AND w.member_id = ?2 AND w.status = 'choose' AND s.state = 'closed' ORDER BY s.created_at, i.pos`,
    )
    .bind(me.guildId, me.id)
    .all<{ set_id: string; name: string; id: string; item: string }>();
  const out = new Map<string, { set: { id: string; name: string }; items: { id: string; item: string }[] }>();
  for (const r of rows.results) {
    const g = out.get(r.set_id) ?? { set: { id: r.set_id, name: r.name }, items: [] };
    g.items.push({ id: r.id, item: r.item });
    out.set(r.set_id, g);
  }
  return [...out.values()];
}

// ---------- the record ----------

interface LogLine {
  guildId: string;
  setId: string;
  itemId?: string | null;
  by: string | null;
  forId?: string | null;
  action: string;
  detail?: Record<string, unknown>;
  source: Source;
}

/** A line in the record, written only when `when` (a condition on the database) holds. */
function log(ctx: Ctx, l: LogLine, when = '1'): D1PreparedStatement {
  return ctx.db
    .prepare(`INSERT INTO loot_log (guild_id, set_id, item_id, member_id, for_id, action, detail, source, at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE ${when}`)
    .bind(l.guildId, l.setId, l.itemId ?? null, l.by, l.forId ?? null, l.action, JSON.stringify(l.detail ?? {}), l.source, ctx.now);
}

/** "The change stamped the set with this op": guards the rest of a batch. */
function stamped(setId: string, op: string): string {
  if (!/^[\w-]{1,64}$/.test(setId) || !/^[\w-]{1,64}$/.test(op)) throw badRequest('Not a loot roll.');
  return `EXISTS (SELECT 1 FROM loot_sets WHERE id = '${setId}' AND last_op = '${op}')`;
}

export async function lootLog(ctx: Ctx, me: Member, id: string): Promise<LootLogEntry[]> {
  await visible(ctx, me, id);
  const rows = await ctx.db
    .prepare(
      `SELECT g.id, g.at, COALESCE(m.name, '') AS "by", COALESCE(f.name, '') AS "for", COALESCE(i.item, '') AS item, g.action, g.detail, g.source
       FROM loot_log g LEFT JOIN members m ON m.id = g.member_id LEFT JOIN members f ON f.id = g.for_id LEFT JOIN loot_items i ON i.id = g.item_id
       WHERE g.guild_id = ?1 AND g.set_id = ?2 ORDER BY g.id DESC LIMIT 2000`,
    )
    .bind(me.guildId, id)
    .all<Omit<LootLogEntry, 'detail'> & { detail: string }>();
  return rows.results.map((r) => ({ ...r, detail: JSON.parse(r.detail) as Record<string, unknown> }));
}

// ---------- starting one ----------

export async function addLoot(ctx: Ctx, me: Member, v: Record<string, unknown>, source: Source = 'web'): Promise<LootSet> {
  need(me, 'loot.roll');
  const rid = requestId(v['requestId']);
  const kind = oneOf(v['kind'], 'Kind', KINDS);
  if (kind === 'set') need(me, 'loot.manage');
  else if (!me.permissions.has('loot.quick') && !me.permissions.has('loot.manage')) throw forbidden();
  const raw = Array.isArray(v['items']) ? (v['items'] as unknown[]) : [];
  if (!raw.length) throw badRequest('Add at least one item to roll for.');
  if (kind === 'quick' && raw.length !== 1) throw badRequest('A quick roll-off is for one item.');
  if (raw.length > LOOT_LIMITS.items) throw badRequest(`A giveaway holds at most ${LOOT_LIMITS.items} items.`);
  const items = raw.map((x, i) => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const classes = Array.isArray(o['classes']) ? (o['classes'] as unknown[]) : [];
    if (classes.length > LOOT_LIMITS.classes) throw badRequest('Too many classes.');
    return {
      pos: i,
      item: text(o['item'], 'Item', LIMITS.item, true),
      count: o['count'] === undefined ? 1 : whole(o['count'], 'How many', 1, LOOT_LIMITS.count),
      locationId: o['locationId'] ? text(o['locationId'], 'Location', 64, true) : null,
      classes: [...new Set(classes.map((c) => text(c, 'Class', 30, true)))],
      note: text(o['note'], 'Note', LIMITS.note),
    };
  });
  const name = kind === 'quick' ? items[0].item : text(v['name'], 'Name', LOOT_LIMITS.name, true);
  const endsAt = v['endsAt'] === null || v['endsAt'] === undefined ? null : whole(v['endsAt'], 'End', 0, Number.MAX_SAFE_INTEGER);
  if (endsAt !== null && endsAt < ctx.now + 15_000) throw badRequest('The end has to be in the future.');
  if (endsAt !== null && endsAt > ctx.now + LOOT_LIMITS.maxMs) throw badRequest('The end can be at most 30 days away.');
  const oneEach = kind === 'set' && v['oneEach'] === true;
  const announce = v['announce'] === true;

  // What's from the bank has to be there.
  const fromBank = items.filter((i) => i.locationId);
  if (fromBank.length) {
    need(me, 'bank.view');
    const stock = await ctx.db
      .prepare(
        `SELECT s.location_id AS loc, i.key, s.count, l.name FROM bank_stock s JOIN items i ON i.id = s.item_id JOIN bank_locations l ON l.id = s.location_id
         WHERE s.guild_id = ?1 AND s.count > 0 AND l.archived_at IS NULL`,
      )
      .bind(me.guildId)
      .all<{ loc: string; key: string; count: number; name: string }>();
    for (const i of fromBank) {
      const want = fromBank.filter((x) => x.locationId === i.locationId && keyOf(x.item) === keyOf(i.item)).reduce((n, x) => n + x.count, 0);
      const has = stock.results.find((s) => s.loc === i.locationId && s.key === keyOf(i.item));
      if (!has) throw conflict(`The bank has no ${i.item} there any more.`);
      if (has.count < want) throw conflict(`The bank has only ${has.count} ${i.item} at ${has.name}.`);
    }
  }

  const id = crypto.randomUUID();
  const op = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT INTO loot_sets (id, guild_id, kind, name, one_each, announce, ends_at, created_by, created_at, request_id, last_op)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) ON CONFLICT (guild_id, request_id) DO NOTHING`,
      )
      .bind(id, me.guildId, kind, name, oneEach ? 1 : 0, announce ? 1 : 0, endsAt, me.id, ctx.now, rid, op),
    ...items.map((i) =>
      ctx.db
        .prepare(
          `INSERT INTO loot_items (id, guild_id, set_id, pos, item, count, location_id, classes, note)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE ${stamped(id, op)}`,
        )
        .bind(crypto.randomUUID(), me.guildId, id, i.pos, i.item, i.count, i.locationId, JSON.stringify(i.classes), i.note),
    ),
    log(ctx, { guildId: me.guildId, setId: id, by: me.id, action: 'start', source, detail: { kind, name, endsAt, oneEach, announce, items } }, stamped(id, op)),
  ]);
  const made = await ctx.db.prepare('SELECT id, created_by FROM loot_sets WHERE guild_id = ?1 AND request_id = ?2').bind(me.guildId, rid).first<{ id: string; created_by: string }>();
  if (!made || made.created_by !== me.id) throw conflict('That request was already used.');
  const set = await lootById(ctx, me, made.id);
  if (made.id === id && announce) announceStart(ctx, me, set);
  return set;
}

// ---------- rolling ----------

const OPEN = (setParam: string, nowParam: string) => `EXISTS (SELECT 1 FROM loot_sets WHERE id = ${setParam} AND state = 'open' AND (ends_at IS NULL OR ends_at > ${nowParam}))`;

export async function rollLoot(ctx: Ctx, me: Member, setId: string, v: Record<string, unknown>, source: Source = 'web'): Promise<{ roll: number; again: boolean; set: LootSet }> {
  const l = await visible(ctx, me, setId);
  const itemId = text(v['itemId'], 'Item', 64, true);
  if (!l.items.some((i) => i.id === itemId)) throw notFound('That item is no longer in this roll.');
  const id = crypto.randomUUID();
  const roll = d100();
  await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT INTO loot_rolls (id, guild_id, set_id, item_id, member_id, roll, rolled_at, source)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ${OPEN('?3', '?7')} ON CONFLICT (item_id, member_id) DO NOTHING`,
      )
      .bind(id, me.guildId, setId, itemId, me.id, roll, ctx.now, source),
    log(ctx, { guildId: me.guildId, setId, itemId, by: me.id, action: 'roll', source, detail: { roll } }, `EXISTS (SELECT 1 FROM loot_rolls WHERE id = '${id}')`),
  ]);
  const had = await ctx.db.prepare('SELECT id, roll FROM loot_rolls WHERE item_id = ?1 AND member_id = ?2').bind(itemId, me.id).first<{ id: string; roll: number }>();
  if (!had) throw conflict('Rolls for this have closed.');
  return { roll: had.roll, again: had.id !== id, set: await lootById(ctx, me, setId) };
}

/** No longer wanted. While it's open, the roll can be taken back; afterwards it's given up, and the next in line moves up. */
export async function withdrawLoot(ctx: Ctx, me: Member, setId: string, v: Record<string, unknown>, source: Source = 'web'): Promise<LootSet> {
  const l = await visible(ctx, me, setId);
  const itemId = text(v['itemId'], 'Item', 64, true);
  const mine = l.rolls.find((r) => r.item_id === itemId && r.member_id === me.id);
  if (!mine) throw notFound("You haven't rolled for that.");
  if (mine.out_at !== null) return toSet(me, l);
  if (mine.handed_at !== null) throw conflict("You've been given it already.");
  if (l.set.state === 'cancelled') throw conflict('That loot roll was called off.');
  const open = l.set.state === 'open';
  const how: LootOut = open ? 'withdrew' : 'gave-up';
  await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE loot_rolls SET out_at = ?3, out_how = ?4 WHERE id = ?1 AND guild_id = ?2 AND out_at IS NULL AND handed_at IS NULL
         AND EXISTS (SELECT 1 FROM loot_sets WHERE id = ?5 AND state = ?6)`,
      )
      .bind(mine.id, me.guildId, ctx.now, how, setId, l.set.state),
    log(ctx, { guildId: me.guildId, setId, itemId, by: me.id, action: how, source }, `EXISTS (SELECT 1 FROM loot_rolls WHERE id = '${mine.id}' AND out_at = ${ctx.now} AND out_how = '${how}')`),
  ]);
  if (!open) await refresh(ctx, me.guildId, setId, me.id, source);
  return lootById(ctx, me, setId);
}

/** Wanted after all: only while it's open, and only a roll that was withdrawn. */
export async function restoreLoot(ctx: Ctx, me: Member, setId: string, v: Record<string, unknown>, source: Source = 'web'): Promise<LootSet> {
  const l = await visible(ctx, me, setId);
  const itemId = text(v['itemId'], 'Item', 64, true);
  const mine = l.rolls.find((r) => r.item_id === itemId && r.member_id === me.id);
  if (!mine) throw notFound("You haven't rolled for that.");
  if (mine.out_at === null) return toSet(me, l);
  if (mine.out_how !== 'withdrew' || l.set.state !== 'open') throw conflict("It's closed: that can't be taken back now.");
  const [done] = await ctx.db.batch([
    ctx.db.prepare(`UPDATE loot_rolls SET out_at = NULL, out_how = NULL WHERE id = ?1 AND guild_id = ?2 AND out_how = 'withdrew' AND ${OPEN('?3', '?4')}`).bind(mine.id, me.guildId, setId, ctx.now),
    log(ctx, { guildId: me.guildId, setId, itemId, by: me.id, action: 'took-back', source }, `EXISTS (SELECT 1 FROM loot_rolls WHERE id = '${mine.id}' AND out_at IS NULL)`),
  ]);
  if (!done.meta.changes) throw conflict("It's closed: that can't be taken back now.");
  return lootById(ctx, me, setId);
}

// ---------- closing ----------

export async function closeLoot(ctx: Ctx, me: Member, setId: string, source: Source = 'web'): Promise<LootSet> {
  const l = await visible(ctx, me, setId);
  if (!mayManage(me, l.set)) throw forbidden();
  if (l.set.state !== 'open') return toSet(me, l);
  const op = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db.prepare("UPDATE loot_sets SET state = 'closed', closed_at = ?3, closed_by = ?4, last_op = ?5 WHERE id = ?1 AND guild_id = ?2 AND state = 'open'").bind(setId, me.guildId, ctx.now, me.id, op),
    log(ctx, { guildId: me.guildId, setId, by: me.id, action: 'close', source, detail: l.set.ends_at === null ? {} : { early: true, endsAt: l.set.ends_at } }, stamped(setId, op)),
  ]);
  await settle(ctx, me.guildId, setId);
  return lootById(ctx, me, setId);
}

/** Called off: hidden from everyone but those who run it. Nothing is erased. */
export async function cancelLoot(ctx: Ctx, me: Member, setId: string, source: Source = 'web'): Promise<void> {
  const l = await visible(ctx, me, setId);
  if (!mayManage(me, l.set)) throw forbidden();
  if (l.set.state === 'cancelled') return;
  if (l.rolls.some((r) => r.handed_at !== null)) throw conflict("Some of it has been handed out already, so it can't be called off.");
  const op = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db.prepare("UPDATE loot_sets SET state = 'cancelled', closed_at = COALESCE(closed_at, ?3), closed_by = ?4, last_op = ?5 WHERE id = ?1 AND guild_id = ?2 AND state <> 'cancelled'").bind(setId, me.guildId, ctx.now, me.id, op),
    log(ctx, { guildId: me.guildId, setId, by: me.id, action: 'cancel', source, detail: { was: l.set.state } }, stamped(setId, op)),
  ]);
  if (l.set.announce && (await ctx.db.prepare('SELECT last_op FROM loot_sets WHERE id = ?1').bind(setId).first<{ last_op: string }>())?.last_op === op) {
    post(ctx, me.guildId, 'loot', `🚫 **${esc(l.set.name)}** was called off by ${esc(me.name)}.`);
  }
}

/** Closes the ones whose time is up, and finishes any that closed without being worked out. Cheap when there are none. */
export async function settleDue(ctx: Ctx, guildId?: string): Promise<number> {
  const due = await ctx.db
    .prepare(
      `SELECT id, guild_id FROM loot_sets WHERE ((state = 'open' AND ends_at <= ?1) OR (state = 'closed' AND settled = 0)) AND (?2 IS NULL OR guild_id = ?2) LIMIT 20`,
    )
    .bind(ctx.now, guildId ?? null)
    .all<{ id: string; guild_id: string }>();
  for (const s of due.results) {
    const op = crypto.randomUUID();
    await ctx.db.batch([
      ctx.db.prepare("UPDATE loot_sets SET state = 'closed', closed_at = ends_at, last_op = ?2 WHERE id = ?1 AND state = 'open' AND ends_at <= ?3").bind(s.id, op, ctx.now),
      log(ctx, { guildId: s.guild_id, setId: s.id, by: null, action: 'close', source: 'auto', detail: { time: true } }, stamped(s.id, op)),
    ]);
    await settle(ctx, s.guild_id, s.id);
  }
  return due.results.length;
}

/**
 * Once it has closed (and no more rolls can come): breaks ties, works out the winners and tells Discord. Done once,
 * whoever gets there first.
 */
async function settle(ctx: Ctx, guildId: string, setId: string): Promise<void> {
  const l = await load(ctx, guildId, setId);
  if (!l || l.set.state !== 'closed' || l.set.settled) return;
  const op = crypto.randomUUID();
  const rolls = l.rolls.map(ranked);
  const ties = breakTies(rolls.filter((r) => !r.rerolls.length));
  for (const r of rolls) if (ties.has(r.id)) r.rerolls = ties.get(r.id)!;
  const now = standings(l.items, rolls, !!l.set.one_each);
  const guard = stamped(setId, op);
  const tiedItems = [...new Set(rolls.filter((r) => ties.has(r.id)).map((r) => r.itemId))];
  await ctx.db.batch([
    ctx.db.prepare('UPDATE loot_sets SET settled = 1, last_op = ?2 WHERE id = ?1 AND settled = 0').bind(setId, op),
    ...[...ties].map(([id, again]) => ctx.db.prepare(`UPDATE loot_rolls SET rerolls = ?2 WHERE id = ?1 AND rerolls = '[]' AND ${guard}`).bind(id, JSON.stringify(again))),
    ...tiedItems.map((itemId) =>
      log(
        ctx,
        {
          guildId,
          setId,
          itemId,
          by: null,
          action: 'tie',
          source: 'auto',
          detail: { rolls: rolls.filter((r) => r.itemId === itemId && ties.has(r.id)).map((r) => ({ member: nameOf(l, r.memberId), roll: r.roll, rerolls: r.rerolls })) },
        },
        guard,
      ),
    ),
    ...winnerWrites(ctx, guildId, setId, l, now, guard, null, 'auto'),
  ]);
  const after = await ctx.db.prepare('SELECT last_op FROM loot_sets WHERE id = ?1').bind(setId).first<{ last_op: string }>();
  if (after?.last_op === op) announceResults(ctx, guildId, l, rolls, now);
}

/** After a choice, a roll given up or something handed out: the winners again. Tells Discord about anyone new. */
async function refresh(ctx: Ctx, guildId: string, setId: string, by: string | null, source: Source): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const l = await load(ctx, guildId, setId);
    if (!l || l.set.state !== 'closed' || !l.set.settled) return;
    const op = crypto.randomUUID();
    const now = standings(l.items, l.rolls.map(ranked), !!l.set.one_each);
    const [done] = await ctx.db.batch([
      ctx.db.prepare('UPDATE loot_sets SET last_op = ?2 WHERE id = ?1 AND last_op = ?3').bind(setId, op, l.set.last_op),
      ...winnerWrites(ctx, guildId, setId, l, now, stamped(setId, op), by, source),
    ]);
    if (!done.meta.changes) continue; // someone else changed it meanwhile: again, with theirs
    announceNews(ctx, guildId, l, now);
    return;
  }
}

/** The winners as they now are, and a line in the record for each change. */
function winnerWrites(ctx: Ctx, guildId: string, setId: string, l: Loaded, now: Standing[], guard: string, by: string | null, source: Source): D1PreparedStatement[] {
  const key = (w: { itemId: string; memberId: string }) => `${w.itemId} ${w.memberId}`;
  const before = new Map(l.wins.map((w) => [key({ itemId: w.item_id, memberId: w.member_id }), w.status]));
  const after = new Map(now.map((w) => [key(w), w.status]));
  const changes: D1PreparedStatement[] = [];
  for (const w of now) {
    if (before.get(key(w)) === w.status) continue;
    changes.push(log(ctx, { guildId, setId, itemId: w.itemId, by, forId: w.memberId, action: w.status === 'won' ? 'wins' : 'must-choose', source }, guard));
  }
  for (const w of l.wins) {
    if (after.has(key({ itemId: w.item_id, memberId: w.member_id }))) continue;
    changes.push(log(ctx, { guildId, setId, itemId: w.item_id, by, forId: w.member_id, action: 'no-longer-wins', source }, guard));
  }
  return [
    ctx.db.prepare(`DELETE FROM loot_winners WHERE set_id = ?1 AND ${guard}`).bind(setId),
    ...now.map((w) =>
      ctx.db.prepare(`INSERT INTO loot_winners (guild_id, set_id, item_id, member_id, status) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${guard}`).bind(guildId, setId, w.itemId, w.memberId, w.status),
    ),
    ...changes,
  ];
}

// ---------- after it's over ----------

/** Picks the one item you want (or, for a leader, picks for someone who hasn't). The rest go to the next in line. */
export async function chooseLoot(ctx: Ctx, me: Member, setId: string | null, v: Record<string, unknown>, source: Source = 'web'): Promise<LootSet> {
  const itemId = text(v['itemId'], 'Item', 64, true);
  const sid = setId ?? (await ctx.db.prepare('SELECT set_id FROM loot_items WHERE guild_id = ?1 AND id = ?2').bind(me.guildId, itemId).first<{ set_id: string }>())?.set_id;
  if (!sid) throw notFound('That item is no longer there.');
  const l = await visible(ctx, me, sid);
  const forId = v['memberId'] ? text(v['memberId'], 'Member', 64, true) : me.id;
  if (forId !== me.id && !mayManage(me, l.set)) throw forbidden();
  const item = l.items.find((i) => i.id === itemId);
  if (!item) throw notFound('That item is no longer in this roll.');
  if (!l.wins.some((w) => w.item_id === itemId && w.member_id === forId && w.status === 'choose')) {
    throw conflict(l.wins.some((w) => w.item_id === itemId && w.member_id === forId) ? 'That one is already settled.' : "There's nothing to pick there any more.");
  }
  const how: LootOut = forId === me.id ? 'chose' : 'chosen';
  const others = l.rolls.filter((r) => r.member_id === forId && r.item_id !== itemId && r.out_at === null && r.handed_at === null);
  await ctx.db.batch([
    ...others.map((r) => ctx.db.prepare('UPDATE loot_rolls SET out_at = ?2, out_how = ?3 WHERE id = ?1 AND out_at IS NULL AND handed_at IS NULL').bind(r.id, ctx.now, how)),
    log(ctx, { guildId: me.guildId, setId: sid, itemId, by: me.id, forId: forId === me.id ? null : forId, action: 'chose', source, detail: { gaveUp: others.map((r) => l.items.find((i) => i.id === r.item_id)?.item ?? '') } }),
  ]);
  await refresh(ctx, me.guildId, sid, me.id, source);
  return lootById(ctx, me, sid);
}

/** The winner has it. Taken out of the bank too, if it's from there and `bank` says so. */
export async function handOutLoot(ctx: Ctx, me: Member, setId: string, v: Record<string, unknown>, source: Source = 'web'): Promise<LootSet> {
  const l = await visible(ctx, me, setId);
  if (!mayManage(me, l.set)) throw forbidden();
  const itemId = text(v['itemId'], 'Item', 64, true);
  const memberId = text(v['memberId'], 'Member', 64, true);
  const item = l.items.find((i) => i.id === itemId);
  if (!item) throw notFound('That item is no longer in this roll.');
  if (!l.wins.some((w) => w.item_id === itemId && w.member_id === memberId && w.status === 'won')) throw conflict("They haven't won that (or not yet).");
  const roll = l.rolls.find((r) => r.item_id === itemId && r.member_id === memberId)!;
  if (roll.handed_at !== null) return toSet(me, l);
  let bankOpId: string | null = null;
  if (v['bank'] === true && item.location_id) {
    bankOpId = `loot-${roll.id}`;
    await bankOp(ctx, me, { requestId: bankOpId, action: 'remove', item: item.item, count: 1, locationId: item.location_id, reason: `Won in ${l.set.name}: ${roll.name}` }, source === 'discord' ? 'discord' : 'web');
  }
  await ctx.db.batch([
    ctx.db.prepare('UPDATE loot_rolls SET handed_at = ?2, handed_by = ?3, bank_op = ?4 WHERE id = ?1 AND handed_at IS NULL').bind(roll.id, ctx.now, me.id, bankOpId),
    log(ctx, { guildId: me.guildId, setId, itemId, by: me.id, forId: memberId, action: 'handed-out', source, detail: { bank: bankOpId ? item.location : null } }, `EXISTS (SELECT 1 FROM loot_rolls WHERE id = '${roll.id}' AND handed_at = ${ctx.now})`),
  ]);
  await refresh(ctx, me.guildId, setId, me.id, source);
  return lootById(ctx, me, setId);
}

// ---------- telling Discord ----------

const nameOf = (l: Loaded, memberId: string) => l.rolls.find((r) => r.member_id === memberId)?.name ?? '';
const at = (l: Loaded, memberId: string) => {
  const id = l.rolls.find((r) => r.member_id === memberId)?.discord_id ?? '';
  return /^\d{5,25}$/.test(id) ? `<@${id}>` : `**${esc(nameOf(l, memberId))}**`;
};
const link = (ctx: Ctx, id: string, label: string) => ({ label, url: `${ctx.env.APP_URL}?panel=loot&loot=${encodeURIComponent(id)}` });
const itemText = (i: { item: string; count: number }) => `**${esc(i.item)}**${i.count > 1 ? ` (${i.count})` : ''}`;
const ids = (l: Loaded, members: Iterable<string>) => [...new Set([...members].map((m) => l.rolls.find((r) => r.member_id === m)?.discord_id ?? ''))];

/** Lines, cut short to fit in one post. */
function fit(lines: string[]): string {
  const out: string[] = [];
  let length = 0;
  for (const [i, line] of lines.entries()) {
    if (length + line.length > 1800) {
      out.push(`…and ${lines.length - i} more on the site.`);
      break;
    }
    out.push(line);
    length += line.length + 1;
  }
  return out.join('\n');
}

function announceStart(ctx: Ctx, me: Member, s: LootSet): void {
  const when = s.endsAt ? `Rolls close <t:${Math.floor(s.endsAt / 1000)}:R> (<t:${Math.floor(s.endsAt / 1000)}:f>).` : 'Rolls stay open until it’s closed.';
  if (s.kind === 'quick') {
    const i = s.list[0];
    post(ctx, me.guildId, 'loot', `⚡ **Quick roll-off:** ${itemText(i)}${i.classes.length ? ` (for ${i.classes.map(esc).join(', ')})` : ''}. ${when}`, { link: link(ctx, s.id, '🎲 Roll for it') });
    return;
  }
  const names = s.list.map(itemText);
  const shown = names.length > 12 ? `${names.slice(0, 12).join(', ')} and ${names.length - 12} more` : names.join(', ');
  const rule = s.oneEach ? ' Everyone can win one item.' : '';
  post(ctx, me.guildId, 'loot', fit([`🎲 **${esc(s.name)}** has started! Roll for ${shown}.${rule}`, when]), { link: link(ctx, s.id, '🎲 Roll for it') });
}

function announceResults(ctx: Ctx, guildId: string, l: Loaded, rolls: Ranked[], now: Standing[]): void {
  const people = new Set(rolls.map((r) => r.memberId)).size;
  const items = new Map(l.items.map((i) => [i.id, i]));
  const head =
    l.set.kind === 'quick'
      ? `⚡ The roll-off for ${itemText(l.items[0])} is over! ${people === 1 ? '1 person' : `${people} people`} rolled.`
      : `🎲 **${esc(l.set.name)}** is over! ${people === 1 ? '1 person' : `${people} people`} rolled ${rolls.length === 1 ? 'once' : `${rolls.length} times`}.`;
  const won = new Map<string, string[]>();
  const choose = new Map<string, string[]>();
  for (const w of now) {
    const into = w.status === 'won' ? won : choose;
    into.set(w.memberId, [...(into.get(w.memberId) ?? []), `**${esc(items.get(w.itemId)!.item)}**`]);
  }
  const best = (itemId: string) => rolls.filter((r) => r.itemId === itemId && !r.out).sort(better)[0];
  const lines = [
    head,
    ...[...won].map(([m, list]) => {
      const one = list.length === 1 ? now.find((w) => w.memberId === m && w.status === 'won') : null;
      const r = one ? best(one.itemId) : null;
      return `🏆 ${at(l, m)} won ${list.join(', ')}${r && r.memberId === m ? ` with a ${r.roll}` : ''}`;
    }),
    ...[...choose].map(([m, list]) => `⏳ ${at(l, m)} came out on top for ${list.join(' and ')}. Pick the one you want with \`/loot choose\`, or on the site.`),
  ];
  const nobody = l.items.filter((i) => !now.some((w) => w.itemId === i.id));
  if (nobody.length) lines.push(`Nobody rolled for ${nobody.map(itemText).join(', ')}.`);
  post(ctx, guildId, 'loot', fit(lines), { users: ids(l, [...won.keys(), ...choose.keys()]), link: link(ctx, l.set.id, 'See the results') });
}

/** Someone who had won nothing now has, or someone now has to pick: a post of its own. */
function announceNews(ctx: Ctx, guildId: string, l: Loaded, now: Standing[]): void {
  const items = new Map(l.items.map((i) => [i.id, i]));
  const hadWon = new Set(l.wins.filter((w) => w.status === 'won').map((w) => w.member_id));
  const hadChoose = new Set(l.wins.filter((w) => w.status === 'choose').map((w) => w.member_id));
  const won = now.filter((w) => w.status === 'won' && !hadWon.has(w.memberId) && !hadChoose.has(w.memberId));
  const choose = now.filter((w) => w.status === 'choose' && !hadChoose.has(w.memberId));
  if (!won.length && !choose.length) return;
  const group = (list: Standing[]) => {
    const by = new Map<string, string[]>();
    for (const w of list) by.set(w.memberId, [...(by.get(w.memberId) ?? []), `**${esc(items.get(w.itemId)!.item)}**`]);
    return by;
  };
  const lines = [
    ...[...group(won)].map(([m, list]) => `🎁 ${at(l, m)} now wins ${list.join(', ')} from **${esc(l.set.name)}**!`),
    ...[...group(choose)].map(([m, list]) => `⏳ ${at(l, m)} came out on top for ${list.join(' and ')} in **${esc(l.set.name)}**. Pick the one you want with \`/loot choose\`, or on the site.`),
  ];
  post(ctx, guildId, 'loot', fit(lines), { users: ids(l, [...won, ...choose].map((w) => w.memberId)), link: link(ctx, l.set.id, 'See the results') });
}
