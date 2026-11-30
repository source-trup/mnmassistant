import { Injectable, computed, signal } from '@angular/core';
import { INSTRUMENTS, STAT_LABEL, type Instrument } from '../gear/gear';
import { codesText, effectText, instrumentsOf } from './mnmdb-text';
export { coin } from './coin';

/** MnMdb (https://mnm-db.com): a community economy database. Its data files are public JSON served with CORS. */
export const MNMDB_URL = 'https://mnm-db.com/';
/** The server whose auction channel MnMdb records. */
export const MARKET_SERVER = 'Trem';

export interface Listing {
  intent: 'sell' | 'buy';
  /** Price per single item, in copper. */
  unit: number;
  /** Price as listed (per stack when perStack), in copper, and as written ("6s"). */
  price: number;
  priceStr: string;
  stack: number | null;
  perStack: boolean;
  player: string;
  /** Last time the listing was seen, epoch ms. */
  seen: number;
  /** How many times the listing was seen. */
  count: number;
}

export interface ItemInfo {
  icon: string | null;
  flags: string[];
  slot: string | null;
  ac: number | null;
  dmg: number | null;
  delay: number | null;
  /** Weapon skill as MnMdb gives it ("1H Slashing"), and whether it's one- or two-handed. */
  skill: string | null;
  handed: string | null;
  stats: Record<string, number>;
  hp: number | null;
  mana: number | null;
  hpRegen: number | null;
  manaRegen: number | null;
  haste: number | null;
  resists: Record<string, number>;
  /** Bonuses to a Bard's songs, by instrument. */
  instruments: Partial<Record<Instrument, number>>;
  weight: number | null;
  classes: string | null;
  races: string | null;
  tradeskills: string[];
  zones: string[];
  from: string[];
  effect: string | null;
}

export interface PriceItem {
  name: string;
  key: string;
  /** MnMdb item id, for its page (#/item/<id>). */
  id: string;
  info: ItemInfo | null;
  listings: Listing[];
  /** What NPC vendors paid players for it: price in copper and how many times seen. */
  vendor: { copper: number; count: number }[];
  droppedBy: { mob: string; rate: number; corpses: number }[];
  harvested: number;
  zones: string[];
  /** NPC merchants that sell it. */
  soldBy: { name: string; zone: string }[];
}

/** "PRIMARY SECONDARY" -> "Primary / Secondary". */
export function slotName(slot: string): string {
  return slot
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0] + w.slice(1).toLowerCase())
    .join(' / ');
}

/** An item's stat lines ("Chest", "AC 22", "STR +2", "HP +10"…). */
export function itemStatLines(i: ItemInfo | null | undefined): string[] {
  if (!i) return [];
  const out: string[] = [];
  if (i.slot) out.push(slotName(i.slot));
  if (i.ac) out.push(`AC ${i.ac}`);
  if (i.dmg && i.delay) out.push(`${i.dmg}/${i.delay} dmg/delay`);
  for (const [k, v] of Object.entries(i.stats)) out.push(`${k} ${v > 0 ? '+' : ''}${v}`);
  if (i.hp) out.push(`HP +${i.hp}`);
  if (i.mana) out.push(`Mana +${i.mana}`);
  if (i.haste) out.push(`Haste ${i.haste}%`);
  for (const [k, v] of Object.entries(i.resists)) out.push(`${k} resist +${v}`);
  for (const k of INSTRUMENTS) if (i.instruments[k]) out.push(`${STAT_LABEL[k]} ${i.instruments[k]! > 0 ? '+' : ''}${i.instruments[k]}`);
  return out;
}

/** Who drops an item (with the drop rate once enough corpses were seen) and the zones it comes from. */
export function itemSources(it: PriceItem | null | undefined): { drops: { mob: string; rate: number | null }[]; zones: string[] } {
  if (!it) return { drops: [], zones: [] };
  const drops = it.droppedBy.length
    ? it.droppedBy.slice(0, 6).map((d) => ({ mob: d.mob, rate: d.corpses >= 5 ? d.rate : null }))
    : (it.info?.from ?? []).slice(0, 6).map((mob) => ({ mob, rate: null }));
  // MnMdb's two files spell zones differently ("Fallen Pass" / "Fallenpass"): keep one of each, preferring the spaced one.
  const byKey = new Map<string, string>();
  for (const z of [...(it.info?.zones ?? []), ...it.zones]) {
    const key = z.toLowerCase().replace(/[^a-z]/g, '');
    const had = byKey.get(key);
    if (!had || (z.includes(' ') && !had.includes(' '))) byKey.set(key, z);
  }
  return { drops, zones: [...byKey.values()] };
}

