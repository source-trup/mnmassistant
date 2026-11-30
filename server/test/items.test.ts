import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { collectItems, updateSql, type KnownItem } from '../src/item-build.ts';
import { choiceName, embedOf, type ItemCard } from '../src/item-cards.ts';
import { suggestItems, wordStarts } from '../src/item-names.ts';
import type { Ctx } from '../src/env.ts';
import { TestServer } from './support.ts';

const NAMES = ['Silk', 'Raw Silk', 'Silken Sash', "Arcane Set Priest's Faceguard", 'Bracer of the Fallen', 'Fallen Star', 'Two-Handed Axe', 'Iron Ore', '100%'];
const asMap = (names: string[]) => new Map<string, KnownItem>(names.map((n) => [n.toLowerCase(), { name: n, label: '', card: '', facts: '' }]));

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
    const got = collectItems({
      auctions: { stats: { a: { name: 'Iron Ore' } }, listings: [{ item: 'earrings ,rings | 1.3g' }, { item: '11 slot Bag' }] },
      ea: { items: [{ name: 'iron ore' }, { name: 'Bell Pepper' }, { name: null }, {}] },
      wtc: { items: [{ name: 'Priest’s  Robe' }, { name: 'S$hroom' }, { name: 'x' }, { name: 'y'.repeat(90) }, { name: '<b>bad</b>' }] },
    });
    assert.deepEqual([...got.values()].map((i) => i.name), ['Iron Ore', 'Bell Pepper', "Priest's Robe"]);
    assert.equal(collectItems({ auctions: null, ea: {}, wtc: undefined }).size, 0);
  });

  test('an update leaves exactly the new list, words and all', () => {
    const s = new TestServer();
    const all = (sql: string) => s.d1.db.prepare(sql).all().map((r) => Object.values(r).join('|'));
    const first = asMap(['Silk', 'Raw Silk', "Priest's Robe"]);
    s.d1.db.exec(updateSql(new Map(), first).sql.join('\n'));
    const next = new Map([...asMap(['Raw Silk', 'Wool']), ...new Map([['silk', { name: 'SILK', label: 'Cloth', card: '', facts: '' }]])]);
    const u = updateSql(first, next);
    assert.deepEqual([u.added, u.changed, u.removed], [1, 1, 1]);
    s.d1.db.exec(u.sql.join('\n'));
    assert.deepEqual(all('SELECT name FROM known_items ORDER BY key'), ['Raw Silk', 'SILK', 'Wool']);
    assert.deepEqual(all('SELECT word, key FROM known_item_words ORDER BY word, key'), ['raw silk|raw silk', 'silk|raw silk', 'silk|silk', 'wool|wool']);
    assert.equal(updateSql(next, next).sql.length, 0);
    // One a guild has is kept, with its stats, when the sources drop it.
    const kept = updateSql(next, asMap(['Raw Silk', 'SILK']), new Set(['wool']));
    assert.equal(kept.removed, 0);
  });

  test('word starts', () => {
    assert.deepEqual(wordStarts("Two-Handed Priest's Axe"), ['two handed priests axe', 'handed priests axe', 'priests axe', 'axe']);
  });
});

