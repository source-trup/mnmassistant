import type { Ctx, Env } from './env.ts';
import { HttpError, bodyJson, errorJson, forbidden, json, notFound } from './http.ts';
import { cleanUp, devLogin, exchange, finishLogin, linkLogin, sessionOf, signOut, startLogin } from './auth.ts';
import { allGuilds, guildById, memberOf, need, type Member } from './members.ts';
import { addSale, editSale, listSales, removeSale, restoreSale, saleById, saleHistory, undoSale } from './sales.ts';
import { lookupItems, saveItemDetails } from './bank-items.ts';
import { addLocation, archiveLocation, bankMoves, bankOp, getBank, renameLocation } from './bank.ts';
import { activity, seeActivity } from './activity.ts';
import { backUp } from './backup.ts';
import { interactions } from './interactions.ts';
import { addLoot, cancelLoot, chooseLoot, closeLoot, handOutLoot, listLoot, lootById, lootLog, restoreLoot, rollLoot, settleDue, withdrawLoot } from './loot.ts';
import { apply, decide, forgetSenders, listApplications, publicGuilds } from './applications.ts';
import { addComment, addWish, editWish, listWishes, react, removeComment, removeWish } from './wishlists.ts';
import { capped, changeLink, findPeople, listLinks, makeLink, replaceLink, switchOff } from './links.ts';
import { addCrafter, editCrafter, knownRecipes, listCrafters, removeCrafter } from './crafters.ts';
import { addNote, editNote, listNotes, noteById, noteHistory, removeNote } from './notes.ts';
import { addPlayer, addPlayerNote, approvePlayer, editPlayer, listPlayers, playerHistory, removePlayer, removePlayerNote } from './players.ts';
import { pulse } from './pulse.ts';
import { addRequest, cancelRequest, decideRequest, listRequests } from './requests.ts';
import { endTimer, shareTimer, timerOp, updateTimer } from './timers.ts';
import type { Me } from '../../src/app/guild/shared/types.ts';

export default {
  async fetch(req: Request, env: Env, run: ExecutionContext): Promise<Response> {
    return handle(req, env, undefined, undefined, (work) => run.waitUntil(work));
  },
  async scheduled(event: { cron?: string }, env: Env): Promise<void> {
    // Every minute: loot rolls whose time is up. Once a day (wrangler.jsonc), the rest.
    if (event.cron === DAILY_CRON) await daily(context(env, false));
    else await settleDue(context(env, false));
  },
};

const DAILY_CRON = '17 9 * * *';

/** Forgets old sign-ins, and makes the day's copy. One going wrong doesn't stop the other, and shows as failed in Cloudflare. */
export async function daily(ctx: Ctx): Promise<void> {
  const [cleaned, copy, forgot] = await Promise.allSettled([cleanUp(ctx), backUp(ctx), forgetSenders(ctx)]);
  if (copy.status === 'fulfilled') console.log(`Backed up ${copy.value.rows} rows (${copy.value.bytes} bytes) to ${copy.value.key}`);
  for (const d of [copy, cleaned, forgot]) if (d.status === 'rejected') throw d.reason;
}

function context(env: Env, dev: boolean, now = Date.now(), fetcher: typeof fetch = (...a) => fetch(...a), defer: Ctx['defer'] = () => {}): Ctx {
  return { env, db: env.DB, now, fetch: fetcher, dev, defer };
}

/** The whole server. `now` and `fetcher` are only passed by tests. */
export async function handle(req: Request, env: Env, now?: number, fetcher?: typeof fetch, defer?: Ctx['defer']): Promise<Response> {
  const url = new URL(req.url);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const ctx = context(env, env.DEV_LOGIN === '1' && local, now, fetcher, defer);
  const origin = req.headers.get('origin');
  const allowed = origin !== null && env.ALLOWED_ORIGINS.split(',').some((o) => o.trim() === origin);

  let res: Response;
  if (req.method === 'OPTIONS') {
    res = new Response(null, { status: allowed ? 204 : 403 });
  } else if (origin !== null && !allowed && origin !== url.origin) {
    res = errorJson(403, 'bad-origin', 'This site may not use the guild server.');
  } else {
    try {
      res = await route(ctx, req, url);
    } catch (e) {
      if (e instanceof HttpError) res = errorJson(e.status, e.code, e.message);
      else {
        console.error(`${req.method} ${url.pathname}`, e instanceof Error ? e.message : e);
        res = errorJson(500, 'server', 'Something went wrong on the guild server. Try again in a minute.');
      }
    }
  }

  const out = new Response(res.body, res);
  out.headers.set('cache-control', 'no-store');
  out.headers.set('x-content-type-options', 'nosniff');
  out.headers.set('referrer-policy', 'no-referrer');
  out.headers.set('vary', 'Origin');
  if (allowed) {
    out.headers.set('access-control-allow-origin', origin);
    out.headers.set('access-control-allow-headers', 'authorization, content-type');
    out.headers.set('access-control-allow-methods', 'GET, POST, PATCH, DELETE');
    out.headers.set('access-control-max-age', '86400');
  }
  return out;
}

