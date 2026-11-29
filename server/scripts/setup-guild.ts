/**
 * Adds a guild and its ranks to the database, or updates them.
 *
 *   node scripts/setup-guild.ts guild.local.json            the local database
 *   node scripts/setup-guild.ts guild.local.json --remote   the live one
 *
 * The file (git-ignored, because *.local.json is) looks like guild.example.json. A rank is "member" (view and enter
 * sales, view the bank) or "officer" (everything).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guildSql, type GuildSetup } from '../src/setup.ts';

const [file, where] = process.argv.slice(2);
if (!file) throw new Error('Give the guild file: node scripts/setup-guild.ts guild.local.json [--remote]');
const sql = guildSql(JSON.parse(readFileSync(file, 'utf8')) as GuildSetup, Date.now());

const dir = mkdtempSync(join(tmpdir(), 'mnm-guild-'));
const path = join(dir, 'guild.sql');
writeFileSync(path, sql);
try {
  const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
  const run = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', where === '--remote' ? '--remote' : '--local', '--yes', '--file', path], {
    stdio: 'inherit',
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true });
}
