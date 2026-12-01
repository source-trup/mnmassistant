import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { GuildMascot } from '../guild-mascot';
import { SalesLogic, type SaleForm } from '../sales-logic';
import { eachCopper, exactCoin, parseCoin } from '../shared/money';
import type { Sale, SaleKind } from '../shared/types';
import { CoinInput, SiteDialog, SiteToast, Stepper } from './site-bits';
import { SiteWindow } from './site-window';

/** Guild members' sales and purchases, as a page of the guild's site. */
@Component({
  selector: 'app-sales-page',
  imports: [CoinInput, GuildMascot, NgTemplateOutlet, SiteDialog, SiteToast, Stepper],
  templateUrl: './sales-page.html',
  styleUrls: ['./site.scss', './site-shelf.scss', './sales-page.scss'],
})
export class SalesPage extends SalesLogic {
  protected readonly win = inject(SiteWindow);
  protected override readonly flashMs = 7000;
  protected override readonly priceWrong = 'How much was it? Put whole numbers in the boxes for the coins.';
  /** Where there's no room beside the list, the rest of the ways to find something are put away until asked for. */
  protected readonly finder = signal(false);
  /** The sale being looked at. */
  protected readonly chosen = signal('');
  /** A name from the suggestions was taken: they're put away until it's typed in again. */
  protected readonly taken = signal(false);

  protected readonly KINDS: { id: '' | SaleKind; label: string }[] = [
    { id: '', label: 'Sales and purchases' },
    { id: 'sold', label: 'Only what was sold' },
    { id: 'bought', label: 'Only what was bought' },
  ];
  protected readonly filtered = computed(() => !!(this.item().trim() || this.kind() || this.member() || this.removed()));
  protected readonly detail = computed(() => this.page()?.sales.find((s) => s.id === this.chosen()) ?? null);

  protected clear(): void {
    this.item.set('');
    this.kind.set('');
    this.member.set('');
    this.removed.set(false);
  }

  protected choose(id: string): void {
    this.history.set(null);
    this.chosen.set(id);
  }

  /** "Sold to Bob" */
  protected withWhom(s: Sale): string {
    return s.otherParty ? `${s.kind === 'sold' ? 'to' : 'from'} ${s.otherParty}` : '';
  }

  protected who(s: Sale): string {
    return s.member.id === this.myId() ? 'You' : s.member.name;
  }

  protected whenFull(s: Sale): string {
    return new Date(s.happenedAt).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  // ---------- entering ----------

  protected start(kind: SaleKind): void {
    this.taken.set(false);
    this.openForm();
    this.set('kind', kind);
  }

  protected change(s: Sale): void {
    this.taken.set(true);
    this.openForm(s);
  }

  protected typeItem(text: string): void {
    this.taken.set(false);
    this.set('item', text);
  }

  protected take(name: string): void {
    this.set('item', name);
    this.taken.set(true);
  }

  /** What's being entered, in a sentence; empty until there's enough of it. */
  protected readonly sentence = computed(() => {
    const f = this.form();
    const total = f ? parseCoin(f.total) : null;
    const n = Number(f?.quantity);
    if (!f?.item.trim() || total === null || !Number.isInteger(n) || n < 1) return '';
    const who = !this.canEdit() || f.memberId === this.myId() ? 'You' : (this.members().find((m) => m.id === f.memberId)?.name ?? 'They');
    return `${who} ${f.kind} ${n} × ${f.item.trim()} for ${exactCoin(total)}${n > 1 ? `, which is ${exactCoin(eachCopper(total, n))} each` : ''}.`;
  });

  protected heading(f: SaleForm): string {
    return f.editing ? 'Change this entry' : f.kind === 'sold' ? 'I sold something' : 'I bought something';
  }

  protected override savedText(f: SaleForm): string {
    return f.editing ? '✓ Saved.' : `✓ Entered: ${f.kind} ${f.quantity} × ${f.item.trim()}.`;
  }

  protected async takeBack(s: Sale): Promise<void> {
    if (!(await this.confirm.ask('Take back this entry?', `Your ${s.quantity} × ${s.item} for ${exactCoin(s.totalCopper)} will be taken off the list.`, 'Yes, take it back'))) return;
    await this.undo(s);
  }
}
