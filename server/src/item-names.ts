import { LIMITS } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { keyOf } from './http.ts';

/** Suggesting item names: the guild's own first, then the community databases'. */

const MAX_CHOICES = 25;

/** A name as searched: no apostrophes (nobody types them), and dashes are spaces. */
export function searchOf(name: string): string {
  return keyOf(name).replace(/'/g, '').replace(/[-–—/]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** "Raw Silk" → "raw silk", "silk". */
export function wordStarts(name: string): string[] {
  const words = searchOf(name).split(' ').filter(Boolean);
  return [...new Set(words.map((_, i) => words.slice(i).join(' ')))];
}

/** Whether every word typed starts a word of the name: "bra fal" finds "Bracer of the Fallen". */
function matches(name: string, typed: string[]): boolean {
  const words = searchOf(name).split(' ');
  return typed.every((t) => words.some((w) => w.startsWith(t)));
}

/** Best first: the whole name, then names that start with what's typed, then where a later word does. */
function rank(name: string, q: string): number {
  const s = searchOf(name);
  return s === q ? 0 : s.startsWith(q) ? 1 : s.includes(` ${q}`) ? 2 : 3;
}

/** Names containing what's typed, for a list that's already at hand. */
export function pickNames(list: readonly string[], typed: string): string[] {
  const q = searchOf(typed);
  const words = q.split(' ').filter(Boolean);
  return list
    .filter((n) => matches(n, words) || searchOf(n).includes(q))
    .sort((a, b) => rank(a, q) - rank(b, q) || a.localeCompare(b))
    .slice(0, MAX_CHOICES);
}

/** Item names to suggest when entering something: ones the guild has used, then every known item. */
export async function suggestItems(ctx: Ctx, guildId: string, typed: string): Promise<string[]> {
  const own = await ctx.db.prepare('SELECT name FROM items WHERE guild_id = ?1').bind(guildId).all<{ name: string }>();
  const mine = pickNames(own.results.map((r) => r.name), typed);
  const q = searchOf(typed).slice(0, LIMITS.item);
  if (!q || mine.length >= MAX_CHOICES) return mine;

  const seen = new Set(mine.map(keyOf));
  const known = (await knownItems(ctx, q)).filter((n) => !seen.has(keyOf(n)));
  // Ones the guild uses come first, unless a known item's name is exactly what's typed.
  const exact = known.filter((n) => searchOf(n) === q);
  return [...exact, ...mine, ...known.filter((n) => !exact.includes(n))].slice(0, MAX_CHOICES);
}

async function knownItems(ctx: Ctx, q: string): Promise<string[]> {
  const words = q.split(' ');
  const found = await startingWith(ctx, q, 60);
  // Not one phrase: look up the longest word and check the rest here.
  if (found.length < MAX_CHOICES && words.length > 1) {
    const longest = [...words].sort((a, b) => b.length - a.length)[0];
    const have = new Set(found);
    for (const n of await startingWith(ctx, longest, 300)) if (!have.has(n) && matches(n, words)) found.push(n);
  }
  return [...new Set(found)].sort((a, b) => rank(a, q) - rank(b, q) || a.localeCompare(b)).slice(0, MAX_CHOICES);
}

async function startingWith(ctx: Ctx, start: string, limit: number): Promise<string[]> {
  const rows = await ctx.db
    .prepare('SELECT k.name FROM known_item_words w JOIN known_items k ON k.key = w.key WHERE w.word >= ?1 AND w.word < ?2 ORDER BY w.word LIMIT ?3')
    .bind(start, `${start}\u{10ffff}`, limit)
    .all<{ name: string }>();
  return rows.results.map((r) => r.name);
}

// ---------- filling the list (scripts/update-items.ts) ----------

/** The item names in MnMdb's and Worth the Camp's files, best spelling first, without anything that isn't a name. */
export function collectNames(files: { auctions: any; ea: any; wtc: any }): Map<string, string> {
  const out = new Map<string, string>();
  const add = (n: unknown) => {
    if (typeof n !== 'string') return;
    const name = n.replace(/’/g, "'").replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > LIMITS.item || /[^\p{L}\p{N} '’`:,.()\-&+!/"]/u.test(name)) return;
    const key = keyOf(name);
    if (!out.has(key)) out.set(key, name);
  };
  // Not auctions.listings: those are read from chat, and some aren't item names at all.
  for (const s of Object.values<any>(files.auctions?.stats ?? {})) add(s?.name);
  for (const i of files.ea?.items ?? []) add(i?.name);
  for (const i of files.wtc?.items ?? []) add(i?.name);
  return out;
}

/** SQL that turns the stored list into the new one, touching only what changed. */
export function updateSql(had: ReadonlyMap<string, string>, want: ReadonlyMap<string, string>): { sql: string[]; added: number; removed: number; renamed: number } {
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const sql: string[] = [];
  let added = 0;
  let removed = 0;
  let renamed = 0;
  for (const [key, name] of want) {
    const old = had.get(key);
    if (old === name) continue;
    if (old === undefined) {
      added++;
      const words = wordStarts(name).map((w) => `(${q(w)}, ${q(key)})`);
      sql.push(`INSERT OR REPLACE INTO known_items (key, name) VALUES (${q(key)}, ${q(name)});`);
      if (words.length) sql.push(`INSERT OR IGNORE INTO known_item_words (word, key) VALUES ${words.join(', ')};`);
    } else {
      // Same key, so the same words: only the spelling shown differs.
      renamed++;
      sql.push(`UPDATE known_items SET name = ${q(name)} WHERE key = ${q(key)};`);
    }
  }
  for (const [key, name] of had) {
    if (want.has(key)) continue;
    removed++;
    for (const w of wordStarts(name)) sql.push(`DELETE FROM known_item_words WHERE word = ${q(w)} AND key = ${q(key)};`);
    sql.push(`DELETE FROM known_items WHERE key = ${q(key)};`);
  }
  return { sql, added, removed, renamed };
}
