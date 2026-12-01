import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { collectItems, updateSql } from '../src/item-build.ts';
import { guildSql } from '../src/setup.ts';
import { TestServer } from './support.ts';

const MIN = 60_000;
const ranks = async (s: TestServer) => ({
  council: await s.signIn('1', ['council'], 'Council'),
  captain: await s.signIn('2', ['captain'], 'Captain'),
  veteran: await s.signIn('3', ['veteran'], 'Vet'),
  member: await s.signIn('4', ['member'], 'Mem'),
});
const pulse = async (s: TestServer, t: string) => (await s.api(t, 'GET', 'pulse')).body;

describe('checking in', () => {
  test('says what changed, and nothing else moves', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const before = await pulse(s, r.member);
    assert.equal(before.now, s.now);
    assert.equal(before.memberName, 'Mem');
    await s.api(r.member, 'POST', 'sales', { requestId: s.rid(), kind: 'sold', item: 'Wool', quantity: 1, totalCopper: 1 });
    const after = await pulse(s, r.council);
    assert.equal(after.revs.sales, (before.revs.sales ?? 0) + 1);
    assert.equal(after.revs.bank, before.revs.bank);
    await s.api(r.council, 'POST', 'bank/locations', { name: 'Vault' });
    assert.equal((await pulse(s, r.member)).revs.bank, 1);
    assert.equal((await pulse(s, r.member)).revs.sales, after.revs.sales);
  });

  test("another guild's changes and timers stay there", async () => {
    const s = new TestServer();
    s.d1.db.exec(guildSql({ id: 'rivals', name: 'Rivals', discordServerId: '200', roles: [{ id: 'rival', rank: 'leader' }] }, s.now));
    const r = await ranks(s);
    const t = (await s.api(r.member, 'POST', 'timers', { requestId: s.rid(), kind: 'timer', name: 'A', durationMs: MIN })).body;
    const n = (await s.api(r.member, 'POST', 'notes', { requestId: s.rid(), scope: 'all', title: 'N', body: 'x' })).body;
    const c = (await s.api(r.member, 'POST', 'crafters', { requestId: s.rid(), name: 'C' })).body;
    const vault = (await s.api(r.council, 'POST', 'bank/locations', { name: 'Vault' })).body.id;
    await s.api(r.council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item: 'Wool', count: 1, locationId: vault });
    const q = (await s.api(r.member, 'POST', 'requests', { requestId: s.rid(), item: 'Wool', count: 1 })).body;
    assert.ok(q.id);
    const rival = await s.signIn('9', ['rival']);
    const there = (m: string, p: string, b?: unknown) => s.api(rival, m, p, b, 'rivals').then((x) => x.status);
    assert.deepEqual((await s.api(rival, 'GET', 'pulse', undefined, 'rivals')).body.timers, []);
    assert.deepEqual((await s.api(rival, 'GET', 'pulse', undefined, 'rivals')).body.revs, {});
    for (const [m, p, b] of [
      ['POST', `timers/${t.id}/op`, { op: 'start' }],
      ['DELETE', `timers/${t.id}`],
      ['GET', `notes/${n.id}`],
      ['PATCH', `notes/${n.id}`, { version: 1, body: 'y' }],
      ['GET', `notes/${n.id}/history`],
      ['PATCH', `crafters/${c.id}`, { version: 1, note: 'y' }],
      ['DELETE', `crafters/${c.id}`],
      ['POST', `requests/${q.id}/decide`, { decision: 'approved' }],
    ] as [string, string, unknown?][]) assert.equal(await there(m, p, b), 404, `${m} ${p}`);
    assert.equal((await s.api(rival, 'GET', 'pulse')).status, 403);
  });
});

