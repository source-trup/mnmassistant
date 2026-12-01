import { computed, effect, inject, signal, untracked } from '@angular/core';
import { ConfirmService } from '../confirm.service';
import { PriceService } from '../prices/price.service';
import { TrackerStore } from '../tracker.store';
import { GuildError, GuildService, newRequestId } from './guild.service';
import { eachCopper, exactCoin, parseCoin } from './shared/money';
import { LIMITS, type Sale, type SaleChange, type SaleKind, type SalesPage } from './shared/types';

export interface SaleForm {
  /** Set when changing a sale that's already entered. */
  editing: Sale | null;
  requestId: string;
  kind: SaleKind;
  item: string;
  quantity: string;
  total: string;
  date: string;
  memberId: string;
  character: string;
  otherParty: string;
  note: string;
}

/**
 * Guild members' sales and purchases: enter yours, look through everyone's, and (for officers) correct them. Everything but
 * how it looks, which is the panel's (guild-sales-card) or the page's (site/sales-page).
 */
export abstract class SalesLogic {
  protected readonly store = inject(TrackerStore);
  protected readonly guild = inject(GuildService);
  private readonly prices = inject(PriceService);
  protected readonly confirm = inject(ConfirmService);
  protected readonly LIMITS = LIMITS;
  protected readonly coin = exactCoin;
  protected readonly each = eachCopper;

  protected readonly page = signal<SalesPage | null>(null);
  protected readonly members = signal<{ id: string; name: string }[]>([]);
  protected readonly items = signal<string[]>([]);
  /** Said when the price can't be read. */
  protected readonly priceWrong: string = 'The total price needs units, such as 2g 35s.';
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly flash = signal('');
  /** How long it stays. */
  protected readonly flashMs: number = 3000;

  protected readonly item = signal('');
  protected readonly kind = signal<'' | SaleKind>('');
  protected readonly member = signal('');
  protected readonly removed = signal(false);

  protected readonly form = signal<SaleForm | null>(null);
  protected readonly formError = signal('');
  protected readonly more = signal(false);
  protected readonly history = signal<{ id: string; changes: SaleChange[] } | null>(null);

  protected readonly canAdd = computed(() => this.guild.can('sales.add'));
  protected readonly canEdit = computed(() => this.guild.can('sales.edit'));
  protected readonly myId = this.guild.memberId;

  /** Price each, or why the price can't be read, under the form's price box. */
  protected readonly priceHint = computed(() => {
    const f = this.form();
    if (!f?.total.trim()) return 'For all of them, such as 2g 35s';
    const total = parseCoin(f.total);
    if (total === null) return 'Write it with units, such as 2g 35s';
    const n = Number(f.quantity);
    return Number.isInteger(n) && n > 1 ? `${exactCoin(eachCopper(total, n))} each` : exactCoin(total);
  });
  protected readonly priceBad = computed(() => {
    const t = this.form()?.total.trim();
    return !!t && parseCoin(t) === null;
  });

  /** Names to suggest: ones the guild has used, then MnMdb's. */
  protected readonly suggestions = computed(() => {
    const q = (this.form()?.item ?? '').trim().toLowerCase();
    if (q.length < 2) return [];
    const all = new Map<string, string>();
    for (const n of [...this.items(), ...this.prices.names()]) if (!all.has(n.toLowerCase())) all.set(n.toLowerCase(), n);
    const hits = [...all].filter(([k]) => k.includes(q) && k !== q);
    return hits.sort(([a], [b]) => Number(b.startsWith(q)) - Number(a.startsWith(q))).slice(0, 12).map(([, n]) => n);
  });

