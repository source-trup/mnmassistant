import type { GuildPanelKind } from '../models';

/**
 * The guild's own site: the app opened with ?panel=bank (and so on), each a page filling the tab. Decided once, when the
 * page loads: the app starts as a board or as the guild's site, and never changes over.
 */

/** What the site can be opened on: a page for each panel, its own front page, and pages only the site has. */
export type SiteKind = GuildPanelKind | 'home' | 'apply' | 'wishlists';

export const OWN_TAB_TITLE: Record<SiteKind, string> = {
  home: 'Home',
  sales: 'Guild Sales',
  bank: 'Guild Bank',
  requests: 'Bank Requests',
  crafters: 'Guild Crafters',
  notes: 'Guild Notes',
  players: 'Naughty & Nice',
  loot: 'Loot Rolls',
  links: 'Sign-in Links',
  applications: 'Applications',
  apply: 'Apply to Join',
  wishlists: 'Wishlists',
};

/** Where to come back to after signing in with Discord, which always returns to the app's plain address. */
const RETURN_KEY = 'mnm-assistant.guild-return';

export function panelOf(search: string): SiteKind | null {
  const kind = new URLSearchParams(search).get('panel') ?? '';
  return Object.hasOwn(OWN_TAB_TITLE, kind) ? (kind as SiteKind) : null;
}

/** The address of a panel's own tab, or of the board (null). Keeps ?guild=, which says which server to use locally. */
export function tabHref(kind: SiteKind | null, search: string): string {
  const q = new URLSearchParams();
  const guild = new URLSearchParams(search).get('guild');
  if (guild) q.set('guild', guild);
  if (kind) q.set('panel', kind);
  const text = q.toString();
  return text ? `?${text}` : './';
}

/** The page this tab opened on; null for the board. */
export const OWN_TAB: SiteKind | null = start();

function start(): SiteKind | null {
  if (typeof location === 'undefined' || typeof sessionStorage === 'undefined') return null;
  try {
    const back = sessionStorage.getItem(RETURN_KEY);
    if (back !== null && /[#&]guild-(code|error)=/.test(location.hash)) {
      sessionStorage.removeItem(RETURN_KEY);
      const kind = panelOf(back);
      if (kind && !panelOf(location.search)) history.replaceState(history.state, '', location.pathname + tabHref(kind, back) + location.hash);
    }
  } catch {
    // Private mode: signing in comes back to the board.
  }
  return panelOf(location.search);
}

/** Whether the page being shown has something unsaved on it. The page says, the site asks before leaving it. */
export const leaving = { unsaved: (): boolean => false };

/** Called as signing in starts: what to come back to. */
export function rememberReturn(): void {
  try {
    const kind = OWN_TAB && panelOf(location.search);
    if (kind) sessionStorage.setItem(RETURN_KEY, tabHref(kind, location.search));
    else sessionStorage.removeItem(RETURN_KEY);
  } catch {
    // Private mode.
  }
}
