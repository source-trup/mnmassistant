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
assert.deepEqual((await call('GET', '/api/me', member)).body.guilds[0].permissions, ['sales.view', 'sales.add', 'bank.view']);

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
