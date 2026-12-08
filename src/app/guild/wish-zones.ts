import { ZONES, type ZoneFacts } from '../map/zones-data';
import type { Wish } from './shared/types';

/** The wiki's page for a zone. */
export function zoneWikiUrl(zone: string): string {
  return `https://monstersandmemories.miraheze.org/wiki/${encodeURIComponent(zone.replace(/ /g, '_'))}`;
}

/** Letters only: "Tel'Ekir", "Tel Ekir" and "telekir" are one; so are "Fallen Pass" and MnMdb's "Fallenpass". */
const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}]+/gu, '');

/** Other ways people write a zone's name. */
const ALIASES: Record<string, string> = {
  nightharbour: 'Night Harbor',
  nightharborsewer: 'Night Harbor Sewers',
  keepersbite: "Keeper's Bight",
  wyrmsbanetomb: 'Tomb of the Last Wyrmsbane',
  hiddengrotto: 'The Hidden Grotto',
};

const NAMES: { key: string; zone: ZoneFacts }[] = [
  ...ZONES.map((zone) => ({ key: squash(zone.name), zone })),
  ...Object.entries(ALIASES).flatMap(([key, name]) => {
    const zone = ZONES.find((z) => z.name === name);
    return zone ? [{ key, zone }] : [];
  }),
].sort((a, b) => b.key.length - a.key.length); // "Night Harbor Sewers" before "Night Harbor"

export function zoneNamed(name: string): ZoneFacts | undefined {
  return ZONES.find((z) => z.name === name);
}

/** The zone a place is in, when it names one: "Goblin camp in Scarwood" → Scarwood. */
export function zoneIn(place: string): ZoneFacts | null {
  const s = squash(place);
  return (s && NAMES.find((n) => s.includes(n.key))?.zone) || null;
}

/** A wish and the zones it drops in: the one its owner said, or else the ones MnMdb knows it from (`guessed`). */
export interface PlacedWish {
  wish: Wish;
  zones: string[];
  guessed: boolean;
}

/** Where a wish drops, given the zones MnMdb knows its item from. */
export function placeWish(wish: Wish, knownZones: readonly string[]): PlacedWish {
  const said = zoneIn(wish.where);
  if (said) return { wish, zones: [said.name], guessed: false };
  const zones = [...new Set(knownZones.map((z) => zoneIn(z)?.name).filter((z): z is string => !!z))];
  return { wish, zones, guessed: zones.length > 0 };
}

export interface Hotspot {
  zone: ZoneFacts;
  /** What drops here. */
  here: PlacedWish[];
  /** The zones next door with something wanted in them, the most first. */
  near: { zone: string; count: number }[];
  /** How many different wishes drop next door (and not here). */
  nearCount: number;
  /** How many members want something from here. */
  people: number;
  /** Everything here, and half of what's next door. */
  score: number;
}

/**
 * Where it's most worth going: every zone something wanted drops in. What drops in a zone counts once; what drops in a
 * zone next door counts half, as it's a short walk away. Best first.
 */
export function hotspots(placed: readonly PlacedWish[]): Hotspot[] {
  const inZone = new Map<string, PlacedWish[]>();
  for (const p of placed) for (const z of p.zones) inZone.set(z, [...(inZone.get(z) ?? []), p]);

  const out: Hotspot[] = [];
  for (const zone of ZONES) {
    const here = inZone.get(zone.name) ?? [];
    const hereIds = new Set(here.map((p) => p.wish.id));
    const nearIds = new Set<string>();
    const near: Hotspot['near'] = [];
    for (const n of zone.next) {
      const there = inZone.get(n) ?? [];
      if (there.length) near.push({ zone: n, count: there.length });
      for (const p of there) if (!hereIds.has(p.wish.id)) nearIds.add(p.wish.id);
    }
    if (!here.length) continue;
    near.sort((a, b) => b.count - a.count || a.zone.localeCompare(b.zone));
    out.push({
      zone,
      here: [...here].sort((a, b) => a.wish.item.localeCompare(b.wish.item)),
      near,
      nearCount: nearIds.size,
      people: new Set(here.map((p) => p.wish.member.id)).size,
      score: here.length + nearIds.size / 2,
    });
  }
  return out.sort((a, b) => b.score - a.score || b.here.length - a.here.length || a.zone.name.localeCompare(b.zone.name));
}
