import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { mergeFacts } from '../../src/app/guild/shared/item-facts.ts';
import { itemEmbed } from '../src/bank-items.ts';
import { collectItems, updateSql } from '../src/item-build.ts';
import { guildSql } from '../src/setup.ts';
import { TestServer } from './support.ts';

const ICON = 'https://static.wikitide.net/monstersandmemorieswiki/a/a4/Itemicon0106AA.png';
const WTC = {
  items: [
    { name: 'Robe of Insight', slots: ['chest'], stats: { ac: 6, int: 4, wis: 3 }, classes: ['Wizard'], races: [], flags: ['MAGIC'], weight: 2, drops: [{ npc: 'a lich', zone: 'Crypt' }] },
    { name: 'Robin Feather', slots: [] },
  ],
};

async function setup() {
  const s = new TestServer();
  s.d1.db.exec(updateSql(new Map(), collectItems({ auctions: { stats: { a: { name: 'Robe of Insight', haste: 5 } } }, ea: {}, wtc: WTC })).sql.join('\n'));
  const council = await s.signIn('1', ['council'], 'Council');
  const captain = await s.signIn('2', ['captain'], 'Captain');
  const member = await s.signIn('4', ['member'], 'Mem');
  const vault = (await s.api(council, 'POST', 'bank/locations', { name: 'Vault' })).body.id;
  const add = (item: string, count = 1) => s.api(council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item, count, locationId: vault });
  const bank = async (t = member) => (await s.api(t, 'GET', 'bank')).body;
  const save = (t: string, body: object) => s.api(t, 'POST', 'bank/items', { version: 0, facts: {}, ...body });
  const ctx = { db: s.d1, now: s.now, env: {} } as any;
  return { s, council, captain, member, vault, add, bank, save, ctx };
}
const read = (t: string) => (t ? JSON.parse(t) : null);

