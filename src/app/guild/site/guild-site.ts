import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { ConfirmDialog } from '../../confirm-dialog';
import { ConfirmService } from '../../confirm.service';
import { ItemEditor } from '../../item-card/item-editor';
import { ItemTipLayer, ItemTipService } from '../../item-card/item-tip';
import { TrackerStore } from '../../tracker.store';
import { GuildMascot } from '../guild-mascot';
import { GuildService, PRETEND_RANKS } from '../guild.service';
import { GuildActivity } from '../guild-activity.service';
import { OWN_TAB, leaving, panelOf, tabHref, type SiteKind } from '../own-tab';
import { BankPage } from './bank-page';
import { SalesPage } from './sales-page';
import { CraftersPage } from './crafters-page';
import { HomePage } from './home-page';
import { NotesPage } from './notes-page';
import { PlayersPage } from './players-page';
import { LootPage } from './loot-page';
import { AdminPage } from './admin-page';
import { ApplyPage } from './apply-page';
import { WishlistsPage } from './wishlists-page';
import { SiteClock } from './site-clock';
import { SiteDialog, SiteToast } from './site-bits';
import { SITE_PAGES, pageOf } from './site-pages';
import { SiteWindow, TEXT_SIZES } from './site-window';

/**
 * The guild's own site: one page at a time, each filling the window, made to be easy to read and hard to get wrong. It
 * shares all that the panels on the board do (see bank-logic and the like); only the looks are its own. None of the board
 * is here: no timers, no alerts, and nothing of yours is saved (TrackerStore), so it can't get in the way of the board in
 * another tab. Pages not made for it yet show their panel.
 */
@Component({
  selector: 'app-root',
  imports: [ConfirmDialog, ItemEditor, ItemTipLayer, GuildMascot, SiteClock, SiteDialog, SiteToast, NgTemplateOutlet, HomePage, BankPage, SalesPage, CraftersPage, NotesPage, PlayersPage, LootPage, AdminPage, ApplyPage, WishlistsPage],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-site.html',
  styleUrl: './guild-site.scss',
})
export class GuildSite {
  protected readonly guild = inject(GuildService);
  protected readonly store = inject(TrackerStore);
  private readonly confirm = inject(ConfirmService);
  private readonly tips = inject(ItemTipService);
  protected readonly news = inject(GuildActivity);
  protected readonly pretendRanks = PRETEND_RANKS;
  protected readonly board = tabHref(null, location.search);
  protected readonly win = inject(SiteWindow);
  protected readonly SIZES = TEXT_SIZES;
  /** A phone's menu, opened up. */
  protected readonly menu = signal(false);

  protected readonly kind = signal<SiteKind>(OWN_TAB!);
  protected readonly page = computed(() => pageOf(this.kind()));

  /** The guild's name, before signing in too (there's only the one to apply to). */
  protected readonly guildName = computed(() => this.guild.current()?.name ?? this.guild.openGuilds()?.[0]?.name ?? 'MnM Assistant');

  protected readonly allowed = computed(() => this.mayOpen(this.page().kind));
  protected readonly links = computed(() =>
    // Applying is along the top only for someone not signed in.
    SITE_PAGES.filter((p) => this.mayOpen(p.kind) && (p.kind !== 'apply' || !this.guild.signedIn())).map((p) => ({
      ...p,
      href: tabHref(p.kind, location.search),
      badge: p.kind === 'home' ? this.news.fresh() : p.kind === 'bank' ? this.guild.openRequests() : p.kind === 'players' ? this.guild.unreviewed() : p.kind === 'loot' ? this.lootBadge() : p.kind === 'applications' ? this.guild.applications() : 0,
      badgeHint: p.kind === 'home' ? 'new' : p.kind === 'bank' ? 'waiting for an answer' : p.kind === 'loot' ? (this.guild.loot().choose ? 'waiting for you to pick' : 'open to roll for') : p.kind === 'applications' ? 'waiting' : 'to review',
    })),
  );

  /** Yours to pick, or else what's open to roll for. */
  private lootBadge(): number {
    const l = this.guild.loot();
    return l.choose || l.open;
  }

  /** Along the top: Home is the guild's name and picture instead. */
  protected readonly navLinks = computed(() => this.links().filter((l) => l.kind !== 'home'));
  protected readonly homeHref = location.pathname + tabHref('home', location.search);

  /** Everything waiting, for a phone's menu button. */
  protected readonly waiting = computed(() => this.links().reduce((n, l) => n + (l.kind === 'home' ? 0 : l.badge), 0));

  constructor() {
    document.documentElement.classList.add('own-tab-page');
    if (!this.guild.signedIn()) void this.guild.loadOpenGuilds();
    effect(() => {
      document.title = `${this.page().title} · ${this.guildName()}`;
    });
    // The guild's own icon on its tab, if it has one; the app keeps its usual one.
    effect(() => {
      const icon = this.guild.style()?.icon;
      const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!link) return;
      link.type = icon ? 'image/png' : 'image/svg+xml';
      link.href = icon ?? 'favicon.svg';
    });
    // Back and Forward.
    const back = () => void this.wentBack();
    window.addEventListener('popstate', back);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('popstate', back));
  }

  private mayOpen(kind: SiteKind): boolean {
    const access = this.store.guildAccess();
    if (kind === 'apply') return this.guild.enabled;
    if (kind === 'wishlists') return this.guild.can('wishlist.use');
    if (kind === 'applications' || kind === 'links') return access.applications || access.links;
    return kind === 'home' ? Object.values(access).some(Boolean) || this.guild.can('wishlist.use') : access[kind];
  }

  private href(kind: SiteKind): string {
    return location.pathname + tabHref(kind, location.search);
  }

  /** A link along the top: the page changes here, unless it's meant for another tab or something would be lost. */
  protected follow(e: MouseEvent, kind: SiteKind): void {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (leaving.unsaved()) return; // a real link, so the browser asks first
    e.preventDefault();
    this.open(kind);
  }

  /** Shows a page, or another part of this one, with an address of its own. */
  protected open(kind: SiteKind): void {
    if (kind === this.kind()) return;
    history.pushState(null, '', this.href(kind));
    this.show(kind);
  }

  private show(kind: SiteKind): void {
    this.tips.release();
    this.menu.set(false);
    if (pageOf(kind) !== this.page()) this.win.toTop();
    this.kind.set(kind);
  }

  private async wentBack(): Promise<void> {
    const to = panelOf(location.search);
    if (!to) return location.reload(); // the board
    if (leaving.unsaved() && pageOf(to) !== this.page()) {
      history.pushState(null, '', this.href(this.kind()));
      if (!(await this.confirm.ask('Leave this page?', "What you were writing hasn't been saved, and would be lost.", 'Leave'))) return;
      history.replaceState(null, '', this.href(to));
    }
    this.show(to);
  }

  protected async signOut(): Promise<void> {
    this.menu.set(false);
    const back = this.guild.viaLink() ? "You'll need your sign-in link to come back." : "You'll need to sign in with Discord again to come back.";
    if (await this.confirm.ask('Sign out?', back, 'Sign out', 'primary')) await this.guild.signOut();
  }
}
