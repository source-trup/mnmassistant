import { LIMITS, type BankItem, type LookupItem } from '../../src/app/guild/shared/types.ts';
import { mergeFacts, type ItemFacts, type OwnFacts } from '../../src/app/guild/shared/item-facts.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, keyOf, text, whole } from './http.ts';
import { cardOf, checkFacts } from './item-facts.ts';
import { embedOf } from './item-cards.ts';
import { suggestItems } from './item-names.ts';
import { need, type Member } from './members.ts';
import { ensureItem } from './sales.ts';

/**
 * What's known about items: the databases' facts, and the guild's own on top. Both go to the app as the JSON text they're
 * stored as, and are put together there: taking hundreds apart here would use up the Worker's time.
 */

const LOOKUP = 12;

/** The details of everything the bank holds, and of every item the guild made or corrected (the Gear Planner uses those). */
export function bankItemsQuery(ctx: Ctx, guildId: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT i.name AS item, COALESCE(k.facts, '') AS known, COALESCE(d.facts, '') AS own, COALESCE(d.version, 0) AS version, m.name AS editedBy, d.updated_at AS editedAt
       FROM items i LEFT JOIN known_items k ON k.key = i.key
       LEFT JOIN item_details d ON d.guild_id = i.guild_id AND d.item_id = i.id LEFT JOIN members m ON m.id = d.updated_by
       WHERE i.guild_id = ?1 AND (d.facts <> '' OR i.id IN (SELECT item_id FROM bank_stock WHERE guild_id = ?1 AND count > 0))`,
    )
    .bind(guildId);
}

/** Items matching what's typed, with what's known about each: for picking one to enter. */
export async function lookupItems(ctx: Ctx, me: Member, typed: string): Promise<LookupItem[]> {
  need(me, 'bank.view');
  const names = (await suggestItems(ctx, me.guildId, text(typed, 'Item', LIMITS.item))).slice(0, LOOKUP);
  if (!names.length) return [];
  const marks = names.map((_, i) => `?${i + 2}`).join(', ');
  const keys = names.map(keyOf);
  const [known, own] = await ctx.db.batch([
    ctx.db.prepare(`SELECT key, facts FROM known_items WHERE key IN (${marks}) AND ?1 <> ''`).bind(me.guildId, ...keys),
    ctx.db
      .prepare(`SELECT i.key, d.facts, d.version FROM items i JOIN item_details d ON d.guild_id = i.guild_id AND d.item_id = i.id WHERE i.guild_id = ?1 AND i.key IN (${marks})`)
      .bind(me.guildId, ...keys),
  ]);
  const facts = new Map((known.results as unknown as { key: string; facts: string }[]).map((r) => [r.key, r.facts]));
  const details = new Map((own.results as unknown as { key: string; facts: string; version: number }[]).map((r) => [r.key, r]));
  return names.map((item, i) => ({ item, known: facts.get(keys[i]) ?? '', own: details.get(keys[i])?.facts ?? '', version: details.get(keys[i])?.version ?? 0 }));
}

/**
 * Saves the guild's own details of an item: one the databases don't have, or a correction. Null facts go back to what the
 * databases say. version is the one being changed (0 when there were none).
 */
export async function saveItemDetails(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<BankItem> {
  need(me, 'bank.edit');
  const name = text(v['item'], 'Name', LIMITS.item, true);
  const key = keyOf(name);
  const version = whole(v['version'], 'version', 0, Number.MAX_SAFE_INTEGER);
  const facts = v['facts'] === null ? '' : JSON.stringify(checkFacts(v['facts']));
  const before = await details(ctx, me.guildId, key);
  if (!facts && !before) throw badRequest('There is nothing of the guild’s own to remove.');
  const op = crypto.randomUUID();
  const [, done] = await ctx.db.batch([
    ensureItem(ctx, me.guildId, name),
    ctx.db
      .prepare(
        `INSERT INTO item_details (guild_id, item_id, facts, updated_by, updated_at, last_op)
         SELECT ?1, id, ?3, ?4, ?5, ?6 FROM items WHERE guild_id = ?1 AND key = ?2
         ON CONFLICT (guild_id, item_id) DO UPDATE SET facts = excluded.facts, version = version + 1, updated_by = excluded.updated_by,
           updated_at = excluded.updated_at, last_op = excluded.last_op WHERE item_details.version = ?7`,
      )
      .bind(me.guildId, key, facts, me.id, ctx.now, op, version),
    ctx.db
      .prepare(
        `INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at)
         SELECT ?1, 'item', item_id, ?3, ?4, ?5, ?6, 'web', ?7 FROM item_details WHERE guild_id = ?1 AND last_op = ?2`,
      )
      .bind(me.guildId, op, facts ? 'edit' : 'revert', before?.own || null, facts || null, me.id, ctx.now),
  ]);
  const now = await details(ctx, me.guildId, key);
  // The same thing sent twice is fine; anything else entered meanwhile isn't overwritten.
  if (!now || (!done.meta.changes && now.own !== facts)) throw conflict('Someone changed this item in the meantime. Look at it again and retry.');
  return now;
}

async function details(ctx: Ctx, guildId: string, key: string): Promise<BankItem | null> {
  const row = await ctx.db
    .prepare(
      `SELECT i.name AS item, COALESCE(k.facts, '') AS known, d.facts AS own, d.version, m.name AS editedBy, d.updated_at AS editedAt
       FROM items i JOIN item_details d ON d.guild_id = i.guild_id AND d.item_id = i.id LEFT JOIN members m ON m.id = d.updated_by LEFT JOIN known_items k ON k.key = i.key
       WHERE i.guild_id = ?1 AND i.key = ?2`,
    )
    .bind(guildId, key)
    .first<BankItem>();
  return row ?? null;
}

/** An item's card for Discord, the guild's own details first. */
export async function itemEmbed(ctx: Ctx, guildId: string, name: string): Promise<object | null> {
  const key = keyOf(name);
  const [known, own] = await ctx.db.batch([
    ctx.db.prepare('SELECT name, card, facts FROM known_items WHERE key = ?1').bind(key),
    ctx.db.prepare("SELECT i.name, d.facts FROM items i JOIN item_details d ON d.guild_id = i.guild_id AND d.item_id = i.id WHERE i.guild_id = ?1 AND i.key = ?2 AND d.facts <> ''").bind(guildId, key),
  ]);
  const k = known.results[0] as { name: string; card: string; facts: string } | undefined;
  const o = own.results[0] as { name: string; facts: string } | undefined;
  if (o) {
    const card = cardOf(mergeFacts(k?.facts ? (JSON.parse(k.facts) as ItemFacts) : null, JSON.parse(o.facts) as OwnFacts)!);
    return card ? embedOf(o.name, card) : null;
  }
  return k?.card ? embedOf(k.name, JSON.parse(k.card)) : null;
}