describe('what the bank knows about its items', () => {
  test('known items come with their stats, however they were entered; unknown ones with none', async () => {
    const b = await setup();
    assert.deepEqual((await b.bank()).items, []);
    assert.equal((await b.bank()).last, null);
    await b.add('ROBE of insight');
    await b.add('Mystery Orb', 3);
    const bank = await b.bank();
    const robe = bank.items.find((i: any) => i.item === 'Robe of Insight');
    const f = read(robe.known);
    assert.deepEqual([f.slots, f.stats, f.from], [['chest'], { ac: 6, int: 4, wis: 3, haste: 5 }, 'both']);
    assert.deepEqual([robe.own, robe.version], ['', 0]);
    assert.deepEqual(bank.items.find((i: any) => i.item === 'Mystery Orb'), { item: 'Mystery Orb', known: '', own: '', version: 0, editedBy: null, editedAt: null });
    assert.deepEqual([bank.last.item, bank.last.delta, bank.last.by], ['Mystery Orb', 3, 'Council']);
    // Only what's there: taken out, its details aren't sent.
    await b.s.api(b.council, 'POST', 'bank/moves', { requestId: b.s.rid(), action: 'remove', item: 'Robe of Insight', count: 1, locationId: b.vault });
    assert.deepEqual((await b.bank()).items.map((i: any) => i.item), ['Mystery Orb']);
  });

  test("looking items up: the databases' and the guild's own, with their facts", async () => {
    const b = await setup();
    await b.save(b.captain, { item: 'Robust Helm', facts: { slots: ['head'], stats: { ac: 9 } } });
    const got = (await b.s.api(b.member, 'GET', 'lookup?q=rob')).body;
    assert.deepEqual(got.map((i: any) => i.item), ['Robust Helm', 'Robe of Insight', 'Robin Feather']);
    assert.deepEqual([read(got[0].own).stats, got[0].version, read(got[1].known).stats.wis], [{ ac: 9 }, 1, 3]);
    assert.deepEqual((await b.s.api(b.member, 'GET', 'lookup?q=zzzz')).body, []);
    assert.equal((await b.s.api(b.member, 'GET', `lookup?q=${'x'.repeat(200)}`)).status, 400);
  });

  test("Captains and Council make items and correct them; others can't", async () => {
    const b = await setup();
    await b.add('Mystery Orb');
    assert.equal((await b.save(b.member, { item: 'Mystery Orb' })).status, 403);
    const before = (await b.s.api(b.member, 'GET', 'pulse')).body.revs.bank;
    const facts = { icon: ICON, slots: ['offhand', 'primary'], stats: { wis: 5, sv_magic: -2, ac: 0 }, dmg: 0, delay: 0, twoHand: false, source: ' Grimfang ' };
    const made = await b.save(b.captain, { item: 'Mystery Orb', facts });
    assert.equal(made.status, 200);
    assert.deepEqual(read(made.body.own), { icon: ICON, slots: ['primary', 'offhand'], stats: { wis: 5, sv_magic: -2 }, source: 'Grimfang' });
    assert.deepEqual([made.body.version, made.body.editedBy], [1, 'Captain']);
    assert.ok((await b.s.api(b.member, 'GET', 'pulse')).body.revs.bank > before); // everyone's panel hears of it
    assert.equal((await b.bank()).items[0].editedBy, 'Captain');
    // The same thing sent twice; then a change on top of one not seen.
    assert.equal((await b.save(b.captain, { item: 'Mystery Orb', facts })).status, 200);
    assert.equal((await b.save(b.council, { item: 'Mystery Orb', facts: { stats: { wis: 9 } } })).status, 409);
    assert.equal((await b.save(b.council, { item: 'mystery orb', version: 1, facts: { stats: { wis: 9 } } })).body.version, 2);
    assert.equal(b.s.d1.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE subject = 'item'").get()!['n'], 2);
  });

  test('a correction replaces what it covers and keeps the rest; it can be undone', async () => {
    const b = await setup();
    await b.add('Robe of Insight');
    const r = (await b.save(b.council, { item: 'Robe of Insight', facts: { slots: ['chest'], stats: { ac: 6, int: 4, wis: 4 } } })).body;
    const f = mergeFacts(read(r.known), read(r.own))!;
    assert.deepEqual(f.stats, { haste: 5, ac: 6, int: 4, wis: 4 });
    assert.deepEqual([f.classes, f.flags, f.drops], [['Wizard'], ['MAGIC'], [{ name: 'a lich', zone: 'Crypt' }]]);
    const embed = (await itemEmbed(b.ctx, 'demo', 'robe of insight')) as any;
    assert.match(embed.description, /WIS \+4/);
    const back = (await b.save(b.council, { item: 'Robe of Insight', version: 1, facts: null })).body;
    assert.deepEqual([back.own, back.version], ['', 2]);
    assert.match(((await itemEmbed(b.ctx, 'demo', 'Robe of Insight')) as any).description, /WIS \+3/);
    assert.equal((await b.save(b.council, { item: 'Robin Feather', facts: null })).status, 400);
  });

  test('instruments can be entered, and corrected', async () => {
    const b = await setup();
    const r = await b.save(b.captain, { item: 'Bone Drum', facts: { slots: ['offhand'], stats: { cha: 2, inst_percussion: 40, inst_singing: -1 } } });
    assert.deepEqual(read(r.body.own).stats, { cha: 2, inst_percussion: 40, inst_singing: -1 });
    assert.match(((await itemEmbed(b.ctx, 'demo', 'Bone Drum')) as any).description, /Percussion \+40 · Singing −1/);
    assert.equal((await b.save(b.captain, { item: 'Other', facts: { stats: { inst_kazoo: 5 } } })).status, 400);
    // Correcting one the databases know replaces its instruments, and leaves haste alone.
    const f = mergeFacts({ stats: { inst_wind: 80, haste: 5 }, from: 'both' }, { stats: { inst_brass: 60 } })!;
    assert.deepEqual(f.stats, { haste: 5, inst_brass: 60 });
  });

  test('only sensible details, and no pictures from anywhere else', async () => {
    const b = await setup();
    const bad: unknown[] = [
      [],
      'x',
      { icon: 'https://evil.example/pixel.png' },
      { icon: 'https://static.wikitide.net.evil.example/monstersandmemorieswiki/x.png' },
      { icon: 'https://static.wikitide.net/monstersandmemorieswiki/../../x.png' },
      { icon: 'javascript:alert(1)' },
      { slots: ['pocket'] },
      { slots: ['__proto__'] },
      { stats: { luck: 5 } },
      { stats: { wis: '5' } },
      { stats: { wis: 1e9 } },
      { stats: [1] },
      { dmg: -1 },
      { source: 'x'.repeat(201) },
    ];
    for (const facts of bad) assert.equal((await b.save(b.council, { item: 'Orb', facts })).status, 400, JSON.stringify(facts));
    assert.equal((await b.save(b.council, { item: ' ', facts: {} })).status, 400);
    assert.equal((await b.save(b.council, { item: 'Orb', version: -1 })).status, 400);
  });

  test("another guild's items are its own", async () => {
    const b = await setup();
    b.s.d1.db.exec(guildSql({ id: 'rivals', name: 'Rivals', discordServerId: '200', roles: [{ id: 'rival', rank: 'leader' }] }, b.s.now));
    await b.save(b.council, { item: 'Secret Orb', facts: { stats: { wis: 5 } } });
    const rival = await b.s.signIn('9', ['rival']);
    assert.deepEqual((await b.s.api(rival, 'GET', 'lookup?q=secret', undefined, 'rivals')).body, []);
    assert.equal((await b.s.api(rival, 'POST', 'bank/items', { item: 'Secret Orb', version: 0, facts: { stats: { wis: 1 } } }, 'rivals')).body.version, 1);
    assert.equal(read((await b.s.api(b.member, 'GET', 'lookup?q=secret')).body[0].own).stats.wis, 5);
    assert.equal(await itemEmbed(b.ctx, 'nobody', 'Secret Orb'), null);
  });

  test('two officers at once: one is kept, the other is told', async () => {
    const b = await setup();
    b.s.d1.overlap = true;
    const both = await Promise.all([b.council, b.captain].map((t, i) => b.save(t, { item: 'Orb', facts: { stats: { wis: i + 1 } } })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  });
});
