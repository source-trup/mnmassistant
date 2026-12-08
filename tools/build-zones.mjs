// Builds src/app/map/zones-data.ts: every zone in the game, with its region, what kind of place it is, its levels and
// the zones next to it. From the Monsters and Memories Wiki on Miraheze (CC BY-SA 4.0): the "Zones" page sorts zones
// into regions and kinds, and each zone's page lists its "AdjacentZones" (https://monstersandmemories.miraheze.org/wiki/Zones).
// Run: node tools/build-zones.mjs      (also: npm run zones)
//
// Neighbours are made two-way: when one page says A is next to B, B is next to A too, as pages often say it only once.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WIKI = 'https://monstersandmemories.miraheze.org/';
const API = `${WIKI}w/api.php`;

async function api(params) {
  const res = await fetch(`${API}?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`, {
    headers: { 'User-Agent': 'mnm-assistant-build (zone list)' },
  });
  if (!res.ok) throw new Error(`${res.status} from the wiki`);
  return res.json();
}

const links = (text) => [...(text ?? '').matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim());

// The Zones page: region headings ('''SZUUR''') with Outdoors / Cities / Dungeons lists under them.
const zonesPage = (await api({ action: 'parse', page: 'Zones', prop: 'wikitext' })).parse.wikitext;
const placed = new Map(); // name -> { region, kind }
let region = '';
let kind = '';
for (const line of zonesPage.split('\n')) {
  const r = line.match(/'''([A-Z][A-Z ]+)'''/);
  if (r) region = r[1].toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  const k = line.match(/<b>(Outdoors|Cities|Dungeons)<\/b>/);
  if (k) kind = { Outdoors: 'outdoors', Cities: 'city', Dungeons: 'dungeon' }[k[1]];
  for (const name of links(line)) if (region && kind && !/connection map/i.test(name)) placed.set(name, { region, kind });
}

// Every page in Category:Zones, with its text.
const pages = (
  await api({ action: 'query', generator: 'categorymembers', gcmtitle: 'Category:Zones', gcmlimit: '500', prop: 'revisions', rvprop: 'content', rvslots: 'main' })
).query.pages.filter((p) => /\{\{ZoneDetails/i.test(p.revisions?.[0]?.slots?.main?.content ?? ''));

const zones = new Map();
for (const p of pages) {
  const text = p.revisions[0].slots.main.content;
  const field = (name) => text.match(new RegExp(`\\|\\s*${name}\\s*=([^\\n]*)`))?.[1].trim() ?? '';
  const level = field('Level').replace(/\s+/g, ' ');
  zones.set(p.title, {
    name: p.title,
    region: placed.get(p.title)?.region ?? '',
    kind: placed.get(p.title)?.kind ?? '',
    // "- 18 - 50", "1 - ??", "48 +", "29-38 (exact range unknown)" -> "18–50", "1+", "48+", "29–38".
    levels: /\d/.test(level)
      ? level.replace(/^[-\s]+(?=\d)/, '').replace(/\s*\(.*\)$/, '').replace(/\s*-\s*\?+$/, '+').replace(/\s*\+$/, '+').replace(/\s*-\s*/g, '–')
      : '',
    next: new Set(links(field('AdjacentZones'))),
  });
}
for (const z of zones.values()) for (const n of [...z.next]) {
  if (!zones.has(n) || n === z.name) z.next.delete(n);
  else zones.get(n).next.add(z.name);
}
// A zone the Zones page doesn't sort is in the region of the zones next to it.
for (const z of zones.values()) if (!z.region) z.region = [...z.next].map((n) => zones.get(n).region).find(Boolean) ?? '';

const list = [...zones.values()]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((z) => ({ name: z.name, region: z.region, kind: z.kind, levels: z.levels, next: [...z.next].sort() }));

const out = `// Made by tools/build-zones.mjs (npm run zones) from the Monsters and Memories Wiki on Miraheze. Don't change by hand.
export interface ZoneFacts {
  name: string;
  /** Szuur, The Deep, Calafrey… ('' when the wiki doesn't say). */
  region: string;
  kind: 'outdoors' | 'city' | 'dungeon' | '';
  /** As the wiki writes it ("10–35", "50+"), or ''. */
  levels: string;
  /** The zones you can walk straight into from this one. */
  next: string[];
}

export const ZONES_SOURCE = ${JSON.stringify({ url: `${WIKI}wiki/Zones`, license: 'CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/) - Monsters and Memories Wiki (Miraheze) contributors' })};

export const ZONES: ZoneFacts[] = [
${list.map((z) => `  ${JSON.stringify(z)},`).join('\n')}
];
`;
writeFileSync(join(root, 'src', 'app', 'map', 'zones-data.ts'), out);
console.log(`${list.length} zones, ${list.reduce((n, z) => n + z.next.length, 0) / 2} connections.`);
