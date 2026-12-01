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
