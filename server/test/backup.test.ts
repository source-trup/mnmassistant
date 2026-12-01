import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { NOT_KEPT, backUp, restoreSql } from '../src/backup.ts';
import type { Ctx } from '../src/env.ts';
import { daily } from '../src/index.ts';
import { FakeD1, TestServer } from './support.ts';

class FakeKV {
  kept = new Map<string, { text: string; opts: any }>();
  async put(key: string, text: string, opts: any) {
    this.kept.set(key, { text, opts });
  }
  async list({ prefix }: { prefix: string }) {
    return { keys: [...this.kept.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) };
  }
}

const ctxOf = (s: TestServer, kv: FakeKV | undefined): Ctx => ({ env: { ...s.env, BACKUPS: kv as any }, db: s.env.DB, now: s.now, fetch: s.fetch, dev: false, defer: () => {} });
const tables = (d: FakeD1) => (d.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
const all = (d: FakeD1, t: string) => d.db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2, 3`).all().map((r) => ({ ...r }));

/** A guild that has used everything, with the kinds of text that break things. */
async function busy(): Promise<TestServer> {
  const s = new TestServer();
  const council = await s.signIn('1', ['council'], "O'Brien \"the\" ☠️");
  const member = await s.signIn('2', ['member'], 'Mem');
  const nasty = "It's a \"test\"; DROP TABLE sales; -- \\n 100% 日本語 🗡️";
  const vault = (await s.api(council, 'POST', 'bank/locations', { name: "Vault's" })).body.id;
  for (let i = 0; i < 7; i++) await s.api(council, 'POST', 'bank/moves', { requestId: s.rid(), action: 'add', item: `Silk ${i}`, count: i + 1, locationId: vault, reason: nasty });
  await s.api(member, 'POST', 'sales', { requestId: s.rid(), kind: 'sold', item: 'Silk 1', quantity: 1, totalCopper: 12, note: nasty });
  await s.api(member, 'POST', 'requests', { requestId: s.rid(), item: 'Silk 1', count: 1, note: nasty });
  const n = (await s.api(member, 'POST', 'notes', { requestId: s.rid(), scope: 'all', title: 'Rules', body: `one\ntwo\r\n\n${nasty}\tthree` })).body;
  await s.api(council, 'PATCH', `notes/${n.id}`, { version: 1, title: 'Rules', body: 'x\n'.repeat(5000) });
  await s.api(member, 'POST', 'crafters', { requestId: s.rid(), name: 'Forge', skills: [{ skill: 'Smithing', level: 5 }], items: [] });
  const p = (await s.api(member, 'POST', 'players', { requestId: s.rid(), name: 'Grabby', list: 'naughty', reason: nasty })).body;
  await s.api(council, 'POST', `players/${p.id}/approve`, { version: 1 });
  await s.api(member, 'POST', `players/${p.id}/notes`, { requestId: s.rid(), note: nasty });
  await s.api(member, 'POST', 'timers', { requestId: s.rid(), kind: 'timer', name: 'Camp', durationMs: 60_000 });
  await s.api(council, 'POST', 'bank/items', { item: 'Silk 1', version: 0, facts: { slots: ['chest'], stats: { ac: 3 }, source: nasty } });
  await s.api(member, 'GET', 'activity');
  return s;
}

describe('the daily copy', () => {
  test('has everything, and putting it back gives the same database', async () => {
    const s = await busy();
    for (const page of [1000, 10, 3]) {
      const kv = new FakeKV();
      const done = await backUp(ctxOf(s, kv), page);
      assert.equal(done.key, 'daily/2026-11-29');
      const copy = kv.kept.get(done.key)!.text;
      const back = new FakeD1();
      back.db.exec(restoreSql(copy));
      let rows = 0;
      for (const t of tables(s.d1)) {
        if (NOT_KEPT.includes(t)) continue;
        assert.deepEqual(all(back, t), all(s.d1, t), `${t}, ${page} at a time`);
        rows += all(s.d1, t).length;
      }
      assert.equal(done.rows, rows);
      assert.ok(rows > 40);
      assert.equal((back.db.prepare('PRAGMA foreign_key_check').all() as unknown[]).length, 0);
      // The restored history is still permanent, and goes on counting where it was.
      assert.throws(() => back.db.exec('DELETE FROM bank_moves'), /permanent/);
    }
  });

  test('never has sign-ins in it', async () => {
    const s = await busy();
    const kv = new FakeKV();
    await backUp(ctxOf(s, kv));
    const copy = kv.kept.get('daily/2026-11-29')!.text;
    const hashes = s.d1.db.prepare('SELECT token_hash FROM sessions').all() as { token_hash: string }[];
    assert.ok(hashes.length);
    for (const h of hashes) assert.ok(!copy.includes(h.token_hash));
    for (const t of NOT_KEPT) {
      assert.ok(tables(s.d1).includes(t), `${t} is still a table`);
      assert.ok(!copy.includes(`"${t}"`), t);
    }
  });

  test('old copies go by themselves; the first of each month stays longer, and is not replaced', async () => {
    const s = await busy();
    const kv = new FakeKV();
    await backUp(ctxOf(s, kv));
    const first = kv.kept.get('monthly/2026-11')!.text;
    s.now += 86_400_000;
    await backUp(ctxOf(s, kv));
    s.now += 86_400_000;
    await backUp(ctxOf(s, kv));
    assert.deepEqual([...kv.kept.keys()].sort(), ['daily/2026-11-29', 'daily/2026-11-30', 'daily/2026-12-01', 'monthly/2026-11', 'monthly/2026-12']);
    assert.equal(kv.kept.get('monthly/2026-11')!.text, first);
    assert.equal(kv.kept.get('daily/2026-11-30')!.opts.expirationTtl, 35 * 86_400);
    assert.equal(kv.kept.get('monthly/2026-11')!.opts.expirationTtl, 400 * 86_400);
  });

  test('goes on in smaller pages when one is too big; other trouble is not hidden', async () => {
    const s = await busy();
    const real = s.d1.batch.bind(s.d1);
    let refused = 0;
    s.d1.batch = async (stmts) => {
      const big = stmts.find((x) => /group_concat/.test(x.sql) && (x.args[1] as number) - (x.args[0] as number) > 50 && (x.args[1] as number) < 1e9);
      const single = stmts.filter((x) => /"bank_moves"/.test(x.sql) && /group_concat/.test(x.sql)).length === 1;
      if (big || single) {
        refused++;
        throw new Error('D1_ERROR: string or blob too big: SQLITE_TOOBIG');
      }
      return real(stmts);
    };
    const kv = new FakeKV();
    await assert.rejects(backUp(ctxOf(s, kv)), /too big/); // seven rows never fill a page of 8: it gives up rather than go on forever
    assert.ok(refused >= 3);
    const ok = await backUp(ctxOf(s, kv), 5);
    assert.ok(ok.rows > 40);
    s.d1.batch = async () => {
      throw new Error('no such table');
    };
    await assert.rejects(backUp(ctxOf(s, kv)), /no such table/);
  });

  test('each day: old sign-ins go even when the copy fails, and the failure shows', async () => {
    const s = await busy();
    s.now += 30 * 86_400_000;
    await assert.rejects(daily(ctxOf(s, undefined)), /BACKUPS/);
    assert.equal(all(s.d1, 'sessions').length, 0);
    const kv = new FakeKV();
    await daily(ctxOf(s, kv));
    assert.ok(kv.kept.has('daily/2026-12-29'));
  });

  test('something else is refused', () => {
    assert.throws(() => restoreSql('{"hello":1}\n'), /isn't one of these/);
    assert.throws(() => restoreSql('{"backup":1}\n[1,2]\n'), /damaged/);
    assert.throws(() => restoreSql('{"backup":1}\n{"table":"a","columns":["x"]}\n[1,2]\n'), /damaged/);
  });
});
