import { Injectable, computed, inject, signal } from '@angular/core';
import { TrackerStore } from '../tracker.store';
import { guildApiUrl } from './guild-config';
import { OWN_TAB, rememberReturn } from './own-tab';
import { guildStyleOf, guildVars } from './guild-style';
import type { ApiError, GuildArea, Me, NewApplication, Permission, PublicGuild, Pulse, SharedTimer } from './shared/types';

const TOKEN_KEY = 'mnm-assistant.guild';
const NO_LOOT: { readonly open: number; readonly choose: number } = { open: 0, choose: 0 };
const VERIFIER_KEY = 'mnm-assistant.guild-verifier';
/** How often to ask the guild server "anything new?" while the page is in view; quicker with a shared timer on the board. */
const PULSE_MS = 20_000;
const FAST_PULSE_MS = 10_000;

export interface PretendRank {
  name: string;
  role: string;
}
/** For local work against the demo guild only (the server refuses it anywhere else). */
export const PRETEND_RANKS: readonly PretendRank[] = [
  { name: 'Council', role: 'role-council' },
  { name: 'Captain', role: 'role-captain' },
  { name: 'Veteran', role: 'role-veteran' },
  { name: 'Member', role: 'role-member' },
];

const SIGN_IN_PROBLEMS: Record<string, string> = {
  'not-member': "You're not in the guild's Discord server, or your rank there has no access.",
  cancelled: 'Discord sign-in was cancelled.',
  expired: 'That sign-in took too long. Please try again.',
  discord: "Discord isn't answering, so your rank couldn't be checked. Try again in a minute.",
  failed: "Discord sign-in didn't work. Please try again.",
};

/** A request the guild server refused, or that never reached it. The message is fit to show. */
export class GuildError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Guild sign-in and requests to the guild server. The server decides everything: what's hidden here is only hidden, and
 * guild data is never saved in this browser.
 */
@Injectable({ providedIn: 'root' })
export class GuildService {
  private readonly store = inject(TrackerStore);
  private readonly api = guildApiUrl();

  /** Showing one panel in a tab of its own, rather than the board. */
  readonly ownTab = OWN_TAB !== null;

  /** Whether this copy of the app has a guild server at all. */
  readonly enabled = !!this.api;
  /** Pretend sign-in (local server only). */
  readonly pretend = this.enabled && ['localhost', '127.0.0.1'].includes(new URL(this.api).hostname);

  private readonly token = signal(read(localStorage, TOKEN_KEY));
  readonly signedIn = computed(() => !!this.token());
  readonly me = signal<Me | null>(null);
  readonly problem = signal('');
  /** Something to tell you that went well (signing in with a link). */
  readonly notice = signal('');
  /** Signed in with a sign-in link, not Discord. */
  readonly viaLink = computed(() => !!this.me()?.viaLink);
  readonly current = computed(() => this.me()?.guilds[0] ?? null);
  /** Stays the same across refreshes, unlike current(). */
  readonly guildId = computed(() => this.current()?.id ?? '');
  /** The guild's own look for its panels and menu, if it has one, and that look's colors. */
  /** The guilds anyone can apply to (loaded by the site for someone not signed in). */
  readonly openGuilds = signal<PublicGuild[] | null>(null);
  /** Before you've signed in, the guild you'd apply to looks like itself too. */
  readonly style = computed(() => guildStyleOf(this.guildId() || (this.openGuilds()?.[0]?.id ?? '')));
  readonly styleVars = computed(() => guildVars(this.style()));
  /** Your name in the guild's Discord server. */
  readonly myName = computed(() => this.current()?.memberName || (this.me()?.name ?? ''));
  readonly memberId = computed(() => this.current()?.memberId ?? '');

