import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { exactCoin, parseCoin } from '../../src/app/guild/shared/money.ts';
import { PERMISSIONS } from '../../src/app/guild/shared/types.ts';
import { ROLES_FRESH_MS, ROLES_STALE_MS } from '../src/members.ts';
import { guildSql } from '../src/setup.ts';
import { TestServer } from './support.ts';

const sale = (s: TestServer, more = {}) => ({ requestId: s.rid(), kind: 'sold', item: 'Iron Ore', quantity: 3, totalCopper: 23_512, ...more });

describe('money', () => {
  test('exact both ways', () => {
    for (const [text, copper] of [['2g 35s 12c', 23_512], ['1p4g', 1_040_000], ['1.5g', 15_000], ['0c', 0], ['1,200g', 12_000_000]] as const) assert.equal(parseCoin(text), copper, text);
    assert.equal(exactCoin(1_023_512), '1p 2g 35s 12c');
    assert.equal(exactCoin(0), '0c');
  });
  test('refuses anything unclear', () => {
    for (const bad of ['', '5', '2g 5', 'g', '-5g', '1g 2g', '0.5c', '5x', '9999999999p']) assert.equal(parseCoin(bad), null, bad);
  });
});

describe('sign-in', () => {
  test('a member gets a session; what they may do follows their rank', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['veteran', 'something-else'], 'Alice');
    const me = (await (await s.send('GET', '/api/me', { token: t })).json()) as any;
    assert.deepEqual(me.guilds[0].permissions, ['sales.view', 'sales.add', 'bank.view', 'timers.use', 'crafters.view', 'crafters.edit', 'requests.add', 'notes.edit', 'players.add', 'loot.roll', 'wishlist.use']);
    // The name in the guild's server, not the Discord account's; a new nickname is picked up at the next check.
    assert.deepEqual([me.name, me.guilds[0].memberName], ['user1', 'Alice']);
    s.discord.set('1', { roles: ['veteran'], nick: 'Alicia' });
    s.now += ROLES_FRESH_MS + 1;
    assert.equal(((await (await s.send('GET', '/api/me', { token: t })).json()) as any).guilds[0].memberName, 'Alicia');
    const o = await s.signIn('2', ['captain']);
    const officer = (await (await s.send('GET', '/api/me', { token: o })).json()) as any;
    assert.ok(officer.guilds[0].permissions.includes('bank.edit') && !officer.guilds[0].permissions.includes('notes.leaders'));
    const l = await s.signIn('3', ['council']);
    const leader = (await (await s.send('GET', '/api/me', { token: l })).json()) as any;
    assert.deepEqual(leader.guilds[0].permissions, [...PERMISSIONS]);
  });

  test('someone outside the guild, or without a listed rank, is turned away and not recorded', async () => {
    const s = new TestServer();
    assert.match((await s.login('9')).location, /#guild-error=not-member$/);
    s.discord.set('8', { roles: ['some-other-role'] });
    assert.match((await s.login('8')).location, /#guild-error=not-member$/);
    for (const t of ['members', 'sessions', 'login_codes']) assert.equal(s.d1.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get()!['n'], 0, t);
  });

  test('the one-time code works once, only for the browser that started, and only for a minute', async () => {
    const s = new TestServer();
    s.discord.set('1', { roles: ['member'] });
    const code = (l: string) => /guild-code=([\w-]+)/.exec(l)![1];
    const swap = (c: string, verifier: string) => s.send('POST', '/auth/exchange', { body: { code: c, verifier } });

    const a = await s.login('1');
    assert.equal((await swap(code(a.location), a.verifier)).status, 200);
    assert.equal((await swap(code(a.location), a.verifier)).status, 401);
    const b = await s.login('1');
    assert.equal((await swap(code(b.location), a.verifier)).status, 401);
    const c = await s.login('1');
    s.now += 61_000;
    assert.equal((await swap(code(c.location), c.verifier)).status, 401);
  });

  test('a made-up or old state is refused', async () => {
    const s = new TestServer();
    s.discord.set('1', { roles: ['member'] });
    const start = await s.send('GET', `/auth/discord/start?challenge=${'a'.repeat(43)}`);
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const back = async (st: string) => (await s.send('GET', `/auth/discord/callback?code=good-1&state=${encodeURIComponent(st)}`)).headers.get('location');
    assert.match((await back('abc.def'))!, /expired/);
    assert.match((await back(state.slice(0, -3) + 'AAA'))!, /expired/);
    s.now += 11 * 60_000;
    assert.match((await back(state))!, /expired/);
  });

  test('sessions end: signed out, or after a week; the token itself is never stored', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member']);
    const other = await s.signIn('1', ['member']);
    assert.ok(!JSON.stringify(s.d1.db.prepare('SELECT * FROM sessions').all()).includes(t));
    await s.send('POST', '/api/sign-out', { token: t });
    assert.equal((await s.send('GET', '/api/me', { token: t })).status, 401);
    assert.equal((await s.send('GET', '/api/me', { token: other })).status, 200);
    s.now += 7 * 24 * 3_600_000 + 1;
    assert.equal((await s.send('GET', '/api/me', { token: other })).status, 401);
  });

  test('pretend sign-in only with the local switch, and only on localhost', async () => {
    const body = { name: 'Dev', guild: 'demo', roles: ['council'] };
    const off = new TestServer();
    assert.equal((await off.send('POST', '/auth/dev', { body, host: 'http://localhost:8787' })).status, 404);
    const on = new TestServer({ DEV_LOGIN: '1' });
    assert.equal((await on.send('POST', '/auth/dev', { body })).status, 404);
    assert.equal((await on.send('POST', '/auth/dev', { body, host: 'http://localhost:8787' })).status, 200);
  });
});

