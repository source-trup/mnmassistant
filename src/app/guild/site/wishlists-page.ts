import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import type { CardData } from '../../item-card/card-data';
import { ItemCard } from '../../item-card/item-card';
import { ItemLookupService } from '../../item-card/item-lookup';
import { ItemTip } from '../../item-card/item-tip';
import { GuildMascot } from '../guild-mascot';
import { GuildReact } from '../loot-bits';
import { leaving } from '../own-tab';
import { WishlistsLogic, type WishForm } from '../wishlists-logic';
import { ItemIcon, SiteDialog, SiteToast } from './site-bits';

/** The guild's wishlists, as a page of the guild's site (it has no panel on the board). */
@Component({
  selector: 'app-wishlists-page',
  imports: [NgTemplateOutlet, GuildMascot, GuildReact, ItemCard, ItemIcon, ItemTip, SiteDialog, SiteToast],
  templateUrl: './wishlists-page.html',
  styleUrls: ['./site.scss', './wishlists-page.scss'],
  // The reaction picker closes on pressing anywhere else, or Escape.
  host: { '(document:click)': 'outside($event)', '(document:keydown.escape)': 'picking.set(null)' },
})
export class WishlistsPage extends WishlistsLogic {
  protected override readonly flashMs = 6000;
  private readonly lookup = inject(ItemLookupService);
  /** A suggested name was taken: they're put away until something else is typed. */
  protected readonly taken = signal(false);
  protected readonly suggestions = computed(() => {
    const f = this.form();
    return f && !this.taken() ? this.suggest(f.item).slice(0, 6) : [];
  });
  /** Where MnMdb says the item in the form comes from, unless that's what it says already. */
  protected readonly places = computed(() => {
    const f = this.form();
    if (!f || this.prices.status() !== 'ready') return [];
    return this.placesFor(f.item).filter((p) => p !== f.where.trim());
  });

  constructor() {
    super();
    // Leaving with something half written: the browser, or the site, asks first.
    const dirty = () => {
      const f = this.form();
      return (!!f && !f.editing && !!(f.item.trim() || f.where.trim() || f.note.trim())) || Object.values(this.drafts()).some((d) => !!d.trim());
    };
    const ask = (e: BeforeUnloadEvent) => dirty() && e.preventDefault();
    window.addEventListener('beforeunload', ask);
    leaving.unsaved = dirty;
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('beforeunload', ask);
      leaving.unsaved = () => false;
    });
  }

  protected start(): void {
    this.taken.set(false);
    this.openForm();
  }

  protected change(f: Parameters<WishlistsLogic['openForm']>[0]): void {
    this.taken.set(true);
    this.openForm(f);
  }

  protected typeItem(text: string): void {
    this.taken.set(false);
    this.set('item', text);
  }

  /** A suggested name: and where it drops, when that's known and nothing's been written there yet. */
  protected take(name: string): void {
    this.set('item', name);
    this.taken.set(true);
    const f = this.form();
    const places = this.placesFor(name);
    if (f && !f.where.trim() && places.length) this.set('where', places[0]);
  }

  protected outside(e: MouseEvent): void {
    if (this.picking() && !(e.target as Element | null)?.closest?.('.pick-at')) this.picking.set(null);
  }

  /** The item's card, with its stats: null when nothing knows the item. */
  protected card(item: string): CardData | null {
    const c = this.lookup.cardFor(item);
    return c.missing ? null : c;
  }

  protected icon(item: string): string | null {
    return this.prices.find(item)?.info?.icon ?? null;
  }

  protected sendLabel(f: WishForm): string {
    return f.editing ? 'Save the change' : 'Add to my wishlist';
  }
}
