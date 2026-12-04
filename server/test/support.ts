import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Env } from '../src/env.ts';
import { handle } from '../src/index.ts';
import { guildSql } from '../src/setup.ts';

/** D1 stand-in on Node's own SQLite: the same SQL, constraints and all-or-nothing batches. */
class Statement {
  db: DatabaseSync;
  sql: string;
  args: SQLInputValue[] = [];
  constructor(db: DatabaseSync, sql: string) {
    this.db = db;
    this.sql = sql;
  }
  bind(...args: SQLInputValue[]): Statement {
    const s = new Statement(this.db, this.sql);
    s.args = args;
    return s;
  }
  run() {
    return this.exec();
  }
  async all() {
    return this.exec();
  }
  async first() {
    return this.exec().results[0] ?? null;
  }
  exec() {
    const st = this.db.prepare(this.sql);
    const reads = /^\s*SELECT/i.test(this.sql) || /RETURNING/i.test(this.sql);
    if (reads) return { results: st.all(...this.args).map((r) => ({ ...r })), meta: { changes: 0 } };
    return { results: [], meta: { changes: Number(st.run(...this.args).changes) } };
  }
}

export class FakeD1 {
  db = new DatabaseSync(':memory:');
  /** Makes writes take a moment, so requests sent together overlap: each reads before any has written, as can really happen. */
  overlap = false;
  constructor() {
    this.db.exec('PRAGMA foreign_keys = ON');
    // Run from server/ (its own tests) or from the repo (the app's browser tests).
    const dir = existsSync('migrations') ? 'migrations' : join('server', 'migrations');
    for (const f of readdirSync(dir).sort()) this.db.exec(readFileSync(join(dir, f), 'utf8'));
  }
  prepare(sql: string) {
    return new Statement(this.db, sql);
  }
  async batch(stmts: Statement[]) {
    if (this.overlap) await new Promise((r) => setTimeout(r, 5));
    this.db.exec('BEGIN');
    try {
      const out = stmts.map((s) => s.exec());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}

export const DEMO = {
  id: 'demo',
  name: 'Demo Guild',
  discordServerId: '100',
  roles: [
    { id: 'council', rank: 'leader' as const },
    { id: 'captain', rank: 'officer' as const },
    { id: 'veteran', rank: 'member' as const },
    { id: 'member', rank: 'member' as const },
  ],
};

/** A server with an empty database, a clock you can move, and a pretend Discord. */
export class TestServer {
  d1 = new FakeD1();
  now = Date.UTC(2026, 10, 29, 12);
  /** In the app's browser tests, how far the server's clock is ahead of the computer's. */
  skew = 0;
  /** Discord's answer to "who is this in that server": by user id. Null: not in it. 'down': Discord is broken. */
  discord = new Map<string, { roles: string[]; nick?: string } | null | 'down'>();
  lookups = 0;
  /** What was posted to Discord's webhooks. */
  posts: { url: string; content: string; allowed_mentions: { parse: string[]; roles: string[] } }[] = [];
  webhookDown = false;
  private deferred: Promise<unknown>[] = [];
  env: Env;
  private n = 0;

  constructor(env: Partial<Env> = {}) {
    this.d1.db.exec(guildSql(DEMO, this.now));
    this.env = {
      DB: this.d1 as unknown as D1Database,
      APP_URL: 'https://app.example/mnm/',
      ALLOWED_ORIGINS: 'https://app.example',
      DISCORD_CLIENT_ID: 'client',
      DISCORD_PUBLIC_KEY: '',
      DISCORD_CLIENT_SECRET: 'test-client-secret',
      DISCORD_BOT_TOKEN: 'test-bot',
      STATE_SECRET: 'test-state',
      ...env,
    };
  }

  fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const search = /\/guilds\/(\d+)\/members\/search\?query=([^&]*)/.exec(url);
    if (search) {
      const q = decodeURIComponent(search[2]).toLowerCase();
      const hits = [...this.discord].filter(([id, m]) => m && m !== 'down' && ((m.nick ?? '').toLowerCase().startsWith(q) || `user${id}`.startsWith(q)));
      return Response.json(hits.map(([id, m]) => ({ ...(m as object), user: { id, username: `user${id}` } })));
    }
    if (/\/guilds\/(\d+)\/roles$/.test(url)) {
      return Response.json(DEMO.roles.map((r, i) => ({ id: r.id, name: r.id.charAt(0).toUpperCase() + r.id.slice(1), position: 10 - i })));
    }
    const member = /\/guilds\/(\d+)\/members\/([\w-]+)$/.exec(url);
    if (member) {
      this.lookups++;
      const m = this.discord.get(member[2]);
      if (m === 'down') return new Response('', { status: 500 });
      if (!m) return Response.json({ code: 10007, message: 'Unknown Member' }, { status: 404 });
      return Response.json({ ...m, user: { id: member[2], username: `user${member[2]}` } });
    }
    if (url.endsWith('/oauth2/token')) {
      const code = new URLSearchParams(String(init?.body)).get('code');
      return code?.startsWith('good-') ? Response.json({ access_token: code.slice(5) }) : new Response('', { status: 400 });
    }
    if (url.endsWith('/users/@me')) {
      const id = new Headers(init?.headers).get('authorization')!.replace('Bearer ', '');
      return Response.json({ id, username: `user${id}` });
    }
    if (url.startsWith('https://discord.com/api/webhooks/')) {
      this.posts.push({ url, ...JSON.parse(String(init?.body)) });
      if (this.webhookDown) throw new TypeError('network');
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  send(method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string>; host?: string } = {}): Promise<Response> {
    const req = new Request(`${opts.host ?? 'https://guild.example'}${path}`, {
      method,
      redirect: 'manual',
      headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...opts.headers },
      body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
    });
    return handle(req, this.env, this.now, this.fetch, (work) => this.deferred.push(work));
  }

  /** Waits for whatever was left to finish after the answers. */
  async settle(): Promise<void> {
    await Promise.all(this.deferred.splice(0));
  }

  /** Signs someone in the whole way round, as the website does. */
  async signIn(id: string, roles: string[], nick?: string): Promise<string> {
    this.discord.set(id, { roles, nick });
    const res = await this.login(id);
    const code = /guild-code=([\w-]+)/.exec(res.location)?.[1];
    if (!code) throw new Error(`no sign-in: ${res.location}`);
    const done = await this.send('POST', '/auth/exchange', { body: { code, verifier: res.verifier } });
    return ((await done.json()) as { token: string }).token;
  }

  async login(id: string): Promise<{ location: string; verifier: string }> {
    const verifier = `verifier-${id}-${this.n++}-0123456789012345678901234567890`;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const challenge = Buffer.from(hash).toString('base64url');
    const start = await this.send('GET', `/auth/discord/start?challenge=${challenge}`);
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const res = await this.send('GET', `/auth/discord/callback?code=good-${id}&state=${encodeURIComponent(state)}`);
    return { location: res.headers.get('location')!, verifier };
  }

  /** A call to the demo guild's API. */
  async api(token: string, method: string, path: string, body?: unknown, guild = 'demo'): Promise<{ status: number; body: any }> {
    const res = await this.send(method, `/api/guilds/${guild}/${path}`, { token, body });
    return { status: res.status, body: await res.json() };
  }

  rid(): string {
    return `request-${this.n++}`;
  }
}
