import { LIMITS, type NewSale, type Sale, type SaleChange, type SaleEdit, type SaleKind, type SalesPage, type Source } from '../../src/app/guild/shared/types.ts';
import { MAX_COPPER } from '../../src/app/guild/shared/money.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, contains, forbidden, keyOf, notFound, oneOf, requestId, text, whole } from './http.ts';
import { need, type Member } from './members.ts';

/** Members' personal sales and purchases. */

const PAGE = 50;
const KINDS: readonly SaleKind[] = ['sold', 'bought'];
const EARLIEST = Date.UTC(2020, 0, 1);
const DAY = 24 * 3_600_000;

interface SaleRow {
  id: string;
  kind: SaleKind;
  item: string;
  quantity: number;
  total_copper: number;
  member_id: string;
  member_name: string;
  character: string;
  other_party: string;
  note: string;
  happened_at: number;
  created_at: number;
  created_by: string;
  created_name: string;
  source: Source;
  version: number;
  removed_at: number | null;
  removed_name: string | null;
  removed_how: 'undo' | 'remove' | null;
}

const SELECT = `SELECT s.id, s.kind, i.name AS item, s.quantity, s.total_copper, s.member_id, m.name AS member_name, s.character, s.other_party,
  s.note, s.happened_at, s.created_at, s.created_by, c.name AS created_name, s.source, s.version, s.removed_at, r.name AS removed_name, s.removed_how
  FROM sales s JOIN items i ON i.id = s.item_id JOIN members m ON m.id = s.member_id JOIN members c ON c.id = s.created_by
  LEFT JOIN members r ON r.id = s.removed_by`;

function toSale(r: SaleRow): Sale {
  return {
    id: r.id,
    kind: r.kind,
    item: r.item,
    quantity: r.quantity,
    totalCopper: r.total_copper,
    member: { id: r.member_id, name: r.member_name },
    character: r.character,
    otherParty: r.other_party,
    note: r.note,
    happenedAt: r.happened_at,
    createdAt: r.created_at,
    createdBy: { id: r.created_by, name: r.created_name },
    source: r.source,
    version: r.version,
    removed: r.removed_at === null ? null : { at: r.removed_at, by: r.removed_name ?? '', how: r.removed_how ?? 'remove' },
  };
}

export interface SalesFilter {
  kind?: string | null;
  item?: string | null;
  memberId?: string | null;
  from?: number | null;
  to?: number | null;
  /** Only removed sales (for those who can restore them). */
  removed?: boolean;
  cursor?: string | null;
  limit?: number;
}