async function route(ctx: Ctx, req: Request, url: URL): Promise<Response> {
  const at = `${req.method} ${url.pathname}`;
  switch (at) {
    case 'GET /':
      return json({ ok: true });
    case 'POST /discord/interactions':
      return interactions(ctx, req);
    case 'GET /auth/discord/start':
      return startLogin(ctx, url);
    case 'GET /auth/discord/callback':
      return finishLogin(ctx, url);
    case 'POST /auth/exchange':
      return exchange(ctx, req);
    case 'POST /auth/link':
      return linkLogin(ctx, req);
    case 'POST /auth/dev':
      if (!ctx.dev) throw notFound();
      return devLogin(ctx, req);
  }
  // Applying to join: for anyone, signed in or not.
  if (at === 'GET /public/guilds') return json(await publicGuilds(ctx));
  const applyTo = /^\/public\/guilds\/([\w-]{1,40})\/apply$/.exec(url.pathname);
  if (applyTo && req.method === 'POST') {
    await apply(ctx, req, applyTo[1], await bodyJson(req));
    return json({ ok: true }, 201);
  }
  if (!url.pathname.startsWith('/api/')) throw notFound();

  // Everything below is for signed-in people only.
  const session = await sessionOf(ctx, req);
  if (at === 'POST /api/sign-out') return signOut(ctx, session, url.searchParams.get('everywhere') === '1');
  if (at === 'GET /api/me') {
    const guilds: Me['guilds'] = [];
    for (const g of await allGuilds(ctx)) {
      const m = capped(await memberOf(ctx, g, session.discordId, session.name), session.linkId);
      if (m?.permissions.size) guilds.push({ id: g.id, name: g.name, memberId: m.id, memberName: m.name, permissions: [...m.permissions] });
    }
    return json({ name: session.name, guilds, viaLink: !!session.linkId } satisfies Me);
  }

  const parts = url.pathname.split('/').slice(2); // guilds, <id>, what, …
  if (parts[0] !== 'guilds' || !parts[1] || !parts[2]) throw notFound();
  // A guild that doesn't exist and one you're not in look the same from outside.
  const guild = await guildById(ctx, parts[1]);
  const me = guild && capped(await memberOf(ctx, guild, session.discordId, session.name), session.linkId);
  if (!me?.permissions.size) throw forbidden("You're not in that guild, or your rank has no access.");
  return guildRoute(ctx, req, url, me, parts.slice(2));
}

