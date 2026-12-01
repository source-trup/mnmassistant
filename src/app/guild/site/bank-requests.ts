import { Component, computed, input } from '@angular/core';
import { ItemTip } from '../../item-card/item-tip';
import { summary } from '../bank-ledger';
import { GuildMascot } from '../guild-mascot';
import { RequestsLogic, type RequestForm } from '../requests-logic';
import type { BankRequest } from '../shared/types';
import { ItemIcon, SiteDialog, SiteToast, Stepper } from './site-bits';

const SHOWN = 60;

/**
 * Asking for things from the bank, as part of the bank's page: the Requests list when it's shown, and the dialogs for asking
 * and answering whichever part of the page is.
 */
@Component({
  selector: 'app-bank-requests',
  imports: [GuildMascot, ItemIcon, ItemTip, SiteDialog, SiteToast, Stepper],
  templateUrl: './bank-requests.html',
  styleUrls: ['./site.scss', './bank-requests.scss'],
})
export class BankRequests extends RequestsLogic {
  /** Whether the list is what's being looked at. */
  readonly listed = input(false);
  protected override readonly flashMs = 7000;

  protected readonly waiting = computed(() => (this.requests() ?? []).filter((r) => r.status === 'open'));
  protected readonly answered = computed(() => (this.requests() ?? []).filter((r) => r.status !== 'open').slice(0, SHOWN));
  /** The one being answered. */
  protected readonly answering = computed(() => {
    const a = this.answer();
    return a ? ((this.requests() ?? []).find((r) => r.id === a.id) ?? null) : null;
  });

  protected override async fetch(): Promise<void> {
    if (this.guild.can('requests.add')) await super.fetch();
  }

  /** Your own that are waiting, for an item. */
  mineFor(item: string): BankRequest[] {
    const k = item.toLowerCase();
    return this.waiting().filter((r) => r.member.id === this.myId() && r.item.toLowerCase() === k);
  }

  protected facts(item: string) {
    return this.rows().get(item)?.facts ?? null;
  }

  protected does(item: string): string {
    return summary(this.facts(item));
  }

  protected readonly STATUS: Record<BankRequest['status'], string> = { open: 'Waiting', approved: 'Approved', declined: 'Declined', cancelled: 'Cancelled' };

  /** Who answers, the way the guild would say it. */
  protected readonly answerers = computed(() => this.guild.style()?.reviewers ?? 'One of the guild’s officers');

  ask(item = ''): void {
    this.openForm(item);
  }

  protected override savedText(f: RequestForm): string {
    return `✓ Your request for ${f.count} × ${f.item} has been sent.`;
  }

  protected async takeBack(r: BankRequest): Promise<void> {
    if (!(await this.confirm.ask('Cancel this request?', `You'll no longer be asking for ${r.count} × ${r.item}.`, 'Yes, cancel it'))) return;
    await this.cancel(r);
  }

  /** What the answer will do, in a sentence. */
  protected outcome(r: BankRequest): string {
    const a = this.answer()!;
    if (a.decision === 'declined') return `${r.member.name} will see that the request was declined.`;
    const from = this.places(r.item).find((p) => p.id === a.locationId);
    const n = Number(a.count);
    if (!from) return 'The request will be marked approved. The bank’s counts won’t change.';
    if (!Number.isInteger(n) || n < 1) return 'How many? A whole number, 1 or more.';
    if (n > from.count) return `${from.name} only has ${from.count}.`;
    return `${from.name} will go from ${from.count} to ${from.count - n}.`;
  }
}
