import { expect, test } from '@playwright/test';
import { ledgerOf, matches, parseSearch, passes, sortRows, summary, understood, valueText, type LedgerRow } from '../../src/app/guild/bank-ledger';
import type { ItemFacts } from '../../src/app/guild/shared/item-facts';

const ITEMS: Record<string, ItemFacts | null> = {
  'Robe of Insight': { slots: ['chest'], stats: { ac: 6, int: 4, wis: 3, haste: 5 }, classes: ['Wizard', 'Enchanter'], flags: ['MAGIC'], weight: 2 },
  'Oak Breastplate': { slots: ['chest'], stats: { ac: 20, sta: 4, wis: -1 }, classes: ['Fighter'] },
  'Ring of Wisdom': { slots: ['finger'], stats: { mana: 10 } },
  'Deacon Ring': { slots: ['finger'], stats: { wis: 5 }, flags: ['NO DROP'] },
  'Steel Maul': { slots: ['primary'], dmg: 26, delay: 50, twoHand: true, classes: ['Fighter'] },
  'Quick Dirk': { slots: ['primary', 'offhand'], dmg: 6, delay: 20, effect: 'Blaze (Click)' },
  String: { zones: ['Crypt'], crafted: 'Tailoring (trivial 20)' },
  'Treasure Chest': null,
  '11 Slot Bag': null,
  'War Drum': { slots: ['offhand'], stats: { cha: 7, inst_percussion: 95 }, classes: ['Bard'] },
  'Windcaller Mantle': { slots: ['back'], stats: { str: 3, inst_wind: 5 }, classes: ['Bard', 'Cleric'] },
};
const rows: LedgerRow[] = Object.entries(ITEMS).map(([item, facts]) => ({ item, facts, own: false, version: 0, editedBy: null, editedAt: null, total: 1, places: [] }));
const find = (q: string) => rows.filter((r) => matches(r, parseSearch(q))).map((r) => r.item);

test('what people would type', () => {
  expect(find('show me all items with wisdom')).toEqual(['Robe of Insight', 'Ring of Wisdom', 'Deacon Ring']); // and one named for it
  expect(find('show me all chest items with intellect')).toEqual(['Robe of Insight']);
  expect(find('chest')).toEqual(['Robe of Insight', 'Oak Breastplate', 'Treasure Chest']);
  expect(find('rings')).toEqual(['Ring of Wisdom', 'Deacon Ring'].filter((n) => ITEMS[n]?.slots?.includes('finger')));
  expect(find('ring')).not.toContain('String');
  expect(find('wis 4+')).toEqual(['Deacon Ring']);
  for (const q of ['wis>=5', 'wis >= 5', 'WIS ≥ 5', '5 wis', '+5 wis', 'wisdom 5', 'wis > 4', 'wis = 5']) expect(find(q), q).toEqual(['Deacon Ring']);
  expect(find('wis < 4')).toEqual(['Robe of Insight', 'Oak Breastplate']); // has it, and less than that
  expect(find('weapons')).toEqual(['Steel Maul', 'Quick Dirk']);
  expect(find('two-handed weapon')).toEqual(['Steel Maul']);
  expect(find('fighter chest')).toEqual(['Oak Breastplate', 'Treasure Chest'].filter((n) => n === 'Oak Breastplate'));
  expect(find('usable by wizards')).toEqual(['Robe of Insight', 'Ring of Wisdom', 'Deacon Ring', 'Quick Dirk']);
  expect(find('haste')).toEqual(['Robe of Insight']);
  expect(find('no drop')).toEqual(['Deacon Ring']);
  expect(find('blaze')).toEqual(['Quick Dirk']);
  expect(find('tailoring')).toEqual(['String']);
});

test("a Bard's instruments", () => {
  expect(find('instruments')).toEqual(['War Drum', 'Windcaller Mantle']);
  expect(find('percussion')).toEqual(['War Drum']);
  expect(find('wind instrument')).toEqual(['Windcaller Mantle']);
  expect(find('wind instruments with str')).toEqual(['Windcaller Mantle']);
  expect(find('perc 90+')).toEqual(['War Drum']);
  expect(find('perc > 95')).toEqual([]);
  expect(find('string')).toEqual(['String']); // still found by name
  expect(find('bard offhand')).toContain('War Drum');
  expect(understood(parseSearch('bard percussion 50'))).toBe('usable by Bard · Percussion ≥ 50');
  expect(rows.filter((r) => passes(r, { slot: 'instrument', cls: '', stats: [] })).map((r) => r.item)).toEqual(['War Drum', 'Windcaller Mantle']);
  expect(summary(ITEMS['War Drum'])).toBe('Offhand · CHA +7 · Percussion +95');
});