async function guildRoute(ctx: Ctx, req: Request, url: URL, me: Member, path: string[]): Promise<Response> {
  const [what, a, b] = path;
  if (path.length > 3) throw notFound();
  const q = url.searchParams;
  const m = req.method;

  if (what === 'sales') {
    if (!a) {
      const time = (name: string) => (/^\d{1,15}$/.test(q.get(name) ?? '') ? Number(q.get(name)) : null);
      if (m === 'GET') {
        return json(
          await listSales(ctx, me, {
            kind: q.get('kind'),
            item: q.get('item'),
            memberId: q.get('member'),
            from: time('from'),
            to: time('to'),
            removed: q.get('removed') === '1',
            cursor: q.get('cursor'),
          }),
        );
      }
      if (m === 'POST') return json(await addSale(ctx, me, await bodyJson(req), 'web'), 201);
    } else if (!b) {
      if (m === 'GET') return json(await saleById(ctx, me, a));
      if (m === 'PATCH') return json(await editSale(ctx, me, a, await bodyJson(req), 'web'));
    } else if (m === 'POST') {
      if (b === 'undo') return json(await undoSale(ctx, me, a, 'web'));
      if (b === 'remove') return json(await removeSale(ctx, me, a, 'web'));
      if (b === 'restore') return json(await restoreSale(ctx, me, a, 'web'));
    } else if (m === 'GET' && b === 'history') return json(await saleHistory(ctx, me, a));
  }

  if (what === 'bank') {
    if (!a && m === 'GET') return json(await getBank(ctx, me, true));
    if (a === 'moves' && !b) {
      if (m === 'GET') return json(await bankMoves(ctx, me, { item: q.get('item'), locationId: q.get('location'), cursor: q.get('cursor') }));
      if (m === 'POST') return json(await bankOp(ctx, me, await bodyJson(req), 'web'), 201);
    }
    if (a === 'items' && !b && m === 'POST') return json(await saveItemDetails(ctx, me, await bodyJson(req)));
    if (a === 'locations') {
      if (!b && m === 'POST') return json(await addLocation(ctx, me, await bodyJson(req), 'web'), 201);
      if (b && m === 'PATCH') return json(await renameLocation(ctx, me, b, await bodyJson(req), 'web'));
      if (b && m === 'DELETE') {
        await archiveLocation(ctx, me, b, 'web');
        return json({ ok: true });
      }
    }
  }

  if (what === 'loot') {
    if (!a && m === 'GET') return json(await listLoot(ctx, me));
    if (!a && m === 'POST') return json(await addLoot(ctx, me, await bodyJson(req)), 201);
    if (a && !b && m === 'GET') return json(await lootById(ctx, me, a));
    if (a && b === 'log' && m === 'GET') return json(await lootLog(ctx, me, a));
    if (a && b && m === 'POST') {
      if (b === 'roll') return json(await rollLoot(ctx, me, a, await bodyJson(req)));
      if (b === 'withdraw') return json(await withdrawLoot(ctx, me, a, await bodyJson(req)));
      if (b === 'restore') return json(await restoreLoot(ctx, me, a, await bodyJson(req)));
      if (b === 'choose') return json(await chooseLoot(ctx, me, a, await bodyJson(req)));
      if (b === 'hand-out') return json(await handOutLoot(ctx, me, a, await bodyJson(req)));
      if (b === 'close') return json(await closeLoot(ctx, me, a));
      if (b === 'cancel') {
        await cancelLoot(ctx, me, a);
        return json({ ok: true });
      }
    }
  }

  if (what === 'applications') {
    if (!a && m === 'GET') return json(await listApplications(ctx, me));
    if (a && b === 'status' && m === 'POST') {
      await decide(ctx, me, a, await bodyJson(req));
      return json({ ok: true });
    }
  }

  if (what === 'wishlists') {
    if (!a && m === 'GET') return json(await listWishes(ctx, me));
    if (!a && m === 'POST') return json(await addWish(ctx, me, await bodyJson(req)), 201);
    if (a && !b && m === 'PATCH') return json(await editWish(ctx, me, a, await bodyJson(req)));
    if (a && !b && m === 'DELETE') {
      await removeWish(ctx, me, a);
      return json({ ok: true });
    }
    if (a && b === 'comments' && m === 'POST') return json(await addComment(ctx, me, a, await bodyJson(req)), 201);
    if (a && b === 'drop-comment' && m === 'POST') return json(await removeComment(ctx, me, a, await bodyJson(req)));
    if (a && b === 'react' && m === 'POST') return json(await react(ctx, me, a, await bodyJson(req)));
  }

  if (what === 'links') {
    if (!a && m === 'GET') return json(await listLinks(ctx, me));
    if (!a && m === 'POST') return json(await makeLink(ctx, me, await bodyJson(req)), 201);
    if (a === 'people' && !b && m === 'GET') return json(await findPeople(ctx, me, q.get('q')));
    if (a && !b && m === 'PATCH') return json(await changeLink(ctx, me, a, await bodyJson(req)));
    if (a && b === 'new' && m === 'POST') return json(await replaceLink(ctx, me, a));
    if (a && b === 'off' && m === 'POST') return json(await switchOff(ctx, me, a));
  }

  if (what === 'pulse' && !a && m === 'GET') return json(await pulse(ctx, me));

  if (what === 'activity') {
    if (!a && m === 'GET') return json(await activity(ctx, me));
    if (a === 'seen' && !b && m === 'POST') {
      await seeActivity(ctx, me, await bodyJson(req));
      return json({ ok: true });
    }
  }

  if (what === 'timers') {
    if (!a && m === 'POST') return json(await shareTimer(ctx, me, await bodyJson(req)), 201);
    if (a && !b && m === 'PATCH') return json(await updateTimer(ctx, me, a, await bodyJson(req)));
    if (a && !b && m === 'DELETE') {
      await endTimer(ctx, me, a);
      return json({ ok: true });
    }
    if (a && b === 'op' && m === 'POST') return json(await timerOp(ctx, me, a, await bodyJson(req)));
  }

  if (what === 'crafters') {
    if (!a && m === 'GET') return json(await listCrafters(ctx, me));
    if (!a && m === 'POST') return json(await addCrafter(ctx, me, await bodyJson(req)), 201);
    if (a && !b && m === 'PATCH') return json(await editCrafter(ctx, me, a, await bodyJson(req)));
    if (a && !b && m === 'DELETE') {
      await removeCrafter(ctx, me, a);
      return json({ ok: true });
    }
  }
  if (what === 'recipes' && !a && m === 'GET') return json(await knownRecipes(ctx, me, (q.get('item') ?? '').slice(0, 100)));

  if (what === 'requests') {
    if (!a && m === 'GET') return json(await listRequests(ctx, me));
    if (!a && m === 'POST') return json(await addRequest(ctx, me, await bodyJson(req)), 201);
    if (a && b === 'cancel' && m === 'POST') return json(await cancelRequest(ctx, me, a));
    if (a && b === 'decide' && m === 'POST') return json(await decideRequest(ctx, me, a, await bodyJson(req)));
  }

  if (what === 'players') {
    if (!a && m === 'GET') {
      const all = await listPlayers(ctx, me);
      // A tab open since before there was a banned list would show it as another.
      return json(url.searchParams.has('banned') ? all : all.filter((p) => p.list !== 'banned'));
    }
    if (!a && m === 'POST') return json(await addPlayer(ctx, me, await bodyJson(req)), 201);
    if (a && !b && m === 'PATCH') return json(await editPlayer(ctx, me, a, await bodyJson(req)));
    if (a && !b && m === 'DELETE') {
      await removePlayer(ctx, me, a);
      return json({ ok: true });
    }
    if (a && b === 'approve' && m === 'POST') return json(await approvePlayer(ctx, me, a, await bodyJson(req)));
    if (a && b === 'notes' && m === 'POST') return json(await addPlayerNote(ctx, me, a, await bodyJson(req)), 201);
    if (a && b === 'drop-note' && m === 'POST') return json(await removePlayerNote(ctx, me, a, await bodyJson(req)));
    if (a && b === 'history' && m === 'GET') return json(await playerHistory(ctx, me, a));
  }

  if (what === 'notes') {
    if (!a && m === 'GET') return json(await listNotes(ctx, me));
    if (!a && m === 'POST') return json(await addNote(ctx, me, await bodyJson(req)), 201);
    if (a && !b && m === 'GET') return json(await noteById(ctx, me, a));
    if (a && !b && m === 'PATCH') return json(await editNote(ctx, me, a, await bodyJson(req)));
    if (a && !b && m === 'DELETE') {
      await removeNote(ctx, me, a);
      return json({ ok: true });
    }
    if (a && b === 'history' && m === 'GET') return json(await noteHistory(ctx, me, a));
  }

  if (what === 'members' && !a && m === 'GET') {
    need(me, 'sales.view');
    return json((await ctx.db.prepare('SELECT id, name FROM members WHERE guild_id = ?1 ORDER BY name COLLATE NOCASE').bind(me.guildId).all()).results);
  }
  if (what === 'lookup' && !a && m === 'GET') return json(await lookupItems(ctx, me, q.get('q') ?? ''));
  if (what === 'items' && !a && m === 'GET') {
    const rows = await ctx.db.prepare('SELECT name FROM items WHERE guild_id = ?1 ORDER BY key').bind(me.guildId).all<{ name: string }>();
    return json(rows.results.map((r) => r.name));
  }
  throw notFound();
}
