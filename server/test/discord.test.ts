import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, test } from 'node:test';
import { COMMANDS } from '../src/commands.ts';
import { collectItems, updateSql } from '../src/item-build.ts';
import { TestServer } from './support.ts';

/** A pretend Discord, signing its requests with a real key pair. */
class Bot {
  s: TestServer;
  key: KeyObject;
  n = 0;
  constructor() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    this.key = privateKey;
    const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    this.s = new TestServer({ DISCORD_PUBLIC_KEY: raw });
  }
  async raw(body: string, opts: { sig?: string } = {}): Promise<Response> {
    const ts = '1700000000';
    const sig = opts.sig ?? sign(null, Buffer.from(ts + body), this.key).toString('hex');
    return this.s.send('POST', '/discord/interactions', { body, headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts } });
  }
  async post(user: string, roles: string[], more: object, server = '100', id = `interaction-${this.n++}`): Promise<any> {
    const body = { id, guild_id: server, member: { roles, nick: `Nick${user}`, user: { id: user, username: `user${user}` } }, ...more };
    return (await this.raw(JSON.stringify(body))).json();
  }
  async run(user: string, roles: string[], line: string, opts: Record<string, string | number> = {}, id?: string, resolved?: object): Promise<any> {
    const [name, sub] = line.split(' ');
    const options = Object.entries(opts).map(([n, value]) => ({ name: n, type: typeof value === 'number' ? 4 : 3, value }));
    return this.post(user, roles, { type: 2, data: { name, options: sub ? [{ name: sub, type: 1, options }] : options, resolved } }, '100', id);
  }
  async suggest(user: string, roles: string[], line: string, focus: string, value: string): Promise<any[]> {
    const [name, sub] = line.split(' ');
    const options = [{ name: focus, type: 3, value, focused: true }];
    const r = await this.post(user, roles, { type: 4, data: { name, options: sub ? [{ name: sub, type: 1, options }] : options } });
    return r.data.choices;
  }
}

describe('signatures', () => {
  test('only Discord gets in', async () => {
    const b = new Bot();
    assert.deepEqual(await (await b.raw('{"type":1}')).json(), { type: 1 });
    assert.equal((await b.raw('{"type":1}', { sig: '00'.repeat(64) })).status, 401);
    assert.equal((await b.raw('{"type":1}', { sig: '' })).status, 401);
    assert.equal((await b.raw('{"type":1}', { sig: 'zz' })).status, 401);
    const other = new Bot();
    const sig = sign(null, Buffer.from('1700000000{"type":1}'), other.key).toString('hex');
    assert.equal((await b.raw('{"type":1}', { sig })).status, 401);
  });
});

