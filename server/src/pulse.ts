import type { GuildArea, Pulse } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import type { Member } from './members.ts';
import { countApplications } from './applications.ts';
import { lootPulse } from './loot.ts';
import { countUnreviewed } from './players.ts';
import { countOpen } from './requests.ts';
import { listTimers } from './timers.ts';

/** "Anything new?", asked by every open app every little while: kept small. */
export async function pulse(ctx: Ctx, me: Member): Promise<Pulse> {
  const revs = await ctx.db.prepare('SELECT area, rev FROM guild_revs WHERE guild_id = ?1').bind(me.guildId).all<{ area: GuildArea; rev: number }>();
  return {
    now: ctx.now,
    memberName: me.name,
    permissions: [...me.permissions],
    revs: Object.fromEntries(revs.results.map((r) => [r.area, r.rev])),
    timers: await listTimers(ctx, me),
    openRequests: await countOpen(ctx, me),
    unreviewed: await countUnreviewed(ctx, me),
    loot: await lootPulse(ctx, me),
    applications: await countApplications(ctx, me),
  };
}