describe('item cards', () => {
  const WTC = {
    name: 'Girdle of the Dunecaller',
    url: 'https://worththecamp.com/item/9-girdle-of-the-dunecaller',
    slots: ['waist'],
    stats: { ac: 8, hp: 10, str: 3, sta: 2, cha: -1, sv_fire: 4 },
    classes: ['Fighter', 'Paladin'],
    races: ['Ogr'],
    flags: ['MAGIC', 'NO DROP'],
    weight: 1.5,
    drops: [1, 2, 3, 4, 5, 6].map((n) => ({ npc: `a sand_thing ${n}`, zone: 'Dunes' })),
    observed_drops: [{ npc: 'x', rate: 0.5 }],
    crafted: null,
  };
  const one = (files: object) => [...collectItems({ auctions: {}, ea: {}, wtc: {}, ...files }).values()][0];

  test('worn: stats in the suggestion, everything on the card', () => {
    const i = one({ wtc: { items: [WTC] } });
    assert.equal(i.label, 'Waist · AC 8 · HP +10 · STR +3 · STA +2 · CHA −1 · FR +4');
    const e = embedOf(i.name, JSON.parse(i.card)) as any;
    assert.equal(e.title, 'Girdle of the Dunecaller');
    assert.equal(e.url, WTC.url);
    for (const part of ['MAGIC · NO DROP', '**Slot** Waist', 'AC 8 · HP +10', 'STR +3 · STA +2 · CHA −1', 'Weight 1.5', '**Class** Fighter, Paladin', '**Race** Ogre', 'a sand\\_thing 1 (Dunes)', '…and 2 more', 'CC BY-SA 4.0'].map((p) => p)) assert.ok(e.description.includes(part), part + '\n' + e.description);
    assert.ok(!/50%|MnMdb/.test(e.description)); // drop rates have their own terms: left out
  });

  test('weapons; what only MnMdb knows is added, and credited', () => {
    const wtc = { items: [{ name: 'Steel Maul', slots: ['primary'], stats: { damage: 26, delay: 50 }, skill: 'BLG 2H', classes: [], races: [], flags: [] }] };
    assert.equal(one({ wtc }).label, 'Primary · 26/50 2H');
    const both = one({ wtc, auctions: { stats: { a: { name: 'Steel Maul', haste: 10, effect: { name: 'Blaze', trigger: 'Click' }, weight: 13 } } } });
    assert.equal(both.label, 'Primary · 26/50 2H · Haste 10% · Blaze (Click)');
    const d = (embedOf('Steel Maul', JSON.parse(both.card)) as any).description as string;
    assert.match(d, /26 dmg · 50 delay \\\(0\.52\\\) · two-handed/);
    assert.match(d, /\*\*Effect\*\* Blaze/);
    assert.match(d, /Worth the Camp.*MnMdb/);
  });

  test('facts to search and sort by: numbers, icons only from the item sites, and nothing empty', () => {
    const wtc = { items: [{ ...WTC, icon_url: 'https://worththecamp.com/icons/Itemicon0098AA.png', icon_placeholder: false, required_level: 20 }] };
    const f = JSON.parse(one({ wtc, auctions: { stats: { a: { name: WTC.name, haste: 10, hpRegen: 2, icon: 'https://static.wikitide.net/monstersandmemorieswiki/thumb/a/a4/I.png/64px-I.png' } } } }).facts);
    assert.deepEqual(f.stats, { ac: 8, hp: 10, str: 3, sta: 2, cha: -1, sv_fire: 4, haste: 10, hp_regen: 2 });
    assert.deepEqual([f.slots, f.classes, f.races, f.level, f.weight, f.more, f.from], [['waist'], ['Fighter', 'Paladin'], ['Ogr'], 20, 1.5, 2, 'both']);
    assert.equal(f.icon, 'https://worththecamp.com/icons/Itemicon0098AA.png');
    assert.ok(!('effect' in f) && !('dmg' in f) && !('zones' in f));
    const icon = (url: string, more = {}) => JSON.parse(one({ wtc: { items: [{ ...WTC, icon_url: url, ...more }] } }).facts).icon;
    assert.equal(icon('https://worththecamp.com/icons/placeholder.png', { icon_placeholder: true }), undefined);
    assert.equal(icon('https://evil.example/x.png'), undefined);
  });

  test("a Bard's instruments: from MnMdb, in the suggestion, the card and the facts", () => {
    const wtc = { items: [{ name: 'War Drum', slots: ['offhand'], stats: { cha: 7, sv_magic: 4 }, classes: ['Bard'], races: [], flags: [] }] };
    const i = one({ wtc, auctions: { stats: { a: { name: 'War Drum', instr: { Perc: 95, Sing: 5, Kazoo: 9, Wind: 'x', Brass: 0 } } } } });
    assert.equal(i.label, 'Offhand · CHA +7 · MR +4 · Percussion +95 · Singing +5');
    assert.deepEqual(JSON.parse(i.facts).stats, { cha: 7, sv_magic: 4, inst_percussion: 95, inst_singing: 5 });
    assert.equal(JSON.parse(i.facts).from, 'both'); // so MnMdb is credited
    assert.match((embedOf(i.name, JSON.parse(i.card)) as any).description, /CHA \+7\nMR \+4\nPercussion \+95 · Singing \+5/);
  });

  test('MnMdb alone, with the wiki markup some of its entries carry', () => {
    const i = one({ auctions: { stats: { a: { name: 'Signet', slot: 'FINGER', ac: 2, stats: { STA: 2 }, resists: { FR: 1 }, race: 'OGR TRL\n| item_link_id-OLD = x', class: 'CLR <br>\nFTR<', from: ['Warden'], zones: [] } } } });
    assert.equal(i.label, 'Finger · AC 2 · STA +2 · FR +1');
    const c = JSON.parse(i.card) as ItemCard;
    assert.deepEqual([c.races, c.classes, c.from], ['Ogre, Troll', 'Cleric, Fighter', 'mnmdb']);
  });

  test('materials say where they come from; a bare name has no card', () => {
    const ore = one({ wtc: { items: [{ name: 'Iron Ore', drops: [{ npc: 'Iron Vein', zone: 'Glass Flats' }, { npc: null, zone: 'Fallen Pass' }], weight: 2 }] } });
    assert.equal(ore.label, 'Glass Flats · Fallen Pass');
    assert.match((embedOf('Iron Ore', JSON.parse(ore.card)) as any).description, /Iron Vein \(Glass Flats\)[^]*\*\*Found in\*\* Fallen Pass/);
    assert.ok(!(embedOf('Iron Ore', JSON.parse(ore.card)) as any).description.includes('Class'));
    assert.deepEqual(one({ ea: { items: [{ name: 'Mystery' }] } }), { name: 'Mystery', label: '', card: '', facts: '' });
  });

  test("a suggestion keeps whole parts and fits Discord's limit", () => {
    const s = choiceName('A'.repeat(70), ['Waist', 'AC 8', 'HP +10', 'STR +3'].join(' · '));
    assert.equal(s, 'A'.repeat(70) + ' · Waist · AC 8 · HP +10');
    assert.ok(choiceName('A'.repeat(120), 'Waist').length <= 100);
    assert.equal(choiceName('Silk', ''), 'Silk');
  });

  test('the worst possible card still fits', () => {
    const c: ItemCard = { from: 'both', drops: Array.from({ length: 4 }, () => ({ name: '*'.repeat(400), zone: '*'.repeat(400) })), effect: 'x'.repeat(3000) };
    assert.ok((embedOf('x'.repeat(300), c) as any).description.length <= 4096);
  });
});
