/**
 * The daily copies the live server makes of its database (src/backup.ts).
 *
 *   node scripts/backups.ts                        lists them, and complains if the latest is old
 *   node scripts/backups.ts get daily/2026-12-01   saves one to backups/ (git-ignored), as it is and as SQL to restore
 *
 * The files hold everything the guild has entered, so keep them somewhere private. To restore one, see README.md.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { restoreSql } from '../src/backup.ts';

const server = fileURLToPath(new URL('..', import.meta.url));
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

function kv(args: string[]): string {
  const run = spawnSync(process.execPath, [wrangler, 'kv', 'key', ...args, '--binding', 'BACKUPS', '--remote'], { cwd: server, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`Cloudflare refused: ${run.stderr || run.stdout}`.slice(0, 1500));
  return run.stdout;
}

const [what, key] = process.argv.slice(2);
if (!what) {
  const out = kv(['list']);
  const all = JSON.parse(out.slice(out.indexOf('['))) as { name: string; metadata?: { rows: number; bytes: number } }[];
  for (const k of all) console.log(`${k.name.padEnd(18)} ${String(k.metadata?.rows ?? '?').padStart(7)} rows ${(k.metadata?.bytes ?? 0).toLocaleString('en-US').padStart(12)} bytes`);
  const latest = all.filter((k) => k.name.startsWith('daily/')).at(-1)?.name.slice('daily/'.length);
  if (!latest) console.log('No daily copy yet.');
  // Made around 09:17 UTC, so just before the next one the latest is from yesterday.
  else if (Date.now() - Date.parse(latest) > 36 * 3_600_000) {
    console.error('The latest daily copy is old: the backup has stopped working. Look at the Worker’s logs in Cloudflare.');
    process.exitCode = 1;
  }
} else if (what === 'get' && /^(daily|monthly)\/[\d-]+$/.test(key ?? '')) {
  const text = kv(['get', key, '--text']);
  const sql = restoreSql(text);
  mkdirSync(`${server}backups`, { recursive: true });
  const file = `backups/${key.replace('/', '-')}`;
  writeFileSync(`${server}${file}.jsonl`, text);
  writeFileSync(`${server}${file}.sql`, sql);
  console.log(`Saved ${file}.jsonl, and ${file}.sql to restore from.`);
} else {
  console.error('node scripts/backups.ts, or node scripts/backups.ts get daily/<date>');
  process.exitCode = 2;
}
