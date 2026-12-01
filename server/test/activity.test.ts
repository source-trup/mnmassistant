import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { guildSql } from '../src/setup.ts';
import { TestServer } from './support.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

async function guild() {
  const s = new TestServer();
  const council = await s.signIn('1', ['council'], 'Kael');
  const captain = await s.signIn('2', ['captain'], 'Cap');
  const member = await s.signIn('3', ['member'], 'Mem');
  const vault = (await s.api(council, 'POST', 'bank/locations', { name: 'Vault' })).body.id;
  const shelf = (await s.api(council, 'POST', 'bank/locations', { name: 'Shelf' })).body.id;
  const move = (t: string, action: string, item: string, count: number, more = {}) => s.api(t, 'POST', 'bank/moves', { requestId: s.rid(), action, item, count, locationId: vault, ...more });
  const look = async (t: string) => (await s.api(t, 'GET', 'activity')).body as { items: { area: string; by: string; text: string; at: number }[]; seenAt: number; now: number };
  const lines = async (t: string) => (await look(t)).items.map((i) => `${i.by} ${i.text}`);
  const fresh = async (t: string) => {
    const a = await look(t);
    return a.items.filter((i) => i.at > a.seenAt).length;
  };
  return { s, council, captain, member, vault, shelf, move, look, lines, fresh };
}

