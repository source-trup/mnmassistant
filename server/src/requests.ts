import { LIMITS, type BankRequest, type RequestStatus } from '../../src/app/guild/shared/types.ts';
import { bankOp } from './bank.ts';
import type { Ctx } from './env.ts';
import { conflict, forbidden, keyOf, notFound, oneOf, requestId, text, whole } from './http.ts';
import { need, type Member } from './members.ts';
import { esc, notify } from './notify.ts';

/** Asking for things from the guild bank, and officers' answers. */

interface Row {
  id: string;
  item: string;
  count: number;
  note: string;
  member_id: string;
  member_name: string;
  status: RequestStatus;
  reply: string;
  created_at: number;
  decided_at: number | null;
  decided_name: string | null;
}

const SELECT = `SELECT r.id, i.name AS item, r.count, r.note, r.member_id, m.name AS member_name, r.status, r.reply, r.created_at, r.decided_at, d.name AS decided_name
  FROM bank_requests r JOIN items i ON i.id = r.item_id JOIN members m ON m.id = r.member_id LEFT JOIN members d ON d.id = r.decided_by`;

function toRequest(r: Row): BankRequest {
  return {
    id: r.id,
    item: r.item,
    count: r.count,
    note: r.note,
    member: { id: r.member_id, name: r.member_name },
    status: r.status,
    reply: r.reply,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    decidedBy: r.decided_name ?? '',
  };
}

/** Everyone's for those who decide them; otherwise only your own. Open ones first, then the latest. */
export async function listRequests(ctx: Ctx, me: Member): Promise<BankRequest[]> {
  need(me, 'requests.add');
  const all = me.permissions.has('requests.manage');
  const rows = await ctx.db
    .prepare(`${SELECT} WHERE r.guild_id = ?1 AND (?2 = 1 OR r.member_id = ?3) ORDER BY r.status <> 'open', CASE r.status WHEN 'open' THEN r.created_at ELSE -r.decided_at END LIMIT 200`)
    .bind(me.guildId, all ? 1 : 0, me.id)
    .all<Row>();
  return rows.results.map(toRequest);
}

