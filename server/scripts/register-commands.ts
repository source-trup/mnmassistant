/**
 * Tells Discord about the slash commands in one server (they show up straight away).
 *
 *   node scripts/register-commands.ts <discord server id>
 *
 * Reads DISCORD_CLIENT_ID and DISCORD_BOT_TOKEN from the git-ignored .dev.vars (or the environment). Prints neither.
 */
import { existsSync, readFileSync } from 'node:fs';
import { COMMANDS } from '../src/commands.ts';

const file = new URL('../.dev.vars', import.meta.url);
const vars: Record<string, string | undefined> = { ...process.env };
if (existsSync(file)) {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(line);
    if (m && m[2]) vars[m[1]] = m[2];
  }
}

const server = process.argv[2] ?? '';
const { DISCORD_CLIENT_ID: app, DISCORD_BOT_TOKEN: token } = vars;
if (!/^\d{15,22}$/.test(server)) throw new Error('Give the Discord server id: node scripts/register-commands.ts 123456789012345678');
if (!app || !token) throw new Error('DISCORD_CLIENT_ID and DISCORD_BOT_TOKEN must be set in server/.dev.vars.');

const res = await fetch(`https://discord.com/api/v10/applications/${app}/guilds/${server}/commands`, {
  method: 'PUT',
  headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify(COMMANDS),
});
if (!res.ok) throw new Error(`Discord answered ${res.status}: ${await res.text()}`);
console.log(`Registered: ${COMMANDS.map((c) => '/' + c.name).join(', ')}`);
