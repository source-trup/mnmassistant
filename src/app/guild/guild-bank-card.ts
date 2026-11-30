import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ConfirmService } from '../confirm.service';
import { PriceService } from '../prices/price.service';
import { TrackerStore } from '../tracker.store';
import { GuildMascot } from './guild-mascot';
import { GuildError, GuildService, newRequestId } from './guild.service';
import { LIMITS, type Bank, type BankAction, type BankLocation, type BankMove, type BankMovesPage } from './shared/types';

interface Form {
  requestId: string;
  action: BankAction;
  item: string;
  count: string;
  locationId: string;
  toLocationId: string;
  reason: string;
  /** For "set": the count that was showing when the form was opened. */
  expected: number | null;
}

interface Row {
  item: string;
  total: number;
  places: { locationId: string; name: string; count: number }[];
}

/** The guild bank: what it holds and where, its permanent history, and (for officers) every change to it. */
@Component({
  selector: 'app-guild-bank-card',
  imports: [GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-bank-card.html',
  styleUrl: './guild-card.scss',
})
export class GuildBankCard {
  protected readonly store = inject(TrackerStore);
  protected readonly guild = inject(GuildService);
  private readonly prices = inject(PriceService);
  private readonly confirm = inject(ConfirmService);
  protected readonly LIMITS = LIMITS;
  protected readonly ACTIONS: { id: BankAction; label: string; hint: string }[] = [
    { id: 'add', label: 'Add', hint: 'Put items in' },
    { id: 'remove', label: 'Take out', hint: 'Take items out' },
    { id: 'move', label: 'Move', hint: 'From one location to another' },
    { id: 'set', label: 'Correct', hint: 'Set the count to what is really there' },
  ];

  protected readonly tab = signal<'stock' | 'history' | 'places'>('stock');
  protected readonly bank = signal<Bank | null>(null);
  protected readonly moves = signal<BankMovesPage | null>(null);
  private readonly items = signal<string[]>([]);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly flash = signal('');

  protected readonly search = signal('');
  protected readonly place = signal('');
  protected readonly form = signal<Form | null>(null);
  protected readonly formError = signal('');
  protected readonly renaming = signal<string | null>(null);

  protected readonly canEdit = computed(() => this.guild.can('bank.edit'));

  protected readonly rows = computed<Row[]>(() => {
    const b = this.bank();
    if (!b) return [];
    const names = new Map(b.locations.map((l) => [l.id, l.name]));
    const q = this.search().trim().toLowerCase();
    const out = new Map<string, Row>();
    for (const s of b.stock) {
      if ((this.place() && s.locationId !== this.place()) || (q && !s.item.toLowerCase().includes(q))) continue;
      const row = out.get(s.item) ?? { item: s.item, total: 0, places: [] };
      row.total += s.count;
      row.places.push({ locationId: s.locationId, name: names.get(s.locationId) ?? '?', count: s.count });
      out.set(s.item, row);
    }
    return [...out.values()];
  });

  /** How many of the form's item are at its location now. */
  protected readonly there = computed(() => {
    const f = this.form();
    if (!f) return 0;
    return this.countOf(f.item, f.locationId);
  });

  protected readonly suggestions = computed(() => {
    const f = this.form();
    const q = (f?.item ?? '').trim().toLowerCase();
    if (!f || q.length < 2) return [];
    // Taking out or moving only makes sense for what's there.
    const from = f.action === 'remove' || f.action === 'move' ? (this.bank()?.stock ?? []).map((s) => s.item) : [...this.items(), ...this.prices.names()];
    const all = new Map<string, string>();
    for (const n of from) if (!all.has(n.toLowerCase())) all.set(n.toLowerCase(), n);
    const hits = [...all].filter(([k]) => k.includes(q) && k !== q);
    return hits.sort(([a], [b]) => Number(b.startsWith(q)) - Number(a.startsWith(q))).slice(0, 12).map(([, n]) => n);
  });

  private seq = 0;
  private paged = false;
  private timer?: ReturnType<typeof setTimeout>;
  private flashTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    effect((onCleanup) => {
      this.guild.guildId();
      const history = this.tab() === 'history';
      // Searching the history asks the server; searching what's there doesn't.
      const typed = history && this.search();
      if (history) this.place();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => untracked(() => void this.load()), typed ? 250 : 0);
      onCleanup(() => clearTimeout(this.timer));
    });
    // Refreshes by itself, unless "Show more" was used: that would fold the list back up.
    effect(() => {
      if (this.guild.rev('bank')) untracked(() => this.paged || void this.load());
    });
  }

  protected async load(append = false): Promise<void> {
    if (!this.guild.current()) return;
    const n = ++this.seq;
    this.paged = append;
    try {
      if (this.tab() === 'history') {
        const q = new URLSearchParams();
        if (this.search().trim()) q.set('item', this.search().trim());
        if (this.place()) q.set('location', this.place());
        const before = this.moves();
        if (append && before?.next) q.set('cursor', String(before.next));
        const page = await this.guild.guildRequest<BankMovesPage>('GET', `bank/moves?${q}`);
        if (n !== this.seq) return;
        this.moves.set(append && before ? { ...page, moves: [...before.moves, ...page.moves] } : page);
      }
      if (!append) {
        const [bank, items] = await Promise.all([this.guild.guildRequest<Bank>('GET', 'bank'), this.guild.guildRequest<string[]>('GET', 'items')]);
        if (n !== this.seq) return;
        this.bank.set(bank);
        this.items.set(items);
      }
      this.error.set('');
    } catch (e) {
      if (n === this.seq) this.error.set((e as Error).message);
    }
  }

  // ---------- changes ----------

  protected openForm(action: BankAction = 'add', item = '', locationId = ''): void {
    void this.prices.load();
    this.formError.set('');
    const first = this.bank()?.locations[0]?.id ?? '';
    const from = locationId || this.place() || first;
    const count = this.countOf(item, from);
    this.form.set({ requestId: newRequestId(), action, item, count: action === 'set' ? String(count) : '1', locationId: from, toLocationId: '', reason: '', expected: action === 'set' ? count : null });
  }

  protected set<K extends keyof Form>(key: K, value: Form[K]): void {
    this.form.update((f) => {
      if (!f) return f;
      const next = { ...f, [key]: value };
      // "Correct" remembers the count being corrected, so a change made meanwhile isn't overwritten.
      if (key === 'action' || key === 'item' || key === 'locationId') next.expected = next.action === 'set' ? this.countOf(next.item, next.locationId) : null;
      if (key === 'action' && value === 'set') next.count = String(next.expected ?? 0);
      return next;
    });
  }

  protected async save(): Promise<void> {
    const f = this.form();
    if (!f || this.busy()) return;
    const count = Number(f.count);
    if (!f.item.trim()) return this.formError.set('Which item?');
    if (!Number.isInteger(count) || f.count.trim() === '' || count < (f.action === 'set' ? 0 : 1)) return this.formError.set('How many? A whole number.');
    if (!f.locationId) return this.formError.set('Add a location first.');
    if (f.action === 'move' && !f.toLocationId) return this.formError.set('Move it where?');
    await this.run(async () => {
      await this.guild.guildRequest('POST', 'bank/moves', {
        requestId: f.requestId,
        action: f.action,
        item: f.item,
        count,
        locationId: f.locationId,
        reason: f.reason,
        ...(f.action === 'move' ? { toLocationId: f.toLocationId } : {}),
        ...(f.expected === null ? {} : { expected: f.expected }),
      });
      this.form.set(null);
      this.show('Saved');
    }, this.formError);
  }

  /** Opens the Requests panel with this item filled in. */
  protected request(item: string): void {
    this.guild.requestDraft.set({ item });
    this.store.openGuildPanel('requests');
  }

  protected async addPlace(input: HTMLInputElement): Promise<void> {
    const name = input.value.trim();
    if (!name) return;
    await this.run(async () => {
      await this.guild.guildRequest('POST', 'bank/locations', { name });
      input.value = '';
      this.show('Added');
    });
  }

  protected async renamePlace(l: BankLocation, name: string): Promise<void> {
    if (this.renaming() !== l.id) return;
    this.renaming.set(null);
    if (!name.trim() || name.trim() === l.name) return;
    await this.run(async () => {
      await this.guild.guildRequest('PATCH', `bank/locations/${l.id}`, { name });
    });
  }

  protected async removePlace(l: BankLocation): Promise<void> {
    if (!(await this.confirm.ask('Remove this location?', `"${l.name}" will be put away. Its history is kept.`, 'Remove'))) return;
    await this.run(async () => {
      await this.guild.guildRequest('DELETE', `bank/locations/${l.id}`);
      if (this.place() === l.id) this.place.set('');
    });
  }

  protected label(m: BankMove): string {
    return { add: 'Added', remove: 'Taken out', move: m.delta < 0 ? 'Moved out' : 'Moved in', set: 'Corrected' }[m.action];
  }

  protected when(ms: number): string {
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  private countOf(item: string, locationId: string): number {
    const k = item.trim().toLowerCase();
    return this.bank()?.stock.find((s) => s.locationId === locationId && s.item.toLowerCase() === k)?.count ?? 0;
  }

  private async run(work: () => Promise<void>, problem = this.error): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    problem.set('');
    try {
      await work();
      await this.load();
    } catch (e) {
      problem.set((e as Error).message);
      if (e instanceof GuildError && e.status === 409) {
        const why = e.message;
        await this.load();
        problem.set(why);
      }
    } finally {
      this.busy.set(false);
    }
  }

  private show(text: string): void {
    this.flash.set(text);
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => this.flash.set(''), 3000);
  }
}