describe('shared timers', () => {
  const share = async (s: TestServer, t: string, more = {}) => (await s.api(t, 'POST', 'timers', { requestId: s.rid(), kind: 'timer', name: 'Grimfang', durationMs: 6 * MIN, ...more })).body;

  test('everyone sees it, and may work it while it is open', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const t = await share(s, r.member);
    assert.equal(t.open, true); // by default
    for (const who of Object.values(r)) assert.equal((await pulse(s, who)).timers[0].name, 'Grimfang');
    const op = async (who: string, o: object) => (await s.api(who, 'POST', `timers/${t.id}/op`, o)).body;
    assert.equal((await op(r.veteran, { op: 'start' })).endsAt, s.now + 6 * MIN);
    s.now += MIN;
    const paused = await op(r.captain, { op: 'pause' });
    assert.deepEqual([paused.endsAt, paused.pausedMs, paused.updatedBy], [null, 5 * MIN, 'Captain']);
    s.now += 10 * MIN;
    assert.equal((await op(r.veteran, { op: 'adjust', ms: -MIN })).pausedMs, 4 * MIN);
    assert.equal((await op(r.veteran, { op: 'resume' })).endsAt, s.now + 4 * MIN);
    assert.equal((await op(r.veteran, { op: 'left', ms: 30_000 })).endsAt, s.now + 30_000);
    assert.equal((await op(r.veteran, { op: 'adjust', ms: -MIN })).endsAt, s.now); // never in the past
    assert.deepEqual(await op(r.veteran, { op: 'reset' }).then((x) => [x.endsAt, x.pausedMs]), [null, null]);
    for (const bad of [{ op: 'explode' }, { op: 'adjust' }, { op: 'left', ms: 0 }, { op: 'left', ms: 1e12 }, { op: 'ph', requestId: s.rid() }]) assert.equal((await s.api(r.veteran, 'POST', `timers/${t.id}/op`, bad)).status, 400, JSON.stringify(bad));
  });

  test('closed: only its owner, officers included; but an officer can stop sharing it', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const t = await share(s, r.member, { open: false });
    for (const who of [r.council, r.captain, r.veteran]) assert.equal((await s.api(who, 'POST', `timers/${t.id}/op`, { op: 'start' })).status, 403);
    assert.equal((await s.api(r.member, 'POST', `timers/${t.id}/op`, { op: 'start' })).status, 200);
    for (const who of [r.council, r.veteran]) assert.equal((await s.api(who, 'PATCH', `timers/${t.id}`, { open: true })).status, 403);
    assert.equal((await s.api(r.member, 'PATCH', `timers/${t.id}`, { open: true })).body.open, true);
    assert.equal((await s.api(r.veteran, 'POST', `timers/${t.id}/op`, { op: 'reset' })).status, 200);
    assert.equal((await s.api(r.veteran, 'DELETE', `timers/${t.id}`)).status, 403);
    assert.equal((await s.api(r.captain, 'DELETE', `timers/${t.id}`)).status, 200);
    assert.deepEqual((await pulse(s, r.member)).timers, []);
    assert.equal((await s.api(r.member, 'POST', `timers/${t.id}/op`, { op: 'start' })).status, 404);
  });

  test("the owner's own copy: an old one never overwrites what others did since", async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const t = await share(s, r.member);
    const mine = { name: 'Grimfang', durationMs: 6 * MIN, endsAt: null, pausedMs: null, repeat: false, warnMs: 30_000, ph: 0, named: 0, phSince: 0 };
    const saved = await s.api(r.member, 'PATCH', `timers/${t.id}`, { version: t.version, ...mine });
    assert.deepEqual([saved.status, saved.body.warnMs], [200, 30_000]);
    await s.api(r.veteran, 'POST', `timers/${t.id}/op`, { op: 'start' });
    assert.equal((await s.api(r.member, 'PATCH', `timers/${t.id}`, { version: saved.body.version, ...mine })).status, 409);
    assert.ok((await pulse(s, r.member)).timers[0].endsAt);
    assert.equal((await s.api(r.veteran, 'PATCH', `timers/${t.id}`, { version: 3, ...mine })).status, 403);
    for (const bad of [{ durationMs: 0 }, { endsAt: s.now + 1, pausedMs: 5 }, { name: '' }, { ph: -1 }, { endsAt: s.now + 30 * 24 * 60 * MIN }]) assert.equal((await s.api(r.member, 'PATCH', `timers/${t.id}`, { version: 3, ...mine, ...bad })).status, 400, JSON.stringify(bad));
  });

  test('kills: counted once each, restart the countdown, and reach only the owner’s log', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const t = await share(s, r.member, { kind: 'camp', ph: 4, named: 1, phSince: 2 });
    const one = { op: 'ph', requestId: s.rid() };
    await Promise.all([s.api(r.veteran, 'POST', `timers/${t.id}/op`, one), s.api(r.veteran, 'POST', `timers/${t.id}/op`, one)]);
    // Different people at once: both count.
    await Promise.all([s.api(r.captain, 'POST', `timers/${t.id}/op`, { op: 'ph', requestId: s.rid() }), s.api(r.council, 'POST', `timers/${t.id}/op`, { op: 'ph', requestId: s.rid() })]);
    const now = (await pulse(s, r.member)).timers[0];
    assert.deepEqual([now.ph, now.named, now.phSince, now.endsAt], [7, 1, 5, s.now + 6 * MIN]);
    assert.deepEqual(now.kills.map((k: any) => k.type), ['ph', 'ph', 'ph']);
    // Even by one person, in the very same millisecond.
    s.d1.overlap = true;
    const burst = await Promise.all(Array.from({ length: 4 }, () => s.api(r.veteran, 'POST', `timers/${t.id}/op`, { op: 'ph', requestId: s.rid() })));
    const ok = burst.filter((x) => x.status === 200).length;
    assert.ok(ok >= 2);
    const busy = (await pulse(s, r.member)).timers[0];
    assert.deepEqual([busy.ph, busy.kills.length], [7 + ok, 3 + ok]);
    await s.api(r.veteran, 'POST', `timers/${t.id}/op`, { op: 'named', requestId: s.rid() });
    const after = (await pulse(s, r.member)).timers[0];
    assert.deepEqual([after.named, after.phSince, after.kills.at(-1).type], [2, 0, 'named']);
    assert.equal((await pulse(s, r.veteran)).timers[0].kills, undefined);
  });

  test('a double click shares once', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const body = { requestId: s.rid(), kind: 'timer', name: 'A', durationMs: MIN };
    const [a, b] = await Promise.all([s.api(r.member, 'POST', 'timers', body), s.api(r.member, 'POST', 'timers', body)]);
    assert.equal(a.body.id, b.body.id);
    assert.equal((await pulse(s, r.member)).timers.length, 1);
  });
});

