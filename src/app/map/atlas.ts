import { zoneIn } from '../guild/wish-zones';

/** MnM Atlas: the community's illustrated maps (an unofficial fan project), opened at a zone or at someone on it. */
export const ATLAS_URL = 'https://www.mnmatlas.com/';

/** The atlas's address for a zone: "Keeper's Bight" → keepers-bight. */
export function atlasSlug(zone: string): string {
  return zone
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** A zone's map, when the place names a zone we know; otherwise a search of the atlas for what was written. */
export function atlasPlaceUrl(place: string): string | null {
  if (!place.trim()) return null;
  const zone = zoneIn(place);
  return zone ? `${ATLAS_URL}${atlasSlug(zone.name)}/` : atlasFindUrl(place);
}

/** The map opened at someone (a boss, an NPC), searched by name, on one zone's map when we know which. */
export function atlasFindUrl(name: string, place = ''): string {
  const zone = place ? zoneIn(place) : null;
  return `${ATLAS_URL}?find=${encodeURIComponent(name.trim())}${zone ? `&map=${atlasSlug(zone.name)}` : ''}`;
}
