/**
 * Makes the item list from MnMdb's and Worth the Camp's files (scripts/update-items.ts). Not part of the Worker: parsing
 * megabytes doesn't fit in its time.
 */
import { LIMITS, type KnownRecipe } from '../../src/app/guild/shared/types.ts';
import { codesText } from '../../src/app/prices/mnmdb-text.ts';
import { keyOf } from './http.ts';
import { wordStarts } from './item-names.ts';
import type { ItemCard } from './item-cards.ts';

export interface KnownItem {
  name: string;
  label: string;
  /** JSON, or empty when only the name is known. */
  card: string;
}

// The app's names for these (src/app/gear/gear.ts, which needs a browser). e2e/unit/guild-items.spec.ts keeps them the same.
export const SLOT_LABEL: Record<string, string> = {
  head: 'Head', face: 'Face', ear: 'Ear', neck: 'Neck', shoulders: 'Shoulders', back: 'Back', chest: 'Chest', shirt: 'Shirt', wrist: 'Wrist',
  hands: 'Hands', finger: 'Finger', waist: 'Waist', legs: 'Legs', feet: 'Feet', primary: 'Primary', offhand: 'Offhand', ranged: 'Ranged', ammo: 'Ammo',
}; // prettier-ignore
export const STAT_LABEL = {
  ac: 'AC', hp: 'HP', mana: 'Mana', str: 'STR', sta: 'STA', agi: 'AGI', dex: 'DEX', int: 'INT', wis: 'WIS', cha: 'CHA',
  sv_magic: 'MR', sv_fire: 'FR', sv_cold: 'CR', sv_poison: 'PR', sv_disease: 'DR', sv_corruption: 'CoR', sv_electric: 'ER', sv_holy: 'HR',
}; // prettier-ignore
export const RACES: Record<string, string> = {
  DEF: 'Deep Elf', DDF: 'Deep Dwarf', DGN: 'Deep Gnome', DWF: 'Dwarf', GNM: 'Gnome', GOB: 'Goblin', HFL: 'Halfling', HIE: 'High Elf', HUM: 'Human',
  OGR: 'Ogre', TRL: 'Troll', VAR: 'Varánai', ELF: 'Wood Elf',
}; // prettier-ignore
type Stat = keyof typeof STAT_LABEL;
const STATS = Object.keys(STAT_LABEL) as Stat[];

const DROPS_SHOWN = 4;
const HEADLINE: readonly Stat[] = ['ac', 'hp', 'mana'];
const MNMDB_CLASS: Record<string, string> = {
  ARC: 'Archer', BRD: 'Bard', BST: 'Beastmaster', CLR: 'Cleric', DRU: 'Druid', ELE: 'Elementalist', ENC: 'Enchanter', FTR: 'Fighter', INQ: 'Inquisitor',
  MNK: 'Monk', NEC: 'Necromancer', PAL: 'Paladin', RNG: 'Ranger', ROG: 'Rogue', SHD: 'Shadowknight', SHM: 'Shaman', SPB: 'Spellblade', WIZ: 'Wizard',
}; // prettier-ignore
export const GEAR_CLASSES = Object.values(MNMDB_CLASS);
const MNMDB_SLOT: Record<string, string> = { secondary: 'offhand', range: 'ranged' };
const MNMDB_RESIST: Record<string, Stat> = { MR: 'sv_magic', FR: 'sv_fire', CR: 'sv_cold', PR: 'sv_poison', DR: 'sv_disease', COR: 'sv_corruption', ER: 'sv_electric', HR: 'sv_holy' };

/** One item, put together from whichever sources know it. */
interface Facts {
  flags: string[];
  slots: string[];
  stats: Partial<Record<Stat, number>>;
  dmg: number;
  delay: number;
  twoHand: boolean;
  extras: string[];
  effect: string;
  classes: string[];
  races: string[];
  drops: { name: string; zone: string }[];
  zones: string[];
  crafted: string;
  recipes: KnownRecipe[];
  url: string;
}

