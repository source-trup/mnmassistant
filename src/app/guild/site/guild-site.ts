import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { ConfirmDialog } from '../../confirm-dialog';
import { ConfirmService } from '../../confirm.service';
import { ItemEditor } from '../../item-card/item-editor';
import { ItemTipLayer, ItemTipService } from '../../item-card/item-tip';
import type { GuildPanelKind } from '../../models';
import { TrackerStore } from '../../tracker.store';
import { GuildCraftersCard } from '../guild-crafters-card';
import { GuildMascot } from '../guild-mascot';
import { GuildNotesCard } from '../guild-notes-card';
import { GuildPlayersCard } from '../guild-players-card';
import { GuildSalesCard } from '../guild-sales-card';
import { GuildService, PRETEND_RANKS } from '../guild.service';
import { OWN_TAB, leaving, panelOf, tabHref } from '../own-tab';
import { BankPage } from './bank-page';
import { SiteClock } from './site-clock';
import { SITE_PAGES, TEXT_SIZES, pageOf, saveTextSize, savedTextSize, type TextSize } from './site-pages';

/**
 * The guild's own site: one page at a time, each filling the window, made to be easy to read and hard to get wrong. It
 * shares all that the panels on the board do (see bank-logic and the like); only the looks are its own. None of the board
 * is here: no timers, no alerts, and nothing of yours is saved (TrackerStore), so it can't get in the way of the board in
 * another tab. Pages not made for it yet show their panel.
 */
@Component({
  selector: 'app-root',
  imports: [ConfirmDialog, ItemEditor, ItemTipLayer, GuildMascot, SiteClock, BankPage, GuildSalesCard, GuildCraftersCard, GuildNotesCard, GuildPlayersCard],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-site.html',
  styleUrl: './guild-site.scss',
})
export class GuildSite {
  protected readonly guild = inject(GuildService);
  protected readonly store = inject(TrackerStore);
  private readonly confirm = inject(ConfirmService);
  private readonly tips = inject(ItemTipService);
  protected readonly pretendRanks = PRETEND_RANKS;
  protected readonly board = tabHref(null, location.search);
  protected readonly SIZES = TEXT_SIZES;

  protected readonly kind = signal<GuildPanelKind>(OWN_TAB!);
  protected readonly page = computed(() => pageOf(this.kind()));
  protected readonly size = signal<TextSize>(savedTextSize());

  protected readonly allowed = computed(() => this.mayOpen(this.page().kind));
  protected readonly links = computed(() =>
    SITE_PAGES.filter((p) => this.mayOpen(p.kind)).map((p) => ({
      ...p,
      href: tabHref(p.kind, location.search),
      badge: p.kind === 'bank' ? this.guild.openRequests() : p.kind === 'players' ? this.guild.unreviewed() : 0,
      badgeHint: p.kind === 'bank' ? 'waiting for an answer' : 'to review',
    })),
  );

  constructor() {
    const root = document.documentElement;
    root.classList.add('own-tab-page');
    effect(() => root.style.setProperty('--site-text', `${TEXT_SIZES.find((s) => s.id === this.size())!.px}px`));
    effect(() => {
      document.title = `${this.page().title} · ${this.guild.current()?.name ?? 'MnM Assistant'}`;
    });
    // Back and Forward.
    const back = () => void this.wentBack();
    window.addEventListener('popstate', back);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('popstate', back));
  }

  private mayOpen(kind: GuildPanelKind): boolean {
    return this.store.guildAccess()[kind];
  }

  private href(kind: GuildPanelKind): string {
    return location.pathname + tabHref(kind, location.search);
  }

  /** A link along the top: the page changes here, unless it's meant for another tab or something would be lost. */
  protected follow(e: MouseEvent, kind: GuildPanelKind): void {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (leaving.unsaved()) return; // a real link, so the browser asks first
    e.preventDefault();
    this.open(kind);
  }

  /** Shows a page, or another part of this one, with an address of its own. */
  protected open(kind: GuildPanelKind): void {
    if (kind === this.kind()) return;
    history.pushState(null, '', this.href(kind));
    this.show(kind);
  }

  private show(kind: GuildPanelKind): void {
    this.tips.release();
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

  protected setSize(id: TextSize): void {
    this.size.set(id);
    saveTextSize(id);
  }

  protected async signOut(): Promise<void> {
    if (await this.confirm.ask('Sign out?', "You'll need to sign in with Discord again to come back.", 'Sign out', 'primary')) await this.guild.signOut();
  }
}
