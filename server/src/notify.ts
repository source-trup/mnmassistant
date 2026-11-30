import type { Ctx } from './env.ts';
import { esc } from './item-cards.ts';

/**
 * Posts to Discord channels, through channel webhooks. Each guild's are secrets named WEBHOOK_<WHAT>_<GUILD>, such as
 * WEBHOOK_REQUESTS_DARKNESS. Without one nothing is posted, and a post that fails never affects what it's about.
 *
 *   requests   a new bank request, mentioning the ranks that decide them
 *   feed       what went in and out of the bank, and what was decided
 */
export type Channel = 'requests' | 'feed';

/** Where posts may go: Discord's webhooks, and nowhere else. */
const WEBHOOK = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/;

export function notify(ctx: Ctx, guildId: string, channel: Channel, content: string, mentionRoles: string[] = []): void {
  const secret = `WEBHOOK_${channel}_${guildId.replace(/-/g, '_')}`.toUpperCase();
  const set = (ctx.env as unknown as Record<string, unknown>)[secret];
  const url = typeof set === 'string' ? set.trim() : '';
  if (!url) return;
  if (!WEBHOOK.test(url)) {
    console.error(`${secret} isn't a Discord webhook address`); // never the address itself
    return;
  }
  const roles = mentionRoles.filter((r) => /^\d{5,25}$/.test(r)).slice(0, 20);
  const mentions = roles.map((r) => `<@&${r}>`).join(' ');
  ctx.defer(
    ctx
      .fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Only the roles asked for are mentioned, whatever anyone typed.
        body: JSON.stringify({ content: `${mentions ? `${mentions} ` : ''}${content}`.slice(0, 1900), allowed_mentions: { parse: [], roles } }),
      })
      .then((res) => {
        if (!res.ok) console.error(`webhook ${channel}: ${res.status}`);
      })
      .catch((e) => console.error(`webhook ${channel}:`, e instanceof Error ? e.name : 'failed')), // never the address
  );
}

export { esc };