describe('commands', () => {
  test('a member enters a sale, and undoes it with the button', async () => {
    const b = new Bot();
    const r = await b.run('1', ['member'], 'sale sold', { item: 'Iron Ore', quantity: 3, total: '2g 35s 12c', other: 'Bob' });
    assert.equal(r.data.flags, 64); // only they see it
    assert.match(r.data.content, /Nick1\*\* sold 3× Iron Ore for \*\*2g 35s 12c\*\* \(to Bob\)/);
    const button = r.data.components[0].components[0].custom_id;
    const others = await b.post('2', ['member'], { type: 3, data: { custom_id: button } });
    assert.match(others.data.content, /only undo sales you entered/);
    const undone = await b.post('1', ['member'], { type: 3, data: { custom_id: button } });
    assert.equal(undone.type, 7);
    assert.match(undone.data.content, /Undone/);
    assert.match((await b.run('1', ['member'], 'sale list')).data.content, /No sales/);
  });

  test('Discord sending the same command twice enters it once', async () => {
    const b = new Bot();
    for (let i = 0; i < 2; i++) await b.run('1', ['member'], 'sale sold', { item: 'Iron Ore', quantity: 1, total: '5s' }, 'interaction-same');
    assert.match((await b.run('1', ['member'], 'sale list')).data.content, /All 1/);
  });

  test('ranks are those Discord sent with the command', async () => {
    const b = new Bot();
    assert.match((await b.run('1', ['other'], 'sale list')).data.content, /no access/);
    assert.match((await b.run('1', ['member'], 'bank add', { item: 'Silk', count: 1, location: 'Vault' })).data.content, /no bank location|doesn't allow/);
    await b.run('2', ['council'], 'bank newlocation', { name: 'Vault' });
    assert.match((await b.run('1', ['member'], 'bank add', { item: 'Silk', count: 1, location: 'Vault' })).data.content, /doesn't allow/);
    assert.match((await b.run('1', ['member'], 'bank newlocation', { name: 'Mine' })).data.content, /doesn't allow/);
    assert.match((await b.run('2', ['council'], 'bank add', { item: 'Silk', count: 4, location: 'vault' })).data.content, /\+4\*\* Silk · Vault \(0 → 4\)/);
    assert.match((await b.run('1', ['member'], 'bank find', { item: 'sil' })).data.content, /4×\*\* Silk · Vault/);
    assert.match((await b.run('1', [], 'bank find')).data.content, /no access/); // rank just removed
    assert.match((await b.post('1', ['council'], { type: 2, data: { name: 'sale', options: [{ name: 'list', type: 1 }] } }, '999')).data.content, /isn't set up/);
  });

  test('the bank: move, set, remove, history', async () => {
    const b = new Bot();
    const go = (line: string, o: Record<string, string | number>) => b.run('1', ['captain'], line, o).then((r) => r.data.content as string);
    await go('bank newlocation', { name: 'Vault' });
    await go('bank newlocation', { name: 'Mule' });
    await go('bank add', { item: 'Silk', count: 10, location: 'Vault', reason: 'Raid' });
    await go('bank move', { item: 'Silk', count: 4, from: 'Vault', to: 'Mule' });
    assert.match(await go('bank remove', { item: 'Silk', count: 7, location: 'Vault' }), /aren't that many/);
    await go('bank set', { item: 'Silk', count: 0, location: 'Vault' });
    assert.equal(await go('bank find', {}), '**4×** Silk · Mule');
    assert.equal((await go('bank history', { item: 'silk' })).split('\n').length, 4);
    assert.match(await go('bank add', { item: 'Silk', count: 1, location: 'Nowhere' }), /no bank location/);
  });

  test('officers edit and remove; members cannot', async () => {
    const b = new Bot();
    await b.run('1', ['member'], 'sale bought', { item: 'Wool', quantity: 2, total: '1g' });
    const [choice] = await b.suggest('2', ['captain'], 'sale edit', 'sale', 'wool');
    assert.deepEqual(await b.suggest('1', ['member'], 'sale edit', 'sale', ''), []);
    assert.match((await b.run('1', ['member'], 'sale edit', { sale: choice.value, quantity: 9 })).data.content, /doesn't allow/);
    assert.match((await b.run('2', ['captain'], 'sale edit', { sale: choice.value, quantity: 9 })).data.content, /Was: .* 2× Wool[^]*Now: .* 9× Wool/);
    assert.match((await b.run('2', ['captain'], 'sale edit', { sale: choice.value })).data.content, /Nothing to change/);
    assert.match((await b.run('1', ['member'], 'sale remove', { sale: choice.value })).data.content, /doesn't allow/);
    assert.match((await b.run('2', ['captain'], 'sale remove', { sale: choice.value })).data.content, /Removed/);
  });

  test('/sale undo takes back your latest, never someone else’s', async () => {
    const b = new Bot();
    await b.run('1', ['member'], 'sale sold', { item: 'First', quantity: 1, total: '1s' });
    b.s.now += 1000;
    await b.run('1', ['member'], 'sale sold', { item: 'Second', quantity: 1, total: '1s' });
    b.s.now += 1000;
    await b.run('2', ['member'], 'sale sold', { item: 'Theirs', quantity: 1, total: '1s' });
    assert.match((await b.run('1', ['member'], 'sale undo')).data.content, /Second/);
    const offered = await b.suggest('1', ['member'], 'sale undo', 'sale', '');
    assert.equal(offered.length, 1);
    assert.match(offered[0].name, /First/);
  });

  test('a sale for someone else: officers only, and only for guild members', async () => {
    const b = new Bot();
    const resolved = { members: { '7': { roles: ['member'], nick: 'Seven' }, '8': { roles: [] } }, users: { '7': { id: '7', username: 'seven' }, '8': { id: '8', username: 'eight' } } };
    const o = { item: 'Wool', quantity: 1, total: '1g' };
    assert.match((await b.run('1', ['member'], 'sale sold', { ...o, member: '7' }, undefined, resolved)).data.content, /only enter your own/);
    assert.match((await b.run('2', ['council'], 'sale sold', { ...o, member: '7' }, undefined, resolved)).data.content, /Seven\*\* sold/);
    assert.match((await b.run('2', ['council'], 'sale sold', { ...o, member: '8' }, undefined, resolved)).data.content, /isn't a guild member/);
  });

  test('prices need units; typed formatting and mentions are defused', async () => {
    const b = new Bot();
    assert.match((await b.run('1', ['member'], 'sale sold', { item: 'x', quantity: 1, total: '50' })).data.content, /Write it like 2g 35s/);
    const r = await b.run('1', ['member'], 'sale sold', { item: '**bold** @everyone', quantity: 1, total: '1s' });
    assert.ok(r.data.content.includes('\\*\\*bold\\*\\* \\@everyone'));
    assert.deepEqual(r.data.allowed_mentions, { parse: [] });
  });

  test('suggestions: names starting with what is typed first; nothing for strangers', async () => {
    const b = new Bot();
    for (const item of ['Raw Silk', 'Silk', 'Wool']) await b.run('1', ['member'], 'sale sold', { item, quantity: 1, total: '1s' });
    assert.deepEqual((await b.suggest('1', ['member'], 'sale sold', 'item', 'sil')).map((c) => c.value), ['Silk', 'Raw Silk']);
    assert.deepEqual(await b.suggest('9', [], 'sale sold', 'item', 'sil'), []);
  });
});

describe('item cards in replies', () => {
  function withItems(): Bot {
    const b = new Bot();
    const items = [
      { name: 'Silk', drops: [{ npc: 'a spider', zone: 'Web Cave' }] },
      { name: 'Silken Sash', slots: ['waist'], stats: { ac: 3 }, classes: [], races: [], flags: [] },
    ];
    b.s.d1.db.exec(updateSql(new Map(), collectItems({ auctions: {}, ea: {}, wtc: { items } })).sql.join('\n'));
    return b;
  }
  const title = (r: any) => r.data.embeds?.[0]?.title;

  test('suggestions show stats but send only the name', async () => {
    const b = withItems();
    assert.deepEqual(await b.suggest('1', ['member'], 'sale sold', 'item', 'silk'), [
      { name: 'Silk · Web Cave', value: 'Silk' },
      { name: 'Silken Sash · Waist · AC 3', value: 'Silken Sash' },
    ]);
    // A suggestion's text sent back whole, or searched again, still means the item.
    const r = await b.run('1', ['member'], 'sale sold', { item: 'Silken Sash · Waist · AC 3', quantity: 1, total: '1g' });
    assert.match(r.data.content, /1× Silken Sash for/);
    assert.equal((await b.suggest('1', ['member'], 'sale sold', 'item', 'Silken Sash · Waist'))[0].value, 'Silken Sash');
  });

  test('sales: sold, bought and edit show it; undo takes it away', async () => {
    const b = withItems();
    const sold = await b.run('1', ['member'], 'sale sold', { item: 'silk', quantity: 1, total: '1g' });
    assert.equal(title(sold), 'Silk');
    assert.match(sold.data.embeds[0].description, /a spider/);
    assert.equal(title(await b.run('1', ['member'], 'sale bought', { item: 'Silken Sash', quantity: 1, total: '1g' })), 'Silken Sash');
    const [c] = await b.suggest('2', ['captain'], 'sale edit', 'sale', 'sash');
    assert.equal(title(await b.run('2', ['captain'], 'sale edit', { sale: c.value, quantity: 2 })), 'Silken Sash');
    const undone = await b.post('1', ['member'], { type: 3, data: { custom_id: sold.data.components[0].components[0].custom_id } });
    assert.deepEqual(undone.data.embeds, []);
  });

  test('the bank: every change, and lookups of one item', async () => {
    const b = withItems();
    const go = (line: string, o: Record<string, string | number> = {}) => b.run('1', ['council'], line, o);
    await go('bank newlocation', { name: 'Vault' });
    await go('bank newlocation', { name: 'Mule' });
    const at = { item: 'Silken Sash', location: 'Vault' };
    assert.equal(title(await go('bank add', { ...at, count: 5 })), 'Silken Sash');
    assert.equal(title(await go('bank remove', { ...at, count: 1 })), 'Silken Sash');
    assert.equal(title(await go('bank move', { item: 'Silken Sash', count: 1, from: 'Vault', to: 'Mule' })), 'Silken Sash');
    assert.equal(title(await go('bank set', { ...at, count: 9 })), 'Silken Sash');
    assert.equal(title(await go('bank find', { item: 'sash' })), 'Silken Sash');
    assert.equal(title(await go('bank history', { item: 'sash' })), 'Silken Sash');
    assert.equal(title(await go('bank find')), undefined); // not about one item
    await go('bank add', { item: 'Silk', location: 'Vault', count: 1 });
    assert.equal(title(await go('bank find', { item: 'silk' })), undefined); // two match
    assert.equal(title(await go('bank remove', { ...at, count: 99 })), undefined); // refused
    assert.deepEqual((await b.suggest('1', ['council'], 'bank remove', 'item', 'sash'))[0], { name: 'Silken Sash · Waist · AC 3', value: 'Silken Sash' });
  });

  test('an unknown item is entered as before, and a broken card never hides what was done', async () => {
    const b = withItems();
    assert.deepEqual((await b.run('1', ['member'], 'sale sold', { item: 'Homemade', quantity: 1, total: '1g' })).data.embeds, []);
    b.s.d1.db.exec("UPDATE known_items SET card = 'not json' WHERE key = 'silk'");
    const error = console.error;
    console.error = () => {};
    const r = await b.run('1', ['member'], 'sale sold', { item: 'Silk', quantity: 1, total: '1g' });
    console.error = error;
    assert.match(r.data.content, /✅/);
    assert.deepEqual(r.data.embeds, []);
  });
});

describe('command definitions', () => {
  test("within Discord's limits, required options first", () => {
    const boxes = (where: string, options: any[]) => {
      assert.ok(options.length <= 25);
      let optional = false;
      for (const o of options) {
        assert.ok(o.description.length <= 100, o.description);
        if (!o.required) optional = true;
        else assert.ok(!optional, `${where} ${o.name}`);
      }
    };
    for (const c of COMMANDS) {
      assert.match(c.name, /^[a-z]{1,32}$/);
      assert.ok(c.description.length <= 100, c.description);
      const options = c.options as any[];
      // All parts, or all boxes: Discord refuses a mixture.
      assert.ok(options.every((o) => o.type === 1) || options.every((o) => o.type !== 1), c.name);
      if (options[0].type !== 1) boxes(c.name, options);
      else
        for (const s of options) {
          assert.match(s.name, /^[a-z]{1,32}$/);
          assert.ok(s.description.length <= 100, s.description);
          boxes(`${c.name} ${s.name}`, s.options);
        }
    }
  });
});

describe('/request', () => {
  async function withBank() {
    const b = new Bot();
    const council = await b.s.signIn('90', ['council'], 'Kael');
    const vault = (await b.s.api(council, 'POST', 'bank/locations', { name: 'Vault' })).body.id;
    const put = (item: string, count: number) => b.s.api(council, 'POST', 'bank/moves', { requestId: b.s.rid(), action: 'add', item, count, locationId: vault });
    await put('Silk', 5);
    await put('Iron Ore', 1);
    return { b, council };
  }

  test('asks for what the bank has, only they see it, and it can be cancelled', async () => {
    const { b, council } = await withBank();
    assert.deepEqual((await b.suggest('1', ['member'], 'request', 'item', 'si')).map((c) => c.value), ['Silk']);
    const r = await b.run('1', ['member'], 'request', { item: 'silk', count: 2, note: 'For a robe' });
    assert.equal(r.data.flags, 64);
    assert.match(r.data.content, /Asked for \*\*2× Silk\*\*/);
    const list = async () => (await b.s.api(council, 'GET', 'requests')).body.map((x: any) => [x.item, x.count, x.note, x.member.name, x.status]);
    assert.deepEqual(await list(), [['Silk', 2, 'For a robe', 'Nick1', 'open']]);
    const button = r.data.components[0].components[0];
    assert.equal(button.label, 'Cancel request');
    const others = await b.post('2', ['member'], { type: 3, data: { custom_id: button.custom_id } });
    assert.match(others.data.content, /no longer there/);
    assert.match((await b.post('1', ['member'], { type: 3, data: { custom_id: button.custom_id } })).data.content, /Cancelled: 2× Silk/);
    assert.equal((await list())[0][4], 'cancelled');
  });

  test('one unless they say; the same command twice asks once; not what the bank lacks', async () => {
    const { b, council } = await withBank();
    for (let i = 0; i < 2; i++) await b.run('1', ['member'], 'request', { item: 'Iron Ore' }, 'interaction-same');
    assert.equal((await b.s.api(council, 'GET', 'requests')).body.length, 1);
    assert.match((await b.run('1', ['member'], 'request', { item: 'Gold' })).data.content, /The bank has no Gold/);
    assert.match((await b.run('1', ['member'], 'request', { item: 'Silk', count: 6 })).data.content, /only has 5 Silk/);
    assert.match((await b.run('1', ['other'], 'request', { item: 'Silk' })).data.content, /no access/);
    assert.deepEqual(await b.suggest('1', ['other'], 'request', 'item', 'si'), []);
    // Answered meanwhile: cancelling says so.
    const r = await b.run('1', ['member'], 'request', { item: 'Silk' });
    const id = (await b.s.api(council, 'GET', 'requests')).body.find((x: any) => x.item === 'Silk').id;
    await b.s.api(council, 'POST', `requests/${id}/decide`, { decision: 'declined' });
    assert.match((await b.post('1', ['member'], { type: 3, data: { custom_id: r.data.components[0].components[0].custom_id } })).data.content, /answered in the meantime/);
  });
});

describe('/crafter', () => {
  async function withCrafters() {
    const b = new Bot();
    const vet = await b.s.signIn('90', ['veteran'], 'Vet');
    const add = (name: string, level: number, items: string[] = []) =>
      b.s.api(vet, 'POST', 'crafters', { requestId: b.s.rid(), name, skills: [{ skill: 'Smithing', level }], items: items.map((item) => ({ item, featured: false, note: 'No *rush*', skill: 'Smithing', trivial: null, recipe: [{ text: 'Iron', qty: 2 }] })) });
    await add('Forge', 120, ['Iron Dagger']);
    await add('Anvil', 200);
    return b;
  }

  test('by item, by skill, by part of a name', async () => {
    const b = await withCrafters();
    assert.deepEqual((await b.suggest('1', ['member'], 'crafter', 'what', 'smi')).map((c) => c.value), ['Smithing']);
    assert.deepEqual((await b.suggest('1', ['member'], 'crafter', 'what', 'dag')).map((c) => c.value), ['Iron Dagger']);
    const item = await b.run('1', ['member'], 'crafter', { what: 'iron dagger' });
    assert.equal(item.data.flags, 64);
    assert.equal(item.data.content, '**Forge** (Vet) makes Iron Dagger · Smithing 120 · 2× Iron · No \\*rush\\*');
    assert.equal((await b.run('1', ['member'], 'crafter', { what: 'smithing' })).data.content, '**Anvil** (Vet) · Smithing 200\n**Forge** (Vet) · Smithing 120');
    assert.match((await b.run('1', ['member'], 'crafter', { what: 'dagg' })).data.content, /Forge/);
    assert.equal((await b.run('1', ['member'], 'crafter', { what: 'Moon @everyone' })).data.content.startsWith('Nobody lists Moon'), true);
    assert.match((await b.run('1', ['other'], 'crafter', { what: 'smithing' })).data.content, /no access/);
  });

  test('an item nobody lists: who has the skill that makes it', async () => {
    const b = await withCrafters();
    const card = JSON.stringify({ from: 'wtc', recipes: [{ skill: 'Smithing', trivial: 50, station: '', makes: 1, items: [] }, { skill: 'Baking', trivial: null, station: '', makes: 1, items: [] }] });
    b.s.d1.db.prepare("INSERT INTO known_items (key, name, label, card) VALUES ('steel dagger', 'Steel Dagger', '', ?)").run(card);
    const said = (await b.run('1', ['member'], 'crafter', { what: 'Steel Dagger' })).data.content.split('\n');
    assert.deepEqual(said, ['Nobody lists Steel Dagger itself.', "It's made with Smithing (trivial 50). Who has the skill:", '**Anvil** (Vet) · Smithing 200', '**Forge** (Vet) · Smithing 120', "It's made with Baking. Nobody in the guild lists that skill."]);
  });
});

describe('/check', () => {
  test('says which list, why and by whom; or that they are on neither', async () => {
    const b = new Bot();
    const mem = await b.s.signIn('90', ['member'], 'Mem');
    const captain = await b.s.signIn('91', ['captain'], 'Cap');
    const p = (await b.s.api(mem, 'POST', 'players', { requestId: b.s.rid(), name: 'Grabby', list: 'naughty', reason: 'Took *everything*' })).body;
    await b.s.api(captain, 'POST', 'players', { requestId: b.s.rid(), name: 'Helpy', list: 'nice', reason: 'Kind' });
    await b.s.api(mem, 'POST', `players/${p.id}/notes`, { requestId: b.s.rid(), note: 'Twice' });
    assert.deepEqual((await b.suggest('1', ['member'], 'check', 'player', 'gr')).map((c) => c.value), ['Grabby']);
    const r = await b.run('1', ['member'], 'check', { player: ' grabby ' });
    assert.equal(r.data.flags, 64);
    assert.equal(r.data.content, '😈 **Grabby** is on the **Naughty** list (not reviewed): Took \\*everything\\*\nAdded by Mem, 2026-11-29\n> Mem: Twice');
    assert.match((await b.run('1', ['member'], 'check', { player: 'Helpy' })).data.content, /^😇 \*\*Helpy\*\* is on the \*\*Nice\*\* list: Kind/);
    assert.equal((await b.run('1', ['member'], 'check', { player: 'Nobody' })).data.content, "**Nobody** isn't on any list.");
    await b.s.api(captain, 'POST', 'players', { requestId: b.s.rid(), name: 'Gone', list: 'banned', reason: 'Robbed us' });
    assert.deepEqual((await b.suggest('1', ['member'], 'check', 'player', 'go')).map((c) => c.value), ['Gone']);
    assert.equal((await b.run('1', ['member'], 'check', { player: 'gone' })).data.content, '⛔ **Gone** is on the **Banned / Do not recruit** list: Robbed us\nBanned by Cap, 2026-11-29');
    b.s.d1.db.exec("DELETE FROM guild_permissions WHERE role_id = 'member' AND permission = 'players.add'");
    assert.match((await b.run('1', ['member'], 'check', { player: 'Grabby' })).data.content, /doesn't allow/);
    assert.deepEqual(await b.suggest('1', ['member'], 'check', 'player', 'gr'), []);
  });
});

describe('loot', () => {
  test('/loot open lists what is being rolled for; /loot choose picks with a button', async () => {
    const b = new Bot();
    const s = b.s;
    assert.match((await b.run('1', ['member'], 'loot open')).data.content, /Nothing is being rolled for/);
    const council = await s.signIn('7', ['council'], 'Kael');
    const mem = await s.signIn('1', ['member']);
    const set = (await s.api(council, 'POST', 'loot', { requestId: s.rid(), kind: 'set', name: 'Raid Loot', endsAt: s.now + 3_600_000, oneEach: true, items: [{ item: 'Axe' }, { item: 'Bow' }] })).body;
    assert.match((await b.run('1', ['member'], 'loot open')).data.content, /🎲 \[Raid Loot\]\(<https:\/\/app\.example\/mnm\/\?panel=loot&loot=[\w-]+>\) · 2 items · closes <t:\d+:R>/);
    for (const i of set.list) await s.api(mem, 'POST', `loot/${set.id}/roll`, { itemId: i.id });
    assert.match((await b.run('1', ['member'], 'loot choose')).data.content, /don't have anything to pick/);
    await s.api(council, 'POST', `loot/${set.id}/close`);
    const ask = await b.run('1', ['member'], 'loot choose');
    assert.equal(ask.data.flags, 64);
    assert.match(ask.data.content, /on top for \*\*Axe\*\* and \*\*Bow\*\* in \*\*Raid Loot\*\*/);
    const buttons = ask.data.components[0].components;
    assert.deepEqual(buttons.map((x: any) => x.label), ['Axe', 'Bow']);
    assert.match((await b.post('2', ['member'], { type: 3, data: { custom_id: buttons[1].custom_id } })).data.content, /nothing to pick/);
    const picked = await b.post('1', ['member'], { type: 3, data: { custom_id: buttons[1].custom_id } });
    assert.equal(picked.type, 7);
    assert.match(picked.data.content, /You chose \*\*Bow\*\* from \*\*Raid Loot\*\*/);
    const now = (await s.api(mem, 'GET', `loot/${set.id}`)).body;
    assert.deepEqual([now.list[0].winners, now.list[1].winners.length], [[], 1]);
  });
});
