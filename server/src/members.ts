import { PERMISSIONS, type Permission } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { HttpError, forbidden } from './http.ts';

/** How long a role check is good for, and how long an old one will do while Discord can't be reached. */
export const ROLES_FRESH_MS = 5 * 60_000;
export const ROLES_STALE_MS = 30 * 60_000;

export interface Guild {
  id: string;
  discord_id: string;
  name: string;
}

export interface Member {
  id: string;
  guildId: string;
  discordId: string;
  name: string;
  permissions: ReadonlySet<Permission>;
}

interface MemberRow {
  id: string;
  name: string;
  roles: string;
  roles_at: number;
}

export interface DiscordMember {
  roles: string[];
  nick?: string | null;
  user?: { id: string; username: string; global_name?: string | null; bot?: boolean };
}

export function displayName(m: DiscordMember, fallback: string): string {
  return (m.nick || m.user?.global_name || m.user?.username || fallback).slice(0, 60);
}

export async function guildById(ctx: Ctx, id: string): Promise<Guild | null> {
  return ctx.db.prepare('SELECT id, discord_id, name FROM guilds WHERE id = ?1').bind(id).first<Guild>();
}

export async function guildByDiscordId(ctx: Ctx, discordId: string): Promise<Guild | null> {
  return ctx.db.prepare('SELECT id, discord_id, name FROM guilds WHERE discord_id = ?1').bind(discordId).first<Guild>();
}

export async function allGuilds(ctx: Ctx): Promise<Guild[]> {
  return (await ctx.db.prepare('SELECT id, discord_id, name FROM guilds ORDER BY name').all<Guild>()).results;
}

/** A person's place in a guild right now, from Discord (or a check in the last few minutes). Null: not in it. */
export async function memberOf(ctx: Ctx, guild: Guild, discordId: string, fallbackName: string): Promise<Member | null> {
  const row = await memberRow(ctx, guild, discordId);
  // Someone named on a sign-in link, not on Discord: their rank is the one given them (links.ts).
  if (discordId.startsWith('link-')) return row && build(ctx, guild, discordId, row);
  const age = row ? ctx.now - row.roles_at : Infinity;
  if (row && (ctx.dev || age < ROLES_FRESH_MS)) return build(ctx, guild, discordId, row);
  if (ctx.dev) return null;

  let found: DiscordMember | 'gone';
  try {
    found = await fetchMember(ctx, guild.discord_id, discordId);
  } catch {
    // Discord is down or busy: a recent enough check will do; after that, no access until it answers.
    if (row && age < ROLES_STALE_MS) return build(ctx, guild, discordId, row);
    throw new HttpError(503, 'discord-unavailable', "Discord isn't answering, so your rank can't be checked. Try again in a minute.");
  }
  if (found === 'gone') {
    // Left the server. Strangers are never written down.
    if (row) await saveMember(ctx, guild, discordId, row.name, []);
    return null;
  }
  return rememberMember(ctx, guild, discordId, found, fallbackName);
}

/** Records the roles Discord just told us about (a lookup, or a slash command, which carries them). */
export async function rememberMember(ctx: Ctx, guild: Guild, discordId: string, m: DiscordMember, fallbackName: string): Promise<Member | null> {
  const granted = await permissionsOf(ctx, guild, m.roles);
  if (!granted.size && !(await memberRow(ctx, guild, discordId))) return null;
  const name = displayName(m, fallbackName);
  const id = await saveMember(ctx, guild, discordId, name, m.roles);
  return { id, guildId: guild.id, discordId, name, permissions: granted };
}

export function need(member: Member | null, permission: Permission): asserts member is Member {
  if (!member?.permissions.has(permission)) throw forbidden();
}

async function memberRow(ctx: Ctx, guild: Guild, discordId: string): Promise<MemberRow | null> {
  return ctx.db.prepare('SELECT id, name, roles, roles_at FROM members WHERE guild_id = ?1 AND discord_id = ?2').bind(guild.id, discordId).first<MemberRow>();
}

export async function saveMember(ctx: Ctx, guild: Guild, discordId: string, name: string, roles: string[]): Promise<string> {
  const row = await ctx.db
    .prepare(
      `INSERT INTO members (id, guild_id, discord_id, name, roles, roles_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
       ON CONFLICT (guild_id, discord_id) DO UPDATE SET name = excluded.name, roles = excluded.roles, roles_at = excluded.roles_at
       RETURNING id`,
    )
    .bind(crypto.randomUUID(), guild.id, discordId, name, JSON.stringify(roles), ctx.now)
    .first<{ id: string }>();
  return row!.id;
}

async function build(ctx: Ctx, guild: Guild, discordId: string, row: MemberRow): Promise<Member> {
  return { id: row.id, guildId: guild.id, discordId, name: row.name, permissions: await permissionsOf(ctx, guild, JSON.parse(row.roles)) };
}

async function permissionsOf(ctx: Ctx, guild: Guild, roles: string[]): Promise<Set<Permission>> {
  const rows = await ctx.db
    .prepare('SELECT role_id, permission FROM guild_permissions WHERE guild_id = ?1')
    .bind(guild.id)
    .all<{ role_id: string; permission: Permission }>();
  const mine = new Set(roles);
  const granted = new Set(rows.results.filter((r) => mine.has(r.role_id)).map((r) => r.permission));
  return new Set(PERMISSIONS.filter((p) => granted.has(p)));
}

async function fetchMember(ctx: Ctx, guildDiscordId: string, discordId: string): Promise<DiscordMember | 'gone'> {
  if (!ctx.env.DISCORD_BOT_TOKEN) throw new Error('no bot token');
  const res = await ctx.fetch(`https://discord.com/api/v10/guilds/${guildDiscordId}/members/${discordId}`, {
    headers: { authorization: `Bot ${ctx.env.DISCORD_BOT_TOKEN}` },
  });
  if (res.status === 404) {
    // Only "unknown member" / "unknown user" means they're not in it. "Unknown guild" means the app isn't installed there.
    const body = (await res.json().catch(() => null)) as { code?: number } | null;
    if (body?.code === 10007 || body?.code === 10013) return 'gone';
  }
  if (!res.ok) throw new Error(`Discord answered ${res.status}`);
  return (await res.json()) as DiscordMember;
}
