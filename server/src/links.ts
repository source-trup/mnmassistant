import { LIMITS, PERMISSIONS, type DiscordPerson, type MadeSignInLink, type Permission, type SignInLink, type SignInLinkKind, type SignInLinks, type SignInRank } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, contains, notFound, text } from './http.ts';
import { randomToken, sha256 } from './crypto.ts';
import { displayName, guildById, memberOf, need, saveMember, type DiscordMember, type Guild, type Member } from './members.ts';
import { RANKS } from './setup.ts';

/**
 * Sign-in links, for members who can't sign in with Discord. A leader makes one for someone, sends it to them, and
 * whoever opens it is signed in as them (auth.ts). It's for their own Discord account, found by name, whose rank then
 * follows Discord; or, for someone not on Discord at all, a name and rank given here.
 */

/** What only the leaders may do. Never with a link, whoever it's for: a link that gets out can't run the guild. */
export const COUNCIL_ONLY: readonly Permission[] = PERMISSIONS.filter((p) => !RANKS.officer.includes(p));

/** Members.discord_id of someone named here, who isn't on Discord: never a real Discord id, so nothing asks Discord. */
export const TYPED = 'link-';

/** What someone may do, signed in the way they are. */
export function capped(member: Member | null, linkId: string | null): Member | null {
  if (!member || !linkId) return member;
  return { ...member, permissions: new Set([...member.permissions].filter((p) => !COUNCIL_ONLY.includes(p))) };
}

interface LinkRow {
  id: string;
  member_id: string;
  name: string;
  roles: string;
  kind: SignInLinkKind;
  on_: number;
  made_by: string | null;
  created_at: number;
  changed_at: number;
  used_at: number | null;
  signed_in: number;
}

const LINK_SELECT = `SELECT l.id, l.member_id, m.name, m.roles, l.kind, l.key_hash IS NOT NULL AS on_, c.name AS made_by, l.created_at,
    l.changed_at, l.used_at, (SELECT COUNT(*) FROM sessions s WHERE s.link_id = l.id AND s.expires_at > ?1) AS signed_in
  FROM sign_in_links l JOIN members m ON m.id = l.member_id LEFT JOIN members c ON c.id = l.created_by`;

export async function listLinks(ctx: Ctx, me: Member): Promise<SignInLinks> {
  need(me, 'links.manage');
  const guild = await guildOf(ctx, me);
  const [rows, ranks] = await Promise.all([
    ctx.db.prepare(`${LINK_SELECT} WHERE l.guild_id = ?2 ORDER BY on_ DESC, m.name COLLATE NOCASE`).bind(ctx.now, guild.id).all<LinkRow>(),
    ranksOf(ctx, guild),
  ]);
  return { links: rows.results.map((r) => linkOf(r, ranks.names)), ranks: ranks.givable };
}

/** People in the guild's Discord server whose name starts with this (and those already known here whose name has it). */
export async function findPeople(ctx: Ctx, me: Member, typed: string | null): Promise<DiscordPerson[]> {
  need(me, 'links.manage');
  const q = text(typed, 'q', 32);
  if (q.length < 2) return [];
  const guild = await guildOf(ctx, me);
  const found = new Map<string, DiscordPerson>();
  if (!ctx.dev && ctx.env.DISCORD_BOT_TOKEN) {
    try {
      const res = await ctx.fetch(`https://discord.com/api/v10/guilds/${guild.discord_id}/members/search?query=${encodeURIComponent(q)}&limit=10`, {
        headers: { authorization: `Bot ${ctx.env.DISCORD_BOT_TOKEN}` },
      });
      if (res.ok) {
        for (const m of (await res.json()) as DiscordMember[]) {
          if (!m.user || m.user.bot) continue;
          const name = displayName(m, m.user.username);
          found.set(m.user.id, { discordId: m.user.id, name, username: m.user.username === name ? null : m.user.username, hasLink: false });
        }
      }
    } catch {
      // Discord isn't answering: those already known here will have to do.
    }
  }
  const known = await ctx.db
    .prepare(`SELECT discord_id, name FROM members WHERE guild_id = ?1 AND discord_id NOT LIKE '${TYPED}%' AND name LIKE ?2 ESCAPE '\\' ORDER BY name COLLATE NOCASE LIMIT 10`)
    .bind(guild.id, contains(q))
    .all<{ discord_id: string; name: string }>();
  for (const k of known.results) if (!found.has(k.discord_id)) found.set(k.discord_id, { discordId: k.discord_id, name: k.name, username: null, hasLink: false });
  const linked = await ctx.db
    .prepare('SELECT m.discord_id FROM sign_in_links l JOIN members m ON m.id = l.member_id WHERE l.guild_id = ?1')
    .bind(guild.id)
    .all<{ discord_id: string }>();
  for (const l of linked.results) {
    const p = found.get(l.discord_id);
    if (p) p.hasLink = true;
  }
  return [...found.values()].slice(0, 15);
}