export async function countOpen(ctx: Ctx, me: Member): Promise<number> {
  if (!me.permissions.has('requests.add')) return 0;
  const row = await ctx.db
    .prepare("SELECT COUNT(*) AS n FROM bank_requests WHERE guild_id = ?1 AND status = 'open' AND (?2 = 1 OR member_id = ?3)")
    .bind(me.guildId, me.permissions.has('requests.manage') ? 1 : 0, me.id)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function requestById(ctx: Ctx, me: Member, id: string): Promise<BankRequest> {
  need(me, 'requests.add');
  const row = await ctx.db.prepare(`${SELECT} WHERE r.guild_id = ?1 AND r.id = ?2`).bind(me.guildId, id).first<Row>();
  if (!row || (row.member_id !== me.id && !me.permissions.has('requests.manage'))) throw notFound('That request is no longer there.');
  return toRequest(row);
}

async function byRequestId(ctx: Ctx, me: Member, rid: string): Promise<Row | null> {
  const row = await ctx.db.prepare(`${SELECT} WHERE r.guild_id = ?1 AND r.request_id = ?2`).bind(me.guildId, rid).first<Row>();
  if (row && row.member_id !== me.id) throw conflict('That request was already used.');
  return row;
}

/** Asks for something the bank has, and no more than it has. Nothing is set aside: others may ask for the same. */
export async function addRequest(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<BankRequest> {
  need(me, 'requests.add');
  need(me, 'bank.view');
  const rid = requestId(v['requestId']);
  const item = text(v['item'], 'Item', LIMITS.item, true);
  const count = whole(v['count'], 'How many', 1, LIMITS.quantity);
  const note = text(v['note'], 'Note', LIMITS.note);
  // Sent again: the bank may have changed since, but it was asked for already.
  const had = await byRequestId(ctx, me, rid);
  if (had) return toRequest(had);
  const stock = await ctx.db
    .prepare('SELECT i.id, i.name, SUM(s.count) AS n FROM bank_stock s JOIN items i ON i.id = s.item_id WHERE s.guild_id = ?1 AND i.key = ?2 GROUP BY i.id')
    .bind(me.guildId, keyOf(item))
    .first<{ id: string; name: string; n: number }>();
  if (!stock?.n) throw conflict(`The bank has no ${item}.`);
  if (count > stock.n) throw conflict(`The bank only has ${stock.n} ${stock.name}.`);
  const open = await ctx.db.prepare("SELECT COUNT(*) AS n FROM bank_requests WHERE guild_id = ?1 AND member_id = ?2 AND status = 'open'").bind(me.guildId, me.id).first<{ n: number }>();
  if ((open?.n ?? 0) >= 30) throw conflict('You have 30 open requests already. Cancel some first.');
  const id = crypto.randomUUID();
  await ctx.db
    .prepare(
      `INSERT INTO bank_requests (id, guild_id, item_id, count, note, member_id, created_at, request_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT (guild_id, request_id) DO NOTHING`,
    )
    .bind(id, me.guildId, stock.id, count, note, me.id, ctx.now, rid)
    .run();
  const row = await byRequestId(ctx, me, rid);
  if (!row) throw conflict('That request was already used.');
  // Once, however many times it's sent.
  if (row.id === id) {
    notify(ctx, me.guildId, 'requests', `📜 **${esc(me.name)}** asks for **${count}× ${esc(row.item)}** from the guild bank.${note ? `\n> ${esc(note)}` : ''}`, await deciders(ctx, me.guildId));
  }
  return toRequest(row);
}

export async function cancelRequest(ctx: Ctx, me: Member, id: string): Promise<BankRequest> {
  const r = await requestById(ctx, me, id);
  if (r.member.id !== me.id) throw forbidden('You can only cancel your own requests.');
  if (r.status === 'cancelled') return r;
  await decide(ctx, me, id, 'cancelled', '');
  return requestById(ctx, me, id);
}

/**
 * Approves or declines it. Approving with a location also takes the items out of the bank, recorded like any withdrawal;
 * if the bank hasn't got them, nothing happens and the request stays open.
 */
export async function decideRequest(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<BankRequest> {
  need(me, 'requests.manage');
  const decision = oneOf(v['decision'], 'Decision', ['approved', 'declined'] as const);
  const reply = text(v['reply'], 'Reply', LIMITS.note);
  const r = await requestById(ctx, me, id);
  if (r.status === decision) return r; // a double click
  if (r.status !== 'open') throw conflict(`That request was already ${r.status}.`);
  const locationId = text(v['locationId'], 'Location', 64);
  let taken = '';
  if (decision === 'approved' && locationId) {
    const count = v['count'] === undefined ? r.count : whole(v['count'], 'How many', 1, LIMITS.quantity);
    // The request's own id, so two officers approving at once take the items out once.
    const [move] = await bankOp(ctx, me, { requestId: `request-${id}`, action: 'remove', item: r.item, count, locationId, reason: `Request by ${r.member.name}`.slice(0, LIMITS.note) }, 'web');
    taken = ` from ${move.location}`;
  }
  try {
    await decide(ctx, me, id, decision, reply);
  } catch (e) {
    if (taken) throw conflict('Someone else answered it meanwhile, but the items were taken out of the bank. Check the bank history.');
    throw e;
  }
  notify(ctx, me.guildId, 'feed', `${decision === 'approved' ? '✅' : '❌'} ${esc(me.name)} ${decision} **${esc(r.member.name)}**'s request for ${r.count}× ${esc(r.item)}${esc(taken)}.${reply ? `\n> ${esc(reply)}` : ''}`);
  return requestById(ctx, me, id);
}

async function decide(ctx: Ctx, me: Member, id: string, status: RequestStatus, reply: string): Promise<void> {
  const done = await ctx.db
    .prepare("UPDATE bank_requests SET status = ?3, reply = ?4, decided_at = ?5, decided_by = ?6 WHERE guild_id = ?1 AND id = ?2 AND status = 'open'")
    .bind(me.guildId, id, status, reply, ctx.now, me.id)
    .run();
  if (!done.meta.changes) throw conflict('That request was answered in the meantime.');
}

/** The Discord roles that decide requests. */
async function deciders(ctx: Ctx, guildId: string): Promise<string[]> {
  const rows = await ctx.db.prepare("SELECT role_id FROM guild_permissions WHERE guild_id = ?1 AND permission = 'requests.manage'").bind(guildId).all<{ role_id: string }>();
  return rows.results.map((r) => r.role_id);
}
