/**
 * Saves a copy of the live guild database to server/backups/ (git-ignored).
 *
 *   node scripts/backup.ts            the live one
 *   node scripts/backup.ts --local    the local one
 *
 * The file holds everything, so keep it somewhere private. To look inside or restore, see README.md.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('..', import.meta.url));
const where = process.argv[2] === '--local' ? '--local' : '--remote';
const file = `backups/mnm-guild-${where.slice(2)}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.sql`;
mkdirSync(`${server}backups`, { recursive: true });
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const run = spawnSync(process.execPath, [wrangler, 'd1', 'export', 'mnm-guild-live', where, '--output', file], { stdio: 'inherit', cwd: server });
if (run.status !== 0) throw new Error('The backup failed.');
console.log(`Saved ${file} (${statSync(server + file).size.toLocaleString()} bytes)`);
