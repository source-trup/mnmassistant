import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { collectNames, suggestItems, updateSql, wordStarts } from '../src/item-names.ts';
import type { Ctx } from '../src/env.ts';
import { TestServer } from './support.ts';

const NAMES = ['Silk', 'Raw Silk', 'Silken Sash', "Arcane Set Priest's Faceguard", 'Bracer of the Fallen', 'Fallen Star', 'Two-Handed Axe', 'Iron Ore', '100%'];
const asMap = (names: string[]) => new Map(names.map((n) => [n.toLowerCase(), n]));

function server(names = NAMES): { s: TestServer; suggest: (typed: string, guild?: string) => Promise<string[]> } {
  const s = new TestServer();
  s.d1.db.exec(updateSql(new Map(), asMap(names)).sql.join('\n'));
  const ctx = { db: s.d1, now: s.now } as unknown as Ctx;
  return { s, suggest: (typed, guild = 'demo') => suggestItems(ctx, guild, typed) };
}

describe('known items', () => {
  test('found by the start of any word, best match first', async () => {
    const { suggest } = server();
    assert.deepEqual(await suggest('silk'), ['Silk', 'Silken Sash', 'Raw Silk']);
    assert.deepEqual(await suggest('SIL'), ['Silk', 'Silken Sash', 'Raw Silk']);
    assert.deepEqual(await suggest('of the fal'), ['Bracer of the Fallen']);
    assert.deepEqual(await suggest('bra fal'), ['Bracer of the Fallen']); // not next to each other
    assert.deepEqual(await suggest('fal bra'), ['Bracer of the Fallen']);
    assert.deepEqual(await suggest('priests'), ["Arcane Set Priest's Faceguard"]); // apostrophe or not
    assert.deepEqual(await suggest('priest’s'), ["Arcane Set Priest's Faceguard"]);
    assert.deepEqual(await suggest('handed'), ['Two-Handed Axe']);
    assert.deepEqual(await suggest('zzz'), []);
    assert.deepEqual(await suggest('%'), []); // typed symbols are just text
    assert.deepEqual(await suggest("'; DROP TABLE items; --"), []);
  });

  test("the guild's own names first, never twice, and never another guild's", async () => {
    const { s, suggest } = server();
    const t = await s.signIn('1', ['member']);
    for (const item of ['silk', 'Silk Homemade']) await s.api(t, 'POST', 'sales', { requestId: s.rid(), kind: 'sold', item, quantity: 1, totalCopper: 1 });
    assert.deepEqual(await suggest('silk'), ['Silk', 'Silk Homemade', 'Silken Sash', 'Raw Silk']);
    assert.ok(!(await suggest('silk', 'rivals')).includes('Silk Homemade'));
    assert.deepEqual((await suggest('')).sort(), ['Silk', 'Silk Homemade']); // nothing typed: what the guild uses
  });

  test('an item is entered the way it is properly spelled, however it was typed', async () => {
    const { s } = server();
    const t = await s.signIn('1', ['member']);
    const sale = await s.api(t, 'POST', 'sales', { requestId: s.rid(), kind: 'sold', item: 'iron  ORE', quantity: 1, totalCopper: 1 });
    assert.equal(sale.body.item, 'Iron Ore');
    const mine = await s.api(t, 'POST', 'sales', { requestId: s.rid(), kind: 'sold', item: 'my Own thing', quantity: 1, totalCopper: 1 });
    assert.equal(mine.body.item, 'my Own thing');
  });

  test('never more than Discord accepts', async () => {
    const { suggest } = server(Array.from({ length: 400 }, (_, i) => `Silk ${i}`));
    assert.equal((await suggest('silk')).length, 25);
  });

  test('a suggestion uses the index instead of reading every item', () => {
    const { s } = server();
    const plan = s.d1.db
      .prepare("EXPLAIN QUERY PLAN SELECT k.name FROM known_item_words w JOIN known_items k ON k.key = w.key WHERE w.word >= 'a' AND w.word < 'b' ORDER BY w.word LIMIT 60")
      .all()
      .map((r) => String(r['detail']));
    assert.ok(plan.every((d) => d.startsWith('SEARCH')), plan.join(' / '));
  });
});

describe('filling the list', () => {
  test('names from each source, without chat scraps', () => {
    const got = collectNames({
      auctions: { stats: { a: { name: 'Iron Ore' } }, listings: [{ item: 'earrings ,rings | 1.3g' }, { item: '11 slot Bag' }] },
      ea: { items: [{ name: 'iron ore' }, { name: 'Bell Pepper' }, { name: null }, {}] },
      wtc: { items: [{ name: 'Priest’s  Robe' }, { name: 'S$hroom' }, { name: 'x' }, { name: 'y'.repeat(90) }, { name: '<b>bad</b>' }] },
    });
    assert.deepEqual([...got.values()], ['Iron Ore', 'Bell Pepper', "Priest's Robe"]);
    assert.equal(collectNames({ auctions: null, ea: {}, wtc: undefined }).size, 0);
  });

  test('an update leaves exactly the new list, words and all', () => {
    const s = new TestServer();
    const all = (sql: string) => s.d1.db.prepare(sql).all().map((r) => Object.values(r).join('|'));
    const first = asMap(['Silk', 'Raw Silk', "Priest's Robe"]);
    s.d1.db.exec(updateSql(new Map(), first).sql.join('\n'));
    const next = new Map([...asMap(['Raw Silk', 'Wool']), ['silk', 'SILK']]);
    const u = updateSql(first, next);
    assert.deepEqual([u.added, u.renamed, u.removed], [1, 1, 1]);
    s.d1.db.exec(u.sql.join('\n'));
    assert.deepEqual(all('SELECT name FROM known_items ORDER BY key'), ['Raw Silk', 'SILK', 'Wool']);
    assert.deepEqual(all('SELECT word, key FROM known_item_words ORDER BY word, key'), ['raw silk|raw silk', 'silk|raw silk', 'silk|silk', 'wool|wool']);
    assert.equal(updateSql(next, next).sql.length, 0);
  });

  test('word starts', () => {
    assert.deepEqual(wordStarts("Two-Handed Priest's Axe"), ['two handed priests axe', 'handed priests axe', 'priests axe', 'axe']);
  });
});
