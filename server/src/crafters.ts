import { LIMITS, type Crafter, type CraftItem, type CraftSkill, type KnownRecipe } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, forbidden, keyOf, notFound, requestId, text, whole } from './http.ts';
import { need, type Member } from './members.ts';

/** Who can make what: each member's crafting characters, kept by themselves (and by officers for anyone). */

interface Row {
  id: string;
  member_id: string | null;
  member_name: string | null;
  name: string;
  note: string;
  skills: string;
  items: string;
  version: number;
  updated_at: number;
}

const SELECT = `SELECT c.id, c.member_id, m.name AS member_name, c.name, c.note, c.skills, c.items, c.version, c.updated_at
  FROM crafters c LEFT JOIN members m ON m.id = c.member_id`;

function toCrafter(r: Row): Crafter {
  return {
    id: r.id,
    member: r.member_id ? { id: r.member_id, name: r.member_name ?? '' } : null,
    name: r.name,
    note: r.note,
    skills: JSON.parse(r.skills),
    items: JSON.parse(r.items),
    version: r.version,
    updatedAt: r.updated_at,
  };
}

export async function listCrafters(ctx: Ctx, me: Member): Promise<Crafter[]> {
  need(me, 'crafters.view');
  const rows = await ctx.db.prepare(`${SELECT} WHERE c.guild_id = ?1 AND c.removed_at IS NULL ORDER BY c.name COLLATE NOCASE LIMIT 500`).bind(me.guildId).all<Row>();
  return rows.results.map(toCrafter);
}

async function crafterById(ctx: Ctx, me: Member, id: string): Promise<Crafter> {
  need(me, 'crafters.view');
  const row = await ctx.db.prepare(`${SELECT} WHERE c.guild_id = ?1 AND c.id = ?2 AND c.removed_at IS NULL`).bind(me.guildId, id).first<Row>();
  if (!row) throw notFound('That crafter is no longer there.');
  return toCrafter(row);
}

function needEdit(me: Member, c: Crafter): void {
  if (me.permissions.has('crafters.manage')) return;
  need(me, 'crafters.edit');
  if (c.member?.id !== me.id) throw forbidden('You can only change your own characters.');
}

export async function addCrafter(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<Crafter> {
  need(me, 'crafters.edit');
  const rid = requestId(v['requestId']);
  const f = fields(v);
  const memberId = await owner(ctx, me, v);
  await ctx.db
    .prepare(
      `INSERT INTO crafters (id, guild_id, member_id, name, note, skills, items, created_by, updated_at, request_id, last_op)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?1) ON CONFLICT (guild_id, request_id) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), me.guildId, memberId, f.name, f.note, JSON.stringify(f.skills), JSON.stringify(f.items), me.id, ctx.now, rid)
    .run();
  const row = await ctx.db.prepare(`${SELECT} WHERE c.guild_id = ?1 AND c.request_id = ?2`).bind(me.guildId, rid).first<Row>();
  return toCrafter(row!);
}

export async function editCrafter(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<Crafter> {
  const old = await crafterById(ctx, me, id);
  needEdit(me, old);
  const version = whole(v['version'], 'version', 1, Number.MAX_SAFE_INTEGER);
  const f = fields({ name: old.name, note: old.note, skills: old.skills, items: old.items, ...v });
  const memberId = v['memberId'] === undefined ? (old.member?.id ?? null) : await owner(ctx, me, v);
  const op = crypto.randomUUID();
  const [done] = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE crafters SET member_id = ?4, name = ?5, note = ?6, skills = ?7, items = ?8, version = version + 1, updated_at = ?9, last_op = ?10
         WHERE guild_id = ?1 AND id = ?2 AND version = ?3 AND removed_at IS NULL`,
      )
      .bind(me.guildId, id, version, memberId, f.name, f.note, JSON.stringify(f.skills), JSON.stringify(f.items), ctx.now, op),
    audit(ctx, me, id, op, 'edit', old),
  ]);
  if (!done.meta.changes) throw conflict('Someone changed this crafter in the meantime. Look at it again and retry.');
  return crafterById(ctx, me, id);
}

