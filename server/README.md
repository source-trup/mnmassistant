# Guild server

A small Cloudflare Worker and D1 database behind the app's Guild Sales and Guild Bank panels and the Discord commands.
The app itself stays on GitHub Pages. **The server decides who may see and change what**; the app only hides buttons.

| Rank | Sales | Bank | Timers | Crafters | Requests | Notes | Naughty & Nice | Loot rolls | Applications | Sign-in links | Wishlists |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `member` | see everyone's, enter and undo your own | see what's there and its history | share, and work open ones | your own | your own | read, write | see, add, add notes, change your own; see Banned | see, roll, withdraw, pick | | | your own; comment and react on anyone's |
| `officer` | also edit, remove, restore, and enter for others | also add, take out, move, correct, and manage locations | also stop sharing anyone's | anyone's | answer everyone's | also remove anyone's | also approve, change anyone's, and keep Banned | as member | read, accept, decline | | also take off anyone's items and comments |
| `leader` | as officer | also how long things have been there | as officer | as officer | as officer | also the leaders' notes | as officer | also start giveaways and quick roll-offs, close, call off, hand out, pick for someone | as officer | make, replace, switch off | as officer |

Starting quick roll-offs is its own permission, `loot.quick`, so another rank can be given it alone: add it to that rank in
`src/setup.ts` and run `scripts/setup-guild.ts` again. Whoever starts one can close or call off their own. Loot rolls whose time is
up are closed by a check every minute (`wrangler.jsonc`), or as soon as someone looks.

