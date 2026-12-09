import { expect, test } from '@playwright/test';
import { ZONES } from '../../src/app/map/zones-data';
import { hotspots, placeWish, zoneIn, zoneWikiUrl } from '../../src/app/guild/wish-zones';
import { atlasFindUrl, atlasPlaceUrl, atlasSlug } from '../../src/app/map/atlas';
import type { Wish } from '../../src/app/guild/shared/types';

let n = 0;
const wish = (item: string, where: string, member = 'ash'): Wish => ({
  id: `w${++n}`,
  member: { id: member, name: member },
  item,
  where,
  character: '',
  note: '',
  got: null,
  at: 0,
  reactions: [],
  comments: [],
});

test.describe('wishlist zones', () => {
  test('every zone the wiki lists, each next to the zones that say they are next to it', () => {
    expect(ZONES.length).toBeGreaterThan(25);
    for (const z of ZONES) for (const other of z.next) expect(ZONES.find((x) => x.name === other)?.next, `${other} next to ${z.name}`).toContain(z.name);
  });

  test('a zone named however it is written, inside other words too', () => {
    expect(zoneIn("Tel'Ekir")?.name).toBe('Tel Ekir');
    expect(zoneIn('telekir')?.name).toBe('Tel Ekir');
    expect(zoneIn('Goblin camp in scarwood')?.name).toBe('Scarwood');
    expect(zoneIn('Fallenpass')?.name).toBe('Fallen Pass');
    expect(zoneIn('keepers bight')?.name).toBe("Keeper's Bight");
    // The longer name wins: the sewers are not the city.
    expect(zoneIn('Night Harbor Sewers, by the grate')?.name).toBe('Night Harbor Sewers');
    expect(zoneIn('Rotting Woods')).toBeNull();
    expect(zoneIn('')).toBeNull();
    expect(zoneWikiUrl("Keeper's Bight")).toBe("https://monstersandmemories.miraheze.org/wiki/Keeper's_Bight");
  });

  test("where its owner said, or else where MnMdb knows it from", () => {
    expect(placeWish(wish('Ring', 'Scarwood'), ['Fallenpass'])).toMatchObject({ zones: ['Scarwood'], guessed: false });
    expect(placeWish(wish('Ring', 'up a tree'), ['Fallenpass', 'Fallen Pass', 'Nowhere'])).toMatchObject({ zones: ['Fallen Pass'], guessed: true });
    expect(placeWish(wish('Ring', 'up a tree'), [])).toMatchObject({ zones: [], guessed: false });
  });

  test('a zone scores what drops in it, and half of what drops next door', () => {
    const placed = [
      wish('A', 'Sungreet Strand', 'ash'),
      wish('B', 'Sungreet Strand', 'bo'),
      wish('C', 'Tel Ekir', 'ash'),
      wish('D', 'Scarwood', 'cy'),
    ].map((w) => placeWish(w, []));
    const spots = hotspots(placed);
    expect(spots[0]).toMatchObject({ zone: { name: 'Sungreet Strand' }, nearCount: 1, people: 2, score: 2.5 });
    expect(spots[0].here.map((p) => p.wish.item)).toEqual(['A', 'B']);
    expect(spots[0].near).toEqual([{ zone: 'Tel Ekir', count: 1 }]);
    expect(spots[1]).toMatchObject({ zone: { name: 'Tel Ekir' }, score: 2 });
    // Only next to something wanted: not a place to go, though it shows as next door.
    expect(spots.find((s) => s.zone.name === 'Night Harbor')).toBeUndefined();
    expect(spots.find((s) => s.zone.name === 'Blind Midden')).toBeUndefined();
  });
});

test('MnM Atlas links: a zone opens its map; anyone else is searched for, on the zone when there is one', () => {
  expect(atlasSlug("Keeper's Bight")).toBe('keepers-bight');
  expect(atlasSlug('Tel Ekir')).toBe('tel-ekir');
  expect(atlasPlaceUrl('Shark cove, sungreet strand')).toBe('https://www.mnmatlas.com/sungreet-strand/');
  expect(atlasPlaceUrl("Tel'Ekir")).toBe('https://www.mnmatlas.com/tel-ekir/');
  expect(atlasPlaceUrl('Somewhere new')).toBe('https://www.mnmatlas.com/?find=Somewhere%20new');
  expect(atlasPlaceUrl('  ')).toBeNull();
  expect(atlasFindUrl('Captain Brine', 'Sungreet Strand')).toBe('https://www.mnmatlas.com/?find=Captain%20Brine&map=sungreet-strand');
  expect(atlasFindUrl("a mud gnoll's pup")).toBe("https://www.mnmatlas.com/?find=a%20mud%20gnoll's%20pup");
});
