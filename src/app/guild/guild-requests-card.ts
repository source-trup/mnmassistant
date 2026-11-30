import { Component, computed, effect, signal, untracked } from '@angular/core';
import { GuildMascot } from './guild-mascot';
import { GuildPanelBase } from './guild-panel';
import { newRequestId } from './guild.service';
import type { Bank, BankRequest } from './shared/types';

interface Form {
  requestId: string;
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
  imports: [GuildMascot],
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
  protected readonly suggestions = computed(() => {
    const typed = this.form()?.item ?? '';
    const q = typed.trim().toLowerCase();
    // What the bank has comes first.
    const inBank = q.length < 2 ? [] : [...new Set((this.bank()?.stock ?? []).map((s) => s.item))].filter((n) => n.toLowerCase().includes(q) && n.toLowerCase() !== q);
    return [...new Set([...inBank, ...this.suggest(typed)])].slice(0, 12);
  });

  constructor() {
    super('requests');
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
    void this.loadItems();
    this.formError.set('');
    this.form.set({ requestId: newRequestId(), item, count: '1', note: '' });
  }

  protected set<K extends keyof Form>(key: K, value: Form[K]): void {
    this.form.update((f) => f && { ...f, [key]: value });
  }

  protected async save(): Promise<void> {
    const f = this.form();
    if (!f) return;
    const count = Number(f.count);
    if (!f.item.trim()) return this.formError.set('Which item?');
    if (!Number.isInteger(count) || count < 1) return this.formError.set('How many? A whole number, 1 or more.');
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
