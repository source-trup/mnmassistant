import type { Ctx } from './env.ts';
import type { KnownRecipe } from '../../src/app/guild/shared/types.ts';
import { keyOf } from './http.ts';

/** What's known about an item, ready to show: the lines of the app's item card. Empty parts are left out. */
export interface ItemCard {
  /** MAGIC, NO DROP… */
  flags?: string[];
  slot?: string;
  weapon?: string;
  /** AC, HP, mana; then attributes; then resists; then haste, weight and the like. */
  stats?: string[];
  effect?: string;
  classes?: string;
  races?: string;
  /** The first few things that drop it, and how many more there are. */
  drops?: { name: string; zone: string }[];
  more?: number;
  zones?: string[];
  crafted?: string;
  recipes?: KnownRecipe[];
  /** Its page, and whose data this is. */
  url?: string;
  from: 'wtc' | 'mnmdb' | 'both';
}

/** Discord's limit for one suggestion. */
const CHOICE_MAX = 100;
const SEPARATOR = ' · ';
/** The app's accent color. */
const COLOR = 0x66f2ae;

const CREDIT: Record<ItemCard['from'], string> = {
  wtc: 'Adapted from the [M&M Wiki](https://monstersandmemories.miraheze.org/) by [Worth the Camp](https://worththecamp.com/), [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)',
  mnmdb: 'From [MnMdb](https://mnm-db.com/), [MIT](https://github.com/Boisteroux/mnm-tools/blob/main/LICENSE)',
  both: 'Adapted from the [M&M Wiki](https://monstersandmemories.miraheze.org/) by [Worth the Camp](https://worththecamp.com/), [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), and from [MnMdb](https://mnm-db.com/), [MIT](https://github.com/Boisteroux/mnm-tools/blob/main/LICENSE)',
};

/** "Girdle of the Dunecaller · Waist · AC 8 · STR +3": as many whole parts as fit. */
export function choiceName(name: string, label: string): string {
  let out = name.slice(0, CHOICE_MAX);
  for (const part of label.split(SEPARATOR).filter(Boolean)) {
    if (out.length + SEPARATOR.length + part.length > CHOICE_MAX) break;
    out += SEPARATOR + part;
  }
  return out;
}

/** The item someone meant, if a suggestion's whole text was sent back as the name. */
export function nameFromChoice(text: string): string {
  return text.split(SEPARATOR)[0];
}

/** Suggestions for Discord: what's shown has the item's stats, what's sent is just its name. */
export async function itemChoices(ctx: Ctx, names: string[]): Promise<{ name: string; value: string }[]> {
  if (!names.length) return [];
  const rows = await ctx.db
    .prepare(`SELECT key, label FROM known_items WHERE key IN (${names.map((_, i) => `?${i + 1}`).join(', ')})`)
    .bind(...names.map(keyOf))
    .all<{ key: string; label: string }>();
  const labels = new Map(rows.results.map((r) => [r.key, r.label]));
  return names.map((n) => ({ name: choiceName(n, labels.get(keyOf(n)) ?? ''), value: n.slice(0, CHOICE_MAX) }));
}

export async function itemEmbed(ctx: Ctx, name: string): Promise<object | null> {
  const row = await ctx.db.prepare('SELECT name, card FROM known_items WHERE key = ?1').bind(keyOf(name)).first<{ name: string; card: string }>();
  return row?.card ? embedOf(row.name, JSON.parse(row.card) as ItemCard) : null;
}

/** The app's item card, as near as Discord's formatting gets. */
export function embedOf(name: string, c: ItemCard): object {
  const fact = (label: string, value: string | undefined) => (value ? [`**${label}** ${esc(value)}`] : []);
  const blocks = [
    [...(c.flags?.length ? [`*${c.flags.map(esc).join(SEPARATOR)}*`] : []), ...fact('Slot', c.slot), ...fact('Weapon', c.weapon)],
    [...(c.stats ?? []).map(esc), ...fact('Effect', c.effect)],
    [...fact('Class', c.classes), ...fact('Race', c.races)],
    c.drops?.length
      ? [
          '**Drops from**',
          ...c.drops.map((d) => `${esc(d.name)}${d.zone ? ` (${esc(d.zone)})` : ''}`),
          ...(c.more ? [`…and ${c.more} more`] : []),
        ]
      : [],
    fact('Found in', c.zones?.join(', ')),
    [...fact('Crafted', c.crafted), ...fact('Materials', c.recipes?.[0]?.items.map((i) => `${i.alternative ? 'or ' : ''}${i.qty}× ${i.name}`).join(', '))],
    [`-# ${CREDIT[c.from]}`],
  ];
  const description = blocks
    .filter((b) => b.length)
    .map((b) => b.join('\n'))
    .join('\n\n');
  return { title: name.slice(0, 256), ...(c.url ? { url: c.url } : {}), color: COLOR, description: description.slice(0, 4000) };
}

/** Text as it is, with Discord's formatting and mentions switched off. */
export function esc(s: string): string {
  return s.replace(/[\\*_~`|>#[\]()<@]/g, '\\$&');
}
