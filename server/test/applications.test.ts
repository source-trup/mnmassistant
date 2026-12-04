import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { GAME_CLASSES } from '../../src/app/guild/shared/types.ts';
import { PER_GUILD, PER_SENDER, forgetSenders } from '../src/applications.ts';
import { TestServer } from './support.ts';

const HOOK = `https://discord.com/api/webhooks/12345/${'y'.repeat(30)}`;
const DAY = 24 * 3_600_000;

async function guild(env: object = { WEBHOOK_APPLICATIONS_DEMO: HOOK }) {
  const s = new TestServer(env);
  const council = await s.signIn('100001', ['council'], 'Kael');
  const captain = await s.signIn('100002', ['captain'], 'Cap');
  const mem = await s.signIn('100004', ['member'], 'Mem');
  let n = 0;
  const form = (more: object = {}) => ({
    requestId: `apply-${n++}-0000`,
    character: 'Brightblade',
    className: 'Paladin',
    level: 23,
    age: 41,
    times: ['weekday-nights', 'weekend-evenings'],
    experience: 'beginner',
    why: 'Friendly people.\n\nAnd I like the knight.',
    comments: '',
    discord: 'bright#1',
    website: '',
    ...more,
  });
  /** Sends an application from somewhere (an internet address), as anyone could. */
  const send = async (body: object, ip = '203.0.113.5') => {
    const res = await s.send('POST', '/public/guilds/demo/apply', { body, headers: { 'cf-connecting-ip': ip } });
    return { status: res.status, body: (await res.json()) as { ok?: boolean; message?: string } };
  };
  return { s, council, captain, mem, form, send };
}

