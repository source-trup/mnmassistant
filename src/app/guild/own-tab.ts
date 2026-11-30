import type { GuildPanelKind } from '../models';

/**
 * A guild panel in a browser tab of its own: the app opened with ?panel=bank (and so on). Decided once, when the page
 * loads: the app starts as a whole board or as one panel, and never changes over.
 */

export const OWN_TAB_TITLE: Record<GuildPanelKind, string> = {
  sales: 'Guild Sales',
  bank: 'Guild Bank',
  requests: 'Bank Requests',
  crafters: 'Guild Crafters',
  notes: 'Guild Notes',
  players: 'Naughty & Nice',
};

/** Where to come back to after signing in with Discord, which always returns to the app's plain address. */
const RETURN_KEY = 'mnm-assistant.guild-return';

export function panelOf(search: string): GuildPanelKind | null {
  const kind = new URLSearchParams(search).get('panel') ?? '';
  return Object.hasOwn(OWN_TAB_TITLE, kind) ? (kind as GuildPanelKind) : null;
}

/** The address of a panel's own tab, or of the board (null). Keeps ?guild=, which says which server to use locally. */
export function tabHref(kind: GuildPanelKind | null, search: string, more: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  const guild = new URLSearchParams(search).get('guild');
  if (guild) q.set('guild', guild);
  if (kind) q.set('panel', kind);
  for (const [k, v] of Object.entries(more)) q.set(k, v);
  const text = q.toString();
  return text ? `?${text}` : './';
}

/** The panel this tab is for; null for the board. */
export const OWN_TAB: GuildPanelKind | null = start();

function start(): GuildPanelKind | null {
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

/** Called as signing in starts: what to come back to. */
export function rememberReturn(): void {
  try {
    if (OWN_TAB) sessionStorage.setItem(RETURN_KEY, tabHref(OWN_TAB, location.search));
    else sessionStorage.removeItem(RETURN_KEY);
  } catch {
    // Private mode.
  }
}