  /** How many times each part of the guild's data has changed: panels read theirs, and reload when it moves. */
  private readonly revs = signal<Partial<Record<GuildArea, number>>>({});
  /** Every timer shared in the guild, in the server's time (see GuildTimers). */
  readonly timers = signal<SharedTimer[]>([]);
  /** Bank requests waiting: everyone's for those who decide them, otherwise your own. */
  readonly openRequests = signal(0);
  /** Naughty and nice entries waiting for review, for those who review them. */
  readonly unreviewed = signal(0);
  /** Applications to join that are new or waiting for an invite, for those who review them. */
  readonly applications = signal(0);
  /** Loot rolls open now, and how many wait for you to pick which item you want. */
  readonly loot = signal(NO_LOOT);
  /** What the server's clock says, minus what this computer's does. */
  readonly clockOffset = signal(0);
  /** Goes up with every answered check-in. */
  readonly pulses = signal(0);
  /** An item someone pressed "Request" on, for the Requests panel's form. */
  readonly requestDraft = signal<{ item: string } | null>(null);
  /** Goes up when a shared timer is changed from here: check-ins already on their way would bring back the old one. */
  private timerChanges = 0;
  private nextPulse?: ReturnType<typeof setTimeout>;

  constructor() {
    if (!this.enabled) return;
    void this.start();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.pulse();
    });
    // A sign-in link opened where the site already is: only the part after # changes.
    window.addEventListener('hashchange', () => void this.fromLink());
    // Signed in or out in another tab.
    window.addEventListener('storage', (e) => {
      if (e.key !== TOKEN_KEY) return;
      this.token.set(e.newValue ?? '');
      void this.refreshMe();
    });
  }

  /** "Request" was pressed on something in the bank: opens Bank Requests with it filled in. */
  requestItem(item: string): void {
    this.requestDraft.set({ item });
    this.store.openGuildPanel('requests');
  }

  can(permission: Permission): boolean {
    return this.current()?.permissions.includes(permission) ?? false;
  }

  // ---------- signing in and out ----------

  async signIn(): Promise<void> {
    const verifier = randomText();
    write(sessionStorage, VERIFIER_KEY, verifier);
    rememberReturn();
    location.href = `${this.api}/auth/discord/start?challenge=${await sha256(verifier)}`;
  }

  async pretendSignIn(rank: PretendRank): Promise<void> {
    await this.trySignIn(() => this.request('POST', '/auth/dev', { name: `Pretend ${rank.name}`, guild: 'demo', roles: [rank.role] }));
  }

  async signOut(everywhere = false): Promise<void> {
    // The token goes first, so it's gone from here even if the server can't be reached.
    const done = this.request('POST', `/api/sign-out${everywhere ? '?everywhere=1' : ''}`).catch((e: GuildError) => e);
    this.forget();
    const e = await done;
    if (e instanceof GuildError && e.status !== 401) {
      this.problem.set(`Signed out here, but the guild server couldn't be told${everywhere ? ', so other browsers may still be signed in' : ''}.`);
    }
  }

  /** Who you are and what you may do now. */
  async refreshMe(): Promise<void> {
    const token = this.token();
    if (!token) {
      this.forget();
      return;
    }
    try {
      const me = await this.request<Me>('GET', '/api/me');
      if (this.token() !== token) return;
      this.me.set(me);
      this.problem.set(me.guilds.length ? '' : SIGN_IN_PROBLEMS['not-member']);
      this.applyAccess();
    } catch (e) {
      // A passing fault leaves what's shown alone; being signed out is handled in request().
      if (this.signedIn()) this.problem.set((e as Error).message);
      this.pulseLater();
      return;
    }
    await this.pulse();
  }

  private applyAccess(): void {
    this.store.setGuildAccess({
      sales: this.can('sales.view'),
      bank: this.can('bank.view'),
      crafters: this.can('crafters.view'),
      requests: this.can('requests.add'),
      notes: this.can('notes.edit'),
      players: this.can('players.add'),
      loot: this.can('loot.roll'),
      links: this.can('links.manage'),
      applications: this.can('applications.review'),
    });
    this.store.setGuildTimersOn(this.can('timers.use'));
  }

  // ---------- checking in ----------

  /** Asks the server what's new, soon: something was just changed here. */
  nudge(): void {
    clearTimeout(this.nextPulse);
    this.nextPulse = setTimeout(() => void this.pulse(), 400);
  }

  private pulseLater(): void {
    clearTimeout(this.nextPulse);
    if (!this.signedIn()) return;
    this.nextPulse = setTimeout(() => void this.pulse(), this.store.guildTimers().length || this.store.timers().some((t) => t.shared) ? FAST_PULSE_MS : PULSE_MS);
  }

  private async pulse(): Promise<void> {
    clearTimeout(this.nextPulse);
    const token = this.token();
    if (!token) return;
    if (this.store.storage.paused()) return; // the board is in another tab
    if (document.visibilityState !== 'visible') return; // again as soon as it's back in view
    if (!this.current()) {
      // Signed in, but the server couldn't say who you are yet (or you had no access then).
      this.nextPulse = setTimeout(() => void this.refreshMe(), PULSE_MS);
      return;
    }
    const changes = this.timerChanges;
    const sent = Date.now();
    try {
      const p = await this.guildRequest<Pulse>('GET', 'pulse');
      if (this.token() !== token) return;
      const got = Date.now();
      // Half the round trip is the best guess at when the server looked at its clock. Small differences don't matter.
      const offset = Math.round(p.now - (sent + got) / 2);
      if (Math.abs(offset - this.clockOffset()) > 750) this.clockOffset.set(offset);
      this.learn(p);
      if (changes === this.timerChanges) this.timers.set(p.timers);
      this.problem.set('');
      this.pulses.update((n) => n + 1);
    } catch (e) {
      if (this.signedIn() && (e as GuildError).status !== 403) this.problem.set((e as Error).message);
    }
    this.pulseLater();
  }

  private learn(p: Pulse): void {
    const g = this.current();
    if (g && (g.memberName !== p.memberName || g.permissions.join() !== p.permissions.join())) {
      this.me.update((me) => me && { ...me, guilds: me.guilds.map((x) => (x.id === g.id ? { ...x, memberName: p.memberName, permissions: p.permissions } : x)) });
      this.applyAccess();
    }
    const revs = this.revs();
    if ((Object.keys(p.revs) as GuildArea[]).some((a) => revs[a] !== p.revs[a])) this.revs.set(p.revs);
    this.openRequests.set(p.openRequests);
    this.unreviewed.set(p.unreviewed ?? 0);
    this.applications.set(p.applications ?? 0);
    const loot = p.loot ?? NO_LOOT;
    if (loot.open !== this.loot().open || loot.choose !== this.loot().choose) this.loot.set(loot);
  }

  /** Moves when that part of the guild's data changes (read it in an effect to reload then). */
  rev(area: GuildArea): number {
    return this.revs()[area] ?? 0;
  }

  /** A shared timer as the server now has it (null: no longer shared). */
  setTimer(id: string, t: SharedTimer | null): void {
    this.timerChanges++;
    this.timers.update((list) => [...list.filter((x) => x.id !== id), ...(t ? [t] : [])].sort((a, b) => a.name.localeCompare(b.name)));
  }

  private async start(): Promise<void> {
    if (await this.fromLink()) return;
    const back = new URLSearchParams(location.hash.slice(1));
    const code = back.get('guild-code');
    const error = back.get('guild-error');
    if (code || error) {
      history.replaceState(history.state, '', location.pathname + location.search);
      const verifier = read(sessionStorage, VERIFIER_KEY);
      write(sessionStorage, VERIFIER_KEY, '');
      if (error) this.problem.set(SIGN_IN_PROBLEMS[error] ?? SIGN_IN_PROBLEMS['failed']);
      // A code this tab didn't ask for is ignored.
      else if (code && verifier) {
        await this.trySignIn(() => this.request('POST', '/auth/exchange', { code, verifier }));
        return;
      }
    }
    if (this.token()) await this.refreshMe();
  }

  /**
   * Signs in with a sign-in link (made by the guild's leaders for someone who can't sign in with Discord), if that's what
   * was opened. The key comes off the address straight away, so it isn't shown, bookmarked or shared by mistake.
   */
  private async fromLink(): Promise<boolean> {
    const key = new URLSearchParams(location.hash.slice(1)).get('guild-link');
    if (!key) return false;
    history.replaceState(history.state, '', location.pathname + location.search);
    if (this.token() && !confirm("This is someone's sign-in link. Sign in with it here, instead of how you're signed in now?")) return false;
    await this.trySignIn(() => this.request('POST', '/auth/link', { key }));
    if (this.me()) {
      this.notice.set(`You're signed in as ${this.myName()}, and will stay signed in here. If you're ever signed out, open the same link again.`);
      setTimeout(() => this.notice.set(''), 20_000);
    }
    return true;
  }

  private async trySignIn(get: () => Promise<{ token: string }>): Promise<void> {
    try {
      const { token } = await get();
      this.problem.set('');
      this.token.set(token);
      write(localStorage, TOKEN_KEY, token);
      await this.refreshMe();
    } catch (e) {
      this.problem.set((e as Error).message);
    }
  }

  private forget(): void {
    this.token.set('');
    write(localStorage, TOKEN_KEY, '');
    this.me.set(null);
    this.problem.set('');
    this.revs.set({});
    this.timers.set([]);
    this.openRequests.set(0);
    this.unreviewed.set(0);
    this.applications.set(0);
    this.pulses.set(0);
    clearTimeout(this.nextPulse);
    this.store.setGuildAccess({ sales: false, bank: false, crafters: false, requests: false, notes: false, players: false, loot: false, links: false, applications: false });
    this.loot.set(NO_LOOT);
    this.store.setGuildTimersOn(false);
  }

  // ---------- applying to join (no sign-in) ----------

  async loadOpenGuilds(): Promise<void> {
    if (!this.enabled || this.openGuilds()) return;
    try {
      this.openGuilds.set(await this.request<PublicGuild[]>('GET', '/public/guilds'));
    } catch {
      // The form says so when it's sent.
    }
  }

  apply(guildId: string, form: NewApplication): Promise<unknown> {
    return this.request('POST', `/public/guilds/${encodeURIComponent(guildId)}/apply`, form);
  }

  // ---------- requests ----------

  /** A request about your guild, e.g. guildRequest('GET', 'bank'). */
  guildRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
    const g = this.current();
    if (!g) return Promise.reject(new GuildError(401, 'signed-out', 'Please sign in again.'));
    return this.request<T>(method, `/api/guilds/${encodeURIComponent(g.id)}/${path}`, body);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = this.token();
    let res: Response;
    try {
      res = await fetch(this.api + path, {
        method,
        credentials: 'omit',
        cache: 'no-store',
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GuildError(0, 'unreachable', "The guild server can't be reached. Try again in a minute.");
    }
    if (res.ok) return (await res.json()) as T;
    const err = (await res.json().catch(() => null)) as ApiError | null;
    if (res.status === 401 && token && this.token() === token) {
      this.forget();
      this.problem.set('Your guild sign-in has ended. Please sign in again.');
    } else if (res.status === 403 && path.startsWith('/api/guilds/')) {
      void this.refreshMe(); // your rank may have changed
    }
    throw new GuildError(res.status, err?.error ?? 'server', err?.message ?? 'Something went wrong on the guild server.');
  }
}

/** A request's own id, so a double click or a retry is only counted once. */
export function newRequestId(): string {
  return randomText();
}

function randomText(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256(text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function read(storage: Storage, key: string): string {
  try {
    return storage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function write(storage: Storage, key: string, value: string): void {
  try {
    if (value) storage.setItem(key, value);
    else storage.removeItem(key);
  } catch {
    // Private mode: the sign-in lasts until the page is closed.
  }
}
