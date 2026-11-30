import { Component, computed, effect, signal, untracked } from '@angular/core';
import { ItemTip } from '../item-card/item-tip';
import { bankCard, ledgerOf } from './bank-ledger';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { GuildPanelBase } from './guild-panel';
import { newRequestId } from './guild.service';
import type { Bank, BankRequest } from './shared/types';

interface Form {
  requestId: string;
  /** What's being looked for in the bank, until one is picked. */
  find: string;
  item: string;
  count: string;
  note: string;
}

interface Answer {
  id: string;
  decision: 'approved' | 'declined';
  reply: string;
  /** Where to take it from; empty: don't record a withdrawal. */
  locationId: string;
  count: string;
}

/** Asking for things from the guild bank. Officers see everyone's and answer them; others see their own. */
@Component({
  selector: 'app-guild-requests-card',
  imports: [GuildHeadButtons, GuildMascot, ItemTip],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-requests-card.html',
  styleUrl: './guild-card.scss',
})
export class GuildRequestsCard extends GuildPanelBase {
  protected readonly requests = signal<BankRequest[] | null>(null);
  protected readonly bank = signal<Bank | null>(null);
  protected readonly view = signal<'open' | 'all'>('open');
  protected readonly form = signal<Form | null>(null);
  protected readonly answer = signal<Answer | null>(null);

  protected readonly canDecide = computed(() => this.guild.can('requests.manage'));
  protected readonly shown = computed(() => (this.requests() ?? []).filter((r) => this.view() === 'all' || r.status === 'open'));
  protected readonly openCount = computed(() => (this.requests() ?? []).filter((r) => r.status === 'open').length);
  /** What the bank has, and how many, by item. */
  protected readonly stock = computed(() => {
    const totals = new Map<string, number>();
    for (const s of this.bank()?.stock ?? []) totals.set(s.item, (totals.get(s.item) ?? 0) + s.count);
    return [...totals].map(([item, count]) => ({ item, count }));
  });
  private readonly cards = computed(() => new Map((this.bank() ? ledgerOf(this.bank()!) : []).map((r) => [r.item, bankCard(r)])));
  protected card(item: string) {
    return this.cards().get(item);
  }
  /** Those matching what's typed. */
  protected readonly choices = computed(() => {
    const q = this.form()?.find.trim().toLowerCase() ?? '';
    return this.stock().filter((s) => s.item.toLowerCase().includes(q));
  });

  constructor() {
    super('requests');
    // What can be asked for changes with the bank.
    let first = true;
    effect(() => {
      this.guild.rev('bank');
      if (!first) untracked(() => void this.load());
      first = false;
    });
    // "Request" was pressed on an item in the bank.
    effect(() => {
      const draft = this.guild.requestDraft();
      if (!draft) return;
      untracked(() => {
        this.openForm(draft.item);
        this.guild.requestDraft.set(null);
      });
    });
  }

  protected async fetch(): Promise<void> {
    const [requests, bank] = await Promise.all([
      this.guild.guildRequest<BankRequest[]>('GET', 'requests'),
      this.guild.can('bank.view') ? this.guild.guildRequest<Bank>('GET', 'bank') : Promise.resolve(null),
    ]);
    this.requests.set(requests);
    this.bank.set(bank);
  }

  /** Where the bank has an item, and how many. */
  protected places(item: string): { id: string; name: string; count: number }[] {
    const b = this.bank();
    const k = item.toLowerCase();
    const names = new Map((b?.locations ?? []).map((l) => [l.id, l.name]));
    return (b?.stock ?? []).filter((s) => s.item.toLowerCase() === k).map((s) => ({ id: s.locationId, name: names.get(s.locationId) ?? '?', count: s.count }));
  }

  protected inBank(item: string): number {
    return this.places(item).reduce((n, p) => n + p.count, 0);
  }

  protected openForm(item = ''): void {
    this.formError.set('');
    this.form.set({ requestId: newRequestId(), find: '', item, count: '1', note: '' });
  }

  /** Picks what to ask for. */
  protected pick(item: string): void {
    this.formError.set('');
    this.form.update((f) => f && { ...f, item, find: '' });
  }

  /** Enter in the search: the one that's left, or the one typed in full. */
  protected pickTyped(): void {
    const q = this.form()?.find.trim().toLowerCase();
    const all = this.choices();
    const one = all.length === 1 ? all[0] : all.find((s) => s.item.toLowerCase() === q);
    if (q && one) this.pick(one.item);
  }

  protected set<K extends keyof Form>(key: K, value: Form[K]): void {
    this.form.update((f) => f && { ...f, [key]: value });
  }

  protected async save(): Promise<void> {
    const f = this.form();
    if (!f) return;
    const count = Number(f.count);
    const has = this.inBank(f.item);
    if (!f.item) return this.formError.set('Pick something the bank has.');
    if (!has) return this.formError.set(`The bank has no ${f.item} any more.`);
    if (!Number.isInteger(count) || count < 1) return this.formError.set('How many? A whole number, 1 or more.');
    if (count > has) return this.formError.set(`The bank only has ${has}.`);
    await this.run(async () => {
      await this.guild.guildRequest('POST', 'requests', { requestId: f.requestId, item: f.item, count, note: f.note });
      this.form.set(null);
      this.show('Requested');
    }, this.formError);
  }

  protected async cancel(r: BankRequest): Promise<void> {
    await this.run(async () => {
      await this.guild.guildRequest('POST', `requests/${r.id}/cancel`);
      this.show('Cancelled');
    });
  }

  protected openAnswer(r: BankRequest, decision: Answer['decision']): void {
    this.formError.set('');
    const from = this.places(r.item).sort((a, b) => b.count - a.count)[0];
    this.answer.set({ id: r.id, decision, reply: '', locationId: from?.id ?? '', count: String(from ? Math.min(r.count, from.count) : r.count) });
  }

  protected setAnswer<K extends keyof Answer>(key: K, value: Answer[K]): void {
    this.answer.update((a) => a && { ...a, [key]: value });
  }

  protected async sendAnswer(): Promise<void> {
    const a = this.answer();
    if (!a) return;
    const count = Number(a.count);
    const take = a.decision === 'approved' && a.locationId;
    if (take && (!Number.isInteger(count) || count < 1)) return this.formError.set('How many? A whole number, 1 or more.');
    await this.run(async () => {
      await this.guild.guildRequest('POST', `requests/${a.id}/decide`, { decision: a.decision, reply: a.reply, ...(take ? { locationId: a.locationId, count } : {}) });
      this.answer.set(null);
      this.show(a.decision === 'approved' ? 'Approved' : 'Declined');
    }, this.formError);
  }
}
