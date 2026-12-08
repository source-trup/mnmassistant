import { PERMISSIONS, type Permission } from '../../src/app/guild/shared/types.ts';

export interface GuildSetup {
  /** Short id used in web addresses: lower-case letters, digits and dashes. */
  id: string;
  name: string;
  discordServerId: string;
  /** Role id → rank. "note" is only for people reading the file. */
  roles: { id: string; rank: Rank; note?: string }[];
}

export type Rank = 'member' | 'officer' | 'leader';

const MEMBER: readonly Permission[] = ['sales.view', 'sales.add', 'bank.view', 'timers.use', 'crafters.view', 'crafters.edit', 'requests.add', 'notes.edit', 'players.add', 'loot.roll', 'wishlist.use'];

/**
 * Leaders have everything. To let officers start quick loot roll-offs too, add 'loot.quick' to their list and run
 * scripts/setup-guild.ts again (or, on its own: INSERT INTO guild_permissions … 'loot.quick' for their role).
 */
export const RANKS: Record<Rank, readonly Permission[]> = {
  member: MEMBER,
  officer: [...MEMBER, 'sales.edit', 'bank.edit', 'timers.manage', 'crafters.manage', 'requests.manage', 'notes.manage', 'players.manage', 'applications.review', 'wishlist.manage'],
  leader: PERMISSIONS,
};

/** SQL that makes the guild and its permissions match the file. */
export function guildSql(g: GuildSetup, now: number): string {
  if (!/^[a-z0-9-]{1,40}$/.test(g.id)) throw new Error('id should be lower-case letters, digits and dashes.');
  if (!/^[\w-]{1,40}$/.test(g.discordServerId)) throw new Error('discordServerId should be a Discord id.');
  if (!g.name?.trim()) throw new Error('name is missing.');
  if (!g.roles?.length) throw new Error('roles is empty: nobody would have access.');
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const out = [
    `INSERT INTO guilds (id, discord_id, name, created_at) VALUES (${q(g.id)}, ${q(g.discordServerId)}, ${q(g.name.trim())}, ${now})
     ON CONFLICT (id) DO UPDATE SET discord_id = excluded.discord_id, name = excluded.name;`,
    `DELETE FROM guild_permissions WHERE guild_id = ${q(g.id)};`,
  ];
  for (const r of g.roles) {
    if (!/^[\w-]{1,40}$/.test(r.id)) throw new Error(`"${r.id}" isn't a role id.`);
    if (!RANKS[r.rank]) throw new Error(`"${r.rank}" should be member, officer or leader.`);
    for (const p of RANKS[r.rank]) out.push(`INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission) VALUES (${q(g.id)}, ${q(r.id)}, ${q(p)});`);
  }
  out.push(
    `INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at)
     VALUES (${q(g.id)}, 'guild', ${q(g.id)}, 'setup', NULL, ${q(JSON.stringify({ roles: g.roles.map((r) => ({ id: r.id, rank: r.rank })) }))}, NULL, 'script', ${now});`,
  );
  return out.join('\n');
}