describe('crafters', () => {
  const items = [{ item: 'Tarnished Dagger', featured: true, note: 'Cheap', skill: 'Smithing', trivial: 20, recipe: [{ text: 'Rusty Dagger', qty: 1 }] }];

  test('members keep their own; officers anyone’s', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const mine = (await s.api(r.member, 'POST', 'crafters', { requestId: s.rid(), name: 'Forgehand', skills: [{ skill: 'Smithing', level: 120 }], items })).body;
    assert.deepEqual([mine.member.name, mine.skills[0].level, mine.items[0].recipe[0].text], ['Mem', 120, 'Rusty Dagger']);
    assert.equal((await s.api(r.veteran, 'GET', 'crafters')).body.length, 1);
    assert.equal((await s.api(r.veteran, 'PATCH', `crafters/${mine.id}`, { version: 1, note: 'mine now' })).status, 403);
    assert.equal((await s.api(r.veteran, 'DELETE', `crafters/${mine.id}`)).status, 403);
    const up = await s.api(r.member, 'PATCH', `crafters/${mine.id}`, { version: 1, skills: [{ skill: 'Smithing', level: 130 }] });
    assert.deepEqual([up.body.skills[0].level, up.body.items.length], [130, 1]); // the rest is kept
    assert.equal((await s.api(r.captain, 'PATCH', `crafters/${mine.id}`, { version: 1, note: 'old copy' })).status, 409);
    assert.equal((await s.api(r.captain, 'PATCH', `crafters/${mine.id}`, { version: 2, note: 'ok' })).status, 200);
    assert.equal((await s.api(r.captain, 'DELETE', `crafters/${mine.id}`)).status, 200);
    assert.deepEqual((await s.api(r.member, 'GET', 'crafters')).body, []);
  });

  test('only officers enter one for somebody else, or for nobody yet', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const vet = (await s.api(r.council, 'GET', 'members')).body.find((m: any) => m.name === 'Vet').id;
    const add = (who: string, memberId: unknown) => s.api(who, 'POST', 'crafters', { requestId: s.rid(), name: 'X', memberId });
    assert.equal((await add(r.member, vet)).status, 403);
    assert.equal((await add(r.member, null)).status, 403);
    assert.equal((await add(r.captain, vet)).body.member.name, 'Vet');
    const nobody = (await add(r.captain, null)).body;
    assert.equal(nobody.member, null);
    assert.equal((await s.api(r.captain, 'PATCH', `crafters/${nobody.id}`, { version: 1, memberId: vet })).body.member.name, 'Vet');
    // Handing your own to someone else needs an officer too.
    const own = (await add(r.member, undefined)).body;
    assert.equal((await s.api(r.member, 'PATCH', `crafters/${own.id}`, { version: 1, memberId: vet })).status, 403);
  });

  test('bad entries are refused', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    for (const bad of [
      { name: '' },
      { skills: 'Smithing' },
      { skills: [{ skill: 'Smithing', level: -1 }] },
      { skills: [{ skill: 'A', level: 1 }, { skill: 'a', level: 2 }] },
      { skills: Array.from({ length: 21 }, (_, i) => ({ skill: `S${i}`, level: 1 })) },
      { items: [{ item: '' }] },
      { items: [{ item: 'A' }, { item: ' a ' }] },
      { items: [{ item: 'A', recipe: [{ text: 'x', qty: 0 }] }] },
      { items: [null] },
    ]) assert.equal((await s.api(r.member, 'POST', 'crafters', { requestId: s.rid(), name: 'X', ...bad })).status, 400, JSON.stringify(bad).slice(0, 80));
  });

  test('recipes come from the item databases', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const wtc = { items: [{ name: 'Tarnished Dagger', crafted: 'Smithing (trivial 20)', recipes: [{ skill: 'Smithing', trivial: '20', station: 'Anvil', yield_min: 1, ingredients: [{ name: 'Rusty Dagger', qty: 1 }, { name: 'Stone', qty: 2, alternative: true }, { name: null }] }, { skill: 'X', ingredients: [] }] }] };
    s.d1.db.exec(updateSql(new Map(), collectItems({ auctions: {}, ea: {}, wtc })).sql.join('\n'));
    assert.deepEqual((await s.api(r.member, 'GET', 'recipes?item=tarnished%20DAGGER')).body, [{ skill: 'Smithing', trivial: 20, station: 'Anvil', makes: 1, items: [{ name: 'Rusty Dagger', qty: 1 }, { name: 'Stone', qty: 2, alternative: true }] }]);
    assert.deepEqual((await s.api(r.member, 'GET', 'recipes?item=nothing')).body, []);
  });
});