export async function removeCrafter(ctx: Ctx, me: Member, id: string): Promise<void> {
  const old = await crafterById(ctx, me, id);
  needEdit(me, old);
  const op = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db.prepare('UPDATE crafters SET removed_at = ?3, version = version + 1, last_op = ?4 WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NULL').bind(me.guildId, id, ctx.now, op),
    audit(ctx, me, id, op, 'remove', old),
  ]);
}

/** How to make an item, from the item databases. */
export async function knownRecipes(ctx: Ctx, me: Member, name: string): Promise<KnownRecipe[]> {
  need(me, 'crafters.view');
  const row = await ctx.db.prepare('SELECT card FROM known_items WHERE key = ?1').bind(keyOf(name)).first<{ card: string }>();
  return row?.card ? ((JSON.parse(row.card) as { recipes?: KnownRecipe[] }).recipes ?? []) : [];
}

/** Whose it is: yours; officers may pick another member, or nobody (a character whose player isn't signed up). */
async function owner(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<string | null> {
  const id = v['memberId'];
  if (id === undefined || id === me.id) return me.id;
  if (!me.permissions.has('crafters.manage')) throw forbidden('You can only enter your own characters.');
  if (id === null || id === '') return null;
  const row = await ctx.db.prepare('SELECT id FROM members WHERE guild_id = ?1 AND id = ?2').bind(me.guildId, text(id, 'Member', 64)).first<{ id: string }>();
  if (!row) throw badRequest('No such guild member.');
  return row.id;
}

function fields(v: Record<string, unknown>): { name: string; note: string; skills: CraftSkill[]; items: CraftItem[] } {
  return { name: text(v['name'], 'Character', LIMITS.person, true), note: text(v['note'], 'Note', LIMITS.note), skills: skills(v['skills']), items: items(v['items']) };
}

function list(v: unknown, field: string, max: number): Record<string, unknown>[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw badRequest(`${field} should be a list.`);
  if (v.length > max) throw badRequest(`${field}: at most ${max}.`);
  return v as Record<string, unknown>[];
}

function skills(v: unknown): CraftSkill[] {
  const out = list(v, 'Skills', LIMITS.skills).map((s) => ({ skill: text(s['skill'], 'Skill', 40, true), level: whole(s['level'], 'Level', 0, 1000) }));
  if (new Set(out.map((s) => keyOf(s.skill))).size !== out.length) throw badRequest('Each skill can be listed once.');
  return out;
}

function items(v: unknown): CraftItem[] {
  const out = list(v, 'Items', LIMITS.craftItems).map((i) => ({
    item: text(i['item'], 'Item', LIMITS.item, true),
    featured: i['featured'] === true,
    note: text(i['note'], 'Note', LIMITS.note),
    skill: text(i['skill'], 'Skill', 40),
    trivial: i['trivial'] === null || i['trivial'] === undefined ? null : whole(i['trivial'], 'Trivial', 0, 1000),
    recipe: list(i['recipe'], 'Recipe', LIMITS.recipe).map((r) => ({ text: text(r['text'], 'Material', LIMITS.item, true), qty: whole(r['qty'], 'How many', 1, 9999) })),
  }));
  if (new Set(out.map((i) => keyOf(i.item))).size !== out.length) throw badRequest('Each item can be listed once.');
  return out;
}

function audit(ctx: Ctx, me: Member, id: string, op: string, action: string, before: Crafter): D1PreparedStatement {
  return ctx.db
    .prepare(
      `INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at)
       SELECT ?1, 'crafter', ?2, ?3, ?4, NULL, ?5, 'web', ?6 FROM crafters WHERE guild_id = ?1 AND id = ?2 AND last_op = ?7`,
    )
    .bind(me.guildId, id, action, JSON.stringify(before), me.id, ctx.now, op);
}
