import { EXTRA_STATS, type ItemFacts, type OwnFacts } from '../../src/app/guild/shared/item-facts.ts';
import type { ItemCard } from './item-cards.ts';
import { badRequest, text } from './http.ts';

/** Item facts on the server: checking what's entered, and the card Discord shows. */

// The app's names for these (src/app/gear/gear.ts, which needs a browser). e2e/unit/guild-items.spec.ts keeps them the same.
export const SLOT_LABEL: Record<string, string> = {
  head: 'Head', face: 'Face', ear: 'Ear', neck: 'Neck', shoulders: 'Shoulders', back: 'Back', chest: 'Chest', shirt: 'Shirt', wrist: 'Wrist',
  hands: 'Hands', finger: 'Finger', waist: 'Waist', legs: 'Legs', feet: 'Feet', primary: 'Primary', offhand: 'Offhand', ranged: 'Ranged', ammo: 'Ammo',
}; // prettier-ignore
export const STAT_LABEL = {
  ac: 'AC', hp: 'HP', mana: 'Mana', str: 'STR', sta: 'STA', agi: 'AGI', dex: 'DEX', int: 'INT', wis: 'WIS', cha: 'CHA',
  sv_magic: 'MR', sv_fire: 'FR', sv_cold: 'CR', sv_poison: 'PR', sv_disease: 'DR', sv_corruption: 'CoR', sv_electric: 'ER', sv_holy: 'HR',
  inst_percussion: 'Percussion', inst_stringed: 'Stringed', inst_brass: 'Brass', inst_wind: 'Wind', inst_singing: 'Singing',
}; // prettier-ignore
export const RACES: Record<string, string> = {
  DEF: 'Deep Elf', DDF: 'Deep Dwarf', DGN: 'Deep Gnome', DWF: 'Dwarf', GNM: 'Gnome', GOB: 'Goblin', HFL: 'Halfling', HIE: 'High Elf', HUM: 'Human',
  OGR: 'Ogre', TRL: 'Troll', VAR: 'Varánai', ELF: 'Wood Elf',
}; // prettier-ignore
export const MNMDB_CLASS: Record<string, string> = {
  ARC: 'Archer', BRD: 'Bard', BST: 'Beastmaster', CLR: 'Cleric', DRU: 'Druid', ELE: 'Elementalist', ENC: 'Enchanter', FTR: 'Fighter', INQ: 'Inquisitor',
  MNK: 'Monk', NEC: 'Necromancer', PAL: 'Paladin', RNG: 'Ranger', ROG: 'Rogue', SHD: 'Shadowknight', SHM: 'Shaman', SPB: 'Spellblade', WIZ: 'Wizard',
}; // prettier-ignore
export const GEAR_CLASSES = Object.values(MNMDB_CLASS);
export type Stat = keyof typeof STAT_LABEL;
export const STATS = Object.keys(STAT_LABEL) as Stat[];
const HEADLINE: readonly Stat[] = ['ac', 'hp', 'mana'];

/** Where icons may come from: the wiki's own pictures, and Worth the Camp's. Nobody can make others' browsers load anything else. */
export const ICON = /^https:\/\/(?:static\.wikitide\.net\/monstersandmemorieswiki|worththecamp\.com\/icons)\/[\w%.()'/-]{1,300}$/;

const SOURCE_MAX = 200;
const NUMBER_MAX = 9999;

/** What someone entered about an item, checked; empty parts left out. */
export function checkFacts(v: unknown): OwnFacts {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest('The item details are missing.');
  const f = v as Record<string, unknown>;
  const out: OwnFacts = {};
  if (f['icon']) {
    if (typeof f['icon'] !== 'string' || !ICON.test(f['icon']) || f['icon'].includes('..')) throw badRequest("That icon can't be used. Pick one from the list.");
    out.icon = f['icon'];
  }
  const slots = f['slots'] ?? [];
  if (!Array.isArray(slots) || slots.some((s) => typeof s !== 'string' || !Object.hasOwn(SLOT_LABEL, s))) throw badRequest('One of the slots is not valid.');
  if (slots.length) out.slots = Object.keys(SLOT_LABEL).filter((s) => slots.includes(s));
  const stats = f['stats'] ?? {};
  if (typeof stats !== 'object' || Array.isArray(stats)) throw badRequest('The stats are not valid.');
  const kept: Record<string, number> = {};
  for (const [k, n] of Object.entries(stats as object)) {
    if (!Object.hasOwn(STAT_LABEL, k)) throw badRequest('One of the stats is not valid.');
    const x = number(n, STAT_LABEL[k as Stat], -NUMBER_MAX);
    if (x) kept[k] = x;
  }
  if (Object.keys(kept).length) out.stats = Object.fromEntries(STATS.filter((s) => kept[s]).map((s) => [s, kept[s]]));
  for (const k of ['dmg', 'delay'] as const) {
    const x = number(f[k] ?? 0, k === 'dmg' ? 'Damage' : 'Delay', 0);
    if (x) out[k] = x;
  }
  if (f['twoHand'] === true) out.twoHand = true;
  const source = text(f['source'], 'Where it comes from', SOURCE_MAX);
  if (source) out.source = source;
  return out;
}

function number(v: unknown, what: string, min: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > NUMBER_MAX) throw badRequest(`${what} should be a number from ${min} to ${NUMBER_MAX}.`);
  return Math.round(v * 100) / 100;
}