describe('bank requests', () => {
  const HOOK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789';
  async function setup(env = {}) {
    const s = new TestServer(env);
    const r = await ranks(s);
    const vault = (await s.api(r.council, 'POST', 'bank/locations', { name: 'Vault' })).body.id;
    await s.api(r.council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item: 'Silk', count: 10, locationId: vault });
    const ask = async (who: string, more = {}) => (await s.api(who, 'POST', 'requests', { requestId: s.rid(), item: 'silk', count: 4, ...more })).body;
    const stock = async () => (await s.api(r.council, 'GET', 'bank')).body.stock[0]?.count ?? 0;
    return { s, r, vault, ask, stock };
  }

  test('members see their own; Captains and Council see and answer everyone’s', async () => {
    const { s, r, ask } = await setup();
    const a = await ask(r.member);
    await ask(r.veteran);
    const seen = async (t: string) => (await s.api(t, 'GET', 'requests')).body.map((x: any) => x.member.name);
    assert.deepEqual(await seen(r.member), ['Mem']);
    assert.deepEqual((await seen(r.captain)).sort(), ['Mem', 'Vet']);
    assert.deepEqual([(await pulse(s, r.member)).openRequests, (await pulse(s, r.council)).openRequests], [1, 2]);
    for (const who of [r.member, r.veteran]) assert.equal((await s.api(who, 'POST', `requests/${a.id}/decide`, { decision: 'approved' })).status, 403);
    assert.equal((await s.api(r.veteran, 'POST', `requests/${a.id}/cancel`)).status, 404); // not theirs: not there
    const no = (await s.api(r.captain, 'POST', `requests/${a.id}/decide`, { decision: 'declined', reply: 'Saving it for raids' })).body;
    assert.deepEqual([no.status, no.reply, no.decidedBy], ['declined', 'Saving it for raids', 'Captain']);
    assert.equal((await s.api(r.member, 'POST', `requests/${a.id}/cancel`)).status, 409);
    assert.equal((await s.api(r.council, 'POST', `requests/${a.id}/decide`, { decision: 'approved' })).status, 409);
  });

  test('approving can take it out of the bank: once, and only if it is there', async () => {
    const { s, r, vault, ask, stock } = await setup();
    const a = await ask(r.member);
    await Promise.all([r.captain, r.council, r.captain].map((t) => s.api(t, 'POST', `requests/${a.id}/decide`, { decision: 'approved', locationId: vault })));
    assert.equal(await stock(), 6);
    assert.equal((await s.api(r.member, 'GET', 'requests')).body[0].status, 'approved');
    const move = (await s.api(r.council, 'GET', 'bank/moves')).body.moves[0];
    assert.deepEqual([move.delta, move.reason], [-4, 'Request by Mem']);
    const given = await ask(r.member, { count: 1 });
    const much = await ask(r.member, { count: 6 });
    await s.api(r.council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'remove', item: 'Silk', count: 2, locationId: vault }); // gone since it was asked for
    assert.equal((await s.api(r.captain, 'POST', `requests/${much.id}/decide`, { decision: 'approved', locationId: vault })).status, 409);
    assert.equal((await s.api(r.member, 'GET', 'requests')).body.find((x: any) => x.id === much.id).status, 'open');
    assert.equal((await s.api(r.captain, 'POST', `requests/${much.id}/decide`, { decision: 'approved', locationId: vault, count: 4 })).status, 200); // part of it
    assert.equal(await stock(), 0);
    assert.equal((await s.api(r.captain, 'POST', `requests/${given.id}/decide`, { decision: 'approved' })).status, 200); // no withdrawal
  });

  test('only what the bank has can be asked for, and no more than it has', async () => {
    const { s, r, vault } = await setup();
    const post = (more: object) => s.api(r.member, 'POST', 'requests', { requestId: s.rid(), item: 'Silk', count: 1, ...more });
    assert.match((await post({ item: 'Wool' })).body.message, /The bank has no Wool/);
    await s.api(r.member, 'POST', 'sales', { requestId: s.rid(), kind: 'sold', item: 'Wool', quantity: 1, totalCopper: 1 });
    assert.equal((await post({ item: 'Wool' })).status, 409); // known to the guild, but not in the bank
    assert.match((await post({ count: 11 })).body.message, /only has 10 Silk/);
    // Counted across every location, however it's typed.
    const chest = (await s.api(r.council, 'POST', 'bank/locations', { name: 'Chest' })).body.id;
    await s.api(r.council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item: 'Silk', count: 5, locationId: chest });
    const body = { requestId: s.rid(), item: ' SILK ', count: 15 };
    const a = await s.api(r.member, 'POST', 'requests', body);
    assert.deepEqual([a.status, a.body.item], [201, 'Silk']);
    for (const [l, count] of [[vault, 10], [chest, 5]]) await s.api(r.council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'remove', item: 'Silk', count, locationId: l });
    assert.equal((await post({})).status, 409); // all gone
    assert.equal((await s.api(r.member, 'POST', 'requests', body)).body.id, a.body.id); // sent again: the same request
    assert.equal((await s.api(r.veteran, 'POST', 'requests', body)).status, 409);
  });

  test('Council and Captains are told in Discord, once, and nobody else is mentioned', async () => {
    const { s, r, ask } = await setup({ WEBHOOK_REQUESTS_DEMO: HOOK } as object);
    s.d1.db.exec("UPDATE guild_permissions SET role_id = '111111111111111111' WHERE role_id = 'council'; UPDATE guild_permissions SET role_id = '222222222222222222' WHERE role_id = 'captain'");
    const body = { requestId: s.rid(), item: 'Silk', count: 4, note: '@everyone <@&999> **now**' };
    await Promise.all([s.api(r.member, 'POST', 'requests', body), s.api(r.member, 'POST', 'requests', body)]);
    await s.settle();
    assert.equal(s.posts.length, 1);
    const [p] = s.posts;
    assert.equal(p.url, HOOK);
    assert.deepEqual([p.allowed_mentions.parse, p.allowed_mentions.roles.sort()], [[], ['111111111111111111', '222222222222222222']]);
    assert.match(p.content, /^<@&\d+> <@&\d+> .*\*\*Mem\*\* asks for \*\*4× Silk\*\*/);
    assert.ok(!p.content.includes('<@&999>') && p.content.includes('\\@everyone'));
    s.webhookDown = true;
    const error = console.error;
    console.error = () => {};
    assert.equal((await ask(r.veteran)).status, 'open'); // Discord being down changes nothing
    await s.settle();
    console.error = error;
  });

  test('the feed is off without its own webhook, and posts only to Discord', async () => {
    const off = await setup({ WEBHOOK_REQUESTS_DEMO: HOOK } as object);
    await off.s.settle();
    assert.equal(off.s.posts.length, 0); // the bank change wasn't posted
    const on = await setup({ WEBHOOK_FEED_DEMO: HOOK } as object);
    await on.s.settle();
    assert.match(on.s.posts[0].content, /\*\*\+10\*\* Silk · Vault \(0 → 10\) by Council/);
    const spaced = await setup({ WEBHOOK_FEED_DEMO: ` ${HOOK}\n` } as object); // as it's easily pasted
    await spaced.s.settle();
    assert.deepEqual(spaced.s.posts.map((p) => p.url), [HOOK]);
    const said: string[] = [];
    const error = console.error;
    console.error = (...a) => said.push(a.join(' '));
    for (const bad of ['https://evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz', 'http://discord.com/api/webhooks/1/a', 'https://discord.com.evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz', '']) {
      const x = await setup({ WEBHOOK_FEED_DEMO: bad } as object);
      await x.s.settle();
      assert.equal(x.s.posts.length, 0, bad);
    }
    console.error = error;
    assert.deepEqual([...new Set(said)], ["WEBHOOK_FEED_DEMO isn't a Discord webhook address"]); // and not the address
  });

  test('a limit on open requests; cancelling makes room', async () => {
    const { s, r, ask } = await setup();
    for (let i = 0; i < 30; i++) await ask(r.member);
    assert.equal((await s.api(r.member, 'POST', 'requests', { requestId: s.rid(), item: 'Silk', count: 1 })).status, 409);
    const [first] = (await s.api(r.member, 'GET', 'requests')).body;
    assert.equal((await s.api(r.member, 'POST', `requests/${first.id}/cancel`)).body.status, 'cancelled');
    assert.equal((await ask(r.member)).status, 'open');
  });
});

