import { Component, DestroyRef, effect, inject, untracked } from '@angular/core';
import { ItemTip } from '../../item-card/item-tip';
import { GuildMascot } from '../guild-mascot';
import { GuildReact, LootDice } from '../loot-bits';
import { LootLogic } from '../loot-logic';
import { leaving } from '../own-tab';
import { SiteDialog, SiteToast, Stepper } from './site-bits';
import { SiteWindow } from './site-window';

/**
 * The guild's loot rolls, as a page of its site: what's open to roll for, big and plain; one giveaway's items beside the
 * one you're rolling for; and, once it's over, who won and the fun of it.
 */
@Component({
  selector: 'app-loot-page',
  imports: [GuildMascot, GuildReact, LootDice, ItemTip, SiteDialog, SiteToast, Stepper],
  templateUrl: './loot-page.html',
  styleUrls: ['./site.scss', './loot-page.scss'],
})
export class LootPage extends LootLogic {
  protected override readonly flashMs = 7000;
  protected readonly win = inject(SiteWindow);

  constructor() {
    super();
    // With room beside the list, an item is always showing.
    effect(() => {
      const s = this.set();
      if (s && this.win.roomy() && !untracked(this.itemId) && s.list.length) untracked(() => this.itemId.set(s.list[0].id));
    });
    // The address says which one is open, so it can be bookmarked or shared.
    effect(() => {
      const id = this.openId();
      const q = new URLSearchParams(location.search);
      if ((q.get('loot') ?? null) === id) return;
      if (id) q.set('loot', id);
      else q.delete('loot');
      history.replaceState(history.state, '', `${location.pathname}?${q}`);
    });
    // Leaving with a giveaway half set up: the browser, or the site, asks first.
    const dirty = () => !!this.form()?.items.length || !!this.form()?.name.trim();
    const ask = (e: BeforeUnloadEvent) => dirty() && e.preventDefault();
    window.addEventListener('beforeunload', ask);
    leaving.unsaved = dirty;
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('beforeunload', ask);
      leaving.unsaved = () => false;
    });
  }

  protected override openSet(id: string | null): void {
    super.openSet(id);
    this.win.toTop();
  }

  protected winnerNamesOf(i: { rolls: { member: { id: string; name: string } }[] }, ids: string[]): string {
    return ids.map((m) => (m === this.myId() ? 'you' : (i.rolls.find((r) => r.member.id === m)?.member.name ?? ''))).join(', ');
  }

  /** Who an item waits for. */
  protected waitText(i: { waiting: string[]; rolls: { member: { id: string; name: string } }[] }): string {
    if (i.waiting.includes(this.myId())) return 'you came out on top for more than one item. Pick the one you want, above.';
    const names = this.winnerNamesOf(i, i.waiting);
    return `${names} came out on top for more than one item, and ${i.waiting.length === 1 ? 'is' : 'are'} picking which.`;
  }

  protected countText(n: number, one: string, many = `${one}s`): string {
    return `${n} ${n === 1 ? one : many}`;
  }
}
