import { computed, signal } from '@angular/core';
import { GuildPanelBase } from './guild-panel';
import { tabHref } from './own-tab';
import type { DiscordPerson, MadeSignInLink, SignInLink, SignInLinkKind, SignInLinks } from './shared/types';

/** Making a link: who it's for. */
export interface LinkForm {
  /** discord: someone found in the Discord server. typed: someone not on Discord, named here. */
  kind: SignInLinkKind;
  search: string;
  /** Who the search found; null before there's enough to search for. */
  found: DiscordPerson[] | null;
  picked: DiscordPerson | null;
  name: string;
  roleId: string;
}

/** A link just made, to copy and send: it's shown this once. */
export interface MadeLink {
  name: string;
  url: string;
  /** It replaces one they had. */
  again: boolean;
  copied: '' | 'link' | 'message';
}

/** A name or rank being changed (someone not on Discord). */
export interface LinkEdit {
  id: string;
  name: string;
  roleId: string;
}

/**
 * Sign-in links, for members who can't sign in with Discord: what the Sign-in Links panel and the site's page share. Only
 * the leaders see it.
 */
export abstract class LinksLogic extends GuildPanelBase {
  protected readonly data = signal<SignInLinks | null>(null);
  protected readonly ranks = computed(() => this.data()?.ranks ?? []);
  protected readonly working = computed(() => (this.data()?.links ?? []).filter((l) => l.on));
  protected readonly off = computed(() => (this.data()?.links ?? []).filter((l) => !l.on));
  protected readonly form = signal<LinkForm | null>(null);
  protected readonly made = signal<MadeLink | null>(null);
  protected readonly editing = signal<LinkEdit | null>(null);
  /** What the leaders are called here. */
  protected readonly leaders = computed(() => this.guild.style()?.leaders ?? 'leaders');

  private searchTimer?: ReturnType<typeof setTimeout>;
  private searches = 0;

  constructor() {
    super('links');
  }

  protected async fetch(): Promise<void> {
    this.data.set(await this.guild.guildRequest<SignInLinks>('GET', 'links'));
  }

  // ---------- making one ----------

  protected startForm(kind: SignInLinkKind = 'discord'): void {
    this.formError.set('');
    this.made.set(null);
    this.editing.set(null);
    this.form.set({ kind, search: '', found: null, picked: null, name: '', roleId: this.ranks().at(-1)?.id ?? '' });
  }

  protected setForm<K extends keyof LinkForm>(key: K, value: LinkForm[K]): void {
    this.formError.set('');
    this.form.update((f) => f && { ...f, [key]: value });
  }

  /** Looks them up in the Discord server as they're typed. */
  protected find(text: string): void {
    this.form.update((f) => f && { ...f, search: text, picked: null });
    clearTimeout(this.searchTimer);
    const q = text.trim();
    if (q.length < 2) {
      this.form.update((f) => f && { ...f, found: null });
      return;
    }
    const n = ++this.searches;
    this.searchTimer = setTimeout(async () => {
      try {
        const found = await this.guild.guildRequest<DiscordPerson[]>('GET', `links/people?q=${encodeURIComponent(q)}`);
        if (n === this.searches) this.form.update((f) => f && { ...f, found });
      } catch (e) {
        if (n === this.searches) this.formError.set((e as Error).message);
      }
    }, 300);
  }

  protected pick(p: DiscordPerson): void {
    this.formError.set('');
    this.form.update((f) => f && { ...f, picked: p });
  }

  protected async make(): Promise<void> {
    const f = this.form();
    if (!f) return;
    let body: object;
    let name: string;
    if (f.kind === 'discord') {
      if (!f.picked) return this.formError.set('Type their name, then pick them from the list.');
      name = f.picked.name;
      body = { discordId: f.picked.discordId };
      if (f.picked.hasLink && !(await this.replacing(name))) return;
    } else {
      name = f.name.trim();
      if (!name) return this.formError.set('Type their name.');
      if (!f.roleId) return this.formError.set('Pick their rank.');
      body = { name, roleId: f.roleId };
    }
    let out: MadeSignInLink | null = null;
    if (await this.run(async () => void (out = await this.guild.guildRequest<MadeSignInLink>('POST', 'links', body)), this.formError)) {
      this.form.set(null);
      this.hand(out!, f.kind === 'discord' && !!f.picked?.hasLink);
    }
  }

