import type { GuildPanelKind } from '../../models';
import type { GuildArt } from '../guild-style';
import type { SiteKind } from '../own-tab';

/** A page of the guild's site. */
export interface SitePage {
  /** Its address (?panel=…), and what it's about. */
  kind: SiteKind;
  title: string;
  /** What it's for, in a few words. */
  what: string;
  /** What else it covers: those addresses lead here too. */
  also?: readonly GuildPanelKind[];
  icon: string;
  art: GuildArt;
}

/** In the order they're listed along the top. */
export const SITE_PAGES: readonly SitePage[] = [
  { kind: 'home', title: 'Home', what: '', icon: '🏠', art: 'crest' },
  // For anyone not in the guild yet, signed in or not.
  { kind: 'apply', title: 'Apply to Join', what: 'Ask to join the guild', icon: '💌', art: 'apply' },
  { kind: 'bank', title: 'Guild Bank', what: 'See what the guild has, and ask for it', also: ['requests'], icon: '🏦', art: 'bank' },
  { kind: 'sales', title: 'Sales', what: 'What members sold and bought, and for how much', icon: '💰', art: 'sales' },
  { kind: 'crafters', title: 'Crafters', what: 'Find someone to make things for you', icon: '🔨', art: 'crafting' },
  { kind: 'notes', title: 'Notes', what: 'Rules, raid nights, and anything else worth knowing', icon: '📜', art: 'notes' },
  { kind: 'players', title: 'Naughty & Nice', what: 'Check a player before you group with them', icon: '⚖️', art: 'players' },
  { kind: 'loot', title: 'Loot Rolls', what: 'Roll for what the guild gives away', icon: '🎲', art: 'loot' },
  { kind: 'wishlists', title: 'Wishlists', what: 'Gear members are after, and where it drops', icon: '🎯', art: 'wishlists' },
  { kind: 'applications', title: 'Admin', what: 'Applications to join, and sign-in links', also: ['links'], icon: '🛡️', art: 'applications' },
];

export const pageOf = (kind: SiteKind): SitePage => SITE_PAGES.find((p) => p.kind === kind || (p.also as readonly SiteKind[] | undefined)?.includes(kind))!;
