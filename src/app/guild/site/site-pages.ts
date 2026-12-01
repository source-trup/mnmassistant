import type { GuildPanelKind } from '../../models';
import type { GuildArt } from '../guild-style';

/** A page of the guild's site. */
export interface SitePage {
  /** Its address (?panel=…), and what it's about. */
  kind: GuildPanelKind;
  title: string;
  /** What else it covers: those addresses lead here too. */
  also?: readonly GuildPanelKind[];
  icon: string;
  art: GuildArt;
}

/** In the order they're listed along the top. */
export const SITE_PAGES: readonly SitePage[] = [
  { kind: 'bank', title: 'Guild Bank', also: ['requests'], icon: '🏦', art: 'bank' },
  { kind: 'sales', title: 'Sales', icon: '💰', art: 'sales' },
  { kind: 'crafters', title: 'Crafters', icon: '🔨', art: 'crafting' },
  { kind: 'notes', title: 'Notes', icon: '📜', art: 'notes' },
  { kind: 'players', title: 'Naughty & Nice', icon: '⚖️', art: 'players' },
];

export const pageOf = (kind: GuildPanelKind): SitePage => SITE_PAGES.find((p) => p.kind === kind || p.also?.includes(kind))!;

/** How big the site's text is: a preference of this browser's, and nothing more. */
export const TEXT_SIZES = [
  { id: 'normal', label: 'Normal', px: 17 },
  { id: 'large', label: 'Large', px: 20 },
  { id: 'largest', label: 'Largest', px: 23 },
] as const;
export type TextSize = (typeof TEXT_SIZES)[number]['id'];

const SIZE_KEY = 'mnm-assistant.guild-text-size';

export function savedTextSize(): TextSize {
  try {
    const id = localStorage.getItem(SIZE_KEY);
    return TEXT_SIZES.find((s) => s.id === id)?.id ?? 'normal';
  } catch {
    return 'normal';
  }
}

export function saveTextSize(id: TextSize): void {
  try {
    localStorage.setItem(SIZE_KEY, id);
  } catch {
    // Only for this visit, then.
  }
}