/** The items in the files, best spelling first, without anything that isn't a name. */
export function collectItems(files: { auctions: any; ea: any; wtc: any }): Map<string, KnownItem> {
  const names = new Map<string, string>();
  const mnmdb = new Map<string, any>();
  const wtc = new Map<string, any>();
  const add = (n: unknown): string | null => {
    if (typeof n !== 'string') return null;
    const name = n.replace(/’/g, "'").replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > LIMITS.item || /[^\p{L}\p{N} '’`:,.()\-&+!/"]/u.test(name)) return null;
    const key = keyOf(name);
    if (!names.has(key)) names.set(key, name);
    return key;
  };
  // Not auctions.listings: those are read from chat, and some aren't item names at all.
  for (const s of Object.values<any>(files.auctions?.stats ?? {})) {
    const key = add(s?.name);
    if (key && !mnmdb.has(key)) mnmdb.set(key, s);
  }
  for (const i of files.ea?.items ?? []) add(i?.name);
  for (const i of files.wtc?.items ?? []) {
    const key = add(i?.name);
    if (key && !wtc.has(key)) wtc.set(key, i);
  }
  return new Map(
    [...names].map(([key, name]) => {
      const { label, card } = describe(name, wtc.get(key), mnmdb.get(key));
      return [key, { name, label, card: card ? JSON.stringify(card) : '' }];
    }),
  );
}

function describe(name: string, w: any, m: any): { label: string; card: ItemCard | null } {
  const a = w ? fromWtc(w) : null;
  const b = m ? fromMnmdb(name, m) : null;
  // Worth the Camp's details, plus what only MnMdb has (effects, haste and the like).
  const usedB = !!b && (!a || !!b.effect || b.extras.some((e) => !e.startsWith('Weight')));
  const f = a ? { ...a, effect: b?.effect ?? '', extras: b && usedB ? [...b.extras.filter((e) => !e.startsWith('Weight')), ...a.extras] : a.extras } : b;
  if (!f) return { label: '', card: null };

  const stat = (keys: readonly Stat[]) =>
    keys.filter((s) => f.stats[s]).map((s) => {
      const v = f.stats[s]!;
      return `${STAT_LABEL[s]} ${s === 'ac' ? v : v > 0 ? `+${v}` : `−${-v}`}`;
    });
  const headline = stat(HEADLINE);
  const attributes = stat(STATS.filter((s) => !HEADLINE.includes(s) && !s.startsWith('sv_')));
  const resists = stat(STATS.filter((s) => s.startsWith('sv_')));
  const slot = [...new Set(f.slots.map((s) => SLOT_LABEL[s] ?? title(s)))].join(', ');
  const weapon = f.dmg > 0 && f.delay > 0;
  const worthShowing = slot || weapon || headline.length || attributes.length || resists.length || f.effect || f.drops.length || f.zones.length || f.crafted || f.recipes.length;
  if (!worthShowing) return { label: '', card: null };

  const extras = f.extras;
  const card: ItemCard = {
    ...(f.flags.length ? { flags: f.flags } : {}),
    ...(slot ? { slot } : {}),
    ...(weapon ? { weapon: `${f.dmg} dmg · ${f.delay} delay (${(f.dmg / f.delay).toFixed(2)})${f.twoHand ? ' · two-handed' : ''}` } : {}),
    stats: [headline.join(' · '), attributes.join(' · '), resists.join(' · '), extras.join(' · ')].filter(Boolean),
    ...(f.effect ? { effect: f.effect } : {}),
    // Who can use it only means something for things that are worn or wielded.
    ...(slot ? { classes: classList(f.classes), races: f.races.length ? f.races.map(raceName).join(', ') : 'All' } : {}),
    ...(f.drops.length ? { drops: f.drops.slice(0, DROPS_SHOWN) } : {}),
    ...(f.drops.length > DROPS_SHOWN ? { more: f.drops.length - DROPS_SHOWN } : {}),
    ...(f.zones.length ? { zones: f.zones.slice(0, 6) } : {}),
    ...(f.crafted ? { crafted: f.crafted } : {}),
    ...(f.recipes.length ? { recipes: f.recipes } : {}),
    ...(f.url ? { url: f.url } : {}),
    from: a && usedB ? 'both' : a ? 'wtc' : 'mnmdb',
  };
  if (!card.stats?.length) delete card.stats;

  const parts = slot || weapon
    ? [slot, weapon ? `${f.dmg}/${f.delay}${f.twoHand ? ' 2H' : ''}` : '', ...headline, ...attributes, ...resists, ...extras.filter((e) => !e.startsWith('Weight')), f.effect]
    : [f.crafted.replace(/ \(.*/, ''), ...[...new Set([...f.drops.map((d) => d.zone), ...f.zones])].filter(Boolean).slice(0, 2)];
  return { label: parts.filter(Boolean).join(' · ').slice(0, 160), card };
}

function fromWtc(i: any): Facts {
  const stats: Facts['stats'] = {};
  for (const s of STATS) if (Number.isFinite(i.stats?.[s]) && i.stats[s]) stats[s] = i.stats[s];
  const drops = new Map<string, { name: string; zone: string }>();
  const zones = new Set<string>();
  for (const d of list(i.drops)) {
    const name = str(d?.npc);
    const zone = str(d?.zone);
    if (name) drops.set(`${name}|${zone}`, { name, zone });
    else if (zone) zones.add(zone);
  }
  return {
    flags: list(i.flags).map(str).filter(Boolean).map((f) => f.toUpperCase()),
    slots: list(i.slots).map(str).filter(Boolean),
    stats,
    dmg: num(i.stats?.damage),
    delay: num(i.stats?.delay),
    twoHand: /2H/.test(str(i.skill)),
    extras: num(i.weight) > 0 ? [`Weight ${i.weight}`] : [],
    effect: '',
    classes: list(i.classes).map(str).filter(Boolean),
    races: list(i.races).map(str).filter(Boolean),
    drops: [...drops.values()],
    zones: [...zones],
    crafted: str(i.crafted),
    recipes: list(i.recipes)
      .map((r) => ({
        skill: str(r?.skill),
        trivial: /^\d{1,4}$/.test(str(r?.trivial)) ? Number(r.trivial) : null,
        station: str(r?.station),
        makes: Math.max(1, Math.floor(num(r?.yield_min)) || 1),
        items: list(r?.ingredients)
          .map((g) => ({ name: str(g?.name).slice(0, LIMITS.item), qty: Math.max(1, Math.floor(num(g?.qty)) || 1), ...(g?.alternative === true ? { alternative: true } : {}) }))
          .filter((g) => g.name)
          .slice(0, LIMITS.recipe),
      }))
      .filter((r) => r.items.length)
      .slice(0, 3),
    url: /^https:\/\/worththecamp\.com\/item\/[\w%.-]+$/.test(str(i.url)) ? i.url : '',
  };
}

function fromMnmdb(name: string, i: any): Facts {
  const stats: Facts['stats'] = {};
  for (const [s, v] of [['ac', i.ac], ['hp', i.hp], ['mana', i.mana]] as const) if (num(v)) stats[s] = num(v);
  for (const [k, v] of Object.entries(i.stats ?? {})) if (STATS.includes(k.toLowerCase() as Stat) && num(v)) stats[k.toLowerCase() as Stat] = num(v);
  for (const [k, v] of Object.entries(i.resists ?? {})) if (MNMDB_RESIST[k.toUpperCase()] && num(v)) stats[MNMDB_RESIST[k.toUpperCase()]] = num(v);
  const codes = (t: unknown) => {
    const c = codesText(t) ?? 'ALL';
    return c === 'ALL' ? [] : c.split(' ');
  };
  const effect = typeof i.effect === 'string' ? str(i.effect) : [str(i.effect?.name), i.effect?.trigger ? `(${str(i.effect.trigger)})` : ''].filter(Boolean).join(' ');
  return {
    flags: list(i.flags).map(str).filter(Boolean).map((f) => f.toUpperCase()),
    slots: str(i.slot).toLowerCase().split(/\s+/).filter(Boolean).map((s) => MNMDB_SLOT[s] ?? s),
    stats,
    dmg: num(i.dmg),
    delay: num(i.delay),
    twoHand: /2H|two/i.test(str(i.handed)) || /2H/i.test(str(i.skill)),
    extras: [
      ...(num(i.haste) ? [`Haste ${i.haste}%`] : []),
      ...(num(i.hpRegen) ? [`HP regen +${i.hpRegen}`] : []),
      ...(num(i.manaRegen) ? [`Mana regen +${i.manaRegen}`] : []),
      ...(num(i.weight) ? [`Weight ${i.weight}`] : []),
    ],
    effect,
    classes: codes(i.class).map((c) => MNMDB_CLASS[c.toUpperCase()] ?? c),
    races: codes(i.race),
    drops: list(i.from).map(str).filter(Boolean).map((n) => ({ name: n, zone: '' })),
    zones: list(i.zones).map(str).filter(Boolean),
    crafted: list(i.tradeskills).map(str).filter(Boolean).join(', '),
    recipes: [],
    url: `https://mnm-db.com/#/item/${encodeURIComponent(name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''))}`,
  };
}

/** SQL that turns the stored list into the new one, touching only what changed. */
export function updateSql(had: ReadonlyMap<string, KnownItem>, want: ReadonlyMap<string, KnownItem>): { sql: string[]; added: number; removed: number; changed: number } {
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const sql: string[] = [];
  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const [key, i] of want) {
    const old = had.get(key);
    if (!old) {
      added++;
      const words = wordStarts(i.name).map((w) => `(${q(w)}, ${q(key)})`);
      sql.push(`INSERT OR REPLACE INTO known_items (key, name, label, card) VALUES (${q(key)}, ${q(i.name)}, ${q(i.label)}, ${q(i.card)});`);
      if (words.length) sql.push(`INSERT OR IGNORE INTO known_item_words (word, key) VALUES ${words.join(', ')};`);
    } else if (old.name !== i.name || old.label !== i.label || old.card !== i.card) {
      // Same key, so the same words: only what's shown differs.
      changed++;
      sql.push(`UPDATE known_items SET name = ${q(i.name)}, label = ${q(i.label)}, card = ${q(i.card)} WHERE key = ${q(key)};`);
    }
  }
  for (const [key, i] of had) {
    if (want.has(key)) continue;
    removed++;
    for (const w of wordStarts(i.name)) sql.push(`DELETE FROM known_item_words WHERE word = ${q(w)} AND key = ${q(key)};`);
    sql.push(`DELETE FROM known_items WHERE key = ${q(key)};`);
  }
  return { sql, added, removed, changed };
}

/** "All", a short list, or "All except …" when that's shorter. */
function classList(names: string[]): string {
  if (!names.length || names.length >= GEAR_CLASSES.length) return 'All';
  const missing = GEAR_CLASSES.filter((c) => !names.includes(c));
  return missing.length < names.length ? `All except ${missing.join(', ')}` : names.join(', ');
}

function raceName(code: string): string {
  return RACES[code.toUpperCase()] ?? code;
}

const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+\n|\n/g, '\n').trim() : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const title = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
