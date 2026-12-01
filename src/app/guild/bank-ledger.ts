import { GEAR_CLASSES, INSTRUMENTS, SLOT_LABEL, SLOT_TYPES, STATS, STAT_LABEL, type SlotType, type Stat } from '../gear/gear';
import { cardFromFacts, cardMissing, type CardData } from '../item-card/card-data';
import { EXTRA_STATS, mergeFacts, type ExtraStat, type ItemFacts, type OwnFacts } from './shared/item-facts';
import type { Bank, BankLot, LookupItem } from './shared/types';

/** The Guild Bank's inventory: one row per item, searched, filtered and sorted. */

export type StatKey = Stat | ExtraStat | 'dmg' | 'delay' | 'ratio' | 'weight' | 'level';

/** What can be filtered and sorted by, in the order it's listed. */
export const STAT_KEYS: readonly StatKey[] = [...STATS, ...(Object.keys(EXTRA_STATS) as ExtraStat[]), 'dmg', 'delay', 'ratio', 'weight', 'level'];
export const KEY_LABEL: Record<StatKey, string> = { ...STAT_LABEL, ...EXTRA_STATS, dmg: 'Damage', delay: 'Delay', ratio: 'Ratio', weight: 'Weight', level: 'Level' };
/** The same, where there's only room for a number. */
export const COLUMN_LABEL: Record<StatKey, string> = { ...KEY_LABEL, hp_regen: 'HP reg', mana_regen: 'MP reg', inst_percussion: 'Perc', inst_stringed: 'String', inst_singing: 'Sing' };
/** Where less is better. */
const LOW_FIRST: readonly StatKey[] = ['delay', 'weight'];
export const firstDir = (key: StatKey): 1 | -1 => (LOW_FIRST.includes(key) ? 1 : -1);

export interface LedgerRow {
  item: string;
  facts: ItemFacts | null;
  /** The guild entered some of it itself. */
  own: boolean;
  version: number;
  editedBy: string | null;
  editedAt: number | null;
  total: number;
  /** The lots, for those who may see how long things have been there; none otherwise. */
  places: { id: string; name: string; count: number; lots: readonly BankLot[] }[];
}

export interface StatFilter {
  key: StatKey;
  /** At least this much; null: any at all. */
  min: number | null;
}

/** '' for any, a slot, 'weapon', 'instrument' (anything that helps a Bard's songs), or 'none' for what isn't worn. */
export type SlotFilter = '' | SlotType | 'weapon' | 'instrument' | 'none';

export interface Filters {
  slot: SlotFilter;
  cls: string;
  stats: readonly StatFilter[];
}

/** Puts together what's known and the guild's own entry. */
export function factsOf(i: Pick<LookupItem, 'known' | 'own'> | null | undefined): ItemFacts | null {
  if (!i) return null;
  return mergeFacts(parse<ItemFacts>(i.known), parse<OwnFacts>(i.own));
}

function parse<T>(text: string): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function ledgerOf(b: Bank): LedgerRow[] {
  const names = new Map(b.locations.map((l) => [l.id, l.name]));
  const details = new Map((b.items ?? []).map((i) => [i.item, i]));
  const rows = new Map<string, LedgerRow>();
  for (const s of b.stock) {
    let row = rows.get(s.item);
    if (!row) {
      const d = details.get(s.item);
      row = { item: s.item, facts: factsOf(d), own: !!d?.own, version: d?.version ?? 0, editedBy: d?.editedBy ?? null, editedAt: d?.editedAt ?? null, total: 0, places: [] };
      rows.set(s.item, row);
    }
    row.total += s.count;
    row.places.push({ id: s.locationId, name: names.get(s.locationId) ?? '?', count: s.count, lots: s.lots ?? [] });
  }
  for (const r of rows.values()) r.places.sort((x, y) => x.name.localeCompare(y.name));
  return [...rows.values()];
}

/** Its item card. */
export function bankCard(r: Pick<LedgerRow, 'item' | 'facts' | 'own'>): CardData {
  return r.facts ? cardFromFacts(r.item, r.facts, r.own) : { ...cardMissing(r.item), missingHint: 'None of the item sites know it yet. Whoever keeps the Guild Bank can enter its stats there.' };
}

export function valueOf(f: ItemFacts | null, key: StatKey): number {
  if (!f) return 0;
  switch (key) {
    case 'dmg':
    case 'delay':
    case 'weight':
    case 'level':
      return f[key] ?? 0;
    case 'ratio':
      return f.dmg && f.delay ? Math.round((f.dmg / f.delay) * 100) / 100 : 0;
    default:
      return f.stats?.[key] ?? 0;
  }
}

