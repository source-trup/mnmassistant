/**
 * Refreshes the items suggested in Discord (names, key stats and cards), from Worth the Camp and MnMdb.
 *
 *   node scripts/update-items.ts            the local database
 *   node scripts/update-items.ts --remote   the live one
 *
 *   … --from <folder>                      uses auctions.json, ea.json and wtc.json already downloaded there
 *
 * Downloads each file once (Worth the Camp asks for at most hourly; every week or so is plenty), keeps only what's
 * shown, and writes only what changed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectItems, updateSql, type KnownItem } from '../src/item-build.ts';
import { minutesToWait, parseOptions } from '../src/update-options.ts';

function stop(why: string): never {
  console.error(why);
  process.exit(2);
}

let options: ReturnType<typeof parseOptions>;
try {
  options = parseOptions(process.argv.slice(2));
} catch (e) {
  stop((e as Error).message);
}
const { remote, from } = options;
const where = remote ? '--remote' : '--local';
const server = fileURLToPath(new URL('..', import.meta.url));
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

function d1(args: string[]): string {
  const run = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', where, '--yes', '--json', ...args], { cwd: server, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`The database refused: ${run.stderr || run.stdout}`.slice(0, 1500));
  return run.stdout;
}

async function get(url: string): Promise<any> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

if (!from) {
  // Noted before downloading, so a run that fails halfway counts too.
  const note = join(server, '.wrangler', 'items-downloaded');
  const wait = minutesToWait(existsSync(note) ? statSync(note).mtimeMs : null, Date.now());
  if (wait) stop(`The lists were downloaded less than an hour ago. Try again in ${wait} minute${wait === 1 ? '' : 's'}, or use --from <folder>. Nothing was changed.`);
  mkdirSync(join(server, '.wrangler'), { recursive: true });
  writeFileSync(note, '');
}
const load = (file: string, url: string) => (from ? JSON.parse(readFileSync(join(from, file), 'utf8')) : get(url));
const [auctions, ea, wtc] = await Promise.all([
  load('auctions.json', 'https://mnm-db.com/auctions.json'),
  load('ea.json', 'https://mnm-db.com/data-ea.json'),
  load('wtc.json', 'https://worththecamp.com/api/v1/items.json'),
]);
const want = collectItems({ auctions, ea, wtc });

const out = d1(['--command', 'SELECT key, name, label, card, facts FROM known_items']);
const rows = JSON.parse(out.slice(out.indexOf('[')))[0].results as ({ key: string } & KnownItem)[];
const had = new Map(rows.map(({ key, ...i }) => [key, i]));

// A source that's broken or half there shouldn't empty the list.
if (want.size < 1000 || want.size < had.size * 0.8) throw new Error(`Only ${want.size} names found (there were ${had.size}). Nothing was changed.`);

const inUse = d1(['--command', 'SELECT DISTINCT key FROM items']);
const keep = new Set((JSON.parse(inUse.slice(inUse.indexOf('[')))[0].results as { key: string }[]).map((r) => r.key));
const { sql, added, removed, changed } = updateSql(had, want, keep);
if (!sql.length) console.log(`Up to date: ${want.size} items.`);
else {
  const dir = mkdtempSync(join(tmpdir(), 'mnm-items-'));
  try {
    const file = join(dir, 'items.sql');
    writeFileSync(file, sql.join('\n'));
    d1(['--file', file]);
  } finally {
    rmSync(dir, { recursive: true });
  }
  console.log(`${want.size} items: ${added} added, ${changed} changed, ${removed} removed.`);
}
