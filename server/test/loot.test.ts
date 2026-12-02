import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { breakTies, standings, type Ranked } from '../src/loot.ts';
import { TestServer } from './support.ts';

const HOOK = `https://discord.com/api/webhooks/12345/${'x'.repeat(30)}`;
const MIN = 60_000;

/** A guild with a loot channel, and one of each rank (with Discord ids that can be mentioned). */
async function guild() {
  const s = new TestServer({ WEBHOOK_LOOT_DEMO: HOOK } as object);
  const r = {
    council: await s.signIn('100001', ['council'], 'Kael'),
    captain: await s.signIn('100002', ['captain'], 'Cap'),
    vet: await s.signIn('100003', ['veteran'], 'Vet'),
    mem: await s.signIn('100004', ['member'], 'Mem'),
  };
  const id = (discord: string) => (s.d1.db.prepare('SELECT id FROM members WHERE discord_id = ?').get(discord) as { id: string }).id;
  const ids = { council: id('100001'), captain: id('100002'), vet: id('100003'), mem: id('100004') };
  /** Makes someone's roll come out as this. */
  const fix = (itemId: string, memberId: string, roll: number) => s.d1.db.prepare('UPDATE loot_rolls SET roll = ? WHERE item_id = ? AND member_id = ?').run(roll, itemId, memberId);
  return { s, r, ids, fix };
}

const giveaway = (s: TestServer, items: object[], more: object = {}) => ({ requestId: s.rid(), kind: 'set', name: 'Spring Giveaway', endsAt: null, items, ...more });
const r = (id: string, itemId: string, memberId: string, roll: number, more: Partial<Ranked> = {}): Ranked => ({ id, itemId, memberId, roll, rerolls: [], at: 0, out: false, handed: false, ...more });

describe('working out who wins', () => {
  test('the best rolls win, as many as there are of the item; withdrawn ones never', () => {
    const won = standings(
      [
        { id: 'sword', count: 1 },
        { id: 'silk', count: 2 },
      ],
      [r('1', 'sword', 'a', 40), r('2', 'sword', 'b', 90, { out: true }), r('3', 'sword', 'c', 60), r('4', 'silk', 'a', 10), r('5', 'silk', 'b', 20), r('6', 'silk', 'c', 30)],
      false,
    );
    assert.deepEqual(won, [
      { itemId: 'sword', memberId: 'c', status: 'won' },
      { itemId: 'silk', memberId: 'c', status: 'won' },
      { itemId: 'silk', memberId: 'b', status: 'won' },
    ]);
  });

  test('one each: on top of two, they must pick; the items wait. Handed one, they are out of the rest', () => {
    const items = [
      { id: 'a', count: 1 },
      { id: 'b', count: 1 },
    ];
    const rolls = [r('1', 'a', 'x', 90), r('2', 'a', 'y', 80), r('3', 'b', 'x', 95), r('4', 'b', 'z', 50)];
    assert.deepEqual(standings(items, rolls, true), [
      { itemId: 'a', memberId: 'x', status: 'choose' },
      { itemId: 'b', memberId: 'x', status: 'choose' },
    ]);
    rolls[0].handed = true;
    assert.deepEqual(standings(items, rolls, true), [
      { itemId: 'a', memberId: 'x', status: 'won' },
      { itemId: 'b', memberId: 'z', status: 'won' },
    ]);
  });

  test('ties are rolled off again, and again while still tied', () => {
    const next = [30, 30, 80, 5, 90];
    const got = breakTies([r('a', 'i', 'a', 50), r('b', 'i', 'b', 50), r('c', 'i', 'c', 50), r('d', 'i', 'd', 20), r('e', 'j', 'e', 50)], () => next.shift()!);
    assert.deepEqual(Object.fromEntries(got), { a: [30, 5], b: [30, 90], c: [80] });
    const order = ['a', 'b', 'c'].map((id) => r(id, 'i', id, 50, { rerolls: got.get(id)! }));
    const won = standings([{ id: 'i', count: 2 }], order, false);
    assert.deepEqual(
      won.map((w) => w.memberId),
      ['c', 'b'],
    );
  });
});

