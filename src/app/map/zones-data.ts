// Made by tools/build-zones.mjs (npm run zones) from the Monsters and Memories Wiki on Miraheze. Don't change by hand.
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

export const ZONES_SOURCE = {"url":"https://monstersandmemories.miraheze.org/wiki/Zones","license":"CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/) - Monsters and Memories Wiki (Miraheze) contributors"};

export const ZONES: ZoneFacts[] = [
  {"name":"Ail'Vorith","region":"The Deep","kind":"city","levels":"1–50","next":["Blind Midden","Great Cavern Sea"]},
  {"name":"Ancient Crypt","region":"Szuur","kind":"dungeon","levels":"12–22","next":["Caves of Irem","Shaded Dunes","Tomb of the Last Wyrmsbane"]},
  {"name":"Ashenhold","region":"","kind":"","levels":"","next":[]},
  {"name":"Blacktide Bay","region":"Calafrey","kind":"dungeon","levels":"10–30","next":["Evershade Weald","Keeper's Bight"]},
  {"name":"Blind Midden","region":"The Deep","kind":"dungeon","levels":"7–25","next":["Ail'Vorith","Great Cavern Sea"]},
  {"name":"Caves of Irem","region":"The Deep","kind":"outdoors","levels":"","next":["Ancient Crypt","Great Cavern Sea","Shaded Dunes","Tomb of the Last Wyrmsbane","Underdocks"]},
  {"name":"Evershade Weald","region":"Calafrey","kind":"outdoors","levels":"1+","next":["Blacktide Bay","Faelindral","Glinting Hollow","Keeper's Bight"]},
  {"name":"Faelindral","region":"Calafrey","kind":"city","levels":"1+","next":["Evershade Weald"]},
  {"name":"Fallen Pass","region":"Szuur","kind":"outdoors","levels":"19–44","next":["Fallen Watch","Shaded Dunes","Shallow Shoals","Vale of Zintar"]},
  {"name":"Fallen Watch","region":"Szuur","kind":"dungeon","levels":"50+","next":["Fallen Pass"]},
  {"name":"Fields of the Lost","region":"Calafrey","kind":"","levels":"","next":["Scarwood"]},
  {"name":"Glass Flats","region":"Szuur","kind":"outdoors","levels":"20+","next":["Sungreet Strand","Vale of Zintar"]},
  {"name":"Glinting Hollow","region":"Calafrey","kind":"outdoors","levels":"38+","next":["Evershade Weald"]},
  {"name":"Grain Cellar","region":"Szuur","kind":"dungeon","levels":"32–36","next":["Sungreet Strand"]},
  {"name":"Great Cavern Sea","region":"The Deep","kind":"outdoors","levels":"","next":["Ail'Vorith","Blind Midden","Caves of Irem","Rothold"]},
  {"name":"Grimtide Sanctum","region":"Szuur","kind":"dungeon","levels":"48+","next":["Shallow Shoals"]},
  {"name":"Infested Crypt","region":"Szuur","kind":"dungeon","levels":"8–16","next":["Shaded Dunes"]},
  {"name":"Keeper's Bight","region":"Calafrey","kind":"outdoors","levels":"5+","next":["Blacktide Bay","Evershade Weald","Scarwood","Shallow Shoals","Vale of Zintar"]},
  {"name":"Night Harbor","region":"Szuur","kind":"city","levels":"1–50","next":["Night Harbor Sewers","Shaded Dunes","Sungreet Strand","Tomb of the Last Wyrmsbane","Underdocks"]},
  {"name":"Night Harbor Sewers","region":"Szuur","kind":"dungeon","levels":"","next":["Night Harbor"]},
  {"name":"Rothold","region":"The Deep","kind":"dungeon","levels":"30–45","next":["Great Cavern Sea"]},
  {"name":"Scarwood","region":"Calafrey","kind":"outdoors","levels":"24–50","next":["Fields of the Lost","Keeper's Bight","Sunken Resort"]},
  {"name":"Shaded Dunes","region":"Szuur","kind":"outdoors","levels":"","next":["Ancient Crypt","Caves of Irem","Fallen Pass","Infested Crypt","Night Harbor","Tel Ekir"]},
  {"name":"Shallow Shoals","region":"Szuur","kind":"outdoors","levels":"25–50","next":["Fallen Pass","Grimtide Sanctum","Keeper's Bight","The Hidden Grotto","Vale of Zintar"]},
  {"name":"Sungreet Strand","region":"Szuur","kind":"outdoors","levels":"","next":["Glass Flats","Grain Cellar","Night Harbor","Tel Ekir"]},
  {"name":"Sunken Resort","region":"Calafrey","kind":"dungeon","levels":"29–38","next":["Scarwood"]},
  {"name":"Tel Ekir","region":"Szuur","kind":"dungeon","levels":"10–35","next":["Shaded Dunes","Sungreet Strand"]},
  {"name":"The Hidden Grotto","region":"Szuur","kind":"","levels":"","next":["Shallow Shoals"]},
  {"name":"Tomb of the Last Wyrmsbane","region":"Szuur","kind":"dungeon","levels":"3–15","next":["Ancient Crypt","Caves of Irem","Night Harbor"]},
  {"name":"Underdocks","region":"The Deep","kind":"city","levels":"1–50","next":["Caves of Irem","Night Harbor"]},
  {"name":"Vale of Zintar","region":"Szuur","kind":"outdoors","levels":"18–50","next":["Fallen Pass","Glass Flats","Keeper's Bight","Shallow Shoals"]},
];