/** A link for someone: {discordId} for their Discord account, or {name, roleId}. Someone's second link replaces the first. */
export async function makeLink(ctx: Ctx, me: Member, body: Record<string, unknown>): Promise<MadeSignInLink> {
  need(me, 'links.manage');
  const guild = await guildOf(ctx, me);
  let memberId: string;
  let kind: SignInLinkKind;
  if (body['discordId'] !== undefined) {
    const discordId = text(body['discordId'], 'discordId', 80, true);
    if (!/^\d{5,25}$/.test(discordId) && !(ctx.dev && discordId.startsWith('dev-'))) throw badRequest("discordId isn't a Discord account.");
    const them = await memberOf(ctx, guild, discordId, 'Someone');
    if (!them?.permissions.size) throw badRequest("They aren't in the guild's Discord server, or their rank there has no access to the guild's site.");
    memberId = them.id;
    kind = 'discord';
  } else {
    const name = text(body['name'], 'name', LIMITS.person, true);
    const roleId = await givable(ctx, guild, body['roleId']);
    const taken = await ctx.db
      .prepare(`SELECT 1 FROM sign_in_links l JOIN members m ON m.id = l.member_id WHERE l.guild_id = ?1 AND m.discord_id LIKE '${TYPED}%' AND m.name = ?2 COLLATE NOCASE`)
      .bind(guild.id, name)
      .first();
    if (taken) throw conflict(`There's already a sign-in link for ${name}. Use New link on it instead.`);
    memberId = await saveMember(ctx, guild, `${TYPED}${crypto.randomUUID()}`, name, [roleId]);
    kind = 'typed';
  }

  const old = await ctx.db.prepare('SELECT id FROM sign_in_links WHERE guild_id = ?1 AND member_id = ?2').bind(guild.id, memberId).first<{ id: string }>();
  if (old) return newKey(ctx, me, old.id);

  const id = crypto.randomUUID();
  const key = randomToken();
  await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT INTO sign_in_links (id, guild_id, member_id, kind, key_hash, created_by, created_at, changed_by, changed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?6, ?7)`,
      )
      .bind(id, guild.id, memberId, kind, await sha256(key), me.id, ctx.now),
    audit(ctx, me, id, 'made', null, { memberId, kind }),
  ]);
  return { link: await linkById(ctx, guild, id), key };
}

/** A new key for a link: the old one stops working, and everyone signed in with it is signed out. */
export async function replaceLink(ctx: Ctx, me: Member, id: string): Promise<MadeSignInLink> {
  need(me, 'links.manage');
  return newKey(ctx, me, id);
}

/** Stops a link working, and signs out everyone signed in with it. */
export async function switchOff(ctx: Ctx, me: Member, id: string): Promise<SignInLink> {
  need(me, 'links.manage');
  const guild = await guildOf(ctx, me);
  await linkById(ctx, guild, id);
  await ctx.db.batch([
    ctx.db.prepare('UPDATE sign_in_links SET key_hash = NULL, changed_by = ?1, changed_at = ?2 WHERE id = ?3').bind(me.id, ctx.now, id),
    ctx.db.prepare('DELETE FROM sessions WHERE link_id = ?1').bind(id),
    audit(ctx, me, id, 'off', null, null),
  ]);
  return linkById(ctx, guild, id);
}

/** A new name or rank, for someone named here (a Discord account's both come from Discord). */
export async function changeLink(ctx: Ctx, me: Member, id: string, body: Record<string, unknown>): Promise<SignInLink> {
  need(me, 'links.manage');
  const guild = await guildOf(ctx, me);
  const ranks = await ranksOf(ctx, guild);
  const was = await linkById(ctx, guild, id, ranks.names);
  if (was.kind !== 'typed') throw badRequest('Their name and rank come from Discord.');
  const name = body['name'] === undefined ? was.name : text(body['name'], 'name', LIMITS.person, true);
  const roleId = body['roleId'] === undefined ? (was.rank?.id ?? '') : await givable(ctx, guild, body['roleId'], ranks.givable);
  if (name.toLowerCase() !== was.name.toLowerCase()) {
    const taken = await ctx.db
      .prepare(`SELECT 1 FROM sign_in_links l JOIN members m ON m.id = l.member_id WHERE l.guild_id = ?1 AND m.discord_id LIKE '${TYPED}%' AND m.name = ?2 COLLATE NOCASE`)
      .bind(guild.id, name)
      .first();
    if (taken) throw conflict(`There's already a sign-in link for ${name}.`);
  }
  await ctx.db.batch([
    ctx.db.prepare('UPDATE members SET name = ?1, roles = ?2, roles_at = ?3 WHERE id = ?4').bind(name, JSON.stringify(roleId ? [roleId] : []), ctx.now, was.memberId),
    ctx.db.prepare('UPDATE sign_in_links SET changed_by = ?1, changed_at = ?2 WHERE id = ?3').bind(me.id, ctx.now, id),
    audit(ctx, me, id, 'changed', { name: was.name, rank: was.rank?.id ?? null }, { name, rank: roleId || null }),
  ]);
  return linkById(ctx, guild, id, ranks.names);
}