  private seq = 0;
  private paged = false;
  private timer?: ReturnType<typeof setTimeout>;
  private flashTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    // Loads now, and again whenever the filters change or it's time to refresh.
    effect((onCleanup) => {
      this.guild.guildId();
      const typed = this.item();
      this.kind();
      this.member();
      this.removed();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => untracked(() => void this.load()), typed ? 250 : 0);
      onCleanup(() => clearTimeout(this.timer));
    });
    // Refreshes by itself, unless "Show more" was used: that would fold the list back up.
    effect(() => {
      if (this.guild.rev('sales')) untracked(() => this.paged || void this.load());
    });
  }

  /** Reloads the list, or (with `append`) adds the next page to it. */
  protected async load(append = false): Promise<void> {
    if (!this.guild.current()) return;
    const n = ++this.seq;
    this.paged = append;
    const q = new URLSearchParams();
    if (this.item().trim()) q.set('item', this.item().trim());
    if (this.kind()) q.set('kind', this.kind());
    if (this.member()) q.set('member', this.member());
    if (this.removed()) q.set('removed', '1');
    const before = this.page();
    if (append && before?.next) q.set('cursor', before.next);
    try {
      const page = await this.guild.guildRequest<SalesPage>('GET', `sales?${q}`);
      if (n !== this.seq) return;
      this.page.set(append && before ? { ...page, sales: [...before.sales, ...page.sales] } : page);
      this.error.set('');
    } catch (e) {
      if (n === this.seq) this.error.set((e as Error).message);
      return;
    }
    if (!append) {
      const [members, items] = await Promise.allSettled([
        this.guild.guildRequest<{ id: string; name: string }[]>('GET', 'members'),
        this.guild.guildRequest<string[]>('GET', 'items'),
      ]);
      if (members.status === 'fulfilled') this.members.set(members.value);
      if (items.status === 'fulfilled') this.items.set(items.value);
    }
  }

  // ---------- entering and changing ----------

  protected openForm(s: Sale | null = null): void {
    void this.prices.load();
    this.formError.set('');
    this.more.set(!!s);
    this.form.set({
      editing: s,
      requestId: newRequestId(),
      kind: s?.kind ?? 'sold',
      item: s?.item ?? '',
      quantity: String(s?.quantity ?? 1),
      total: s ? exactCoin(s.totalCopper) : '',
      date: s ? localDate(s.happenedAt) : '',
      memberId: s?.member.id ?? this.myId(),
      character: s?.character ?? '',
      otherParty: s?.otherParty ?? '',
      note: s?.note ?? '',
    });
  }

  protected set<K extends keyof SaleForm>(key: K, value: SaleForm[K]): void {
    this.form.update((f) => f && { ...f, [key]: value });
  }

  protected async save(): Promise<void> {
    const f = this.form();
    if (!f || this.busy()) return;
    const quantity = Number(f.quantity);
    const totalCopper = parseCoin(f.total);
    if (!f.item.trim()) return this.formError.set('Which item?');
    if (!Number.isInteger(quantity) || quantity < 1) return this.formError.set('How many? A whole number, 1 or more.');
    if (totalCopper === null) return this.formError.set(this.priceWrong);
    const when = f.date && (!f.editing || f.date !== localDate(f.editing.happenedAt)) ? { happenedAt: fromLocalDate(f.date) } : {};
    const body = {
      kind: f.kind,
      item: f.item,
      quantity,
      totalCopper,
      character: f.character,
      otherParty: f.otherParty,
      note: f.note,
      ...when,
      ...(this.canEdit() ? { memberId: f.memberId } : {}),
    };
    await this.run(async () => {
      if (f.editing) await this.guild.guildRequest('PATCH', `sales/${f.editing.id}`, { version: f.editing.version, ...body });
      else await this.guild.guildRequest('POST', 'sales', { requestId: f.requestId, ...body });
      this.form.set(null);
      this.show(this.savedText(f));
    }, this.formError);
  }

  /** Said once it's entered or changed. */
  protected savedText(f: SaleForm): string {
    return f.editing ? 'Saved' : 'Entered';
  }

  protected async undo(s: Sale): Promise<void> {
    await this.run(async () => {
      await this.guild.guildRequest('POST', `sales/${s.id}/undo`);
      this.show('Undone');
    });
  }

  protected async remove(s: Sale): Promise<void> {
    const what = `${s.member.name}'s ${s.quantity}× ${s.item}`;
    if (!(await this.confirm.ask('Remove this sale?', `${what} will be hidden. It can be restored from Removed.`, 'Remove'))) return;
    await this.run(async () => {
      await this.guild.guildRequest('POST', `sales/${s.id}/remove`);
      this.show('Removed');
    });
  }

  protected async restore(s: Sale): Promise<void> {
    await this.run(async () => {
      await this.guild.guildRequest('POST', `sales/${s.id}/restore`);
      this.show('Restored');
    });
  }

  protected async toggleHistory(s: Sale): Promise<void> {
    if (this.history()?.id === s.id) return this.history.set(null);
    await this.run(async () => {
      this.history.set({ id: s.id, changes: await this.guild.guildRequest<SaleChange[]>('GET', `sales/${s.id}/history`) });
    }, this.error, false);
  }

  /** "price 2g → 3g, quantity 1 → 2" */
  protected changed(c: SaleChange): string {
    const names: Record<string, string> = { kind: 'type', totalCopper: 'price', otherParty: 'other party', happenedAt: 'date', memberId: 'member' };
    const show = (k: string, v: unknown) =>
      k === 'totalCopper' ? exactCoin(Number(v)) : k === 'happenedAt' ? localDate(Number(v)) : k === 'memberId' ? (this.members().find((m) => m.id === v)?.name ?? '?') : String(v || '(none)');
    if (!c.before || !c.after) return '';
    return Object.keys(c.after)
      .filter((k) => c.before![k] !== c.after![k])
      .map((k) => `${names[k] ?? k}: ${show(k, c.before![k])} → ${show(k, c.after![k])}`)
      .join(', ');
  }

  protected day(ms: number): string {
    return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(new Date(ms).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  }

  protected full(s: Sale): string {
    const by = s.createdBy.id === s.member.id ? '' : ` by ${s.createdBy.name}`;
    return `${new Date(s.happenedAt).toLocaleString()} · entered${by} ${s.source === 'discord' ? 'from Discord' : 'on the website'}`;
  }

  private async run(work: () => Promise<void>, problem = this.error, reload = true): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    problem.set('');
    try {
      await work();
      if (reload) await this.load();
    } catch (e) {
      problem.set((e as Error).message);
      if (reload && e instanceof GuildError && e.status === 409) {
        // Show what it is now, but keep the reason it was refused in view.
        const why = e.message;
        await this.load();
        problem.set(why);
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected show(text: string): void {
    this.flash.set(text);
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => this.flash.set(''), this.flashMs);
  }
}

/** A date box's value ("2026-11-29") in this computer's time zone. */
export function localDate(ms: number): string {
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** Today means now; another day means noon then. */
function fromLocalDate(date: string): number {
  return date === localDate(Date.now()) ? Date.now() : new Date(`${date}T12:00:00`).getTime();
}
