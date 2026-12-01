export interface Env {
  DB: D1Database;
  /** Where the daily copy goes (backup.ts). */
  BACKUPS?: KVNamespace;
  /** Where the website is; sign-in always returns here. */
  APP_URL: string;
  /** Comma-separated origins allowed to call the API from a browser. */
  ALLOWED_ORIGINS: string;
  DISCORD_CLIENT_ID: string;
  DISCORD_PUBLIC_KEY: string;
  // Secrets: never in wrangler.jsonc or the repo.
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_BOT_TOKEN?: string;
  /** Signs the sign-in round trip through Discord. */
  STATE_SECRET?: string;
  /** "1" only in .dev.vars: pretend sign-in, and only on localhost. */
  DEV_LOGIN?: string;
  // Also, optionally, each guild's Discord webhooks (see notify.ts): WEBHOOK_REQUESTS_<GUILD>, WEBHOOK_FEED_<GUILD>.
}

/** One request's surroundings. `now` and `fetch` are passed in so tests can control them. */
export interface Ctx {
  env: Env;
  db: D1Database;
  now: number;
  fetch: typeof fetch;
  /** Pretend sign-in is on: roles come from the database instead of Discord. */
  dev: boolean;
  /** Lets something finish after the answer has been sent. */
  defer: (work: Promise<unknown>) => void;
}