export async function listSales(ctx: Ctx, me: Member, f: SalesFilter): Promise<SalesPage> {
  need(me, 'sales.view');
  if (f.removed) need(me, 'sales.edit');
  const where = ['s.guild_id = ?'];
  const args: unknown[] = [me.guildId];
  const add = (sql: string, ...v: unknown[]) => {
    where.push(sql);
    args.push(...v);
  };
  if (f.kind) add('s.kind = ?', oneOf(f.kind, 'kind', KINDS));
  if (f.item) add("i.key LIKE ? ESCAPE '\\'", contains(f.item));
  if (f.memberId) add('s.member_id = ?', f.memberId);
  if (f.from) add('s.happened_at >= ?', f.from);
  if (f.to) add('s.happened_at <= ?', f.to);
  add(f.removed ? 's.removed_at IS NOT NULL' : 's.removed_at IS NULL');

  const totals = ctx.db
    .prepare(`SELECT s.kind, COUNT(*) AS n, SUM(s.total_copper) AS copper FROM sales s JOIN items i ON i.id = s.item_id WHERE ${where.join(' AND ')} GROUP BY s.kind`)
    .bind(...args);
  if (f.cursor) {
    const m = /^(\d{1,15})_([\w-]{1,64})$/.exec(f.cursor);
    if (!m) throw badRequest('cursor is not valid.');
    add('(s.happened_at, s.id) < (?, ?)', Number(m[1]), m[2]);
  }
  const limit = Math.min(f.limit ?? PAGE, PAGE);
  const page = ctx.db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY s.happened_at DESC, s.id DESC LIMIT ${limit + 1}`).bind(...args);
  const [pageRes, totalRes] = await ctx.db.batch([page, totals]);
  const rows = pageRes.results as unknown as SaleRow[];
  const sums = totalRes.results as unknown as { kind: SaleKind; n: number; copper: number }[];
  const sum = (k: SaleKind) => {
    const t = sums.find((s) => s.kind === k);
    return { count: t?.n ?? 0, copper: t?.copper ?? 0 };
  };
  const shown = rows.slice(0, limit);
  const last = shown[shown.length - 1];
  return { sales: shown.map(toSale), next: rows.length > limit ? `${last.happened_at}_${last.id}` : null, totals: { sold: sum('sold'), bought: sum('bought') } };
}

export async function saleById(ctx: Ctx, me: Member, id: string): Promise<Sale> {
  need(me, 'sales.view');
  const row = await ctx.db.prepare(`${SELECT} WHERE s.guild_id = ?1 AND s.id = ?2`).bind(me.guildId, id).first<SaleRow>();
  // A removed sale is only there for those who can restore it, and the one who entered it.
  if (!row || (row.removed_at !== null && !me.permissions.has('sales.edit') && row.created_by !== me.id)) throw notFound('That sale is no longer there.');
  return toSale(row);
}

/** Adds a sale. Sending the same requestId again returns the sale already entered. */
export async function addSale(ctx: Ctx, me: Member, input: Record<string, unknown> | NewSale, source: Source): Promise<Sale> {
  need(me, 'sales.add');
  const v = input as Record<string, unknown>;
  const rid = requestId(v['requestId']);
  const f = fields(ctx, v);
  const memberId = await personFor(ctx, me, v['memberId']);
  const id = crypto.randomUUID();
  await ctx.db.batch([
    ensureItem(ctx, me.guildId, f.item),
    ctx.db
      .prepare(
        `INSERT INTO sales (id, guild_id, kind, item_id, quantity, total_copper, member_id, character, other_party, note, happened_at, created_at, created_by, source, request_id, last_op)
         VALUES (?1, ?2, ?3, (SELECT id FROM items WHERE guild_id = ?2 AND key = ?4), ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?1)
         ON CONFLICT (guild_id, request_id) DO NOTHING`,
      )
      .bind(id, me.guildId, f.kind, keyOf(f.item), f.quantity, f.totalCopper, memberId, f.character, f.otherParty, f.note, f.happenedAt, ctx.now, me.id, source, rid),
  ]);
  const row = await ctx.db.prepare(`${SELECT} WHERE s.guild_id = ?1 AND s.request_id = ?2`).bind(me.guildId, rid).first<SaleRow>();
  if (!row || row.created_by !== me.id) throw conflict('That request was already used.');
  const same =
    row.id === id ||
    (row.kind === f.kind && keyOf(row.item) === keyOf(f.item) && row.quantity === f.quantity && row.total_copper === f.totalCopper && row.member_id === memberId && row.note === f.note);
  if (!same) throw conflict('The first version of this was already entered. Check the list, then start a new entry.');
  return toSale(row);
}

export async function editSale(ctx: Ctx, me: Member, id: string, input: Record<string, unknown> | SaleEdit, source: Source): Promise<Sale> {
  need(me, 'sales.edit');
  const v = input as Record<string, unknown>;
  const version = whole(v['version'], 'version', 1, Number.MAX_SAFE_INTEGER);
  const old = await saleById(ctx, me, id);
  if (old.removed) throw conflict('That sale was removed. Restore it first.');
  const f = fields(ctx, { ...snapshot(old), ...v });
  const memberId = v['memberId'] === undefined ? old.member.id : await personFor(ctx, me, v['memberId']);
  const op = crypto.randomUUID();
  const [, updated] = await ctx.db.batch([
    ensureItem(ctx, me.guildId, f.item),
    ctx.db
      .prepare(
        `UPDATE sales SET kind = ?4, item_id = (SELECT id FROM items WHERE guild_id = ?1 AND key = ?5), quantity = ?6, total_copper = ?7, member_id = ?8,
         character = ?9, other_party = ?10, note = ?11, happened_at = ?12, version = version + 1, last_op = ?13
         WHERE guild_id = ?1 AND id = ?2 AND version = ?3 AND removed_at IS NULL`,
      )
      .bind(me.guildId, id, version, f.kind, keyOf(f.item), f.quantity, f.totalCopper, memberId, f.character, f.otherParty, f.note, f.happenedAt, op),
    audit(ctx, me, id, op, 'edit', snapshot(old), { ...f, memberId }, source),
  ]);
  if (!updated.meta.changes) throw conflict('Someone changed that sale in the meantime. Look at it again and retry.');
  return saleById(ctx, me, id);
}

/** Takes back a sale you entered yourself. It's hidden, not erased. */
export async function undoSale(ctx: Ctx, me: Member, id: string, source: Source): Promise<Sale> {
  need(me, 'sales.add');
  const sale = await saleById(ctx, me, id);
  if (sale.createdBy.id !== me.id) throw forbidden('You can only undo sales you entered yourself.');
  return remove(ctx, me, sale, 'undo', source);
}

export async function removeSale(ctx: Ctx, me: Member, id: string, source: Source): Promise<Sale> {
  need(me, 'sales.edit');
  return remove(ctx, me, await saleById(ctx, me, id), 'remove', source);
}

async function remove(ctx: Ctx, me: Member, sale: Sale, how: 'undo' | 'remove', source: Source): Promise<Sale> {
  if (sale.removed) return sale; // already done (a double click)
  const op = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE sales SET removed_at = ?3, removed_by = ?4, removed_how = ?5, version = version + 1, last_op = ?6
         WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NULL`,
      )
      .bind(me.guildId, sale.id, ctx.now, me.id, how, op),
    audit(ctx, me, sale.id, op, how, snapshot(sale), null, source),
  ]);
  return saleById(ctx, me, sale.id);
}