test('plain names still work, numbers, small words and all', () => {
  expect(find('robe of')).toEqual(['Robe of Insight']);
  expect(find('11 slot bag')).toEqual(['11 Slot Bag']);
  expect(find('of')).toEqual(['Robe of Insight', 'Ring of Wisdom']);
  expect(find('')).toHaveLength(rows.length);
  expect(find('constructor __proto__')).toEqual([]);
  expect(understood(parseSearch('robe'))).toBe('');
  expect(understood(parseSearch('chest int 5+ silk'))).toBe('Chest · INT ≥ 5 · “silk”');
});

test('filters', () => {
  const by = (f: object) => rows.filter((r) => passes(r, { slot: '', cls: '', stats: [], ...f })).map((r) => r.item);
  expect(by({ slot: 'chest', stats: [{ key: 'int', min: null }] })).toEqual(['Robe of Insight']);
  expect(by({ slot: 'weapon' })).toEqual(['Steel Maul', 'Quick Dirk']);
  expect(by({ slot: 'none' })).toEqual(['String', 'Treasure Chest', '11 Slot Bag']);
  expect(by({ cls: 'Fighter' })).toEqual(['Oak Breastplate', 'Ring of Wisdom', 'Deacon Ring', 'Steel Maul', 'Quick Dirk']);
  expect(by({ stats: [{ key: 'wis', min: null }] })).toEqual(['Robe of Insight', 'Deacon Ring']); // not the one that takes it away
  expect(by({ stats: [{ key: 'wis', min: 4 }] })).toEqual(['Deacon Ring']);
  expect(by({ stats: [{ key: 'wis', min: -5 }] })).toEqual(['Robe of Insight', 'Oak Breastplate', 'Deacon Ring']);
});

test('sorting: either way, those without the stat come last', () => {
  const list = rows.map((row) => ({ row, count: row.item.length }));
  const names = (by: 'wis' | 'ratio' | 'name' | 'qty', dir: 1 | -1) => sortRows(list, { by, dir }).map((x) => x.row.item);
  expect(names('wis', -1).slice(0, 4)).toEqual(['Deacon Ring', 'Robe of Insight', 'Oak Breastplate', '11 Slot Bag']);
  expect(names('wis', 1).slice(0, 3)).toEqual(['Oak Breastplate', 'Robe of Insight', 'Deacon Ring']);
  expect(names('ratio', -1).slice(0, 2)).toEqual(['Steel Maul', 'Quick Dirk']);
  expect(names('name', 1)[0]).toBe('11 Slot Bag');
  expect(names('qty', 1)[0]).toBe('String');
});

test('in a line, and in a column', () => {
  expect(summary(ITEMS['Robe of Insight'])).toBe('Chest · AC 6 · INT +4 · WIS +3 · Haste 5%');
  expect(summary(ITEMS['Steel Maul'])).toBe('Primary · 26/50 2H');
  expect(summary(ITEMS['String'])).toBe('Tailoring · Crypt');
  expect([valueText(ITEMS['Oak Breastplate'], 'wis'), valueText(ITEMS['Steel Maul'], 'ratio'), valueText(null, 'wis')]).toEqual(['−1', '0.52', '']);
});

test('the ledger: totals, places, the guild’s own entry on top, and bad data skipped', () => {
  const [orb, odd] = ledgerOf({
    locations: [{ id: 'v', name: 'Vault' }, { id: 'm', name: 'Mule' }],
    stock: [{ item: 'Orb', locationId: 'v', count: 2 }, { item: 'Orb', locationId: 'm', count: 3 }, { item: 'Odd', locationId: 'v', count: 1 }],
    items: [
      { item: 'Orb', known: '{"slots":["offhand"],"stats":{"wis":1,"haste":4},"from":"wtc"}', own: '{"slots":["offhand"],"stats":{"wis":6}}', version: 2, editedBy: 'Kael', editedAt: 5 },
      { item: 'Odd', known: 'not json', own: '', version: 0, editedBy: null, editedAt: null },
    ],
  });
  expect([orb.total, orb.places.map((p) => p.name), orb.own, orb.editedBy]).toEqual([5, ['Mule', 'Vault'], true, 'Kael']);
  expect(orb.facts?.stats).toEqual({ haste: 4, wis: 6 });
  expect(odd.facts).toBeNull();
  // An older server sends no details.
  expect(ledgerOf({ locations: [], stock: [{ item: 'Orb', locationId: 'v', count: 2 }] })[0].facts).toBeNull();
});
