/**
 * A quick pass over the real thing: `npm run dev` in one window, then `node test/smoke.mjs` in another.
 * Uses the pretend sign-in and the demo guild (see README.md), and leaves a little data in the local database.
 */
import assert from 'node:assert/strict';

const BASE = process.env.GUILD_URL ?? 'http://localhost:8787';
const rid = () => crypto.randomUUID();

async function call(method, path, token, body) {
  const res = await fetch(BASE + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const login = async (name, role) => (await call('POST', '/auth/dev', null, { name, guild: 'demo', roles: [role] })).body.token;
const api = (token, method, path, body) => call(method, `/api/guilds/demo/${path}`, token, body);

const member = await login('Smoke Member', 'role-member');
const officer = await login('Smoke Officer', 'role-captain');
assert.deepEqual((await call('GET', '/api/me', member)).body.guilds[0].permissions, ['sales.view', 'sales.add', 'bank.view', 'timers.use', 'crafters.view', 'crafters.edit', 'requests.add', 'notes.edit', 'players.add']);

const sale = { requestId: rid(), kind: 'sold', item: 'Iron Ore', quantity: 3, totalCopper: 23512 };
const twice = await Promise.all([api(member, 'POST', 'sales', sale), api(member, 'POST', 'sales', sale)]);
assert.equal(twice[0].body.id, twice[1].body.id);
const id = twice[0].body.id;
const edited = await api(officer, 'PATCH', `sales/${id}`, { version: 1, note: 'smoke' });
assert.equal(edited.status, 200, JSON.stringify(edited.body));
assert.equal((await api(officer, 'PATCH', `sales/${id}`, { version: 1, note: 'stale' })).status, 409);
assert.equal((await api(member, 'POST', `sales/${id}/undo`)).status, 200);
assert.deepEqual((await api(officer, 'GET', `sales/${id}/history`)).body.map((h) => h.action), ['undo', 'edit']);

const name = `Smoke ${Date.now()}`;
const loc = (await api(officer, 'POST', 'bank/locations', { name })).body.id;
const op = (action, count, more = {}) => api(officer, 'POST', 'bank/moves', { requestId: rid(), action, item: name, count, locationId: loc, ...more });
assert.equal((await op('add', 20)).status, 201);
const many = await Promise.all(Array.from({ length: 30 }, () => op('remove', 1)));
assert.equal(many.filter((r) => r.status === 201).length, 20);
assert.equal(many.filter((r) => r.status === 409).length, 10);
assert.equal((await op('add', 1, { locationId: 'nowhere' })).status, 400);
assert.equal((await op('remove', 1, { item: 'Never seen' })).status, 409);
assert.equal((await op('set', 5, { expected: 3 })).status, 409);
assert.equal((await op('set', 5, { expected: 0 })).status, 201);
assert.equal((await api(member, 'POST', 'bank/moves', { requestId: rid(), action: 'add', item: 'x', count: 1, locationId: loc })).status, 403);
assert.equal((await call('POST', '/discord/interactions', null, { type: 1 })).status, 401);
assert.equal((await call('GET', '/api/me', null)).status, 401);
console.log('smoke: all good');

// Timers, crafters, requests and notes.
const council = await login('Smoke Council', 'role-council');
const p0 = (await api(member, 'GET', 'pulse')).body;
assert.ok(Math.abs(p0.now - Date.now()) < 10_000);
const st = (await api(member, 'POST', 'timers', { requestId: rid(), kind: 'camp', name: 'Smoke', durationMs: 60_000 })).body;
const presses = await Promise.all(Array.from({ length: 4 }, () => api(officer, 'POST', `timers/${st.id}/op`, { op: 'ph', requestId: rid() })));
const counted = (await api(member, 'GET', 'pulse')).body.timers.find((t) => t.id === st.id);
assert.equal(counted.ph, presses.filter((r) => r.status === 200).length);
assert.equal(counted.kills.length, counted.ph);
assert.equal((await api(member, 'DELETE', `timers/${st.id}`)).status, 200);
const cr = (await api(member, 'POST', 'crafters', { requestId: rid(), name: 'Smoke', skills: [{ skill: 'Smithing', level: 5 }] })).body;
assert.equal((await api(officer, 'DELETE', `crafters/${cr.id}`)).status, 200);
const loc2 = (await api(officer, 'POST', 'bank/locations', { name: `${name} 2` })).body.id;
await api(officer, 'POST', 'bank/moves', { requestId: rid(), action: 'add', item: `${name} r`, count: 5, locationId: loc2 });
const rq = (await api(member, 'POST', 'requests', { requestId: rid(), item: `${name} r`, count: 3 })).body;
await Promise.all([officer, council].map((t) => api(t, 'POST', `requests/${rq.id}/decide`, { decision: 'approved', locationId: loc2 })));
assert.equal((await api(member, 'GET', 'bank')).body.stock.find((s) => s.locationId === loc2).count, 2);
const nt = (await api(council, 'POST', 'notes', { requestId: rid(), scope: 'leaders', title: 'Smoke', body: 'x' })).body;
assert.equal((await api(officer, 'GET', `notes/${nt.id}`)).status, 404);
assert.equal((await api(council, 'PATCH', `notes/${nt.id}`, { version: 1, body: 'y' })).body.version, 2);
assert.equal((await api(council, 'DELETE', `notes/${nt.id}`)).status, 200);
const who = { requestId: rid(), name: `${name} player`, list: 'naughty', reason: 'smoke' };
const [pl] = (await Promise.all([api(member, 'POST', 'players', who), api(member, 'POST', 'players', who)])).map((r) => r.body);
assert.equal(pl.reviewed, null);
assert.equal((await api(member, 'POST', 'players', { ...who, requestId: rid() })).status, 409);
assert.equal((await api(member, 'POST', `players/${pl.id}/approve`, { version: 1 })).status, 403);
await Promise.all([officer, council].map((t) => api(t, 'POST', `players/${pl.id}/approve`, { version: 1 })));
assert.equal((await api(member, 'PATCH', `players/${pl.id}`, { version: 1, reason: 'changed' })).body.reviewed, null);
assert.deepEqual((await api(council, 'GET', `players/${pl.id}/history`)).body.map((h) => h.action), ['edit', 'approve']);
assert.equal((await api(member, 'DELETE', `players/${pl.id}`)).status, 200);
const made = { item: `${name} crown`, version: 0, facts: { slots: ['head'], stats: { wis: 9 } } };
assert.equal((await api(member, 'POST', 'bank/items', made)).status, 403);
assert.deepEqual((await Promise.all([api(officer, 'POST', 'bank/items', made), api(officer, 'POST', 'bank/items', made)])).map((r) => r.status), [200, 200]);
assert.equal((await api(council, 'POST', 'bank/items', { ...made, facts: { stats: { wis: 1 } } })).status, 409);
await api(officer, 'POST', 'bank/moves', { requestId: rid(), action: 'add', item: made.item, count: 1, locationId: loc2 });
const crown = (await api(member, 'GET', 'bank')).body.items.find((i) => i.item === made.item);
assert.deepEqual([JSON.parse(crown.own).stats.wis, crown.version], [9, 1]);
assert.equal((await api(member, 'GET', `lookup?q=${encodeURIComponent(made.item)}`)).body[0].item, made.item);
const p1 = (await api(member, 'GET', 'pulse')).body;
for (const a of ['bank', 'crafters', 'requests', 'notes', 'players']) assert.ok(p1.revs[a] > (p0.revs[a] ?? 0), a);
console.log('smoke: new features good');