export async function restoreSale(ctx: Ctx, me: Member, id: string, source: Source): Promise<Sale> {
  need(me, 'sales.edit');
  const sale = await saleById(ctx, me, id);
  if (!sale.removed) return sale;
  const op = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE sales SET removed_at = NULL, removed_by = NULL, removed_how = NULL, version = version + 1, last_op = ?3
         WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NOT NULL`,
      )
      .bind(me.guildId, id, op),
    audit(ctx, me, id, op, 'restore', null, snapshot(sale), source),
  ]);
  return saleById(ctx, me, id);
}

export async function saleHistory(ctx: Ctx, me: Member, id: string): Promise<SaleChange[]> {
  need(me, 'sales.edit');
  const rows = await ctx.db
    .prepare(
      `SELECT a.action, a.at, a.source, a.before, a.after, m.name AS by_name FROM audit_log a LEFT JOIN members m ON m.id = a.member_id
       WHERE a.guild_id = ?1 AND a.subject = 'sale' AND a.subject_id = ?2 ORDER BY a.id DESC LIMIT 100`,
    )
    .bind(me.guildId, id)
    .all<{ action: string; at: number; source: string; before: string | null; after: string | null; by_name: string | null }>();
  return rows.results.map((r) => ({
    action: r.action,
    at: r.at,
    by: r.by_name ?? '',
    source: r.source,
    before: r.before ? JSON.parse(r.before) : null,
    after: r.after ? JSON.parse(r.after) : null,
  }));
}

/** Adds an item name the guild hasn't used before, spelled as the item databases have it (part of a batch). */
export function ensureItem(ctx: Ctx, guildId: string, name: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `INSERT INTO items (id, guild_id, key, name) VALUES (?1, ?2, ?3, COALESCE((SELECT name FROM known_items WHERE key = ?3), ?4))
       ON CONFLICT (guild_id, key) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), guildId, keyOf(name), name);
}

function fields(ctx: Ctx, v: Record<string, unknown>) {
  return {
    kind: oneOf(v['kind'], 'Sold or bought', KINDS),
    item: text(v['item'], 'Item', LIMITS.item, true),
    quantity: whole(v['quantity'], 'Quantity', 1, LIMITS.quantity),
    totalCopper: whole(v['totalCopper'], 'Price', 0, MAX_COPPER),
    character: text(v['character'], 'Character', LIMITS.person),
    otherParty: text(v['otherParty'], 'Other party', LIMITS.person),
    note: text(v['note'], 'Note', LIMITS.note),
    happenedAt: v['happenedAt'] === undefined ? ctx.now : whole(v['happenedAt'], 'Date', EARLIEST, ctx.now + DAY),
  };
}

/** Who a sale belongs to: you, or (with sales.edit) another member of the same guild. */
async function personFor(ctx: Ctx, me: Member, v: unknown): Promise<string> {
  if (v === undefined || v === null || v === '' || v === me.id) return me.id;
  if (!me.permissions.has('sales.edit')) throw forbidden('You can only enter your own sales.');
  const row = await ctx.db.prepare('SELECT id FROM members WHERE guild_id = ?1 AND id = ?2').bind(me.guildId, text(v, 'Member', 64)).first<{ id: string }>();
  if (!row) throw badRequest('No such guild member.');
  return row.id;
}

function snapshot(s: Sale): Record<string, unknown> {
  const { kind, item, quantity, totalCopper, character, otherParty, note, happenedAt } = s;
  return { kind, item, quantity, totalCopper, character, otherParty, note, happenedAt, memberId: s.member.id };
}

/** Written only if the update in the same batch took effect (it stamped the row with this op). */
function audit(ctx: Ctx, me: Member, saleId: string, op: string, action: string, before: unknown, after: unknown, source: Source): D1PreparedStatement {
  return ctx.db
    .prepare(
      `INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at)
       SELECT ?1, 'sale', ?2, ?3, ?4, ?5, ?6, ?7, ?8 FROM sales WHERE guild_id = ?1 AND id = ?2 AND last_op = ?9`,
    )
    .bind(me.guildId, saleId, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, me.id, source, ctx.now, op);
}