  // ---------- one link ----------

  /** A new link for them: the old one stops working. */
  protected async renew(l: SignInLink): Promise<void> {
    if (l.on && !(await this.replacing(l.name))) return;
    let out: MadeSignInLink | null = null;
    if (await this.run(async () => void (out = await this.guild.guildRequest<MadeSignInLink>('POST', `links/${l.id}/new`)))) this.hand(out!, l.on);
  }

  protected async switchOff(l: SignInLink): Promise<void> {
    const ok = await this.confirm.ask(`Switch off ${l.name}'s link?`, "It stops working, and they're signed out wherever they used it. You can make them a new link any time.", 'Switch off');
    if (ok && (await this.run(() => this.guild.guildRequest('POST', `links/${l.id}/off`)))) this.show(`${l.name}'s link is switched off.`);
  }

  protected startEdit(l: SignInLink): void {
    this.formError.set('');
    this.editing.set({ id: l.id, name: l.name, roleId: l.rank?.id ?? '' });
  }

  protected setEdit<K extends keyof LinkEdit>(key: K, value: LinkEdit[K]): void {
    this.formError.set('');
    this.editing.update((e) => e && { ...e, [key]: value });
  }

  protected async saveEdit(): Promise<void> {
    const e = this.editing();
    if (!e) return;
    if (!e.name.trim()) return this.formError.set('Type their name.');
    if (await this.run(() => this.guild.guildRequest('PATCH', `links/${e.id}`, { name: e.name.trim(), roleId: e.roleId }), this.formError)) {
      this.editing.set(null);
      this.show('Saved.');
    }
  }

  // ---------- handing it over ----------

  /** The words to send them, link and all. */
  protected message(m: MadeLink): string {
    return [
      `Here's your sign-in link for ${this.guildName()}'s guild site:`,
      m.url,
      "Open it to sign in. You'll stay signed in on that device. If you're ever signed out, open the same link again.",
      "Keep it to yourself: anyone who has it can sign in as you.",
    ].join('\n\n');
  }

  protected async copy(what: 'link' | 'message'): Promise<void> {
    const m = this.made();
    if (!m) return;
    try {
      await navigator.clipboard.writeText(what === 'link' ? m.url : this.message(m));
      this.made.update((x) => x && { ...x, copied: what });
    } catch {
      this.show("It couldn't be copied here. Select the link and copy it yourself.");
    }
  }

  // ---------- saying things ----------

  protected kindText(l: SignInLink): string {
    return l.kind === 'discord' ? 'Their Discord account' : `${l.rank?.name ?? 'No rank'} · not on Discord`;
  }

  protected usedText(l: SignInLink): string {
    if (!l.on) return `Switched off ${this.day(l.changedAt)}`;
    const used = l.usedAt === null ? 'Not used yet' : `Last used ${this.day(l.usedAt)}`;
    return l.signedIn ? `${used} · signed in on ${l.signedIn === 1 ? '1 device' : `${l.signedIn} devices`}` : used;
  }

  protected rankName(id: string): string {
    return this.ranks().find((r) => r.id === id)?.name ?? '';
  }

  private replacing(name: string): Promise<boolean> {
    return this.confirm.ask(`A new link for ${name}?`, "Their old link stops working, and they're signed out wherever they used it. Send them the new one.", 'Make a new link', 'primary');
  }

  private hand(out: MadeSignInLink, again: boolean): void {
    const url = new URL(tabHref('home', location.search), location.origin + location.pathname);
    url.hash = `guild-link=${out.key}`;
    this.made.set({ name: out.link.name, url: url.toString(), again, copied: '' });
  }
}