describe('notes', () => {
  const add = async (s: TestServer, t: string, scope: string, more = {}) => s.api(t, 'POST', 'notes', { requestId: s.rid(), scope, title: 'Plan', body: 'line 1\r\nline 2\u0007', ...more });

  test('everyone reads and writes the guild’s; only Council even knows about the leaders’', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const all = (await add(s, r.member, 'all')).body;
    assert.equal(all.body, 'line 1\nline 2');
    const secret = (await add(s, r.council, 'leaders', { title: 'Secret' })).body;
    for (const who of [r.captain, r.veteran, r.member]) {
      assert.deepEqual((await s.api(who, 'GET', 'notes')).body.map((n: any) => n.title), ['Plan']);
      assert.equal((await s.api(who, 'GET', `notes/${secret.id}`)).status, 404);
      assert.equal((await s.api(who, 'GET', `notes/${secret.id}/history`)).status, 404);
      assert.equal((await s.api(who, 'PATCH', `notes/${secret.id}`, { version: 1, body: 'x' })).status, 404);
      assert.equal((await s.api(who, 'DELETE', `notes/${secret.id}`)).status, 404);
      assert.equal((await add(s, who, 'leaders')).status, 403);
      assert.equal((await s.api(who, 'GET', `notes/${all.id}`)).body.title, 'Plan');
    }
    assert.deepEqual((await s.api(r.council, 'GET', 'notes')).body.map((n: any) => n.title), ['Plan', 'Secret']);
    // A note can't be moved out of the leaders' by editing it.
    assert.equal((await s.api(r.council, 'PATCH', `notes/${secret.id}`, { version: 1, scope: 'all', body: 'y' })).body.scope, 'leaders');
  });

  test('two people writing: the second is told who, and nothing is lost', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const n = (await add(s, r.member, 'all')).body;
    assert.equal((await s.api(r.veteran, 'PATCH', `notes/${n.id}`, { version: 1, body: 'mine' })).body.version, 2);
    const late = await s.api(r.captain, 'PATCH', `notes/${n.id}`, { version: 1, body: 'late' });
    assert.equal(late.status, 409);
    assert.match(late.body.message, /Vet changed this note/);
    const history = (await s.api(r.captain, 'GET', `notes/${n.id}/history`)).body;
    assert.deepEqual(history.map((v: any) => [v.version, v.by, v.body]), [[2, 'Vet', 'mine'], [1, 'Mem', 'line 1\nline 2']]);
    // Saving with nothing changed isn't a new version.
    assert.equal((await s.api(r.captain, 'PATCH', `notes/${n.id}`, { version: 2, body: 'mine' })).body.version, 2);
  });

  test('removed by its author or an officer', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const n = (await add(s, r.member, 'all')).body;
    assert.equal((await s.api(r.veteran, 'DELETE', `notes/${n.id}`)).status, 403);
    assert.equal((await s.api(r.member, 'DELETE', `notes/${n.id}`)).status, 200);
    assert.equal((await s.api(r.council, 'GET', `notes/${n.id}`)).status, 404);
    const m = (await add(s, r.member, 'all')).body;
    assert.equal((await s.api(r.captain, 'DELETE', `notes/${m.id}`)).status, 200);
    assert.equal((await add(s, r.member, 'all', { body: 'x'.repeat(20_001) })).status, 400);
    assert.equal((await add(s, r.member, 'all', { title: ' ' })).status, 400);
    assert.equal((await add(s, r.member, 'everyone')).status, 400);
  });
});

