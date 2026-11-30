import type { Ctx, Env } from './env.ts';
import { HttpError, bodyJson, errorJson, forbidden, json, notFound } from './http.ts';
import { cleanUp, devLogin, exchange, finishLogin, sessionOf, signOut, startLogin } from './auth.ts';
import { allGuilds, guildById, memberOf, need, type Member } from './members.ts';
import { addSale, editSale, listSales, removeSale, restoreSale, saleById, saleHistory, undoSale } from './sales.ts';
import { addLocation, archiveLocation, bankMoves, bankOp, getBank, renameLocation } from './bank.ts';
import { interactions } from './interactions.ts';
import type { Me } from '../../src/app/guild/shared/types.ts';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env);
  },
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await cleanUp(context(env, false));
  },
};

function context(env: Env, dev: boolean, now = Date.now(), fetcher: typeof fetch = (...a) => fetch(...a)): Ctx {
  return { env, db: env.DB, now, fetch: fetcher, dev };
}

/** The whole server. `now` and `fetcher` are only passed by tests. */
export async function handle(req: Request, env: Env, now?: number, fetcher?: typeof fetch): Promise<Response> {
  const url = new URL(req.url);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const ctx = context(env, env.DEV_LOGIN === '1' && local, now, fetcher);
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
    case 'POST /auth/dev':
      if (!ctx.dev) throw notFound();
      return devLogin(ctx, req);
  }
  if (!url.pathname.startsWith('/api/')) throw notFound();

  // Everything below is for signed-in people only.
  const session = await sessionOf(ctx, req);
  if (at === 'POST /api/sign-out') return signOut(ctx, session, url.searchParams.get('everywhere') === '1');
  if (at === 'GET /api/me') {
    const guilds: Me['guilds'] = [];
    for (const g of await allGuilds(ctx)) {
      const m = await memberOf(ctx, g, session.discordId, session.name);
      if (m?.permissions.size) guilds.push({ id: g.id, name: g.name, memberId: m.id, memberName: m.name, permissions: [...m.permissions] });
    }
    return json({ name: session.name, guilds } satisfies Me);
  }

  const parts = url.pathname.split('/').slice(2); // guilds, <id>, what, …
  if (parts[0] !== 'guilds' || !parts[1] || !parts[2]) throw notFound();
  // A guild that doesn't exist and one you're not in look the same from outside.
  const guild = await guildById(ctx, parts[1]);
  const me = guild && (await memberOf(ctx, guild, session.discordId, session.name));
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
    if (!a && m === 'GET') return json(await getBank(ctx, me));
    if (a === 'moves' && !b) {
      if (m === 'GET') return json(await bankMoves(ctx, me, { item: q.get('item'), locationId: q.get('location'), cursor: q.get('cursor') }));
      if (m === 'POST') return json(await bankOp(ctx, me, await bodyJson(req), 'web'), 201);
    }
    if (a === 'locations') {
      if (!b && m === 'POST') return json(await addLocation(ctx, me, await bodyJson(req), 'web'), 201);
      if (b && m === 'PATCH') return json(await renameLocation(ctx, me, b, await bodyJson(req), 'web'));
      if (b && m === 'DELETE') {
        await archiveLocation(ctx, me, b, 'web');
        return json({ ok: true });
      }
    }
  }

  if (what === 'members' && !a && m === 'GET') {
    need(me, 'sales.view');
    return json((await ctx.db.prepare('SELECT id, name FROM members WHERE guild_id = ?1 ORDER BY name COLLATE NOCASE').bind(me.guildId).all()).results);
  }
  if (what === 'items' && !a && m === 'GET') {
    const rows = await ctx.db.prepare('SELECT name FROM items WHERE guild_id = ?1 ORDER BY key').bind(me.guildId).all<{ name: string }>();
    return json(rows.results.map((r) => r.name));
  }
  throw notFound();
}