/** "+5", "8", "−2". Empty when it has none. */
export function valueText(f: ItemFacts | null, key: StatKey): string {
  const v = valueOf(f, key);
  if (!v) return '';
  const plus = key !== 'ac' && key !== 'dmg' && key !== 'delay' && key !== 'ratio' && key !== 'weight' && key !== 'level' && key !== 'haste';
  return `${v < 0 ? `−${-v}` : plus ? `+${v}` : v}${key === 'haste' ? '%' : ''}`;
}

/** "Chest · 12/24 · AC 8 · WIS +3": an item in a line. */
export function summary(f: ItemFacts | null): string {
  if (!f) return '';
  const slots = [...new Set((f.slots ?? []).map((s) => SLOT_LABEL[s as SlotType] ?? s))].join(', ');
  const weapon = f.dmg && f.delay ? `${f.dmg}/${f.delay}${f.twoHand ? ' 2H' : ''}` : '';
  const stats = [...STATS, ...(Object.keys(EXTRA_STATS) as ExtraStat[])].filter((k) => valueOf(f, k)).map((k) => `${KEY_LABEL[k]} ${valueText(f, k)}`);
  const rest = slots || weapon || stats.length ? [] : [f.crafted ? f.crafted.replace(/ \(.*/, '') : '', f.zones?.[0] ?? f.drops?.[0]?.zone ?? ''];
  return [slots, weapon, ...stats, f.effect ?? '', ...rest].filter(Boolean).join(' · ');
}

const isWeapon = (f: ItemFacts | null) => !!f?.dmg && !!f.delay;
const hasInstrument = (f: ItemFacts | null) => INSTRUMENTS.some((k) => (f?.stats?.[k] ?? 0) > 0);

function usableBy(f: ItemFacts | null, cls: string): boolean {
  return !!f && (!!f.slots?.length || isWeapon(f)) && (!f.classes?.length || f.classes.includes(cls));
}

export function inSlot(f: ItemFacts | null, slot: SlotFilter): boolean {
  if (!slot) return true;
  if (slot === 'weapon') return isWeapon(f);
  if (slot === 'instrument') return hasInstrument(f);
  if (slot === 'none') return !f?.slots?.length && !isWeapon(f);
  return !!f?.slots?.includes(slot);
}

export function passes(r: LedgerRow, f: Filters): boolean {
  return (
    inSlot(r.facts, f.slot) &&
    (!f.cls || usableBy(r.facts, f.cls)) &&
    f.stats.every((s) => {
      const v = valueOf(r.facts, s.key);
      return s.min === null ? v > 0 : v >= s.min && v !== 0;
    })
  );
}

// ---------- the search box ----------

type Op = '>' | '>=' | '<' | '<=' | '=';

/** One part of what's typed. */
export interface Word {
  /** As typed. */
  text: string;
  kind: 'text' | 'stat' | 'slot' | 'class' | 'weapon' | 'instrument' | 'two';
  stat?: StatKey;
  op?: Op;
  n?: number;
  slots?: SlotType[];
  cls?: string;
}

/** Things people say in two words. */
const PHRASES: readonly [RegExp, string][] = [
  [/\b(hp|health) regen(eration)?\b/g, 'hpregen'],
  [/\bmana regen(eration)?\b/g, 'manaregen'],
  [/\b(two|2)[ -]?hand(ed|er)?\b/g, '2h'],
  [/\b(percussion|string(?:ed|s)?|brass|wind) instruments?\b/g, '$1'],
  [/\b(magic|fire|cold|poison|disease|corruption|electric|holy) (resist(ance)?|save)s?\b/g, '$1resist'],
  [/\bshadow knight/g, 'shadowknight'],
  [/\bspell blade/g, 'spellblade'],
  [/\bbeast master/g, 'beastmaster'],
];

const STAT_WORDS: Record<string, StatKey> = {
  ac: 'ac', armor: 'ac', armour: 'ac', hp: 'hp', health: 'hp', hitpoints: 'hp', mana: 'mana', str: 'str', strength: 'str', sta: 'sta', stamina: 'sta',
  agi: 'agi', agility: 'agi', dex: 'dex', dexterity: 'dex', int: 'int', intellect: 'int', intelligence: 'int', wis: 'wis', wisdom: 'wis', cha: 'cha', charisma: 'cha',
  mr: 'sv_magic', magicresist: 'sv_magic', fr: 'sv_fire', fireresist: 'sv_fire', cr: 'sv_cold', coldresist: 'sv_cold', pr: 'sv_poison', poisonresist: 'sv_poison',
  dr: 'sv_disease', diseaseresist: 'sv_disease', cor: 'sv_corruption', corruptionresist: 'sv_corruption', er: 'sv_electric', electricresist: 'sv_electric',
  hr: 'sv_holy', holyresist: 'sv_holy', haste: 'haste', hpregen: 'hp_regen', manaregen: 'mana_regen', dmg: 'dmg', damage: 'dmg', delay: 'delay', ratio: 'ratio',
  weight: 'weight', level: 'level',
  percussion: 'inst_percussion', perc: 'inst_percussion', stringed: 'inst_stringed', string: 'inst_stringed', strings: 'inst_stringed', brass: 'inst_brass',
  wind: 'inst_wind', singing: 'inst_singing', sing: 'inst_singing',
}; // prettier-ignore

const SLOT_WORDS: Record<string, SlotType[]> = {
  ...Object.fromEntries(SLOT_TYPES.map((s) => [s, [s]])),
  helm: ['head'], helmet: ['head'], hat: ['head'], mask: ['face'], ears: ['ear'], earring: ['ear'], earrings: ['ear'], necklace: ['neck'], amulet: ['neck'],
  shoulder: ['shoulders'], cloak: ['back'], cape: ['back'], wrists: ['wrist'], bracer: ['wrist'], bracers: ['wrist'], bracelet: ['wrist'], hand: ['hands'],
  gloves: ['hands'], gauntlets: ['hands'], fingers: ['finger'], ring: ['finger'], rings: ['finger'], belt: ['waist'], leg: ['legs'], leggings: ['legs'], pants: ['legs'],
  foot: ['feet'], boots: ['feet'], secondary: ['offhand'], range: ['ranged'], chests: ['chest'], shirts: ['shirt'],
}; // prettier-ignore

/** Said around what's meant ("show me all chest items with intellect"). */
const FILLER = new Set('a all an and any are by for gear give has have in is item items me of on or piece pieces please show slot some stats that the us usable what with'.split(' '));

export function parseSearch(typed: string): Word[] {
  let t = typed.toLowerCase().replace(/[’`]/g, "'").replace(/≥/g, '>=').replace(/≤/g, '<=');
  for (const [from, to] of PHRASES) t = t.replace(from, to);
  t = t.replace(/\s*(>=|<=|>|<|=)\s*/g, '$1');
  const words: Word[] = [];
  let before: { n: number; text: string } | null = null;
  const flush = () => {
    if (before) words.push({ text: before.text, kind: 'text' });
    before = null;
  };
  for (const raw of t.split(/[\s,;]+/).filter(Boolean)) {
    const compared = /^([a-z]+)(>=|<=|>|<|=)\+?(-?\d+(?:\.\d+)?)\+?$/.exec(raw);
    if (compared && Object.hasOwn(STAT_WORDS, compared[1])) {
      flush();
      words.push({ text: raw, kind: 'stat', stat: STAT_WORDS[compared[1]], op: compared[2] as Op, n: Number(compared[3]) });
      continue;
    }
    const number = /^\+?(\d+(?:\.\d+)?)\+?$/.exec(raw);
    if (number) {
      flush();
      const last = words[words.length - 1];
      // "wis 5" and "wis 5+"
      if (last?.kind === 'stat' && last.n === undefined) Object.assign(last, { op: '>=', n: Number(number[1]), text: `${last.text} ${raw}` });
      else before = { n: Number(number[1]), text: raw };
      continue;
    }
    if (Object.hasOwn(STAT_WORDS, raw)) {
      // "5 wis" and "+5 wis"
      words.push({ text: before ? `${before.text} ${raw}` : raw, kind: 'stat', stat: STAT_WORDS[raw], ...(before ? { op: '>=' as Op, n: before.n } : {}) });
      before = null;
      continue;
    }
    flush();
    const one = raw.replace(/s$/, '');
    const cls = GEAR_CLASSES.find((c) => c.toLowerCase() === raw || c.toLowerCase() === one);
    if (Object.hasOwn(SLOT_WORDS, raw)) words.push({ text: raw, kind: 'slot', slots: SLOT_WORDS[raw] });
    else if (cls) words.push({ text: raw, kind: 'class', cls });
    else if (one === 'weapon') words.push({ text: raw, kind: 'weapon' });
    else if (one === 'instrument') words.push({ text: raw, kind: 'instrument' });
    else if (raw === '2h' || raw === '2hander') words.push({ text: raw, kind: 'two' });
    else words.push({ text: raw, kind: 'text' });
  }
  flush();
  // Small words only count when they're all there is, or part of a name ("of the" in "Girdle of the Dunecaller" matches anyway).
  const meant = words.filter((w) => w.kind !== 'text' || !FILLER.has(w.text));
  return meant.length ? meant : words;
}

function compare(v: number, op: Op, n: number): boolean {
  if (!v) return false;
  return op === '>' ? v > n : op === '>=' ? v >= n : op === '<' ? v < n : op === '<=' ? v <= n : v === n;
}

/** Whether a word of the name starts with it: "ring" finds "Ring of the Deacon" but not "String". */
function inName(name: string, typed: string): boolean {
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .some((w) => w.startsWith(typed));
}

export function matches(r: LedgerRow, words: readonly Word[]): boolean {
  const f = r.facts;
  return words.every((w) => {
    switch (w.kind) {
      case 'stat':
        if (w.n !== undefined) return compare(valueOf(f, w.stat!), w.op!, w.n);
        return valueOf(f, w.stat!) > 0 || inName(r.item, w.text);
      case 'slot':
        return w.slots!.some((s) => f?.slots?.includes(s)) || inName(r.item, w.text);
      case 'class':
        return usableBy(f, w.cls!) || inName(r.item, w.text);
      case 'weapon':
        return isWeapon(f) || inName(r.item, w.text);
      case 'instrument':
        return hasInstrument(f) || inName(r.item, w.text);
      case 'two':
        return !!f?.twoHand;
      default:
        return [r.item, f?.effect, f?.source, f?.crafted, ...(f?.flags ?? [])].some((t) => t?.toLowerCase().replace(/[’`]/g, "'").includes(w.text));
    }
  });
}