describe('rank changes', () => {
  test('losing the rank, or leaving, ends access at the next check', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member']);
    const before = s.lookups;
    assert.equal((await s.api(t, 'GET', 'sales')).status, 200);
    assert.equal(s.lookups, before); // checked moments ago
    s.discord.set('1', { roles: [] });
    s.now += ROLES_FRESH_MS + 1;
    assert.equal((await s.api(t, 'GET', 'sales')).status, 403);
    s.discord.set('1', { roles: ['member'] });
    s.now += ROLES_FRESH_MS + 1;
    assert.equal((await s.api(t, 'GET', 'sales')).status, 200);
    s.discord.set('1', null);
    s.now += ROLES_FRESH_MS + 1;
    assert.equal((await s.api(t, 'GET', 'sales')).status, 403);
  });

  test('while Discord is down, a recent check will do, then nothing', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member']);
    s.discord.set('1', 'down');
    s.now += ROLES_FRESH_MS + 1;
    assert.equal((await s.api(t, 'GET', 'sales')).status, 200);
    s.now += ROLES_STALE_MS;
    assert.equal((await s.api(t, 'GET', 'sales')).status, 503);
  });
});

describe('who may do what', () => {
  test('every request, for each rank', async () => {
    const s = new TestServer();
    const council = await s.signIn('1', ['council']);
    const entered = (await s.api(council, 'POST', 'sales', sale(s))).body;
    const loc = (await s.api(council, 'POST', 'bank/locations', { name: 'Vault' })).body;
    await s.api(council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item: 'Silk', count: 100, locationId: loc.id });

    const everyone: [string, string, unknown?][] = [
      ['GET', 'sales'],
      ['GET', `sales/${entered.id}`],
      ['POST', 'sales', () => sale(s)],
      ['GET', 'members'],
      ['GET', 'items'],
      ['GET', 'bank'],
      ['GET', 'bank/moves'],
    ];
    const officersOnly: [string, string, unknown?][] = [
      ['GET', 'sales?removed=1'],
      ['PATCH', `sales/${entered.id}`, () => ({ version: s.d1.db.prepare('SELECT version v FROM sales WHERE id = ?').get(entered.id)!['v'], note: 'x' })],
      ['GET', `sales/${entered.id}/history`],
      ['POST', `sales/${entered.id}/remove`],
      ['POST', `sales/${entered.id}/restore`],
      ...(['add', 'remove', 'set'] as const).map((action): [string, string, unknown] => ['POST', 'bank/moves', () => ({ requestId: s.rid(), action, item: 'Silk', count: 1, locationId: loc.id })]),
      ['POST', 'bank/locations', () => ({ name: s.rid() })],
      ['PATCH', `bank/locations/${loc.id}`, () => ({ name: s.rid() })],
    ];
    const run = async (token: string, [m, p, b]: [string, string, unknown?]) => (await s.api(token, m, p, typeof b === 'function' ? b() : b)).status;
    for (const [i, rank] of ['member', 'veteran', 'captain', 'council'].entries()) {
      const t = await s.signIn(`2${i}`, [rank]);
      for (const r of everyone) assert.ok((await run(t, r)) < 300, `${rank} ${r[0]} ${r[1]}`);
      const officer = rank === 'captain' || rank === 'council';
      for (const r of officersOnly) {
        const status = await run(t, r);
        if (officer) assert.ok(status < 300, `${rank} ${r[0]} ${r[1]}: ${status}`);
        else assert.equal(status, 403, `${rank} ${r[0]} ${r[1]}`);
      }
    }
    assert.equal((await s.api('', 'GET', 'sales')).status, 401);
  });

  test("another guild's data is out of reach, even with its ids", async () => {
    const s = new TestServer();
    s.d1.db.exec(guildSql({ id: 'rivals', name: 'Rivals', discordServerId: '200', roles: [{ id: 'rival', rank: 'officer' }] }, s.now));
    const ours = await s.signIn('1', ['council']);
    const entered = (await s.api(ours, 'POST', 'sales', sale(s))).body;
    const loc = (await s.api(ours, 'POST', 'bank/locations', { name: 'Vault' })).body;
    await s.api(ours, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item: 'Silk', count: 5, locationId: loc.id });

    const theirs = await s.signIn('2', ['rival']);
    assert.equal((await s.api(theirs, 'GET', 'sales')).status, 403);
    assert.equal((await s.api(theirs, 'GET', 'bank', undefined, 'no-such-guild')).status, 403);
    assert.equal((await s.api(theirs, 'GET', `sales/${entered.id}`, undefined, 'rivals')).status, 404);
    assert.equal((await s.api(theirs, 'POST', `sales/${entered.id}/remove`, {}, 'rivals')).status, 404);
    assert.equal((await s.api(theirs, 'POST', 'sales', sale(s, { memberId: entered.member.id }), 'rivals')).status, 400);
    assert.equal((await s.api(theirs, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item: 'Silk', count: 5, locationId: loc.id }, 'rivals')).status, 400);
    assert.deepEqual((await s.api(theirs, 'GET', 'bank', undefined, 'rivals')).body, { locations: [], stock: [], items: [], last: null });
    assert.equal((await s.api(ours, 'GET', 'bank')).body.stock[0].count, 5);
  });
});

