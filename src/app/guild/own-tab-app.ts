import { Component, computed, effect, inject } from '@angular/core';
import { Backdrop } from '../art/backdrop';
import { ConfirmDialog } from '../confirm-dialog';
import { ItemEditor } from '../item-card/item-editor';
import { ItemTipLayer } from '../item-card/item-tip';
import type { GuildPanelKind } from '../models';
import { TrackerStore } from '../tracker.store';
import { GuildBankCard } from './guild-bank-card';
import { GuildCraftersCard } from './guild-crafters-card';
import { GuildMascot } from './guild-mascot';
import { GuildNotesCard } from './guild-notes-card';
import { GuildPlayersCard } from './guild-players-card';
import { GuildRequestsCard } from './guild-requests-card';
import { GuildSalesCard } from './guild-sales-card';
import { GuildService, PRETEND_RANKS } from './guild.service';
import { OWN_TAB, OWN_TAB_TITLE, tabHref } from './own-tab';

/**
 * The app as one guild panel filling a browser tab (see own-tab.ts). None of the board is here: no timers, no alerts,
 * and nothing of yours is saved (TrackerStore), so it can't get in the way of the board in another tab.
 */
@Component({
  selector: 'app-root',
  imports: [Backdrop, ConfirmDialog, ItemEditor, ItemTipLayer, GuildMascot, GuildSalesCard, GuildBankCard, GuildCraftersCard, GuildRequestsCard, GuildNotesCard, GuildPlayersCard],
  templateUrl: './own-tab-app.html',
  styleUrl: './own-tab-app.scss',
})
export class OwnTabApp {
  protected readonly guild = inject(GuildService);
  protected readonly store = inject(TrackerStore);
  protected readonly PANEL: GuildPanelKind = OWN_TAB!;
  protected readonly title = OWN_TAB_TITLE[this.PANEL];
  protected readonly pretendRanks = PRETEND_RANKS;
  protected readonly board = tabHref(null, location.search);

  protected readonly allowed = computed(() => this.store.guildAccess()[this.PANEL]);
  /** The guild's other panels, as real links: they can be opened in tabs of their own too. */
  protected readonly links = computed(() => {
    const access = this.store.guildAccess();
    return (Object.keys(OWN_TAB_TITLE) as GuildPanelKind[])
      .filter((k) => access[k])
      .map((k) => ({ kind: k, title: OWN_TAB_TITLE[k], href: tabHref(k, location.search), badge: k === 'requests' ? this.guild.openRequests() : k === 'players' ? this.guild.unreviewed() : 0 }));
  });

  constructor() {
    document.documentElement.classList.add('own-tab-page');
    effect(() => {
      const name = this.guild.current()?.name;
      document.title = name ? `${this.title} · ${name}` : `${this.title} · MnM Assistant`;
    });
    // "Request" in the Guild Bank's tab leads here with the item.
    const item = new URLSearchParams(location.search).get('item');
    if (item === null) return;
    history.replaceState(history.state, '', location.pathname + tabHref(this.PANEL, location.search) + location.hash);
    if (this.PANEL === 'requests') this.guild.requestDraft.set({ item: item.slice(0, 80) });
  }
}