**Wishlists** (`src/wishlists.ts`, only on the guild's site): `GET`/`POST /api/guilds/<id>/wishlists`, `PATCH`/`DELETE …/wishlists/<wish>`,
and `POST …/wishlists/<wish>/comments`, `…/drop-comment` and `…/react` (`{ emote, on, commentId? }`). Any item name and place are
accepted as typed; one item once per character on a list, at most 100 on a list and 200 comments on one.

**Applications to join** (`src/applications.ts`) come from anyone: `GET /public/guilds` and `POST /public/guilds/<id>/apply`,
no sign-in. A hidden box catches bots (they're told it went), one place (a hash of its address, forgotten after two days)
can send 3 a day, and a guild gets at most 30 a day.

A **sign-in link** (`src/links.ts`) signs someone in without Discord: `POST /auth/link` with its key gives a session that
lasts a year (`sessions.link_id` says which link). Only a hash of the key is kept. It's for someone's own Discord account
(their rank still comes from Discord), or for a name and rank given by a leader (`members.discord_id` is then `link-…`,
and Discord is never asked about them). Whatever the rank, a link's session never gets the leaders' own permissions
(`COUNCIL_ONLY`: what `leader` has and `officer` doesn't). Switching a link off, or replacing it, ends its sessions. Finding
someone by name uses the bot's member search; if Discord doesn't answer, those already known here are still found.

## Try it on your own computer

No accounts needed. From the repo: `npm ci`, then in `server/`:

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run migrate:local
node scripts/update-items.ts
node scripts/setup-guild.ts guild.example.json
npm run dev
```

In another window, at the top of the repo, `npx ng serve --port 4400`, then open <http://localhost:4400/?guild=local>.
**☰ → Pretend to be…** signs you in as any rank. `?guild=off` turns it off again.

Tests: `npm test` here (Node 24 or newer), `npm run typecheck`, and `node test/smoke.mjs` while `npm run dev` is running.

## Going online

Secrets are typed in by you, straight into Cloudflare, Discord or `.dev.vars`. Never put them in a file that isn't
git-ignored, a chat or a screenshot. If one leaks, reset it at once (Discord: **Bot → Reset Token**).

Turn on the check that stops a commit containing one: `git config core.hooksPath .githooks`.

### 1. Cloudflare

```sh
npx wrangler login
npx wrangler d1 create mnm-guild-live
```

Put the `database_id` it prints into `wrangler.jsonc` (it isn't a secret), then:

```sh
npm run migrate:remote
npx wrangler secret put STATE_SECRET
npx wrangler deploy
```

For `STATE_SECRET`, paste any long random text. `deploy` prints the server's address, like
`https://mnm-guild.<you>.workers.dev`.

### 2. Discord app

At <https://discord.com/developers/applications>, **New Application**, then:

- **General Information:** copy the Application ID and Public Key into `wrangler.jsonc` (`DISCORD_CLIENT_ID`,
  `DISCORD_PUBLIC_KEY`). Neither is a secret.
- **OAuth2 → Redirects:** add `https://<server address>/auth/discord/callback`.
- **Bot:** no privileged intents. Reset the token and give it only to the command below.

```sh
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler deploy
```

- **General Information → Interactions Endpoint URL:** `https://<server address>/discord/interactions`. Discord tests it
  when you save, so this comes after the deploy.

### 3. A Discord server

Use a test server of your own first; the guild's later is the same.

1. Install link (someone with **Manage Server** opens it; **Public Bot** must be on if that isn't the app's owner). It
   asks for no permissions: `https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot+applications.commands&permissions=0`
2. With **Developer Mode** on (Settings → Advanced), copy the server id and each role's id.
3. Copy `guild.example.json` to `guild.local.json` (git-ignored), fill it in, then
   `node scripts/setup-guild.ts guild.local.json --remote`. Run it again whenever ranks change.
4. Put `DISCORD_CLIENT_ID` and `DISCORD_BOT_TOKEN` in `.dev.vars`, then `node scripts/register-commands.ts <server id>`. Run it again
   whenever `src/commands.ts` changes (after deploying).

### 4. The app

The server's address is `SERVER` in `src/app/guild/guild-config.ts`. While `LIVE` is false there, the feature is off on the
live site. To turn it on: `npx wrangler deploy` first, then `LIVE = true`. On localhost it's always off unless opened with
`?guild=local`.

## Item suggestions

Discord suggests the guild's own items first, then every item in Worth the Camp's and MnMdb's lists, with key stats beside
each name. Replies about one item (sales, bank changes, and lookups that find just one) carry its card. Drop rates and icons
are left out: they come under other terms. To refresh it all:

```sh
node scripts/update-items.ts --remote
```

Run it when the game gets new items; every week or so is plenty, and never more than hourly. It's also where the Guild Bank's
stats come from. Items a guild has used are never dropped, even if the sources drop them; a guild's own items and corrections are kept
separately and always win.

Item data is adapted from the
[Monsters and Memories Wiki](https://monstersandmemories.miraheze.org/) through
[Worth the Camp](https://worththecamp.com/) ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)), and from
[MnMdb](https://mnm-db.com/) ([MIT](https://github.com/Boisteroux/mnm-tools/blob/main/LICENSE)).

## Discord alerts

Optional, through channel webhooks, so the app needs no permissions in the server. Someone with **Manage Webhooks** makes one
(channel → **Edit Channel → Integrations → Webhooks**) and copies its address. The address is a secret: anyone who has it can
post there. Add it in Cloudflare, with the guild's id in capitals (dashes become `_`):

```sh
npx wrangler secret put WEBHOOK_REQUESTS_DARKNESS
npx wrangler secret put WEBHOOK_FEED_DARKNESS
npx wrangler secret put WEBHOOK_LOOT_DARKNESS
npx wrangler secret put WEBHOOK_APPLICATIONS_DARKNESS
```

- **`WEBHOOK_REQUESTS_…`**: each new bank request, mentioning the roles that answer them. For the mention to notify people,
  the roles must allow being mentioned, or the channel must be one they follow.
- **`WEBHOOK_FEED_…`**: what goes in and out of the bank, and answers to requests.
- **`WEBHOOK_LOOT_…`**: loot rolls starting (when asked to), and their winners, mentioning them by name so they're notified.
  Without one, these go to the feed's channel.
- **`WEBHOOK_APPLICATIONS_…`**: each new application to join (only the character's name, level and class), mentioning the
  roles that review them. Without one, these go to the requests' channel.

Both can be the same address, to have everything in one channel. Adding them in Cloudflare's dashboard (as secrets) works too.
Without one, that alert is simply off. Posts mention nobody but those roles (and loot winners), whatever anyone types.

## Backups

- **The last 7 days, to the minute:** D1 keeps these by itself (free plan): `npx wrangler d1 time-travel info mnm-guild-live`, and
  `… restore mnm-guild-live --timestamp=<when>`. Try this first.
- **A copy a day:** the Worker makes one around 09:17 UTC and puts it in Cloudflare KV (free), apart from the database. Each stays 35 days, and
  each month's first one 400 days; then KV drops it. It has everything the guild entered, so nothing removed is gone from the copies until
  then, but no sign-ins, and no item data (that's rebuilt). It's only set up once: `npx wrangler kv namespace create mnm-guild-backups`, with the id in
  `wrangler.jsonc`. A day it fails shows as failed under **Settings → Trigger events** and in the Worker's logs.
- **A copy on your computer:** `node scripts/backup.ts` exports the whole database to `backups/` (git-ignored). Keep those somewhere private.

```sh
node scripts/backups.ts                        # lists the daily copies, and complains if the latest is old
node scripts/backups.ts get daily/2026-12-01   # downloads one to backups/, with the SQL to restore it
```

To restore one, put it into a **new** database, and look it over before switching to it:

```sh
npx wrangler d1 create mnm-guild-restored      # put its database_id and name into wrangler.jsonc
npm run migrate:remote
npx wrangler d1 execute DB --remote --file backups/daily-2026-12-01.sql
node scripts/update-items.ts --remote
npx wrangler deploy
```

Everyone signs in again after that. `sqlite3 check.sqlite < backups/<file>.sql` opens an export from `backup.ts` to look at.

## How it's kept straight

- **Who you are:** Discord sign-in (`identify` only). Your Discord token isn't kept. The website gets a token good for 7
  days; the database keeps only its hash.
- **Your rank:** looked up with the app's own Discord access, remembered for 5 minutes, or up to 30 while Discord is
  down. Commands carry your current roles, so those apply at once.
- **The bank** changes only together with a history row, which the database won't let anyone rewrite. It refuses counts
  below zero and corrections of a count that has since changed.
- **Sales** are hidden when undone or removed, not erased. Every edit keeps the old values.
- **Double clicks and retries** carry the same request id, so they count once.
- **Every row has a guild**, and every query filters by it.
