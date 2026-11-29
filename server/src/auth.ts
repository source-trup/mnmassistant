import type { Ctx } from './env.ts';
import { HttpError, badRequest, bodyJson, json, text } from './http.ts';
import { randomToken, seal, sha256, unseal } from './crypto.ts';
import { allGuilds, guildById, memberOf, saveMember } from './members.ts';

/** Sign-in with Discord, and the sessions that follow. */

const SESSION_MS = 7 * 24 * 3_600_000;
const STATE_MS = 10 * 60_000;
const CODE_MS = 60_000;

export interface Session {
  discordId: string;
  name: string;
  tokenHash: string;
}

/** Step 1: the website sends the browser here with a challenge only it knows the answer to. */
export async function startLogin(ctx: Ctx, url: URL): Promise<Response> {
  const challenge = url.searchParams.get('challenge') ?? '';
  if (!/^[\w-]{43}$/.test(challenge)) throw badRequest('challenge is missing or not valid.');
  const { secret, clientId } = loginConfig(ctx);
  const to = new URL('https://discord.com/oauth2/authorize');
  to.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: 'identify',
    state: await seal(secret, { challenge, until: ctx.now + STATE_MS }),
    redirect_uri: `${url.origin}/auth/discord/callback`,
    prompt: 'none',
  }).toString();
  return Response.redirect(to.toString(), 302);
}

/** Step 2: Discord sends the browser back; we check who it is and hand the website a one-time code. */
export async function finishLogin(ctx: Ctx, url: URL): Promise<Response> {
  const back = (result: string) => Response.redirect(`${ctx.env.APP_URL}#${result}`, 302);
  const { secret, clientId, clientSecret } = loginConfig(ctx);
  const state = await unseal<{ challenge: string; until: number }>(secret, url.searchParams.get('state') ?? '');
  if (!state || state.until < ctx.now) return back('guild-error=expired');
  const code = url.searchParams.get('code');
  if (!code) return back('guild-error=cancelled');

  let user: { id: string; username: string; global_name?: string | null };
  try {
    const token = await ctx.fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${url.origin}/auth/discord/callback`,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
    });
    if (!token.ok) return back('guild-error=failed');
    const { access_token } = (await token.json()) as { access_token: string };
    const me = await ctx.fetch('https://discord.com/api/v10/users/@me', { headers: { authorization: `Bearer ${access_token}` } });
    if (!me.ok) return back('guild-error=failed');
    user = (await me.json()) as typeof user;
    // The person's Discord token isn't kept: ranks are looked up with the app's own.
  } catch {
    return back('guild-error=failed');
  }

  const name = (user.global_name || user.username).slice(0, 60);
  let allowed = false;
  let unavailable = false;
  for (const g of await allGuilds(ctx)) {
    try {
      if ((await memberOf(ctx, g, user.id, name))?.permissions.size) allowed = true;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      unavailable = true;
    }
  }
  if (!allowed) return back(unavailable ? 'guild-error=discord' : 'guild-error=not-member');

  const once = randomToken();
  await ctx.db
    .prepare('INSERT INTO login_codes (code_hash, challenge, discord_id, name, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(await sha256(once), state.challenge, user.id, name, ctx.now + CODE_MS)
    .run();
  return back(`guild-code=${once}`);
}

/** Step 3: the website swaps the one-time code for a session, proving it's the browser that started. */
export async function exchange(ctx: Ctx, req: Request): Promise<Response> {
  const body = await bodyJson(req);
  const code = text(body['code'], 'code', 100, true);
  const verifier = text(body['verifier'], 'verifier', 100, true);
  const row = await ctx.db
    .prepare('DELETE FROM login_codes WHERE code_hash = ?1 RETURNING challenge, discord_id, name, expires_at')
    .bind(await sha256(code))
    .first<{ challenge: string; discord_id: string; name: string; expires_at: number }>();
  if (!row || row.expires_at < ctx.now || row.challenge !== (await sha256(verifier))) {
    throw new HttpError(401, 'sign-in-failed', 'That sign-in has expired. Please sign in again.');
  }
  return json(await newSession(ctx, row.discord_id, row.name));
}

/** Pretend sign-in for local work: only with DEV_LOGIN set, and only on localhost (see index.ts). */
export async function devLogin(ctx: Ctx, req: Request): Promise<Response> {
  const body = await bodyJson(req);
  const name = text(body['name'], 'name', 60, true);
  const guild = await guildById(ctx, text(body['guild'], 'guild', 60, true));
  if (!guild) throw badRequest('No such guild.');
  const roles = Array.isArray(body['roles']) ? body['roles'].map(String) : [];
  const discordId = `dev-${name.toLowerCase()}`;
  await saveMember(ctx, guild, discordId, name, roles);
  return json(await newSession(ctx, discordId, name));
}

async function newSession(ctx: Ctx, discordId: string, name: string): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken();
  const expiresAt = ctx.now + SESSION_MS;
  await ctx.db
    .prepare('INSERT INTO sessions (token_hash, discord_id, name, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(await sha256(token), discordId, name, ctx.now, expiresAt)
    .run();
  return { token, expiresAt };
}

export async function sessionOf(ctx: Ctx, req: Request): Promise<Session> {
  const m = /^Bearer ([\w-]{43})$/.exec(req.headers.get('authorization') ?? '');
  if (m) {
    const tokenHash = await sha256(m[1]);
    const row = await ctx.db
      .prepare('SELECT discord_id, name FROM sessions WHERE token_hash = ?1 AND expires_at > ?2')
      .bind(tokenHash, ctx.now)
      .first<{ discord_id: string; name: string }>();
    if (row) return { discordId: row.discord_id, name: row.name, tokenHash };
  }
  throw new HttpError(401, 'signed-out', 'Please sign in again.');
}

export async function signOut(ctx: Ctx, session: Session, everywhere: boolean): Promise<Response> {
  const stmt = everywhere
    ? ctx.db.prepare('DELETE FROM sessions WHERE discord_id = ?1').bind(session.discordId)
    : ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(session.tokenHash);
  await stmt.run();
  return json({ ok: true });
}

/** Daily: forget sign-ins that have run out. */
export async function cleanUp(ctx: Ctx): Promise<void> {
  await ctx.db.batch([
    ctx.db.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(ctx.now),
    ctx.db.prepare('DELETE FROM login_codes WHERE expires_at < ?1').bind(ctx.now),
  ]);
}

function loginConfig(ctx: Ctx): { secret: string; clientId: string; clientSecret: string } {
  const { STATE_SECRET, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET } = ctx.env;
  if (!STATE_SECRET || !DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
    throw new HttpError(503, 'not-set-up', "Discord sign-in isn't set up yet.");
  }
  return { secret: STATE_SECRET, clientId: DISCORD_CLIENT_ID, clientSecret: DISCORD_CLIENT_SECRET };
}
