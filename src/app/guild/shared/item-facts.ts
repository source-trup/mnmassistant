/** What the guild knows about an item: from the item databases, and what it entered itself. Shared with the server. */

/** The planner's stats (gear.ts STATS), and ones only MnMdb knows. */
export type ExtraStat = 'haste' | 'hp_regen' | 'mana_regen';
export const EXTRA_STATS: Record<ExtraStat, string> = { haste: 'Haste', hp_regen: 'HP regen', mana_regen: 'Mana regen' };

/** Empty parts are left out. */
export interface ItemFacts {
  /** Full URL. */
  icon?: string;
  flags?: string[];
  /** Slot types ("chest"), in gear.ts's names. */
  slots?: string[];
  stats?: Record<string, number>;
  dmg?: number;
  delay?: number;
  twoHand?: boolean;
  /** Level needed to use it. */
  level?: number;
  weight?: number;
  effect?: string;
  /** Who can use it: class names, and race codes. Everyone when left out. */
  classes?: string[];
  races?: string[];
  /** The first few things that drop it, and how many more there are. */
  drops?: { name: string; zone: string }[];
  more?: number;
  zones?: string[];
  crafted?: string;
  /** Where it comes from, in the guild's words. */
  source?: string;
  /** Whose data this is; absent for the guild's own. */
  from?: 'wtc' | 'mnmdb' | 'both';
}

/** What someone enters about an item themselves: the same things as 🛠 My items. */
export interface OwnFacts {
  icon?: string;
  slots?: string[];
  stats?: Record<string, number>;
  dmg?: number;
  delay?: number;
  twoHand?: boolean;
  source?: string;
}

/** The guild's own entry in place of the same parts of what's known. */
export function mergeFacts(known: ItemFacts | null, own: OwnFacts | null): ItemFacts | null {
  if (!own) return known;
  const { icon, slots: _s, stats, dmg: _d, delay: _e, twoHand: _t, source: _o, ...rest } = known ?? {};
  // Not part of what's entered, so they're kept.
  const extra = Object.fromEntries(Object.entries(stats ?? {}).filter(([k]) => k in EXTRA_STATS));
  const all = { ...extra, ...own.stats };
  const pic = own.icon ?? icon;
  return { ...rest, ...own, ...(pic ? { icon: pic } : {}), ...(Object.keys(all).length ? { stats: all } : {}) };
}
