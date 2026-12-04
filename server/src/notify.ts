import type { Ctx } from './env.ts';
import { esc } from './item-cards.ts';

/**
 * Posts to Discord channels, through channel webhooks. Each guild's are secrets named WEBHOOK_<WHAT>_<GUILD>, such as
 * WEBHOOK_REQUESTS_DARKNESS. Without one nothing is posted, and a post that fails never affects what it's about.
 *
 *   requests   a new bank request, mentioning the ranks that decide them
 *   feed       what went in and out of the bank, and what was decided
 *   loot       loot rolls starting and their winners, mentioning them (the feed's, until the guild has one of its own)
 *   applications  a new application to join, mentioning the ranks that review them (the requests', until it has one)
 */
export type Channel = 'requests' | 'feed' | 'loot' | 'applications';

const FALLBACK: Partial<Record<Channel, Channel>> = { loot: 'feed', applications: 'requests' };

/** Where posts may go: Discord's webhooks, and nowhere else. */
const WEBHOOK = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/;
const ID = /^\d{5,25}$/;

export interface PostExtras {
  /** Roles to mention (their ids). */
  roles?: string[];
  /** People to mention (their Discord ids). */
  users?: string[];
  /** A button under the post that opens this address. */
  link?: { label: string; url: string };
}

export function notify(ctx: Ctx, guildId: string, channel: Channel, content: string, mentionRoles: string[] = []): void {
  post(ctx, guildId, channel, content, { roles: mentionRoles });
}

export function post(ctx: Ctx, guildId: string, channel: Channel, content: string, extras: PostExtras = {}): void {
  const { url, secret } = webhook(ctx, guildId, channel);
  if (!url) return;
  if (!WEBHOOK.test(url)) {
    console.error(`${secret} isn't a Discord webhook address`); // never the address itself
    return;
  }
  const roles = (extras.roles ?? []).filter((r) => ID.test(r)).slice(0, 20);
  const users = [...new Set((extras.users ?? []).filter((u) => ID.test(u)))].slice(0, 100);
  const mentions = roles.map((r) => `<@&${r}>`).join(' ');
  const link = extras.link && /^https:\/\//.test(extras.link.url) ? extras.link : null;
  ctx.defer(
    ctx
      // with_components: a link button is allowed on a channel's own webhook.
      .fetch(link ? `${url}?with_components=true` : url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Only the roles and people asked for are mentioned, whatever anyone typed.
        body: JSON.stringify({
          content: `${mentions ? `${mentions} ` : ''}${content}`.slice(0, 1990),
          allowed_mentions: { parse: [], roles, users },
          ...(link ? { components: [{ type: 1, components: [{ type: 2, style: 5, label: link.label.slice(0, 80), url: link.url }] }] } : {}),
        }),
      })
      .then((res) => {
        if (!res.ok) console.error(`webhook ${channel}: ${res.status}`);
      })
      .catch((e) => console.error(`webhook ${channel}:`, e instanceof Error ? e.name : 'failed')), // never the address
  );
}

function webhook(ctx: Ctx, guildId: string, channel: Channel): { url: string; secret: string } {
  const secret = `WEBHOOK_${channel}_${guildId.replace(/-/g, '_')}`.toUpperCase();
  const set = (ctx.env as unknown as Record<string, unknown>)[secret];
  const url = typeof set === 'string' ? set.trim() : '';
  const instead = FALLBACK[channel];
  return !url && instead ? webhook(ctx, guildId, instead) : { url, secret };
}

export { esc };