describe('loot rolls', () => {
  test('a giveaway from start to finish: rolls, a withdrawal, closing, and the post with the winners', async () => {
    const { s, r: t, ids, fix } = await guild();
    assert.equal((await s.api(t.mem, 'POST', 'loot', giveaway(s, [{ item: 'Sword' }]))).status, 403);
    const made = await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'Rusty Sword', classes: ['Fighter', 'Paladin'] }, { item: 'Silk', count: 2 }], { announce: true, endsAt: s.now + 60 * MIN }));
    assert.equal(made.status, 201);
    const set = made.body;
    const [sword, silk] = set.list;
    assert.deepEqual(sword.classes, ['Fighter', 'Paladin']);
    await s.settle();
    assert.equal(s.posts.length, 1);
    assert.match(s.posts[0].content, /Spring Giveaway\*\* has started! Roll for \*\*Rusty Sword\*\*, \*\*Silk\*\* \(2\)/);
    assert.match(s.posts[0].content, /<t:\d+:R>/);
    assert.match(s.posts[0].url, /with_components=true/);

    // One roll each per item, from 1 to 100; asking again gives the same one.
    const first = (await s.api(t.vet, 'POST', `loot/${set.id}/roll`, { itemId: sword.id })).body;
    assert.ok(first.roll >= 1 && first.roll <= 100);
    const again = (await s.api(t.vet, 'POST', `loot/${set.id}/roll`, { itemId: sword.id })).body;
    assert.deepEqual([again.roll, again.again], [first.roll, true]);
    for (const who of [t.mem, t.captain, t.council]) await s.api(who, 'POST', `loot/${set.id}/roll`, { itemId: sword.id });
    for (const who of [t.vet, t.mem, t.captain]) await s.api(who, 'POST', `loot/${set.id}/roll`, { itemId: silk.id });
    fix(sword.id, ids.vet, 99);
    fix(sword.id, ids.mem, 40);
    fix(sword.id, ids.captain, 60);
    fix(sword.id, ids.council, 2);
    fix(silk.id, ids.vet, 10);
    fix(silk.id, ids.mem, 20);
    fix(silk.id, ids.captain, 30);

    // Changing your mind: struck out, and back again while it's open.
    let now = (await s.api(t.vet, 'POST', `loot/${set.id}/withdraw`, { itemId: sword.id })).body;
    assert.equal(now.list[0].rolls.at(-1).out.how, 'withdrew');
    assert.equal(now.list[0].rolls[0].member.name, 'Cap');
    now = (await s.api(t.vet, 'POST', `loot/${set.id}/restore`, { itemId: sword.id })).body;
    assert.equal(now.list[0].rolls[0].member.name, 'Vet');
    await s.api(t.vet, 'POST', `loot/${set.id}/withdraw`, { itemId: sword.id });

    assert.equal((await s.api(t.mem, 'POST', `loot/${set.id}/close`)).status, 403);
    const closed = (await s.api(t.council, 'POST', `loot/${set.id}/close`)).body;
    assert.equal(closed.state, 'closed');
    assert.deepEqual(closed.list[0].winners, [ids.captain]);
    assert.deepEqual(closed.list[1].winners.sort(), [ids.captain, ids.mem].sort());
    // Too late now.
    assert.equal((await s.api(t.council, 'POST', `loot/${set.id}/roll`, { itemId: silk.id })).status, 409);
    assert.equal((await s.api(t.vet, 'POST', `loot/${set.id}/restore`, { itemId: sword.id })).status, 409);

    await s.settle();
    const results = s.posts.at(-1)!;
    assert.match(results.content, /Spring Giveaway\*\* is over! 4 people rolled 7 times/);
    assert.match(results.content, /🏆 <@100002> won \*\*Rusty Sword\*\*, \*\*Silk\*\*/);
    assert.match(results.content, /🏆 <@100004> won \*\*Silk\*\*/);
    assert.deepEqual(results.allowed_mentions, { parse: [], roles: [], users: ['100002', '100004'] });

    const log = (await s.api(t.mem, 'GET', `loot/${set.id}/log`)).body;
    assert.deepEqual(
      log.map((l: any) => l.action).reverse().slice(0, 3),
      ['start', 'roll', 'roll'],
    );
    assert.ok(log.some((l: any) => l.action === 'withdrew' && l.by === 'Vet'));
    assert.ok(log.some((l: any) => l.action === 'wins' && l.for === 'Cap' && l.item === 'Rusty Sword'));
    assert.ok(log.some((l: any) => l.action === 'close' && l.by === 'Kael'));
  });

  test('one each: the winner of two picks one, and the next in line wins the other, with a post of its own', async () => {
    const { s, r: t, ids, fix } = await guild();
    const set = (await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'Axe' }, { item: 'Bow' }], { oneEach: true }))).body;
    const [axe, bow] = set.list;
    for (const who of [t.vet, t.mem]) await s.api(who, 'POST', `loot/${set.id}/roll`, { itemId: axe.id });
    for (const who of [t.vet, t.captain]) await s.api(who, 'POST', `loot/${set.id}/roll`, { itemId: bow.id });
    fix(axe.id, ids.vet, 90);
    fix(axe.id, ids.mem, 80);
    fix(bow.id, ids.vet, 95);
    fix(bow.id, ids.captain, 50);
    const closed = (await s.api(t.council, 'POST', `loot/${set.id}/close`)).body;
    assert.deepEqual([closed.list[0].waiting, closed.list[1].waiting], [[ids.vet], [ids.vet]]);
    await s.settle();
    assert.match(s.posts.at(-1)!.content, /⏳ <@100003> came out on top for \*\*Axe\*\* and \*\*Bow\*\*/);
    assert.deepEqual((await s.api(t.vet, 'GET', 'pulse')).body.loot, { open: 0, choose: 1 });
    assert.equal((await s.api(t.vet, 'GET', 'loot')).body[0].mine.choose, true);

    // Only they (or a leader) pick.
    assert.equal((await s.api(t.mem, 'POST', `loot/${set.id}/choose`, { itemId: bow.id, memberId: ids.vet })).status, 403);
    const chosen = (await s.api(t.vet, 'POST', `loot/${set.id}/choose`, { itemId: bow.id })).body;
    assert.deepEqual([chosen.list[0].winners, chosen.list[1].winners], [[ids.mem], [ids.vet]]);
    assert.equal(chosen.list[0].rolls.find((x: any) => x.member.id === ids.vet).out.how, 'chose');
    await s.settle();
    assert.match(s.posts.at(-1)!.content, /🎁 <@100004> now wins \*\*Axe\*\* from \*\*Spring Giveaway\*\*/);
    assert.doesNotMatch(s.posts.at(-1)!.content, /100003/);
    assert.deepEqual((await s.api(t.vet, 'GET', 'pulse')).body.loot, { open: 0, choose: 0 });
    assert.equal((await s.api(t.vet, 'POST', `loot/${set.id}/choose`, { itemId: axe.id })).status, 409);
  });

  test('a leader picks for someone who never does', async () => {
    const { s, r: t, ids, fix } = await guild();
    const set = (await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'Axe' }, { item: 'Bow' }], { oneEach: true }))).body;
    for (const item of set.list) await s.api(t.mem, 'POST', `loot/${set.id}/roll`, { itemId: item.id });
    fix(set.list[0].id, ids.mem, 1);
    await s.api(t.council, 'POST', `loot/${set.id}/close`);
    const done = (await s.api(t.council, 'POST', `loot/${set.id}/choose`, { itemId: set.list[1].id, memberId: ids.mem })).body;
    assert.deepEqual([done.list[0].winners, done.list[1].winners], [[], [ids.mem]]);
    assert.equal(done.list[0].rolls[0].out.how, 'chosen');
    const log = (await s.api(t.mem, 'GET', `loot/${set.id}/log`)).body;
    assert.ok(log.some((l: any) => l.action === 'chose' && l.by === 'Kael' && l.for === 'Mem'));
  });

  test('a tie on top is rolled off again when it closes, and the record shows it', async () => {
    const { s, r: t, ids, fix } = await guild();
    const set = (await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'Gem' }]))).body;
    const gem = set.list[0].id;
    for (const who of [t.vet, t.mem, t.captain]) await s.api(who, 'POST', `loot/${set.id}/roll`, { itemId: gem });
    fix(gem, ids.vet, 77);
    fix(gem, ids.mem, 77);
    fix(gem, ids.captain, 12);
    const closed = (await s.api(t.council, 'POST', `loot/${set.id}/close`)).body;
    const [a, b, c] = closed.list[0].rolls;
    assert.equal(a.roll, 77);
    assert.equal(b.roll, 77);
    assert.ok(a.rerolls.length >= 1 && a.rerolls.length === b.rerolls.length);
    assert.notDeepEqual(a.rerolls, b.rerolls);
    assert.deepEqual(c.rerolls, []);
    assert.deepEqual(closed.list[0].winners, [a.member.id]);
    const tie = (await s.api(t.mem, 'GET', `loot/${set.id}/log`)).body.find((l: any) => l.action === 'tie');
    assert.equal(tie.detail.rolls.length, 2);
    assert.equal(tie.source, 'auto');
  });

  test("when its time is up it closes by itself, and a winner who gives it up passes it on", async () => {
    const { s, r: t, ids, fix } = await guild();
    const set = (await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'Ring' }], { endsAt: s.now + 2 * MIN }))).body;
    for (const who of [t.vet, t.mem]) await s.api(who, 'POST', `loot/${set.id}/roll`, { itemId: set.list[0].id });
    fix(set.list[0].id, ids.vet, 70);
    fix(set.list[0].id, ids.mem, 30);
    assert.equal((await s.api(t.mem, 'GET', 'pulse')).body.loot.open, 1);
    s.now += 3 * MIN;
    assert.equal((await s.api(t.mem, 'GET', 'pulse')).body.loot.open, 0);
    const over = (await s.api(t.mem, 'GET', `loot/${set.id}`)).body;
    assert.deepEqual([over.state, over.closedAt, over.closedBy, over.list[0].winners], ['closed', set.endsAt, null, [ids.vet]]);
    const passed = (await s.api(t.vet, 'POST', `loot/${set.id}/withdraw`, { itemId: set.list[0].id })).body;
    assert.deepEqual(passed.list[0].winners, [ids.mem]);
    assert.equal(passed.list[0].rolls.at(-1).out.how, 'gave-up');
    const log = (await s.api(t.mem, 'GET', `loot/${set.id}/log`)).body;
    assert.ok(log.some((l: any) => l.action === 'close' && l.by === '' && l.source === 'auto'));
    assert.ok(log.some((l: any) => l.action === 'no-longer-wins' && l.for === 'Vet'));
  });

  test('from the bank: it has to be there, and handing it out takes it out', async () => {
    const { s, r: t, ids } = await guild();
    const vault = (await s.api(t.council, 'POST', 'bank/locations', { name: 'Vault' })).body.id;
    await s.api(t.council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item: 'Silk', count: 2, locationId: vault });
    const tooMany = await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'Silk', count: 3, locationId: vault }]));
    assert.equal(tooMany.status, 409);
    assert.match(tooMany.body.message, /only 2 Silk at Vault/);
    const set = (await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'silk', count: 2, locationId: vault }]))).body;
    assert.equal(set.list[0].location.name, 'Vault');
    await s.api(t.mem, 'POST', `loot/${set.id}/roll`, { itemId: set.list[0].id });
    assert.equal((await s.api(t.council, 'POST', `loot/${set.id}/hand-out`, { itemId: set.list[0].id, memberId: ids.mem, bank: true })).status, 409); // not closed yet
    await s.api(t.council, 'POST', `loot/${set.id}/close`);
    assert.equal((await s.api(t.captain, 'POST', `loot/${set.id}/hand-out`, { itemId: set.list[0].id, memberId: ids.mem, bank: true })).status, 403);
    for (let i = 0; i < 2; i++) {
      const done = await s.api(t.council, 'POST', `loot/${set.id}/hand-out`, { itemId: set.list[0].id, memberId: ids.mem, bank: true });
      assert.equal(done.status, 200);
      assert.equal(done.body.list[0].rolls[0].handed.by, 'Kael');
    }
    const bank = (await s.api(t.council, 'GET', 'bank')).body;
    assert.equal(bank.stock[0].count, 1);
    const moves = (await s.api(t.council, 'GET', 'bank/moves')).body.moves;
    assert.equal(moves.filter((m: any) => m.action === 'remove').length, 1);
    assert.equal(moves[0].reason, 'Won in Spring Giveaway: Mem');
    assert.equal((await s.api(t.council, 'POST', `loot/${set.id}/cancel`)).status, 409);
  });

  test('quick roll-offs: leaders by default, and a rank can be given them on their own', async () => {
    const { s, r: t } = await guild();
    const quick = (who: string) => s.api(who, 'POST', 'loot', { requestId: s.rid(), kind: 'quick', endsAt: s.now + 2 * MIN, items: [{ item: 'Glowing Orb' }], announce: true });
    assert.equal((await quick(t.captain)).status, 403);
    assert.equal((await s.api(t.council, 'POST', 'loot', { requestId: s.rid(), kind: 'quick', endsAt: null, items: [{ item: 'A' }, { item: 'B' }] })).status, 400);
    const mine = (await quick(t.council)).body;
    assert.equal(mine.name, 'Glowing Orb');
    await s.settle();
    assert.match(s.posts.at(-1)!.content, /Quick roll-off:\*\* \*\*Glowing Orb\*\*/);

    s.d1.db.exec("INSERT INTO guild_permissions (guild_id, role_id, permission) VALUES ('demo', 'captain', 'loot.quick')");
    s.d1.db.exec("UPDATE members SET roles_at = 0"); // their ranks are looked at again
    const theirs = (await quick(t.captain)).body;
    assert.equal(theirs.canManage, true);
    assert.equal((await s.api(t.captain, 'POST', `loot/${mine.id}/close`)).status, 403);
    assert.equal((await s.api(t.captain, 'POST', `loot/${theirs.id}/close`)).body.state, 'closed');
  });

  test('called off: gone for members, still there for leaders, and said in Discord if it was announced', async () => {
    const { s, r: t } = await guild();
    const set = (await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'Axe' }], { announce: true }))).body;
    await s.api(t.council, 'POST', `loot/${set.id}/cancel`);
    assert.deepEqual((await s.api(t.mem, 'GET', 'loot')).body, []);
    assert.equal((await s.api(t.mem, 'GET', `loot/${set.id}`)).status, 404);
    assert.equal((await s.api(t.council, 'GET', 'loot')).body[0].state, 'cancelled');
    await s.settle();
    assert.match(s.posts.at(-1)!.content, /called off by Kael/);
  });

  test('another guild sees none of it', async () => {
    const { s, r: t } = await guild();
    const set = (await s.api(t.council, 'POST', 'loot', giveaway(s, [{ item: 'Axe' }]))).body;
    s.d1.db.exec("INSERT INTO guilds (id, discord_id, name, created_at) VALUES ('rivals', '200', 'Rivals', 0)");
    s.d1.db.exec("INSERT INTO guild_permissions (guild_id, role_id, permission) VALUES ('rivals', 'rival', 'loot.roll'), ('rivals', 'rival', 'loot.manage')");
    const rival = await s.signIn('9', ['rival']);
    assert.deepEqual((await s.api(rival, 'GET', 'loot', undefined, 'rivals')).body, []);
    for (const [m, p] of [
      ['GET', `loot/${set.id}`],
      ['POST', `loot/${set.id}/roll`],
      ['POST', `loot/${set.id}/close`],
      ['GET', `loot/${set.id}/log`],
    ]) {
      assert.equal((await s.api(rival, m, p, m === 'GET' ? undefined : { itemId: set.list[0].id }, 'rivals')).status, 404, p);
    }
  });
});