/** An item's page on MnMdb. */
export function mnmdbItemUrl(it: PriceItem): string {
  return `${MNMDB_URL}#/item/${encodeURIComponent(it.id)}`;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * Loads MnMdb's market data straight from mnm-db.com when the Prices panel opens (nothing is copied into this app):
 * auctions.json (Trem auction-channel listings and item details), data-ea.json (vendor sale prices, drops and
 * harvests seen in Early Access) and vendors.json (which NPC merchants sell what).
 */
@Injectable({ providedIn: 'root' })
export class PriceService {
  readonly status = signal<'idle' | 'loading' | 'ready' | 'error'>('idle');
  /** When MnMdb last rebuilt its auction data (epoch ms). */
  readonly updatedAt = signal<number | null>(null);
  readonly items = signal<Map<string, PriceItem>>(new Map());

  /** Item names for search, most-listed first. */
  readonly names = computed(() =>
    [...this.items().values()]
      .sort((a, b) => b.listings.length - a.listings.length || a.name.localeCompare(b.name))
      .map((i) => i.name),
  );

  async load(force = false): Promise<void> {
    if (this.status() === 'loading' || (this.status() === 'ready' && !force)) return;
    this.status.set('loading');
    try {
      const get = async (file: string) => {
        const res = await fetch(MNMDB_URL + file, { cache: force ? 'reload' : 'default' });
        if (!res.ok) throw new Error(`${file}: ${res.status}`);
        return res.json();
      };
      const [auctions, ea, vendors] = await Promise.all([get('auctions.json'), get('data-ea.json'), get('vendors.json')]);
      this.items.set(this.build(auctions, ea, vendors));
      this.updatedAt.set(Date.parse(auctions.generatedAt) || null);
      this.status.set('ready');
    } catch {
      this.status.set(this.items().size ? 'ready' : 'error');
    }
  }

  find(name: string): PriceItem | undefined {
    return this.items().get(name.trim().toLowerCase());
  }

  /** Sell listings (or buy offers) seen in the last `days` days, counted back from MnMdb's last update. */
  recent(it: PriceItem, intent: 'sell' | 'buy', days = 30): Listing[] {
    const cutoff = (this.updatedAt() ?? Date.now()) - days * 86_400_000;
    return it.listings.filter((l) => l.intent === intent && l.seen >= cutoff);
  }

  /** The typical (median) asking price per item over the last `days` days, or null if nobody listed it. */
  typicalAsk(it: PriceItem, days = 30): number | null {
    return median(this.recent(it, 'sell', days).map((l) => l.unit));
  }

  private build(auctions: any, ea: any, vendors: any): Map<string, PriceItem> {
    const map = new Map<string, PriceItem>();
    const entry = (name: string): PriceItem => {
      const key = name.trim().toLowerCase();
      let it = map.get(key);
      if (!it) {
        it = { name: name.trim(), key, id: slug(name), info: null, listings: [], vendor: [], droppedBy: [], harvested: 0, zones: [], soldBy: [] };
        map.set(key, it);
      }
      return it;
    };

    for (const l of auctions?.listings ?? []) {
      if (l?.server !== MARKET_SERVER || !l.item || !(l.intent === 'sell' || l.intent === 'buy')) continue;
      const unit = Number(l.unit ?? l.price);
      if (!(unit > 0)) continue;
      entry(l.item).listings.push({
        intent: l.intent,
        unit,
        price: Number(l.price) || unit,
        priceStr: String(l.priceStr ?? ''),
        stack: Number(l.stack) || null,
        perStack: l.perStack === true,
        player: String(l.player ?? ''),
        seen: Date.parse(l.seen) || 0,
        count: Number(l.count) || 1,
      });
    }

    for (const [, s] of Object.entries<any>(auctions?.stats ?? {})) {
      if (!s?.name) continue;
      entry(s.name).info = {
        icon: typeof s.icon === 'string' ? s.icon : null,
        flags: Array.isArray(s.flags) ? s.flags : [],
        slot: s.slot ?? null,
        ac: s.ac ?? null,
        dmg: s.dmg ?? null,
        delay: s.delay ?? null,
        skill: typeof s.skill === 'string' && s.skill.trim() ? s.skill.trim() : null,
        handed: typeof s.handed === 'string' && s.handed.trim() ? s.handed.trim() : null,
        stats: s.stats ?? {},
        hp: s.hp ?? null,
        mana: s.mana ?? null,
        hpRegen: s.hpRegen ?? null,
        manaRegen: s.manaRegen ?? null,
        haste: s.haste ?? null,
        resists: s.resists ?? {},
        instruments: instrumentsOf(s.instr),
        weight: s.weight ?? null,
        classes: codesText(s.class),
        races: codesText(s.race),
        tradeskills: Array.isArray(s.tradeskills) ? s.tradeskills : [],
        zones: Array.isArray(s.zones) ? s.zones : [],
        from: Array.isArray(s.from) ? s.from : [],
        effect: effectText(s.effect),
      };
    }

    for (const i of ea?.items ?? []) {
      if (!i?.name) continue;
      const it = entry(i.name);
      if (typeof i.id === 'string') it.id = i.id;
      it.vendor = (i.prices ?? []).filter((p: any) => p?.copper > 0).map((p: any) => ({ copper: p.copper, count: p.count || 1 }));
      it.droppedBy = (i.droppedBy ?? [])
        .map((d: any) => ({ mob: d.mob, rate: Number(d.rate) || 0, corpses: Number(d.corpses) || 0 }))
        .sort((a: any, b: any) => b.rate - a.rate);
      it.harvested = Number(i.harvested) || 0;
      it.zones = Array.isArray(i.zones) ? i.zones : [];
    }

    for (const v of vendors?.vendors ?? []) {
      for (const name of v?.sells ?? []) {
        const it = map.get(String(name).toLowerCase());
        if (it) it.soldBy.push({ name: v.name, zone: v.zone ?? '' });
      }
    }
    // Only keep items there's something to say about.
    for (const [k, it] of map) {
      if (!it.listings.length && !it.vendor.length && !it.info) map.delete(k);
    }
    return map;
  }
}