describe("what's new", () => {
  test('lists what others did, newest first, and not your own doings', async () => {
    const { s, council, captain, member, shelf, move, lines } = await guild();
    await move(council, 'add', 'Silk', 10);
    s.now += MIN * 60;
    await move(captain, 'remove', 'Silk', 2);
    s.now += MIN * 60;
    await move(council, 'move', 'Silk', 3, { toLocationId: shelf });
    s.now += MIN * 60;
    await move(council, 'set', 'Silk', 4);
    s.now += MIN;
    const n = (await s.api(captain, 'POST', 'notes', { requestId: s.rid(), scope: 'all', title: 'Rules', body: 'x' })).body;
    s.now += MIN;
    const p = (await s.api(captain, 'POST', 'players', { requestId: s.rid(), name: 'Grabby', list: 'naughty', reason: 'Took it' })).body;
    s.now += MIN;
    await s.api(member, 'POST', `players/${p.id}/notes`, { requestId: s.rid(), note: 'Again' });
    assert.deepEqual(await lines(member), [
      'Cap put Grabby on the Naughty list',
      'Cap wrote the note “Rules”',
      'Kael corrected the bank’s Silk to 4',
      'Kael moved 3× Silk within the bank',
      'Cap took 2× Silk out of the bank',
      'Kael added 10× Silk to the bank',
    ]);
    assert.deepEqual(await lines(captain), ['Mem added a note about Grabby', 'Kael corrected the bank’s Silk to 4', 'Kael moved 3× Silk within the bank', 'Kael added 10× Silk to the bank']);
    // A note changed by someone else; taken away: gone from here too.
    s.now += MIN;
    await s.api(council, 'PATCH', `notes/${n.id}`, { version: 1, title: 'Rules', body: 'y' });
    assert.equal((await lines(captain))[0], 'Kael changed the note “Rules”');
    await s.api(council, 'DELETE', `players/${p.id}`);
    await s.api(council, 'DELETE', `notes/${n.id}`);
    assert.equal((await lines(member)).filter((l) => /Grabby|Rules/.test(l)).length, 0);
    // Two weeks on, it's old news.
    s.now += 15 * DAY;
    assert.deepEqual(await lines(await s.signIn('3', ['member'], 'Mem')), []);
  });

  test('banning someone is news when it happens, from whoever did it, not from whoever added the entry', async () => {
    const { s, council, captain, member, lines } = await guild();
    const p = (await s.api(member, 'POST', 'players', { requestId: s.rid(), name: 'Grabby', list: 'naughty', reason: 'Took it' })).body;
    assert.deepEqual(await lines(member), []);
    s.now += 13 * DAY;
    const [m, c, k] = [await s.signIn('3', ['member'], 'Mem'), await s.signIn('2', ['captain'], 'Cap'), await s.signIn('1', ['council'], 'Kael')];
    await s.api(c, 'PATCH', `players/${p.id}`, { version: 1, list: 'banned' });
    await s.api(c, 'POST', 'players', { requestId: s.rid(), name: 'Robber', list: 'banned', reason: 'x' });
    for (const who of [m, k]) assert.deepEqual((await lines(who)).sort(), ['Cap put Grabby on the Banned list', 'Cap put Robber on the Banned list']);
    assert.deepEqual(await lines(c), []);
    void council;
    void captain;
  });

  test("one person's run of bank changes is one line; someone else's between them, or a pause, makes another", async () => {
    const { s, council, captain, member, move, lines } = await guild();
    for (const item of ['Silk', 'Wool', 'Iron']) {
      await move(council, 'add', item, 1);
      s.now += 5 * MIN;
    }
    await move(captain, 'add', 'Bone', 1);
    s.now += MIN;
    await move(council, 'add', 'Gold', 1);
    s.now += 10 * MIN;
    await move(council, 'add', 'Gem', 1);
    s.now += 40 * MIN;
    await move(council, 'add', 'Ring', 1);
    assert.deepEqual(await lines(member), [
      'Kael added 1× Ring to the bank',
      'Kael added 1× Gem to the bank, and 1 more bank change',
      'Cap added 1× Bone to the bank',
      'Kael added 1× Iron to the bank, and 2 more bank changes',
    ]);
  });

  test('new until looked at, on every computer; the first time nothing is', async () => {
    const { s, council, member, move, look, fresh } = await guild();
    await move(council, 'add', 'Silk', 1);
    s.now += MIN;
    assert.equal((await look(member)).items.length, 1);
    assert.equal(await fresh(member), 0);
    s.now += 60 * MIN;
    await move(council, 'add', 'Wool', 1);
    s.now += MIN;
    const a = await look(member);
    assert.equal(await fresh(member), 1);
    assert.equal(await fresh(member), 1); // asking isn't looking
    // Something happens between seeing the list and saying so: it stays new.
    s.now += MIN;
    await s.api(council, 'POST', 'notes', { requestId: s.rid(), scope: 'all', title: 'Later', body: 'x' });
    s.now += MIN;
    assert.equal((await s.api(member, 'POST', 'activity/seen', { at: a.now })).status, 200);
    assert.equal(await fresh(member), 1);
    await s.api(member, 'POST', 'activity/seen', { at: (await look(member)).now });
    assert.equal(await fresh(member), 0);
    // An older computer's answer doesn't bring things back, and nobody can look ahead.
    await s.api(member, 'POST', 'activity/seen', { at: a.now });
    assert.equal(await fresh(member), 0);
    await s.api(member, 'POST', 'activity/seen', { at: s.now + DAY });
    assert.equal((await look(member)).seenAt, s.now);
    assert.equal((await s.api(member, 'POST', 'activity/seen', { at: 'x' })).status, 400);
    // Only their own.
    s.now += 60 * MIN;
    await move(council, 'add', 'Iron', 1);
    const other = await s.signIn('7', ['member'], 'Other');
    await s.api(other, 'GET', 'activity');
    assert.equal(await fresh(member), 1);
  });

  test("only what your rank may see, and only your guild's", async () => {
    const { s, council, captain, member, move, lines } = await guild();
    await move(council, 'add', 'Silk', 1);
    await s.api(council, 'POST', 'notes', { requestId: s.rid(), scope: 'leaders', title: 'Secret plan', body: 'x' });
    await s.api(council, 'POST', 'notes', { requestId: s.rid(), scope: 'all', title: 'Open', body: 'x' });
    await s.api(council, 'POST', 'players', { requestId: s.rid(), name: 'Helpy', list: 'nice', reason: 'Kind' });
    assert.ok(!(await lines(member)).join().includes('Secret'));
    assert.ok(!(await lines(captain)).join().includes('Secret'));
    const second = await s.signIn('8', ['council'], 'Second');
    assert.ok((await lines(second)).join().includes('Secret plan'));
    for (const [perm, word] of [['bank.view', 'Silk'], ['notes.edit', 'Open'], ['players.add', 'Helpy']]) {
      assert.ok((await lines(member)).join().includes(word), word);
      s.d1.db.exec(`DELETE FROM guild_permissions WHERE role_id = 'member' AND permission = '${perm}'`);
      assert.ok(!(await lines(member)).join().includes(word), word);
    }
    s.d1.db.exec(guildSql({ id: 'rivals', name: 'Rivals', discordServerId: '200', roles: [{ id: 'rival', rank: 'leader' }] }, s.now));
    const rival = await s.signIn('9', ['rival']);
    assert.deepEqual((await s.api(rival, 'GET', 'activity', undefined, 'rivals')).body.items, []);
    assert.equal((await s.api(rival, 'GET', 'activity')).status, 403);
    assert.equal((await s.api(rival, 'POST', 'activity/seen', { at: 1 })).status, 403);
  });
});
