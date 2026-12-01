import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { withTimes } from '../src/bank-times.ts';
import { TestServer } from './support.ts';

const DAY = 24 * 3_600_000;

async function bank() {
  const s = new TestServer();
  const council = await s.signIn('1', ['council'], 'Kael');
  const t0 = s.now;
  const vault = (await s.api(council, 'POST', 'bank/locations', { name: 'Vault' })).body.id;
  const chest = (await s.api(council, 'POST', 'bank/locations', { name: 'Chest' })).body.id;
  const names: Record<string, string> = { [vault]: 'vault', [chest]: 'chest' };
  /** Signed in again: a sign-in doesn't last as long as these tests pretend to. */
  let token = council;
  const later = async (days: number) => {
    s.now += days * DAY;
    token = await s.signIn('1', ['council'], 'Kael');
  };
  const act = async (action: string, count: number, locationId = vault, more = {}) => {
    const r = await s.api(token, 'POST', 'bank/moves', { requestId: s.rid(), action, item: 'Silk', count, locationId, ...more });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  };
  /** "vault 5@0/3": five in the vault, in the bank since day 0 and there since day 3. */
  const times = async () =>
    ((await s.api(token, 'GET', 'bank')).body.stock as any[]).flatMap((x) => x.lots.map((l: any) => `${names[x.locationId]} ${l.count}@${(l.since - t0) / DAY}/${(l.here - t0) / DAY}`)).sort();
  return { s, vault, chest, act, later, times };
}

describe('how long things have been in the bank', () => {
  test('moving keeps the time in the bank, and starts the time there again', async () => {
    const { vault, chest, act, later, times } = await bank();
    await act('add', 5);
    await later(3);
    assert.deepEqual(await times(), ['vault 5@0/0']);
    await act('move', 2, vault, { toLocationId: chest });
    assert.deepEqual(await times(), ['chest 2@0/3', 'vault 3@0/0']);
    await later(2);
    await act('move', 2, chest, { toLocationId: vault });
    assert.deepEqual(await times(), ['vault 2@0/5', 'vault 3@0/0']);
  });

  test('the longest there goes first; what is put back starts again', async () => {
    const { act, later, times } = await bank();
    await act('add', 4);
    await later(10);
    await act('add', 6);
    await later(1);
    await act('remove', 1);
    assert.deepEqual(await times(), ['vault 3@0/0', 'vault 6@10/10']);
    await act('remove', 5);
    assert.deepEqual(await times(), ['vault 4@10/10']);
    await act('remove', 4);
    await later(4);
    await act('add', 2);
    assert.deepEqual(await times(), ['vault 2@15/15']);
  });

  test('a corrected count: more came in then, fewer went', async () => {
    const { act, later, times } = await bank();
    await act('add', 5);
    await later(7);
    await act('set', 8);
    assert.deepEqual(await times(), ['vault 3@7/7', 'vault 5@0/0']);
    await act('set', 2);
    assert.deepEqual(await times(), ['vault 2@7/7']);
    await act('set', 2);
    assert.deepEqual(await times(), ['vault 2@7/7']);
  });

  test('a mixture moved keeps each its own time; a request taken out counts like any other', async () => {
    const { s, vault, chest, act, later, times } = await bank();
    await act('add', 2);
    await later(5);
    await act('add', 2);
    await later(5);
    await act('move', 3, vault, { toLocationId: chest });
    assert.deepEqual(await times(), ['chest 1@5/10', 'chest 2@0/10', 'vault 1@5/5']);
    const mem = await s.signIn('9', ['member'], 'Mem');
    const cap = await s.signIn('8', ['captain'], 'Cap');
    const r = (await s.api(mem, 'POST', 'requests', { requestId: s.rid(), item: 'Silk', count: 1 })).body;
    assert.equal((await s.api(cap, 'POST', `requests/${r.id}/decide`, { decision: 'approved', locationId: chest, count: 1 })).status, 200);
    assert.deepEqual(await times(), ['chest 1@0/10', 'chest 1@5/10', 'vault 1@5/5']);
  });

  test('only the Council is told; the times are nowhere in what others get', async () => {
    const { s, act } = await bank();
    await act('add', 5);
    for (const role of ['member', 'veteran', 'captain']) {
      const t = await s.signIn(`2${role}`, [role], role);
      const b = (await s.api(t, 'GET', 'bank')).body;
      assert.equal(b.stock.length, 1);
      assert.deepEqual(Object.keys(b.stock[0]).sort(), ['count', 'item', 'locationId'], role);
      assert.doesNotMatch(JSON.stringify(b.stock), /lots|since|here/);
    }
    // Their rank's permission, not its name, is what counts.
    s.d1.db.exec("DELETE FROM guild_permissions WHERE permission = 'bank.times'");
    const c = await s.signIn('1', ['council'], 'Kael');
    assert.equal((await s.api(c, 'GET', 'bank')).body.stock[0].lots, undefined);
  });

  test('the migration gives it to the leaders, and to nobody else', async () => {
    const { s } = await bank();
    s.d1.db.exec("DELETE FROM guild_permissions WHERE permission = 'bank.times'");
    const sql = readFileSync(fileURLToPath(import.meta.resolve('../migrations/0009_bank_times.sql')), 'utf8');
    s.d1.db.exec(sql);
    s.d1.db.exec(sql);
    const rows = s.d1.db.prepare("SELECT role_id AS r FROM guild_permissions WHERE permission = 'bank.times'").all() as { r: string }[];
    assert.deepEqual(rows.map((x) => x.r), ['council']);
  });

  test('many lots in one place are put together, and none is lost', () => {
    const moves = Array.from({ length: 50 }, (_, i) => ({ op: `o${i}`, action: 'add', item: 'Silk', locationId: 'v', delta: 2, at: i }));
    const [s] = withTimes([{ item: 'Silk', locationId: 'v', count: 100 }], moves);
    assert.equal(s.lots!.length, 20);
    assert.equal(s.lots!.reduce((n, l) => n + l.count, 0), 100);
    assert.equal(s.lots![0].since, 0);
    // A history that doesn't add up (it can't, but) does no harm.
    assert.deepEqual(withTimes([{ item: 'Silk', locationId: 'v', count: 1 }], [{ op: 'x', action: 'remove', item: 'Silk', locationId: 'v', delta: -5, at: 1 }])[0].lots, []);
  });
});