describe('sales', () => {
  test('entered, listed, filtered and totalled', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member'], 'Alice');
    await s.api(t, 'POST', 'sales', sale(s, { note: '  two   spaces ', happenedAt: s.now - 5000 }));
    await s.api(t, 'POST', 'sales', sale(s, { kind: 'bought', item: 'iron ore', totalCopper: 100 }));
    await s.api(t, 'POST', 'sales', sale(s, { item: '100%_Silk' }));
    const all = (await s.api(t, 'GET', 'sales')).body;
    assert.equal(all.sales.length, 3);
    assert.deepEqual(all.totals, { sold: { count: 2, copper: 47_024 }, bought: { count: 1, copper: 100 } });
    const ore = (await s.api(t, 'GET', 'sales?item=IRON')).body.sales;
    assert.deepEqual(ore.map((x: any) => x.item), ['Iron Ore', 'Iron Ore']); // one item, as first written
    assert.equal(ore[1].note, 'two spaces');
    assert.equal(ore[0].member.name, 'Alice');
    assert.equal((await s.api(t, 'GET', 'sales?item=%25_')).body.sales.length, 1); // typed % and _ are just text
    assert.equal((await s.api(t, 'GET', 'sales?kind=bought')).body.sales.length, 1);
  });

  test('pages never skip or repeat', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member']);
    for (let i = 0; i < 120; i++) await s.api(t, 'POST', 'sales', sale(s, { happenedAt: s.now - (i % 3) }));
    const seen = new Set<string>();
    let cursor = '';
    let pages = 0;
    do {
      const p = (await s.api(t, 'GET', `sales${cursor && `?cursor=${cursor}`}`)).body;
      for (const x of p.sales) seen.add(x.id);
      assert.equal(p.totals.sold.count, 120);
      cursor = p.next;
      pages++;
    } while (cursor);
    assert.deepEqual([seen.size, pages], [120, 3]);
  });

  test('a double click enters it once', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member']);
    const one = sale(s);
    const [a, b] = await Promise.all([s.api(t, 'POST', 'sales', one), s.api(t, 'POST', 'sales', one)]);
    assert.equal(a.body.id, b.body.id);
    assert.equal((await s.api(t, 'GET', 'sales')).body.sales.length, 1);
    // Changed after a first try that did get through: refused, not quietly dropped.
    assert.equal((await s.api(t, 'POST', 'sales', { ...one, quantity: 9 })).status, 409);
    const other = await s.signIn('2', ['member']);
    assert.equal((await s.api(other, 'POST', 'sales', one)).status, 409);
  });

  test('bad entries are refused with a reason', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member']);
    for (const bad of [{ kind: 'stole' }, { item: '  ' }, { item: 'x'.repeat(81) }, { quantity: 0 }, { quantity: 1.5 }, { quantity: '3' }, { totalCopper: -1 }, { totalCopper: null }, { note: 'x'.repeat(301) }, { note: 5 }, { happenedAt: s.now + 48 * 3_600_000 }, { requestId: '' }]) {
      const r = await s.api(t, 'POST', 'sales', sale(s, bad));
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.ok(r.body.message);
    }
    assert.equal((await s.send('POST', '/api/guilds/demo/sales', { token: t, body: 'not json' })).status, 400);
    assert.equal((await s.send('POST', '/api/guilds/demo/sales', { token: t, body: `{"x":"${'y'.repeat(70_000)}"}` })).status, 413);
  });

  test('only officers enter a sale for someone else', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member'], 'Alice');
    const o = await s.signIn('2', ['captain'], 'Cap');
    const alice = (await s.api(o, 'GET', 'members')).body.find((m: any) => m.name === 'Alice').id;
    const cap = (await s.api(o, 'GET', 'members')).body.find((m: any) => m.name === 'Cap').id;
    assert.equal((await s.api(t, 'POST', 'sales', sale(s, { memberId: cap }))).status, 403);
    const made = (await s.api(o, 'POST', 'sales', sale(s, { memberId: alice }))).body;
    assert.deepEqual([made.member.name, made.createdBy.name], ['Alice', 'Cap']);
    assert.equal((await s.api(t, 'POST', `sales/${made.id}/undo`)).status, 403); // Alice didn't enter it
  });

  test('undo is for your own; it hides, and an officer can restore it', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['veteran']);
    const other = await s.signIn('2', ['member']);
    const o = await s.signIn('3', ['council']);
    const { id } = (await s.api(t, 'POST', 'sales', sale(s))).body;
    assert.equal((await s.api(other, 'POST', `sales/${id}/undo`)).status, 403);
    assert.equal((await s.api(t, 'POST', `sales/${id}/undo`)).body.removed.how, 'undo');
    assert.equal((await s.api(t, 'POST', `sales/${id}/undo`)).status, 200); // again: nothing more happens
    assert.equal((await s.api(t, 'GET', 'sales')).body.sales.length, 0);
    assert.equal((await s.api(other, 'GET', `sales/${id}`)).status, 404);
    assert.equal((await s.api(o, 'GET', 'sales?removed=1')).body.sales.length, 1);
    assert.equal((await s.api(o, 'POST', `sales/${id}/restore`)).body.removed, null);
    assert.equal((await s.api(t, 'GET', 'sales')).body.sales.length, 1);
    assert.deepEqual((await s.api(o, 'GET', `sales/${id}/history`)).body.map((h: any) => h.action), ['restore', 'undo']);
  });

  test('an edit keeps the old values, and two people editing at once is caught', async () => {
    const s = new TestServer();
    const o = await s.signIn('1', ['captain'], 'Cap');
    const { id, version } = (await s.api(o, 'POST', 'sales', sale(s, { note: 'keep me' }))).body;
    const edited = (await s.api(o, 'PATCH', `sales/${id}`, { version, totalCopper: 500 })).body;
    assert.deepEqual([edited.totalCopper, edited.note, edited.quantity], [500, 'keep me', 3]);
    assert.equal((await s.api(o, 'PATCH', `sales/${id}`, { version, totalCopper: 900 })).status, 409);
    const history = (await s.api(o, 'GET', `sales/${id}/history`)).body;
    assert.equal(history.length, 1); // the refused one left no trace
    assert.deepEqual([history[0].by, history[0].before.totalCopper, history[0].after.totalCopper], ['Cap', 23_512, 500]);
  });
});