describe('naughty and nice', () => {
  const add = (s: TestServer, t: string, more = {}) => s.api(t, 'POST', 'players', { requestId: s.rid(), name: 'Grabby', list: 'naughty', reason: 'Took the loot', ...more });
  const all = async (s: TestServer, t: string) => (await s.api(t, 'GET', 'players')).body;

  test('anyone adds, and it shows at once as not reviewed; only Captains and Council approve', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const p = (await add(s, r.member)).body;
    assert.equal(p.reviewed, null);
    for (const who of Object.values(r)) assert.deepEqual((await all(s, who)).map((x: any) => [x.name, x.addedBy.name, x.reviewed]), [['Grabby', 'Mem', null]]);
    assert.deepEqual([(await pulse(s, r.captain)).unreviewed, (await pulse(s, r.member)).unreviewed], [1, 0]);
    for (const who of [r.member, r.veteran]) assert.equal((await s.api(who, 'POST', `players/${p.id}/approve`, { version: 1 })).status, 403);
    const ok = (await s.api(r.captain, 'POST', `players/${p.id}/approve`, { version: 1 })).body;
    assert.equal(ok.reviewed.by, 'Captain');
    assert.equal((await s.api(r.council, 'POST', `players/${p.id}/approve`, { version: 1 })).body.reviewed.by, 'Captain'); // a second click changes nothing
    assert.equal((await pulse(s, r.council)).unreviewed, 0);
    // Their own need no review.
    assert.equal((await add(s, r.council, { name: 'Helpful', list: 'nice' })).body.reviewed.by, 'Council');
  });

  test('a change after approval has to be reviewed again, unless an officer made it', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const p = (await add(s, r.member)).body;
    await s.api(r.captain, 'POST', `players/${p.id}/approve`, { version: 1 });
    const e = (await s.api(r.member, 'PATCH', `players/${p.id}`, { version: 1, reason: 'Something much worse' })).body;
    assert.deepEqual([e.reviewed, e.version], [null, 2]);
    // Approving what they'd seen before the change is refused.
    assert.equal((await s.api(r.captain, 'POST', `players/${p.id}/approve`, { version: 1 })).status, 409);
    assert.equal((await s.api(r.captain, 'POST', `players/${p.id}/approve`, { version: 2 })).body.reviewed.by, 'Captain');
    const o = (await s.api(r.council, 'PATCH', `players/${p.id}`, { version: 2, list: 'nice', reason: 'Apologised' })).body;
    assert.deepEqual([o.list, o.reviewed.by], ['nice', 'Council']);
    // Saving it unchanged doesn't undo the review.
    assert.equal((await s.api(r.member, 'PATCH', `players/${p.id}`, { version: 3, reason: 'Apologised' })).body.reviewed.by, 'Council');
    const h = (await s.api(r.council, 'GET', `players/${p.id}/history`)).body;
    assert.deepEqual(h.map((x: any) => [x.action, x.by]), [['edit', 'Council'], ['approve', 'Captain'], ['edit', 'Mem'], ['approve', 'Captain']]);
    assert.equal(h[2].before.reason, 'Took the loot');
    assert.equal((await s.api(r.member, 'GET', `players/${p.id}/history`)).status, 403);
  });

  test('others change nothing but their own; they can add a note', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const p = (await add(s, r.member)).body;
    assert.equal((await s.api(r.veteran, 'PATCH', `players/${p.id}`, { version: 1, reason: 'x' })).status, 403);
    assert.equal((await s.api(r.veteran, 'DELETE', `players/${p.id}`)).status, 403);
    const body = { requestId: s.rid(), note: 'Was fine with me' };
    await Promise.all([s.api(r.veteran, 'POST', `players/${p.id}/notes`, body), s.api(r.veteran, 'POST', `players/${p.id}/notes`, body)]);
    const [n] = (await all(s, r.member))[0].notes;
    assert.deepEqual([n.by.name, n.note], ['Vet', 'Was fine with me']);
    assert.equal((await all(s, r.member))[0].notes.length, 1);
    assert.equal((await s.api(r.member, 'POST', `players/${p.id}/drop-note`, { noteId: n.id })).status, 403); // not even on their own entry
    assert.equal((await s.api(r.captain, 'POST', `players/${p.id}/drop-note`, { noteId: n.id })).body.notes.length, 0);
    assert.equal((await s.api(r.member, 'DELETE', `players/${p.id}`)).status, 200);
    assert.deepEqual(await all(s, r.council), []);
    assert.equal((await add(s, r.veteran)).status, 201); // the name is free again
    const other = (await add(s, r.veteran, { name: 'Other' })).body;
    assert.equal((await s.api(r.captain, 'DELETE', `players/${other.id}`)).status, 200);
  });

  test('one entry per player, however the name is typed, and whoever is first', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    await add(s, r.member);
    const again = await add(s, r.veteran, { name: ' GRABBY ', list: 'nice' });
    assert.equal(again.status, 409);
    assert.match(again.body.message, /Grabby is already on the naughty list/);
    s.d1.overlap = true;
    const both = await Promise.all([r.member, r.veteran].map((t) => add(s, t, { name: 'Rush' })));
    assert.deepEqual(both.map((x) => x.status).sort(), [201, 409]);
    const one = { requestId: s.rid(), name: 'Twice', list: 'nice', reason: 'x' };
    const [a, b] = await Promise.all([s.api(r.member, 'POST', 'players', one), s.api(r.member, 'POST', 'players', one)]);
    assert.equal(a.body.id, b.body.id);
    const t = (await all(s, r.member)).find((x: any) => x.name === 'Twice');
    assert.equal((await s.api(r.member, 'PATCH', `players/${t.id}`, { version: 1, name: 'grabby' })).status, 409);
  });

  test('everyone sees the banned list, and only Captains and Council change anything on it', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const banned = async (t: string) => (await s.api(t, 'GET', 'players?banned=1')).body.filter((x: any) => x.list === 'banned');
    for (const who of [r.member, r.veteran]) {
      const no = await add(s, who, { list: 'banned' });
      assert.equal(no.status, 403);
      assert.match(no.body.message, /can look at the Banned list/);
    }
    assert.deepEqual(await banned(r.council), []);
    const p = (await add(s, r.captain, { list: 'banned', reason: 'Robbed us' })).body;
    assert.deepEqual([p.list, p.banned.by, p.reviewed.by], ['banned', 'Captain', 'Captain']);
    for (const who of Object.values(r)) assert.deepEqual((await banned(who)).map((x: any) => [x.name, x.reason]), [['Grabby', 'Robbed us']]);
    assert.equal((await pulse(s, r.council)).unreviewed, 0);
    // A tab from before there was such a list isn't told of it, and can't add them elsewhere.
    assert.deepEqual(await all(s, r.council), []);
    const dup = await add(s, r.member, { name: 'grabby', list: 'nice' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.message, 'Grabby is already on the banned list.');
    assert.match((await add(s, r.council)).body.message, /on the banned list\. Change that entry/);

    const n = (await s.api(r.council, 'POST', `players/${p.id}/notes`, { requestId: s.rid(), note: 'Also Grabbier' })).body.notes[0];
    for (const who of [r.member, r.veteran]) {
      for (const [m, path, b] of [
        ['PATCH', '', { version: 1, reason: 'x' }],
        ['PATCH', '', { version: 1, list: 'nice' }],
        ['DELETE', ''],
        ['POST', '/notes', { requestId: s.rid(), note: 'x' }],
        ['POST', '/drop-note', { noteId: n.id }],
        ['POST', '/approve', { version: 1 }],
        ['GET', '/history'],
      ] as [string, string, unknown?][]) assert.equal((await s.api(who, m, `players/${p.id}${path}`, b)).status, 403, m + path);
    }
    assert.deepEqual((await banned(r.member)).map((x: any) => [x.reason, x.version, x.notes.length]), [['Robbed us', 1, 1]]);
    // Another officer's change leaves who banned them, and when.
    s.now += MIN;
    const e = (await s.api(r.council, 'PATCH', `players/${p.id}`, { version: 1, reason: 'Robbed us twice' })).body;
    assert.deepEqual([e.list, e.reason, e.banned], ['banned', 'Robbed us twice', p.banned]);
    assert.equal((await s.api(r.council, 'DELETE', `players/${p.id}`)).status, 200);
    assert.deepEqual(await banned(r.member), []);
    assert.equal((await add(s, r.member)).status, 201); // the name is free again
  });

  test('an entry moved to the banned list is out of its author’s hands, until it’s moved back', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    const p = (await add(s, r.member)).body;
    const note = (await s.api(r.veteran, 'POST', `players/${p.id}/notes`, { requestId: s.rid(), note: 'Me too' })).body.notes[0];
    assert.equal((await s.api(r.member, 'PATCH', `players/${p.id}`, { version: 1, list: 'banned' })).status, 403); // not even their own
    const b = (await s.api(r.captain, 'PATCH', `players/${p.id}`, { version: 1, list: 'banned' })).body;
    assert.deepEqual([b.list, b.banned.by, b.addedBy.name, b.notes.length, b.reviewed.by], ['banned', 'Captain', 'Mem', 1, 'Captain']);
    assert.equal((await s.api(r.member, 'PATCH', `players/${p.id}`, { version: 2, reason: 'x' })).status, 403);
    assert.equal((await s.api(r.member, 'DELETE', `players/${p.id}`)).status, 403);
    assert.equal((await s.api(r.veteran, 'POST', `players/${p.id}/drop-note`, { noteId: note.id })).status, 403);
    const back = (await s.api(r.council, 'PATCH', `players/${p.id}`, { version: 2, list: 'naughty' })).body;
    assert.deepEqual([back.list, back.banned], ['naughty', null]);
    const h = (await s.api(r.council, 'GET', `players/${p.id}/history`)).body;
    assert.deepEqual(h.map((x: any) => [x.by, x.before.list, x.after.list]), [['Council', 'banned', 'naughty'], ['Captain', 'naughty', 'banned']]);
    assert.equal((await s.api(r.member, 'DELETE', `players/${p.id}`)).status, 200);
  });

  test('banning wins over what its author does at the same moment', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    for (let i = 0; i < 6; i++) {
      const p = (await add(s, r.member, { name: `Rush ${i}` })).body;
      s.d1.overlap = true;
      const [ban, gone] = await Promise.all([s.api(r.captain, 'PATCH', `players/${p.id}`, { version: 1, list: 'banned' }), s.api(r.member, i % 2 ? 'DELETE' : 'PATCH', `players/${p.id}`, i % 2 ? undefined : { version: 1, reason: 'x' })]);
      const now = (await s.api(r.council, 'GET', 'players?banned=1')).body.find((x: any) => x.id === p.id);
      if (ban.status === 200) assert.deepEqual([now?.list, now?.reason, gone.status >= 400], ['banned', 'Took the loot', true], String(i));
      else assert.notEqual(now?.list, 'banned');
    }
  });

  test('a reason is needed, and another guild’s lists are out of reach', async () => {
    const s = new TestServer();
    const r = await ranks(s);
    for (const bad of [{ reason: ' ' }, { name: '' }, { list: 'meh' }, { reason: 'x'.repeat(301) }]) assert.equal((await add(s, r.member, bad)).status, 400, JSON.stringify(bad).slice(0, 40));
    const p = (await add(s, r.member)).body;
    s.d1.db.exec(guildSql({ id: 'rivals', name: 'Rivals', discordServerId: '200', roles: [{ id: 'rival', rank: 'leader' }] }, s.now));
    const rival = await s.signIn('9', ['rival']);
    assert.deepEqual((await s.api(rival, 'GET', 'players', undefined, 'rivals')).body, []);
    for (const [m, path, b] of [['PATCH', '', { version: 1, reason: 'x' }], ['DELETE', ''], ['POST', '/approve', { version: 1 }], ['POST', '/notes', { requestId: s.rid(), note: 'x' }], ['GET', '/history']] as [string, string, unknown?][]) {
      assert.equal((await s.api(rival, m, `players/${p.id}${path}`, b, 'rivals')).status, 404, m + path);
    }
  });
});

describe('a rank with no access', () => {
  test('is refused everywhere new', async () => {
    const s = new TestServer();
    s.d1.db.exec("INSERT INTO guild_permissions VALUES ('demo', 'guest', 'bank.view')");
    const g = await s.signIn('7', ['guest']);
    for (const [m, p, b] of [
      ['POST', 'timers', { requestId: s.rid(), kind: 'timer', name: 'A', durationMs: MIN }],
      ['GET', 'crafters'],
      ['POST', 'crafters', { requestId: s.rid(), name: 'X' }],
      ['GET', 'recipes?item=x'],
      ['GET', 'requests'],
      ['POST', 'requests', { requestId: s.rid(), item: 'x', count: 1 }],
      ['GET', 'notes'],
      ['POST', 'notes', { requestId: s.rid(), scope: 'all', title: 'x' }],
      ['GET', 'players'],
      ['POST', 'players', { requestId: s.rid(), name: 'x', list: 'nice', reason: 'x' }],
    ] as [string, string, unknown?][]) assert.equal((await s.api(g, m, p, b)).status, 403, `${m} ${p}`);
    assert.deepEqual((await pulse(s, g)).timers, []);
    assert.equal((await pulse(s, g)).openRequests, 0);
  });
});