/** How it was understood: "Chest · INT ≥ 5 · “silk”". Empty when it's just a name. */
export function understood(words: readonly Word[]): string {
  if (!words.some((w) => w.kind !== 'text')) return '';
  return words
    .map((w) => {
      switch (w.kind) {
        case 'stat':
          return w.n === undefined ? `has ${KEY_LABEL[w.stat!]}` : `${KEY_LABEL[w.stat!]} ${w.op === '>=' ? '≥' : w.op === '<=' ? '≤' : w.op} ${w.n}`;
        case 'slot':
          return w.slots!.map((s) => SLOT_LABEL[s]).join('/');
        case 'class':
          return `usable by ${w.cls}`;
        case 'weapon':
          return 'weapons';
        case 'instrument':
          return 'instruments';
        case 'two':
          return 'two-handed';
        default:
          return `“${w.text}”`;
      }
    })
    .join(' · ');
}

// ---------- sorting ----------

/** 'age' and 'here': how long in the bank, and where it is now. */
export type SortBy = 'name' | 'qty' | 'age' | 'here' | StatKey;
export const isStat = (by: SortBy): by is StatKey => by !== 'name' && by !== 'qty' && by !== 'age' && by !== 'here';
export interface Sort {
  by: SortBy;
  dir: 1 | -1;
}