describe('bank', () => {
  async function bank() {
    const s = new TestServer();
    const o = await s.signIn('1', ['council'], 'Cap');
    const vault = (await s.api(o, 'POST', 'bank/locations', { name: 'Vault' })).body.id as string;
    const mule = (await s.api(o, 'POST', 'bank/locations', { name: 'Mule' })).body.id as string;
    const op = (action: string, count: number, more = {}) => s.api(o, 'POST', 'bank/moves', { requestId: s.rid(), action, item: 'Silk', count, locationId: vault, ...more });
    const counts = async () => Object.fromEntries((await s.api(o, 'GET', 'bank')).body.stock.map((x: any) => [x.locationId === vault ? 'vault' : 'mule', x.count]));
    const addsUp = () => {
      const wrong = s.d1.db
        .prepare('SELECT * FROM bank_stock s WHERE count <> (SELECT COALESCE(SUM(delta), 0) FROM bank_moves m WHERE m.item_id = s.item_id AND m.location_id = s.location_id)')
        .all();
      assert.deepEqual(wrong, []);
    };
    return { s, o, vault, mule, op, counts, addsUp };
  }

  test('add, remove, move and set, each with its history', async () => {
    const b = await bank();
    assert.equal((await b.op('add', 10, { reason: 'Raid loot' })).status, 201);
    await b.op('remove', 3);
    const moved = await b.op('move', 2, { toLocationId: b.mule });
    assert.deepEqual(moved.body.map((m: any) => [m.location, m.delta, m.before, m.after]), [['Vault', -2, 7, 5], ['Mule', 2, 0, 2]]);
    await b.op('set', 40, { expected: 5 });
    assert.deepEqual(await b.counts(), { vault: 40, mule: 2 });
    const { moves } = (await b.s.api(b.o, 'GET', 'bank/moves')).body;
    assert.deepEqual(moves.map((m: any) => [m.action, m.delta]), [['set', 35], ['move', 2], ['move', -2], ['remove', -3], ['add', 10]]);
    assert.deepEqual([moves[4].by, moves[4].reason, moves[4].memberId], ['Cap', 'Raid loot', undefined]);
    b.addsUp();
  });

  test('never below zero, and a refused change leaves nothing behind', async () => {
    const b = await bank();
    await b.op('add', 5);
    const refused: [any, number][] = [
      [await b.op('remove', 6), 409],
      [await b.op('move', 6, { toLocationId: b.mule }), 409],
      [await b.op('remove', 1, { item: 'Never Seen' }), 409],
      [await b.op('remove', 1, { locationId: b.mule }), 409],
      [await b.op('set', 9, { expected: 4 }), 409],
      [await b.op('add', 1, { locationId: 'nowhere' }), 400],
      [await b.op('move', 1, { toLocationId: 'nowhere' }), 400],
      [await b.op('move', 1, { toLocationId: b.vault }), 400],
      [await b.op('add', 0), 400],
    ];
    refused.forEach(([r, status], i) => assert.equal(r.status, status, `${i}: ${JSON.stringify(r.body)}`));
    assert.deepEqual(await b.counts(), { vault: 5 });
    assert.equal((await b.s.api(b.o, 'GET', 'bank/moves')).body.moves.length, 1);
    b.addsUp();
  });

  test('a double click counts once', async () => {
    const b = await bank();
    const requestId = b.s.rid();
    await Promise.all([b.op('add', 5, { requestId }), b.op('add', 5, { requestId }), b.op('add', 5, { requestId })]);
    assert.deepEqual(await b.counts(), { vault: 5 });
    for (const changed of [{ item: 'Wool' }, { locationId: b.mule }]) assert.equal((await b.op('add', 5, { requestId, ...changed })).status, 409);
    assert.equal((await b.op('add', 6, { requestId })).status, 409);
    assert.deepEqual(await b.counts(), { vault: 5 });
  });

  test('many changes at once still add up', async () => {
    const b = await bank();
    await b.op('add', 20);
    const r = await Promise.all(Array.from({ length: 30 }, () => b.op('remove', 1)));
    assert.equal(r.filter((x) => x.status === 201).length, 20);
    assert.deepEqual(await b.counts(), {});
    b.addsUp();
  });

  test('history cannot be rewritten', async () => {
    const b = await bank();
    await b.op('add', 5);
    assert.throws(() => b.s.d1.db.exec('UPDATE bank_moves SET delta = 1'), /permanent/);
    assert.throws(() => b.s.d1.db.exec('DELETE FROM bank_moves'), /permanent/);
    assert.throws(() => b.s.d1.db.exec('DELETE FROM audit_log'), /permanent/);
  });

  test('locations: same name once, renamed, put away only when empty', async () => {
    const b = await bank();
    assert.equal((await b.s.api(b.o, 'POST', 'bank/locations', { name: ' vault ' })).body.id, b.vault);
    assert.equal((await b.s.api(b.o, 'PATCH', `bank/locations/${b.mule}`, { name: 'VAULT' })).status, 409);
    assert.equal((await b.s.api(b.o, 'PATCH', `bank/locations/${b.mule}`, { name: 'Mule 2' })).status, 200);
    await b.op('add', 1);
    assert.equal((await b.s.api(b.o, 'DELETE', `bank/locations/${b.vault}`)).status, 409);
    await b.op('remove', 1);
    assert.equal((await b.s.api(b.o, 'DELETE', `bank/locations/${b.vault}`)).status, 200);
    assert.equal((await b.op('add', 1)).status, 400); // put away
    assert.equal((await b.s.api(b.o, 'POST', 'bank/locations', { name: 'Vault' })).body.id, b.vault); // back, history and all
    assert.equal((await b.op('add', 1)).status, 201);
  });
});

describe('browsers', () => {
  test('only the app may call it', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member']);
    const from = (origin: string, method = 'GET') => s.send(method, '/api/me', { token: method === 'GET' ? t : undefined, headers: { origin } });
    const good = await from('https://app.example');
    assert.equal(good.headers.get('access-control-allow-origin'), 'https://app.example');
    assert.equal(good.headers.get('cache-control'), 'no-store');
    const bad = await from('https://evil.example');
    assert.deepEqual([bad.status, bad.headers.get('access-control-allow-origin')], [403, null]);
    assert.equal((await from('https://app.example', 'OPTIONS')).status, 204);
    assert.equal((await from('https://app.example.evil.example', 'OPTIONS')).status, 403);
  });

  test('a fault tells the caller nothing about the inside', async () => {
    const s = new TestServer();
    const t = await s.signIn('1', ['member']);
    s.d1.db.exec('ALTER TABLE sales RENAME TO gone');
    const error = console.error;
    console.error = () => {};
    const r = await s.api(t, 'GET', 'sales');
    console.error = error;
    assert.equal(r.status, 500);
    assert.doesNotMatch(JSON.stringify(r.body), /table|sql/i);
  });
});