describe('applications to join', () => {
  test("anyone can see which guilds there are, and apply without signing in", async () => {
    const { s, form, send } = await guild();
    const list = await s.send('GET', '/public/guilds');
    assert.deepEqual(await list.json(), [{ id: 'demo', name: 'Demo Guild' }]);
    assert.equal((await send(form())).status, 201);
    assert.equal((await s.send('POST', '/public/guilds/nope/apply', { body: form() })).status, 404);
  });

  test('Council and Captains are mentioned in Discord, with only the name, level and class', async () => {
    const { s, form, send } = await guild();
    // Discord's role ids are numbers.
    s.d1.db.exec("UPDATE guild_permissions SET role_id = CASE role_id WHEN 'council' THEN '900001' WHEN 'captain' THEN '900002' ELSE role_id END");
    await send(form({ character: '@everyone **Bright**' }));
    await s.settle();
    assert.equal(s.posts.length, 1);
    const p = s.posts[0];
    assert.equal(p.url, `${HOOK}?with_components=true`);
    assert.deepEqual(p.allowed_mentions.roles.sort(), ['900001', '900002']);
    assert.deepEqual(p.allowed_mentions.parse, []);
    assert.match(p.content, /^<@&\w+> <@&\w+> 📝 New application to join: \*\*\\@everyone \\\*\\\*Bright\\\*\\\*\*\*, level 23 Paladin\.$/);
    assert.ok(!p.content.includes('41') && !p.content.includes('knight'));
  });

  test("without a channel of its own, it goes to the requests channel", async () => {
    const { s, form, send } = await guild({ WEBHOOK_REQUESTS_DEMO: HOOK });
    await send(form());
    await s.settle();
    assert.equal(s.posts.length, 1);
  });

  test('only Council and Captains can read them; they see everything that was sent', async () => {
    const { s, council, captain, mem, form, send } = await guild();
    await send(form());
    assert.equal((await s.api(mem, 'GET', 'applications')).status, 403);
    const list = (await s.api(captain, 'GET', 'applications')).body;
    assert.equal((await s.api(council, 'GET', 'applications')).status, 200);
    assert.deepEqual({ ...list[0], id: '' }, {
      id: '',
      character: 'Brightblade',
      className: 'Paladin',
      level: 23,
      age: 41,
      times: ['weekday-nights', 'weekend-evenings'],
      experience: 'beginner',
      why: 'Friendly people.\n\nAnd I like the knight.',
      comments: '',
      discord: 'bright#1',
      status: 'new',
      at: s.now,
      history: [],
    });
    assert.equal((await s.api(captain, 'GET', 'pulse')).body.applications, 1);
    assert.equal((await s.api(mem, 'GET', 'pulse')).body.applications, 0);
  });

  test('what is sent is checked: the age and comments may be left out, the rest may not', async () => {
    const { s, captain, form, send } = await guild();
    assert.equal((await send(form({ age: null, comments: '', discord: '' }))).status, 201);
    for (const bad of [{ character: '' }, { className: 'Pirate' }, { level: 0 }, { level: 101 }, { age: 200 }, { times: [] }, { times: ['always'] }, { experience: 'god' }, { why: '  ' }, { requestId: 'x' }, { why: 'x'.repeat(3001) }]) {
      const r = await send(form(bad), `198.51.100.${Object.keys(bad)[0].length}`);
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    assert.equal((await s.api(captain, 'GET', 'applications')).body.length, 1);
  });

  test('a bot filling in the hidden box is told it went, and nothing happens', async () => {
    const { s, captain, form, send } = await guild();
    assert.equal((await send(form({ website: 'http://spam.example' }))).status, 201);
    await s.settle();
    assert.equal(s.posts.length, 0);
    assert.equal((await s.api(captain, 'GET', 'applications')).body.length, 0);
  });

  test('sent twice (a double click, a retry) is one application', async () => {
    const { s, captain, form, send } = await guild();
    const f = form();
    await send(f);
    assert.equal((await send(f)).status, 201);
    await s.settle();
    assert.equal(s.posts.length, 1);
    assert.equal((await s.api(captain, 'GET', 'applications')).body.length, 1);
  });

  test('a few a day from one place, a few dozen a day for the guild; where they came from is soon forgotten', async () => {
    const { s, form, send } = await guild();
    for (let i = 0; i < PER_SENDER; i++) assert.equal((await send(form())).status, 201);
    const refused = await send(form());
    assert.equal(refused.status, 429);
    assert.match(refused.body.message!, /wait until tomorrow/);
    assert.equal((await send(form(), '203.0.113.6')).status, 201);
    for (let i = PER_SENDER + 1; i < PER_GUILD; i++) await send(form(), `10.0.0.${i}`);
    assert.match((await send(form(), '10.0.1.1')).body.message!, /a lot of applications today/);
    s.now += DAY + 1;
    assert.equal((await send(form())).status, 201);

    s.now += 2 * DAY + 1;
    await forgetSenders({ env: s.env, db: s.env.DB, now: s.now, fetch: s.fetch, dev: false, defer: () => {} });
    assert.equal(s.d1.db.prepare('SELECT COUNT(*) AS n FROM applications WHERE sender_hash IS NOT NULL').get()!['n'], 0);
  });

  test('accepted (to invite), then joined; or declined; or accepted and never joined; each step on record', async () => {
    const { s, council, captain, form, send } = await guild();
    for (let i = 0; i < 3; i++) await send(form({ character: `Hero${i}` }), `10.1.0.${i}`);
    const ids = Object.fromEntries((await s.api(captain, 'GET', 'applications')).body.map((a: { id: string; character: string }) => [a.character, a.id]));
    const step = (who: string, id: string, from: string, status: string) => s.api(who, 'POST', `applications/${id}/status`, { from, status });

    assert.equal((await step(captain, ids['Hero0'], 'new', 'invite')).status, 200);
    assert.equal((await s.api(captain, 'GET', 'pulse')).body.applications, 3); // to invite still counts
    assert.equal((await step(council, ids['Hero0'], 'invite', 'joined')).status, 200);
    assert.equal((await step(captain, ids['Hero1'], 'new', 'declined')).status, 200);
    assert.equal((await step(captain, ids['Hero2'], 'new', 'invite')).status, 200);
    assert.equal((await step(captain, ids['Hero2'], 'invite', 'declined')).status, 200);
    // Someone else got there first.
    assert.equal((await step(council, ids['Hero1'], 'new', 'invite')).status, 409);
    // Not a step there is.
    assert.equal((await step(council, ids['Hero1'], 'declined', 'joined')).status, 400);
    assert.equal((await step(council, ids['Hero1'], 'declined', 'new')).status, 200);

    const list = (await s.api(captain, 'GET', 'applications')).body as { character: string; status: string; history: { action: string; by: string }[] }[];
    const of = (n: string) => list.find((a) => a.character === n)!;
    assert.equal(of('Hero0').status, 'joined');
    assert.deepEqual(of('Hero0').history.map((h) => `${h.action} ${h.by}`), ['accepted Cap', 'joined Kael']);
    assert.deepEqual(of('Hero2').history.map((h) => h.action), ['accepted', 'cancelled']);
    assert.equal(of('Hero2').status, 'declined');
    assert.equal(of('Hero1').status, 'new');
    assert.deepEqual(of('Hero1').history.map((h) => h.action), ['declined', 'reopened']);
    // The ones still to deal with come first.
    assert.equal(list[0].status === 'new' || list[0].status === 'invite', true);
    assert.equal((await s.api(captain, 'GET', 'pulse')).body.applications, 1);
  });

  test("the classes offered are the game's", () => {
    const data = readFileSync(join(import.meta.dirname, '../../src/app/classes/class-data.ts'), 'utf8');
    const names = [...data.matchAll(/"name":"([^"]+)","category"/g)].map((m) => m[1]);
    assert.deepEqual([...GAME_CLASSES], names);
  });
});