/** "AC 8 · STR +3", by kind of stat. */
export function statTexts(f: ItemFacts): { headline: string[]; attributes: string[]; resists: string[]; instruments: string[]; extras: string[] } {
  const stats = f.stats ?? {};
  const stat = (keys: readonly Stat[]) =>
    keys.filter((s) => stats[s]).map((s) => {
      const v = stats[s];
      return `${STAT_LABEL[s]} ${s === 'ac' ? v : v > 0 ? `+${v}` : `−${-v}`}`;
    });
  return {
    headline: stat(HEADLINE),
    attributes: stat(STATS.filter((s) => !HEADLINE.includes(s) && !s.startsWith('sv_') && !s.startsWith('inst_'))),
    resists: stat(STATS.filter((s) => s.startsWith('sv_'))),
    instruments: stat(STATS.filter((s) => s.startsWith('inst_'))),
    extras: [
      ...(stats['haste'] ? [`${EXTRA_STATS.haste} ${stats['haste']}%`] : []),
      ...(stats['hp_regen'] ? [`${EXTRA_STATS.hp_regen} +${stats['hp_regen']}`] : []),
      ...(stats['mana_regen'] ? [`${EXTRA_STATS.mana_regen} +${stats['mana_regen']}`] : []),
      ...(f.weight ? [`Weight ${f.weight}`] : []),
    ],
  };
}

export function slotText(f: ItemFacts): string {
  return [...new Set((f.slots ?? []).map((s) => SLOT_LABEL[s] ?? title(s)))].join(', ');
}

/** The card Discord shows, or null when there's nothing to put on it. */
export function cardOf(f: ItemFacts): ItemCard | null {
  const { headline, attributes, resists, instruments, extras } = statTexts(f);
  const slot = slotText(f);
  const weapon = !!f.dmg && !!f.delay;
  if (!slot && !weapon && !headline.length && !attributes.length && !resists.length && !instruments.length && !f.effect && !f.drops?.length && !f.zones?.length && !f.crafted && !f.source) return null;
  const stats = [headline.join(' · '), attributes.join(' · '), resists.join(' · '), instruments.join(' · '), extras.join(' · ')].filter(Boolean);
  return {
    ...(f.flags?.length ? { flags: f.flags } : {}),
    ...(slot ? { slot } : {}),
    ...(weapon ? { weapon: `${f.dmg} dmg · ${f.delay} delay (${(f.dmg! / f.delay!).toFixed(2)})${f.twoHand ? ' · two-handed' : ''}` } : {}),
    ...(stats.length ? { stats } : {}),
    ...(f.effect ? { effect: f.effect } : {}),
    // Who can use it only means something for things that are worn or wielded.
    ...(slot ? { classes: classList(f.classes ?? []), races: f.races?.length ? f.races.map(raceName).join(', ') : 'All' } : {}),
    ...(f.drops?.length ? { drops: f.drops } : {}),
    ...(f.more ? { more: f.more } : {}),
    ...(f.zones?.length ? { zones: f.zones } : {}),
    ...(f.crafted ? { crafted: f.crafted } : {}),
    ...(f.source ? { source: f.source } : {}),
    from: f.from ?? 'guild',
  };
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

export const title = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
