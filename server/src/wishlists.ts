import { WISH_EMOTES, WISH_LIMITS, type Wish, type WishComment, type WishEmote, type WishReaction } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, forbidden, keyOf, notFound, oneOf, requestId, text, writing } from './http.ts';
import { need, type Member } from './members.ts';

/**
 * Wishlists: the gear each member is after and where it drops, so the guild can see what to go for. Everyone keeps their
 * own list, and comments and reacts on everyone's; officers can take anything away.
 */

type WishRow = { id: string; member_id: string; member_name: string; item: string; location: string; character: string; note: string; got_at: number | null; created_at: number };
type CommentRow = { id: string; wish_id: string; member_id: string; member_name: string; text: string; at: number };
type ReactionRow = { wish_id: string; comment_id: string; member_id: string; member_name: string; emote: WishEmote };

export async function listWishes(ctx: Ctx, me: Member): Promise<Wish[]> {
  need(me, 'wishlist.use');
  return wishes(ctx, me.guildId, null);
}

export async function addWish(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<Wish> {
  need(me, 'wishlist.use');
  const rid = requestId(v['requestId']);
  const f = fields(v);
  const again = await ctx.db.prepare('SELECT id FROM wishes WHERE guild_id = ?1 AND request_id = ?2').bind(me.guildId, rid).first<{ id: string }>();
  if (again) return wishById(ctx, me, again.id); // sent twice: it's in
  const n = await ctx.db.prepare('SELECT COUNT(*) AS n FROM wishes WHERE guild_id = ?1 AND member_id = ?2 AND removed_at IS NULL').bind(me.guildId, me.id).first<{ n: number }>();
  if ((n?.n ?? 0) >= WISH_LIMITS.perMember) throw conflict(`Your wishlist has ${WISH_LIMITS.perMember} items already. Take off some you've got, or no longer want.`);
  const id = crypto.randomUUID();
  try {
    await ctx.db
      .prepare(
        `INSERT INTO wishes (id, guild_id, member_id, item, item_key, location, character, note, created_at, changed_at, request_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10)`,
      )
      .bind(id, me.guildId, me.id, f.item, keyOf(f.item), f.where, f.character, f.note, ctx.now, rid)
      .run();
  } catch (e) {
    throw twice(e, f);
  }
  return wishById(ctx, me, id);
}

export async function editWish(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<Wish> {
  const old = await wishById(ctx, me, id);
  if (old.member.id !== me.id) throw forbidden('You can only change your own wishlist.');
  const f = fields({ item: old.item, where: old.where, character: old.character, note: old.note, ...v });
  const got = v['got'] === undefined ? old.got : v['got'] === true ? (old.got ?? ctx.now) : v['got'] === false ? null : bad('got should be true or false.');
  try {
    await ctx.db
      .prepare(
        `UPDATE wishes SET item = ?3, item_key = ?4, location = ?5, character = ?6, note = ?7, got_at = ?8, changed_at = ?9
         WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NULL`,
      )
      .bind(me.guildId, id, f.item, keyOf(f.item), f.where, f.character, f.note, got, ctx.now)
      .run();
  } catch (e) {
    throw twice(e, f);
  }
  return wishById(ctx, me, id);
}

export async function removeWish(ctx: Ctx, me: Member, id: string): Promise<void> {
  const old = await wishById(ctx, me, id);
  if (old.member.id !== me.id && !me.permissions.has('wishlist.manage')) throw forbidden('You can only take things off your own wishlist.');
  await ctx.db.prepare('UPDATE wishes SET removed_at = ?3, removed_by = ?4 WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NULL').bind(me.guildId, id, ctx.now, me.id).run();
}

export async function addComment(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<Wish> {
  const wish = await wishById(ctx, me, id);
  const rid = requestId(v['requestId']);
  const said = writing(v['text'], 'Your comment', WISH_LIMITS.comment, true);
  if (wish.comments.length >= WISH_LIMITS.comments) throw conflict(`That has ${WISH_LIMITS.comments} comments already.`);
  await ctx.db
    .prepare('INSERT INTO wish_comments (id, guild_id, wish_id, member_id, text, at, request_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT (guild_id, request_id) DO NOTHING')
    .bind(crypto.randomUUID(), me.guildId, id, me.id, said, ctx.now, rid)
    .run();
  return wishById(ctx, me, id);
}

export async function removeComment(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<Wish> {
  const wish = await wishById(ctx, me, id);
  const c = wish.comments.find((x) => x.id === v['commentId']);
  if (!c) throw notFound('That comment is no longer there.');
  if (c.by.id !== me.id && !me.permissions.has('wishlist.manage')) throw forbidden('You can only remove your own comments.');
  await ctx.db.prepare('UPDATE wish_comments SET removed_at = ?3, removed_by = ?4 WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NULL').bind(me.guildId, c.id, ctx.now, me.id).run();
  return wishById(ctx, me, id);
}

/** Puts a reaction on a wish, or on one of its comments (`commentId`), or takes yours off (`on: false`). */
export async function react(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<Wish> {
  const wish = await wishById(ctx, me, id);
  const emote = oneOf(v['emote'], 'Reaction', WISH_EMOTES);
  const commentId = v['commentId'] === undefined || v['commentId'] === null || v['commentId'] === '' ? '' : String(v['commentId']);
  if (commentId && !wish.comments.some((c) => c.id === commentId)) throw notFound('That comment is no longer there.');
  if (typeof v['on'] !== 'boolean') throw badRequest('on should be true or false.');
  if (v['on']) {
    await ctx.db
      .prepare('INSERT INTO wish_reactions (guild_id, wish_id, comment_id, member_id, emote, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT DO NOTHING')
      .bind(me.guildId, id, commentId, me.id, emote, ctx.now)
      .run();
  } else {
    await ctx.db.prepare('DELETE FROM wish_reactions WHERE wish_id = ?1 AND comment_id = ?2 AND member_id = ?3 AND emote = ?4').bind(id, commentId, me.id, emote).run();
  }
  return wishById(ctx, me, id);
}

// ---------- the rest ----------

async function wishById(ctx: Ctx, me: Member, id: string): Promise<Wish> {
  need(me, 'wishlist.use');
  const [wish] = await wishes(ctx, me.guildId, id);
  if (!wish) throw notFound("That's no longer on anyone's wishlist.");
  return wish;
}

/** Everyone's (or one), oldest first, with their comments and reactions. */
async function wishes(ctx: Ctx, guildId: string, id: string | null): Promise<Wish[]> {
  const [w, c, r] = await ctx.db.batch([
    ctx.db
      .prepare(
        `SELECT w.id, w.member_id, m.name AS member_name, w.item, w.location, w.character, w.note, w.got_at, w.created_at
         FROM wishes w JOIN members m ON m.id = w.member_id
         WHERE w.guild_id = ?1 AND w.removed_at IS NULL AND (?2 IS NULL OR w.id = ?2) ORDER BY w.created_at, w.id LIMIT 5000`,
      )
      .bind(guildId, id),
    ctx.db
      .prepare(
        `SELECT c.id, c.wish_id, c.member_id, m.name AS member_name, c.text, c.at
         FROM wish_comments c JOIN members m ON m.id = c.member_id JOIN wishes w ON w.id = c.wish_id
         WHERE c.guild_id = ?1 AND c.removed_at IS NULL AND w.removed_at IS NULL AND (?2 IS NULL OR c.wish_id = ?2) ORDER BY c.at, c.id`,
      )
      .bind(guildId, id),
    ctx.db
      .prepare(
        `SELECT r.wish_id, r.comment_id, r.member_id, m.name AS member_name, r.emote
         FROM wish_reactions r JOIN members m ON m.id = r.member_id
         WHERE r.guild_id = ?1 AND (?2 IS NULL OR r.wish_id = ?2) ORDER BY r.at, r.rowid`,
      )
      .bind(guildId, id),
  ]);
  const reactions = new Map<string, WishReaction[]>();
  for (const x of r.results as unknown as ReactionRow[]) {
    const key = `${x.wish_id}/${x.comment_id}`;
    const list = reactions.get(key) ?? [];
    const had = list.find((y) => y.emote === x.emote);
    if (had) had.by.push({ id: x.member_id, name: x.member_name });
    else list.push({ emote: x.emote, by: [{ id: x.member_id, name: x.member_name }] });
    reactions.set(key, list);
  }
  const comments = new Map<string, WishComment[]>();
  for (const x of c.results as unknown as CommentRow[]) {
    comments.set(x.wish_id, [
      ...(comments.get(x.wish_id) ?? []),
      { id: x.id, by: { id: x.member_id, name: x.member_name }, text: x.text, at: x.at, reactions: reactions.get(`${x.wish_id}/${x.id}`) ?? [] },
    ]);
  }
  return (w.results as unknown as WishRow[]).map((x) => ({
    id: x.id,
    member: { id: x.member_id, name: x.member_name },
    item: x.item,
    where: x.location,
    character: x.character,
    note: x.note,
    got: x.got_at,
    at: x.created_at,
    reactions: reactions.get(`${x.id}/`) ?? [],
    comments: comments.get(x.id) ?? [],
  }));
}

function fields(v: Record<string, unknown>): { item: string; where: string; character: string; note: string } {
  return {
    item: text(v['item'], 'The item', WISH_LIMITS.item, true),
    where: text(v['where'], 'Where it drops', WISH_LIMITS.where),
    character: text(v['character'], 'Which character', WISH_LIMITS.character),
    note: text(v['note'], 'Note', WISH_LIMITS.note),
  };
}

/** The same item, for the same character, already on their list. */
function twice(e: unknown, f: { item: string; character: string }): unknown {
  if (!/UNIQUE/.test(String((e as Error)?.message))) return e;
  return conflict(`${f.item} is on your wishlist already${f.character ? ` for ${f.character}` : ''}.`);
}

function bad(message: string): never {
  throw badRequest(message);
}
