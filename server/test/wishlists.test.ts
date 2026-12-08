import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { WISH_LIMITS, type Wish } from '../../src/app/guild/shared/types.ts';
import { TestServer } from './support.ts';

const MIN = 60_000;

async function guild() {
  const s = new TestServer();
  const council = await s.signIn('1', ['council'], 'Kael');
  const captain = await s.signIn('2', ['captain'], 'Cap');
  const mem = await s.signIn('3', ['member'], 'Mem');
  const vet = await s.signIn('4', ['veteran'], 'Vet');
  const add = (t: string, body: object) => s.api(t, 'POST', 'wishlists', { requestId: s.rid(), ...body });
  const list = async (t: string) => (await s.api(t, 'GET', 'wishlists')).body as Wish[];
  return { s, council, captain, mem, vet, add, list };
}

describe('wishlists', () => {
  test('anyone keeps their own, and sees everyone’s', async () => {
    const { s, add, list, mem, vet } = await guild();
    const r = await add(mem, { item: '  Fine Steel Sword ', where: 'Goblin camp, Rotting Woods', character: 'Alty', note: 'For my alt' });
    assert.equal(r.status, 201);
    assert.deepEqual(
      { ...r.body, id: undefined, at: undefined },
      { id: undefined, member: { id: r.body.member.id, name: 'Mem' }, item: 'Fine Steel Sword', where: 'Goblin camp, Rotting Woods', character: 'Alty', note: 'For my alt', got: null, at: undefined, reactions: [], comments: [] },
    );
    s.now += MIN;
    // Something no database knows about, and nowhere to say where: still fine.
    assert.equal((await add(vet, { item: 'Mystery Ring of Nobody Knows' })).status, 201);
    const all = await list(vet);
    assert.deepEqual(
      all.map((w) => `${w.member.name}: ${w.item} @ ${w.where}`),
      ['Mem: Fine Steel Sword @ Goblin camp, Rotting Woods', 'Vet: Mystery Ring of Nobody Knows @ '],
    );
  });

  test('the same item once per character; a retry adds it once', async () => {
    const { s, add, list, mem } = await guild();
    assert.equal((await add(mem, { item: 'Cloak' })).status, 201);
    const again = await add(mem, { item: 'cloak ' });
    assert.equal(again.status, 409);
    assert.match(again.body.message, /cloak is on your wishlist already/i);
    assert.equal((await add(mem, { item: 'Cloak', character: 'Alty' })).status, 201);
    const rid = s.rid();
    await s.api(mem, 'POST', 'wishlists', { requestId: rid, item: 'Boots' });
    assert.equal((await s.api(mem, 'POST', 'wishlists', { requestId: rid, item: 'Boots' })).status, 201);
    assert.equal((await list(mem)).length, 3);
  });

  test('only the owner changes it or marks it got; officers can take anything off', async () => {
    const { s, add, list, mem, vet, captain } = await guild();
    const w = (await add(mem, { item: 'Cloak', where: 'Somewhere' })).body as Wish;
    assert.equal((await s.api(vet, 'PATCH', `wishlists/${w.id}`, { where: 'Elsewhere' })).status, 403);
    const got = await s.api(mem, 'PATCH', `wishlists/${w.id}`, { got: true, where: 'The crypt' });
    assert.equal(got.body.got, s.now);
    assert.equal(got.body.where, 'The crypt');
    assert.equal((await s.api(mem, 'PATCH', `wishlists/${w.id}`, { got: false })).body.got, null);
    assert.equal((await s.api(vet, 'DELETE', `wishlists/${w.id}`)).status, 403);
    assert.equal((await s.api(captain, 'DELETE', `wishlists/${w.id}`)).status, 200);
    assert.deepEqual(await list(mem), []);
    // Gone, so it can go on again.
    assert.equal((await add(mem, { item: 'Cloak' })).status, 201);
  });

  test('comments: anyone writes them, the writer or an officer removes them', async () => {
    const { s, add, mem, vet, captain } = await guild();
    const w = (await add(mem, { item: 'Cloak' })).body as Wish;
    const said = await s.api(vet, 'POST', `wishlists/${w.id}/comments`, { requestId: s.rid(), text: 'Dropped for me twice\nlast week' });
    assert.equal(said.status, 201);
    const c = said.body.comments[0];
    assert.equal(c.text, 'Dropped for me twice\nlast week');
    assert.equal(c.by.name, 'Vet');
    assert.equal((await s.api(vet, 'POST', `wishlists/${w.id}/comments`, { requestId: s.rid(), text: '   ' })).status, 400);
    assert.equal((await s.api(vet, 'POST', `wishlists/${w.id}/comments`, { requestId: s.rid(), text: 'x'.repeat(WISH_LIMITS.comment + 1) })).status, 400);
    assert.equal((await s.api(mem, 'POST', `wishlists/${w.id}/drop-comment`, { commentId: c.id })).status, 403);
    assert.equal((await s.api(captain, 'POST', `wishlists/${w.id}/drop-comment`, { commentId: c.id })).body.comments.length, 0);
  });

  test('reactions on a wish and on a comment, once each per person, and taken back', async () => {
    const { s, add, mem, vet, council } = await guild();
    const w = (await add(mem, { item: 'Cloak' })).body as Wish;
    const c = (await s.api(vet, 'POST', `wishlists/${w.id}/comments`, { requestId: s.rid(), text: 'Nice' })).body.comments[0];
    const react = (t: string, body: object) => s.api(t, 'POST', `wishlists/${w.id}/react`, body);
    await react(vet, { emote: 'up', on: true });
    await react(vet, { emote: 'up', on: true });
    await react(council, { emote: 'up', on: true });
    await react(council, { emote: 'hype', on: true });
    let now = (await react(mem, { emote: 'heart', on: true, commentId: c.id })).body as Wish;
    assert.deepEqual(
      now.reactions.map((r) => `${r.emote}: ${r.by.map((b) => b.name).join(', ')}`),
      ['up: Vet, Kael', 'hype: Kael'],
    );
    assert.deepEqual(now.comments[0].reactions.map((r) => `${r.emote}: ${r.by.map((b) => b.name).join(', ')}`), ['heart: Mem']);
    now = (await react(vet, { emote: 'up', on: false })).body;
    assert.deepEqual(now.reactions.map((r) => `${r.emote} ${r.by.length}`), ['up 1', 'hype 1']);
    assert.equal((await react(vet, { emote: 'poop', on: true })).status, 400);
    assert.equal((await react(vet, { emote: 'up', on: true, commentId: 'nope' })).status, 404);
  });

  test("tells others what's new; changes move the wishlists' rev", async () => {
    const { s, add, mem, vet } = await guild();
    const rev = async () => (await s.api(vet, 'GET', 'pulse')).body.revs.wishlists ?? 0;
    const before = await rev();
    const w = (await add(mem, { item: 'Cloak' })).body as Wish;
    s.now += MIN;
    await add(mem, { item: 'Boots' });
    s.now += MIN;
    await s.api(vet, 'POST', `wishlists/${w.id}/comments`, { requestId: s.rid(), text: 'Nice' });
    await s.api(vet, 'POST', `wishlists/${w.id}/react`, { emote: 'up', on: true });
    assert.equal(await rev(), before + 4);
    const lines = async (t: string) => ((await s.api(t, 'GET', 'activity')).body.items as { by: string; text: string }[]).map((i) => `${i.by} ${i.text}`);
    assert.deepEqual(await lines(mem), ['Vet commented on your Cloak']);
    assert.deepEqual(await lines(vet), ['Mem added Boots to their wishlist, and 1 more']);
  });
});