/** Items without the stat come last, whichever way it's sorted; ties are by name. */
export function sortRows<T extends { row: LedgerRow; count: number; times?: Times | null }>(rows: readonly T[], sort: Sort): T[] {
  const name = (a: T, b: T) => a.row.item.localeCompare(b.row.item, undefined, { sensitivity: 'base', numeric: true });
  return [...rows].sort((a, b) => {
    if (sort.by === 'name') return name(a, b) * sort.dir;
    if (sort.by === 'qty') return (a.count - b.count) * sort.dir || name(a, b);
    if (!isStat(sort.by)) {
      // The longest is the one that came first.
      const key = sort.by === 'age' ? 'since' : 'here';
      const [p, q] = [a.times?.[key], b.times?.[key]];
      if (p === undefined || q === undefined) return Number(p === undefined) - Number(q === undefined) || name(a, b);
      return (q - p) * sort.dir || name(a, b);
    }
    const x = valueOf(a.row.facts, sort.by);
    const y = valueOf(b.row.facts, sort.by);
    if (!x !== !y) return x ? -1 : 1;
    return (x - y) * sort.dir || name(a, b);
  });
}

// ---------- how long it's been there ----------

/** Of some of an item: when the longest of it came into the bank, and to where it is. */
export interface Times {
  since: number;
  here: number;
}

export function timesOf(lots: readonly BankLot[]): Times | null {
  return lots.length ? { since: Math.min(...lots.map((l) => l.since)), here: Math.min(...lots.map((l) => l.here)) } : null;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const many = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "5 hours", "12 days", "4 months", "1 year 2 months". */
export function ageText(ms: number): string {
  if (ms < HOUR) return 'under an hour';
  if (ms < 2 * DAY) return many(Math.floor(ms / HOUR), 'hour');
  const days = Math.floor(ms / DAY);
  if (days < 60) return many(days, 'day');
  const months = Math.floor(days / 30.44);
  if (months < 12) return many(months, 'month');
  const rest = months % 12;
  return many(Math.floor(months / 12), 'year') + (rest ? ` ${many(rest, 'month')}` : '');
}

/** The same, where there's little room: "5h", "12d", "4mo", "1y 2mo". */
export function shortAge(ms: number): string {
  return ageText(ms)
    .replace('under an hour', '<1h')
    .replace(/ years?/, 'y')
    .replace(/ months?/, 'mo')
    .replace(/ days?/, 'd')
    .replace(/ hours?/, 'h');
}
