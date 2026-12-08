import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { COUNCIL_ONLY } from '../src/links.ts';
import { TestServer } from './support.ts';

/** A guild with a leader, an officer and a member, all signed in with Discord. */
async function guild() {
  const s = new TestServer();
  const council = await s.signIn('100001', ['council'], 'Kael');
  const captain = await s.signIn('100002', ['captain'], 'Cap');
  const mem = await s.signIn('100004', ['member'], 'Mem');
  /** Signs in with a link's key, as the website does with the address it was opened at. */
  const open = async (key: string) => {
    const res = await s.send('POST', '/auth/link', { body: { key } });
    return { status: res.status, body: (await res.json()) as { token: string; message: string } };
  };
  const me = async (token: string) => (await (await s.send('GET', '/api/me', { token })).json()) as { name: string; viaLink: boolean; guilds: { memberName: string; permissions: string[] }[] };
  return { s, council, captain, mem, open, me };
}

describe('sign-in links', () => {
  test('only the leaders make them; nobody else can even see them', async () => {
    const { s, captain, mem } = await guild();
    for (const t of [captain, mem]) {
      assert.equal((await s.api(t, 'GET', 'links')).status, 403);
      assert.equal((await s.api(t, 'POST', 'links', { name: 'Old Tom', roleId: 'member' })).status, 403);
      assert.equal((await s.api(t, 'GET', 'links/people?q=me')).status, 403);
    }
  });

  test("for someone's Discord account: found by name, and their rank follows Discord", async () => {
    const { s, council, open, me } = await guild();
    s.discord.set('100009', { roles: ['veteran'], nick: 'Grandpa Joe' });
    const found = await s.api(council, 'GET', 'links/people?q=gran');
    assert.deepEqual(found.body, [{ discordId: '100009', name: 'Grandpa Joe', username: 'user100009', hasLink: false }]);

    const made = await s.api(council, 'POST', 'links', { discordId: '100009' });
    assert.equal(made.status, 201);
    assert.match(made.body.key, /^[\w-]{43}$/);
    assert.deepEqual({ ...made.body.link, id: '', memberId: '' }, { id: '', memberId: '', name: 'Grandpa Joe', kind: 'discord', rank: null, on: true, madeBy: 'Kael', madeAt: s.now, changedAt: s.now, usedAt: null, signedIn: 0 });
    // Only a hash of the key is kept.
    assert.ok(!JSON.stringify(s.d1.db.prepare('SELECT * FROM sign_in_links').all()).includes(made.body.key));

    const signed = await open(made.body.key);
    assert.equal(signed.status, 200);
    const who = await me(signed.body.token);
    assert.equal(who.viaLink, true);
    assert.equal(who.guilds[0].memberName, 'Grandpa Joe');
    assert.ok(who.guilds[0].permissions.includes('loot.roll'));
    // Promoted in Discord: the link follows.
    s.discord.set('100009', { roles: ['captain'], nick: 'Grandpa Joe' });
    s.now += 6 * 60_000;
    assert.ok((await me(signed.body.token)).guilds[0].permissions.includes('bank.edit'));
    // It's the same person as when they sign in with Discord.
    const discord = await s.signIn('100009', ['captain'], 'Grandpa Joe');
    assert.equal((await s.api(discord, 'GET', 'pulse')).body.memberName, 'Grandpa Joe');
    assert.equal(s.d1.db.prepare("SELECT COUNT(*) AS n FROM members WHERE name = 'Grandpa Joe'").get()!['n'], 1);

    const list = await s.api(council, 'GET', 'links');
    assert.equal(list.body.links[0].usedAt, s.now - 6 * 60_000);
    assert.equal(list.body.links[0].signedIn, 1);
    assert.equal((await s.api(council, 'GET', 'links/people?q=gran')).body[0].hasLink, true);
  });

  test('not for someone outside the server, or whose rank has no access', async () => {
    const { s, council } = await guild();
    assert.equal((await s.api(council, 'POST', 'links', { discordId: '100077' })).status, 400);
    s.discord.set('100078', { roles: ['visitor'], nick: 'Visitor' });
    assert.equal((await s.api(council, 'POST', 'links', { discordId: '100078' })).status, 400);
    assert.equal((await s.api(council, 'POST', 'links', { discordId: 'link-1234' })).status, 400);
  });

  test('for someone not on Discord: a name and a rank, never one of the leaders', async () => {
    const { s, council, open, me } = await guild();
    const ranks = (await s.api(council, 'GET', 'links')).body.ranks;
    assert.deepEqual(ranks, [
      { id: 'captain', name: 'Captain' },
      { id: 'veteran', name: 'Veteran' },
      { id: 'member', name: 'Member' },
    ]);
    assert.equal((await s.api(council, 'POST', 'links', { name: 'Old Tom', roleId: 'council' })).status, 400);
    assert.equal((await s.api(council, 'POST', 'links', { name: 'Old Tom', roleId: 'nonsense' })).status, 400);

    const made = await s.api(council, 'POST', 'links', { name: 'Old Tom', roleId: 'veteran' });
    assert.equal(made.status, 201);
    assert.deepEqual(made.body.link.rank, { id: 'veteran', name: 'Veteran' });
    assert.equal(made.body.link.kind, 'typed');
    assert.equal((await s.api(council, 'POST', 'links', { name: 'old tom', roleId: 'member' })).status, 409);

    const lookups = s.lookups;
    const token = (await open(made.body.key)).body.token;
    const who = await me(token);
    assert.equal(who.name, 'Old Tom');
    assert.deepEqual(who.guilds[0].permissions, ['sales.view', 'sales.add', 'bank.view', 'timers.use', 'crafters.view', 'crafters.edit', 'requests.add', 'notes.edit', 'players.add', 'loot.roll', 'wishlist.use']);
    // Discord is never asked about someone who isn't on it.
    s.now += 60 * 60_000;
    await me(token);
    assert.equal(s.lookups, lookups);
    // What they do is theirs.
    const sale = await s.api(token, 'POST', 'sales', { requestId: s.rid(), kind: 'sold', item: 'Silk', quantity: 1, totalCopper: 100 });
    assert.equal(sale.status, 201);
    assert.equal(sale.body.member.name, 'Old Tom');

    // Renamed, and made a Captain.
    const changed = await s.api(council, 'PATCH', `links/${made.body.link.id}`, { name: 'Tom the Elder', roleId: 'captain' });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.name, 'Tom the Elder');
    assert.ok((await me(token)).guilds[0].permissions.includes('bank.edit'));
    assert.equal((await s.api(council, 'PATCH', `links/${made.body.link.id}`, { roleId: 'council' })).status, 400);
  });

  test("a link can't do what only the leaders can, even a leader's own", async () => {
    const { s, council, open, me } = await guild();
    const made = await s.api(council, 'POST', 'links', { discordId: '100001' });
    const token = (await open(made.body.key)).body.token;
    const perms = (await me(token)).guilds[0].permissions;
    assert.ok(perms.includes('bank.edit'));
    for (const p of COUNCIL_ONLY) assert.ok(!perms.includes(p), p);
    assert.ok(COUNCIL_ONLY.includes('links.manage') && COUNCIL_ONLY.includes('notes.leaders'));
    assert.equal((await s.api(token, 'GET', 'links')).status, 403);
    // Signed in with Discord, they still can.
    assert.equal((await s.api(council, 'GET', 'links')).status, 200);
  });

  test('switched off, or replaced: the old link stops working and signs out whoever used it', async () => {
    const { s, council, open, me } = await guild();
    const made = await s.api(council, 'POST', 'links', { name: 'Old Tom', roleId: 'member' });
    const id = made.body.link.id;
    const token = (await open(made.body.key)).body.token;
    assert.equal((await me(token)).name, 'Old Tom');

    const fresh = await s.api(council, 'POST', `links/${id}/new`);
    assert.equal(fresh.status, 200);
    assert.notEqual(fresh.body.key, made.body.key);
    assert.equal((await s.send('GET', '/api/me', { token })).status, 401);
    assert.equal((await open(made.body.key)).status, 401);
    const again = (await open(fresh.body.key)).body.token;
    assert.equal((await me(again)).name, 'Old Tom');

    const off = await s.api(council, 'POST', `links/${id}/off`);
    assert.equal(off.body.on, false);
    assert.equal(off.body.signedIn, 0);
    assert.equal((await s.send('GET', '/api/me', { token: again })).status, 401);
    const refused = await open(fresh.body.key);
    assert.equal(refused.status, 401);
    assert.match(refused.body.message, /doesn't work any more/);

    // Making them a link again brings it back, as a new one.
    const back = await s.api(council, 'POST', `links/${id}/new`);
    assert.equal(back.body.link.on, true);
    assert.equal((await open(back.body.key)).status, 200);
    // Each step is on record.
    const log = s.d1.db.prepare("SELECT action FROM audit_log WHERE subject = 'sign-in-link' ORDER BY id").all().map((r) => r['action']);
    assert.deepEqual(log, ['made', 'new-link', 'off', 'new-link']);
  });

  test("a second link for someone replaces the first; a Discord account's name and rank can't be changed here", async () => {
    const { s, council, open } = await guild();
    s.discord.set('100009', { roles: ['veteran'], nick: 'Grandpa Joe' });
    const first = await s.api(council, 'POST', 'links', { discordId: '100009' });
    const second = await s.api(council, 'POST', 'links', { discordId: '100009' });
    assert.equal(second.body.link.id, first.body.link.id);
    assert.equal((await open(first.body.key)).status, 401);
    assert.equal((await open(second.body.key)).status, 200);
    assert.equal((await s.api(council, 'GET', 'links')).body.links.length, 1);
    assert.equal((await s.api(council, 'PATCH', `links/${first.body.link.id}`, { name: 'Joe' })).status, 400);
  });

  test("Discord's search not answering: those already known here are still found", async () => {
    const { s, council } = await guild();
    const real = s.fetch;
    s.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).includes('/members/search') ? new Response('', { status: 500 }) : real(input, init))) as typeof fetch;
    const found = await s.api(council, 'GET', 'links/people?q=ca');
    assert.deepEqual(found.body, [{ discordId: '100002', name: 'Cap', username: null, hasLink: false }]);
    assert.deepEqual((await s.api(council, 'GET', 'links/people?q=c')).body, []);
  });

  test('a bad key is refused, and sessions from Discord sign-in still last a week', async () => {
    const { s, open, mem } = await guild();
    assert.equal((await open('x'.repeat(43))).status, 401);
    assert.equal((await s.send('POST', '/auth/link', { body: {} })).status, 400);
    s.now += 8 * 24 * 3_600_000;
    assert.equal((await s.send('GET', '/api/me', { token: mem })).status, 401);
  });
});