// ---------- the rest ----------

async function newKey(ctx: Ctx, me: Member, id: string): Promise<MadeSignInLink> {
  const guild = await guildOf(ctx, me);
  await linkById(ctx, guild, id);
  const key = randomToken();
  await ctx.db.batch([
    ctx.db.prepare('UPDATE sign_in_links SET key_hash = ?1, changed_by = ?2, changed_at = ?3 WHERE id = ?4').bind(await sha256(key), me.id, ctx.now, id),
    ctx.db.prepare('DELETE FROM sessions WHERE link_id = ?1').bind(id),
    audit(ctx, me, id, 'new-link', null, null),
  ]);
  return { link: await linkById(ctx, guild, id), key };
}

async function guildOf(ctx: Ctx, me: Member): Promise<Guild> {
  const guild = await guildById(ctx, me.guildId);
  if (!guild) throw notFound();
  return guild;
}

async function linkById(ctx: Ctx, guild: Guild, id: string, names?: Map<string, string>): Promise<SignInLink> {
  const row = await ctx.db.prepare(`${LINK_SELECT} WHERE l.guild_id = ?2 AND l.id = ?3`).bind(ctx.now, guild.id, id).first<LinkRow>();
  if (!row) throw notFound('That sign-in link is gone.');
  return linkOf(row, names ?? (await ranksOf(ctx, guild)).names);
}

function linkOf(r: LinkRow, names: Map<string, string>): SignInLink {
  const role = r.kind === 'typed' ? ((JSON.parse(r.roles) as string[])[0] ?? null) : null;
  return {
    id: r.id,
    memberId: r.member_id,
    name: r.name,
    kind: r.kind,
    rank: role ? { id: role, name: names.get(role) ?? rankName(role) } : null,
    on: !!r.on_,
    madeBy: r.made_by ?? 'Someone',
    madeAt: r.created_at,
    changedAt: r.changed_at,
    usedAt: r.used_at,
    signedIn: r.signed_in,
  };
}

/** The guild's ranks with any access (names from Discord), and which of them a link may be given. */
async function ranksOf(ctx: Ctx, guild: Guild): Promise<{ givable: SignInRank[]; names: Map<string, string> }> {
  const rows = await ctx.db.prepare('SELECT role_id, permission FROM guild_permissions WHERE guild_id = ?1').bind(guild.id).all<{ role_id: string; permission: Permission }>();
  const ok = new Map<string, boolean>();
  const may = new Map<string, number>();
  for (const r of rows.results) {
    ok.set(r.role_id, (ok.get(r.role_id) ?? true) && !COUNCIL_ONLY.includes(r.permission));
    may.set(r.role_id, (may.get(r.role_id) ?? 0) + 1);
  }
  const discord = await discordRoles(ctx, guild);
  const names = new Map([...ok.keys()].map((id) => [id, discord.get(id)?.name ?? rankName(id)]));
  const givable = [...ok]
    .filter(([, yes]) => yes)
    // Highest first: as Discord orders them, or else by how much each may do.
    .map(([id]) => ({ id, name: names.get(id)!, at: discord.get(id)?.position ?? may.get(id)! }))
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name))
    .map(({ id, name }) => ({ id, name }));
  return { givable, names };
}

async function givable(ctx: Ctx, guild: Guild, v: unknown, ranks?: SignInRank[]): Promise<string> {
  const roleId = text(v, 'roleId', 40, true);
  if (!(ranks ?? (await ranksOf(ctx, guild)).givable).some((r) => r.id === roleId)) throw badRequest("A sign-in link can't be given that rank.");
  return roleId;
}

/** The server's role names and order, from Discord. Empty when it can't say (they're then named from their ids). */
async function discordRoles(ctx: Ctx, guild: Guild): Promise<Map<string, { name: string; position: number }>> {
  if (ctx.dev || !ctx.env.DISCORD_BOT_TOKEN) return new Map();
  try {
    const res = await ctx.fetch(`https://discord.com/api/v10/guilds/${guild.discord_id}/roles`, { headers: { authorization: `Bot ${ctx.env.DISCORD_BOT_TOKEN}` } });
    if (!res.ok) return new Map();
    return new Map(((await res.json()) as { id: string; name: string; position: number }[]).map((r) => [r.id, { name: r.name.slice(0, 60), position: r.position }]));
  } catch {
    return new Map();
  }
}

/** A role named from its id, when Discord can't say: "role-captain" is Captain. */
function rankName(id: string): string {
  const s = id.replace(/^role-/, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function audit(ctx: Ctx, me: Member, id: string, action: string, before: unknown, after: unknown) {
  return ctx.db
    .prepare(`INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at) VALUES (?1, 'sign-in-link', ?2, ?3, ?4, ?5, ?6, 'web', ?7)`)
    .bind(me.guildId, id, action, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after), me.id, ctx.now);
}
