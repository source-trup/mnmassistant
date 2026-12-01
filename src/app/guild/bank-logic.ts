import { computed, effect, inject, signal, untracked } from '@angular/core';
import { GEAR_CLASSES, SLOT_LABEL, SLOT_TYPES, STATS, type SlotType, type Stat } from '../gear/gear';
import { ItemEditorService, type ItemDraft } from '../item-card/item-editor.service';
import {
  COLUMN_LABEL,
  KEY_LABEL,
  STAT_KEYS,
  bankCard,
  factsOf,
  firstDir,
  inSlot,
  ledgerOf,
  matches,
  parseSearch,
  passes,
  ageText,
  isStat,
  shortAge,
  sortRows,
  summary,
  timesOf,
  understood,
  valueOf,
  valueText,
  type LedgerRow,
  type SlotFilter,
  type Sort,
  type SortBy,
  type StatFilter,
  type StatKey,
  type Times,
} from './bank-ledger';
import { GuildPanelBase } from './guild-panel';
import { GuildError, newRequestId } from './guild.service';
import type { OwnFacts } from './shared/item-facts';
import type { Bank, BankAction, BankItem, BankLocation, BankMove, BankMovesPage, LookupItem } from './shared/types';

export interface BankForm {
  requestId: string;
  action: BankAction;
  item: string;
  /** Chosen from the list (or given): the list is put away until it's typed in again. */
  picked: boolean;
  count: string;
  locationId: string;
  toLocationId: string;
  reason: string;
  /** For "set": the count that was showing when the form was opened. */
  expected: number | null;
}

/** An item as listed: how many of it (here, when a location is picked). */
interface Line {
  row: LedgerRow;
  count: number;
  /** How long it's been there, for those who may see. */
  times: Times | null;
  card: ReturnType<typeof bankCard>;
  summary: string;
}

interface Group {
  key: string;
  title: string;
  lines: Line[];
  total: number;
}

type GroupBy = '' | 'place' | 'slot';

/** Columns of stats that still leave room for the names. */
const COLUMNS = 4;
/** Rows drawn before "Show more". */
const PAGE = 150;
const CHOICES = 30;

/**
 * The guild bank's ledger: what it holds, where, and what each thing is; and its permanent history. Everything but how it
 * looks, which is the panel's (guild-bank-card) or the page's (site/bank-page).
 */
export abstract class BankLogic extends GuildPanelBase {
  private readonly editor = inject(ItemEditorService);
  protected readonly ACTIONS: { id: BankAction; label: string; hint: string }[] = [
    { id: 'add', label: 'Add', hint: 'Put items in' },
    { id: 'remove', label: 'Take out', hint: 'Take items out' },
    { id: 'move', label: 'Move', hint: 'From one location to another' },
    { id: 'set', label: 'Correct', hint: 'Set the count to what is really there' },
  ];
  protected readonly CLASSES = [...GEAR_CLASSES].sort();
  protected readonly SLOT_LABEL = SLOT_LABEL;
  protected readonly KEY_LABEL = KEY_LABEL;
  protected readonly COLUMN_LABEL = COLUMN_LABEL;
  protected readonly statOf = valueOf;
  protected readonly valueText = valueText;

  protected readonly tab = signal<'stock' | 'history' | 'places'>('stock');
  protected readonly bank = signal<Bank | null>(null);
  protected readonly moves = signal<BankMovesPage | null>(null);
  protected readonly renaming = signal<string | null>(null);

  protected readonly search = signal('');
  protected readonly place = signal('');
  protected readonly slot = signal<SlotFilter>('');
  protected readonly cls = signal('');
  protected readonly stats = signal<readonly StatFilter[]>([]);
  protected readonly group = signal<GroupBy>('');
  /** Null: by what's being looked for, else by name. */
  protected readonly sorted = signal<Sort | null>(null);
  /** The row that's opened up. */
  protected readonly open = signal('');
  protected readonly limit = signal(PAGE);

  protected readonly form = signal<BankForm | null>(null);
  /** What the item databases and the guild have for what's typed in the form. */
  private readonly found = signal<{ typed: string; items: LookupItem[] }>({ typed: '', items: [] });

  protected readonly canEdit = computed(() => this.guild.can('bank.edit'));
  /** How long things have been there is for the guild's leaders. */
  protected readonly canTimes = computed(() => this.guild.can('bank.times') && this.ledger().some((r) => r.places.some((p) => p.lots.length)));
  /** The server's time, as of the last check-in. */
  private readonly clock = computed(() => {
    this.guild.pulses();
    this.bank();
    return Date.now() + this.guild.clockOffset();
  });
  protected readonly canRequest = computed(() => this.guild.can('requests.add'));

  // ---------- the inventory ----------

  protected readonly ledger = computed(() => (this.bank() ? ledgerOf(this.bank()!) : []));
  protected readonly lines = computed(() => new Map(this.ledger().map((row) => [row.item, { card: bankCard(row), summary: summary(row.facts) }])));
  private readonly words = computed(() => parseSearch(this.search()));
  /** How the search was understood, when it's more than a name. */
  protected readonly meaning = computed(() => understood(this.words()));

  private readonly hits = computed(() => {
    const words = this.words();
    const f = { slot: this.slot(), cls: this.cls(), stats: this.stats() };
    return this.ledger().filter((r) => passes(r, f) && matches(r, words));
  });

  /** The locations, with how many different items there match. */
  protected readonly shelves = computed(() => {
    const n = new Map<string, number>();
    for (const r of this.hits()) for (const p of r.places) n.set(p.id, (n.get(p.id) ?? 0) + 1);
    return (this.bank()?.locations ?? []).map((l) => ({ ...l, items: n.get(l.id) ?? 0 }));
  });

  /** Slots the bank has something for, with how many. */
  protected readonly slots = computed(() => {
    const all = this.ledger();
    const n = (s: SlotFilter) => all.filter((r) => inSlot(r.facts, s)).length;
    const labels = { weapon: 'Weapons', instrument: 'Instruments', none: 'Not worn' };
    return (['weapon', 'instrument', ...SLOT_TYPES, 'none'] as const)
      .map((id) => ({ id, label: id in labels ? labels[id as keyof typeof labels] : SLOT_LABEL[id as SlotType], n: n(id) }))
      .filter((s) => s.n || s.id === this.slot());
  });

  /** Stats something in the bank has, to choose from. */
  protected readonly statChoices = computed(() => {
    const on = new Set(this.stats().map((s) => s.key));
    return STAT_KEYS.filter((k) => !on.has(k) && this.ledger().some((r) => valueOf(r.facts, k) > 0));
  });

  /** Stats shown beside each item: those being looked for. */
  protected readonly columns = computed<StatKey[]>(() => {
    const typed = this.words().flatMap((w) => (w.stat ? [w.stat] : []));
    const by = this.sorted()?.by;
    const sortedBy = by && isStat(by) ? [by] : [];
    return [...new Set([...this.stats().map((s) => s.key), ...typed, ...sortedBy])].slice(0, COLUMNS);
  });

  protected readonly sort = computed<Sort>(() => {
    const s = this.sorted();
    if (s) return s;
    const first = this.columns()[0];
    return first ? { by: first, dir: firstDir(first) } : { by: 'name', dir: 1 };
  });

  protected readonly groups = computed<Group[]>(() => {
    const at = this.place();
    const lines = this.lines();
    const line = (row: LedgerRow, count: number, where = ''): Line => ({
      row,
      count,
      times: timesOf(row.places.filter((p) => !where || p.id === where).flatMap((p) => p.lots)),
      ...lines.get(row.item)!,
    });
    const rows = this.hits()
      .filter((r) => !at || r.places.some((p) => p.id === at))
      .map((r) => line(r, at ? r.places.find((p) => p.id === at)!.count : r.total, at));
    const make = (key: string, title: string, list: Line[]): Group => ({ key, title, lines: sortRows(list, this.sort()), total: list.reduce((n, l) => n + l.count, 0) });
    switch (this.group()) {
      case 'place':
        return (this.bank()?.locations ?? [])
          .filter((l) => !at || l.id === at)
          .map((l) => make(l.id, l.name, rows.flatMap((x) => x.row.places.filter((p) => p.id === l.id).map((p) => line(x.row, p.count, p.id)))))
          .filter((g) => g.lines.length);
      case 'slot':
        // Something that fits two slots is under both.
        return [...SLOT_TYPES.map((s) => make(s, SLOT_LABEL[s], rows.filter((l) => l.row.facts?.slots?.includes(s)))), make('none', 'Not worn', rows.filter((l) => !l.row.facts?.slots?.length))].filter((g) => g.lines.length);
      default:
        return rows.length ? [make('all', '', rows)] : [];
    }
  });

  /** The groups, with only as many rows as are drawn. */
  protected readonly drawn = computed<Group[]>(() => {
    let left = this.limit();
    return this.groups()
      .map((g) => {
        const lines = g.lines.slice(0, Math.max(0, left));
        left -= lines.length;
        return { ...g, lines };
      })
      .filter((g) => g.lines.length);
  });
  protected readonly more = computed(() => this.groups().reduce((n, g) => n + g.lines.length, 0) - this.drawn().reduce((n, g) => n + g.lines.length, 0));

  /** What's listed, for the footer. */
  protected readonly totals = computed(() => {
    const seen = new Map(this.groups().flatMap((g) => g.lines.map((l) => [l.row.item, this.place() ? l.count : l.row.total] as const)));
    return { items: seen.size, all: this.ledger().length, count: [...seen.values()].reduce((a, b) => a + b, 0) };
  });
  protected readonly filtered = computed(() => !!(this.search().trim() || this.place() || this.slot() || this.cls() || this.stats().length));

  protected setSort(by: SortBy): void {
    const now = this.sort();
    const first = by === 'name' ? 1 : isStat(by) ? firstDir(by) : -1;
    this.sorted.set({ by, dir: now.by === by ? (now.dir === 1 ? -1 : 1) : first });
  }

  /** The longest there first; or not by time. */
  protected sortByTime(by: string): void {
    this.sorted.set(by === 'age' || by === 'here' ? { by, dir: -1 } : null);
  }

  protected addStat(select: HTMLSelectElement): void {
    const key = select.value as StatKey;
    select.value = '';
    if (!key) return;
    this.stats.update((list) => [...list, { key, min: null }]);
    this.sorted.set({ by: key, dir: firstDir(key) });
  }

  protected setMin(key: StatKey, text: string): void {
    const n = Number(text);
    this.stats.update((list) => list.map((s) => (s.key === key ? { ...s, min: text.trim() && Number.isFinite(n) ? n : null } : s)));
  }

  protected dropStat(key: StatKey): void {
    this.stats.update((list) => list.filter((s) => s.key !== key));
    if (this.sorted()?.by === key) this.sorted.set(null);
  }

  protected clear(): void {
    this.search.set('');
    this.place.set('');
    this.slot.set('');
    this.cls.set('');
    this.stats.set([]);
    this.sorted.set(null);
  }

  protected arrow(by: SortBy): string {
    const s = this.sort();
    return s.by !== by ? '' : s.dir === 1 ? ' ▲' : ' ▼';
  }

  protected toggle(key: string): void {
    this.open.set(this.open() === key ? '' : key);
  }

  // ---------- how long it's been there ----------

  protected age(since: number): string {
    return ageText(Math.max(0, this.clock() - since));
  }

  protected shortAge(since: number): string {
    return shortAge(Math.max(0, this.clock() - since));
  }

  protected timesOf = timesOf;

  // ---------- loading ----------

  private moveSeq = 0;
  private paged = false;
  private timer?: ReturnType<typeof setTimeout>;
  private lookTimer?: ReturnType<typeof setTimeout>;
  private lookSeq = 0;

  constructor() {
    super('bank');
    // Searching the history asks the server; searching what's there doesn't.
    effect((onCleanup) => {
      if (this.tab() !== 'history') return;
      const typed = this.search();
      this.place();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => untracked(() => void this.loadMoves()), typed ? 250 : 0);
      onCleanup(() => clearTimeout(this.timer));
    });
    // A narrower list starts from its top.
    effect(() => {
      this.search();
      this.place();
      this.slot();
      this.cls();
      this.stats();
      this.group();
      untracked(() => this.limit.set(PAGE));
    });
  }

  protected async fetch(): Promise<void> {
    this.bank.set(await this.guild.guildRequest<Bank>('GET', 'bank'));
    // Once "Show more" was used, it would fold the list back up.
    if (this.tab() === 'history' && !this.paged) await this.loadMoves();
  }

  protected async loadMoves(append = false): Promise<void> {
    if (!this.guild.current()) return;
    const n = ++this.moveSeq;
    this.paged = append;
    const q = new URLSearchParams();
    if (this.search().trim()) q.set('item', this.search().trim());
    if (this.place()) q.set('location', this.place());
    const before = this.moves();
    if (append && before?.next) q.set('cursor', String(before.next));
    try {
      const page = await this.guild.guildRequest<BankMovesPage>('GET', `bank/moves?${q}`);
      if (n !== this.moveSeq) return;
      this.moves.set(append && before ? { ...page, moves: [...before.moves, ...page.moves] } : page);
      this.error.set('');
    } catch (e) {
      if (n === this.moveSeq) this.error.set((e as Error).message);
    }
  }

  // ---------- changes ----------

  protected openForm(action: BankAction = 'add', item = '', locationId = ''): void {
    this.formError.set('');
    const first = this.bank()?.locations[0]?.id ?? '';
    const from = locationId || this.place() || first;
    const count = this.countOf(item, from);
    this.form.set({ requestId: newRequestId(), action, item, picked: !!item, count: action === 'set' ? String(count) : '1', locationId: from, toLocationId: '', reason: '', expected: action === 'set' ? count : null });
  }

  protected set<K extends keyof BankForm>(key: K, value: BankForm[K]): void {
    this.form.update((f) => {
      if (!f) return f;
      const next = { ...f, [key]: value };
      // "Correct" remembers the count being corrected, so a change made meanwhile isn't overwritten.
      if (key === 'action' || key === 'item' || key === 'locationId') next.expected = next.action === 'set' ? this.countOf(next.item, next.locationId) : null;
      if (key === 'action' && value === 'set') next.count = String(next.expected ?? 0);
      return next;
    });
  }

  protected typeItem(text: string): void {
    this.set('item', text);
    this.set('picked', false);
    clearTimeout(this.lookTimer);
    this.lookTimer = setTimeout(() => void this.look(), 180);
  }

  private async look(): Promise<void> {
    const typed = this.form()?.item.trim() ?? '';
    const n = ++this.lookSeq;
    if (typed.length < 2) return this.found.set({ typed, items: [] });
    try {
      const items = await this.guild.guildRequest<LookupItem[]>('GET', `lookup?q=${encodeURIComponent(typed)}`);
      if (n === this.lookSeq) this.found.set({ typed, items });
    } catch {
      // Only suggestions.
    }
  }

  /** The place is chosen after the item, so one anywhere will do. */
  protected readonly itemFirst: boolean = false;

  /** Taking out or moving only makes sense for what's there. */
  protected readonly fromStock = computed(() => this.form()?.action === 'remove' || this.form()?.action === 'move');

  /** Items to pick from in the form. */
  protected readonly choices = computed(() => {
    const f = this.form();
    if (!f || f.picked) return [];
    const q = f.item.trim().toLowerCase();
    if (this.fromStock()) {
      return this.ledger()
        .filter((r) => r.item.toLowerCase().includes(q) && (this.itemFirst || r.places.some((p) => p.id === f.locationId)))
        .slice(0, CHOICES)
        .map((r) => ({ item: r.item, facts: r.facts, summary: this.lines().get(r.item)!.summary, card: this.lines().get(r.item)!.card, count: this.itemFirst ? r.total : this.countOf(r.item, f.locationId) }));
    }
    return this.found().items.map((i) => {
      const facts = factsOf(i);
      return { item: i.item, facts, summary: summary(facts), card: bankCard({ item: i.item, facts, own: !!i.own }), count: 0 };
    });
  });

  /** What's known about the form's item (null: looked for, and nothing is). Undefined while that's not known. */
  protected readonly known = computed(() => {
    const f = this.form();
    const key = f?.item.trim().toLowerCase();
    if (!f || !key) return undefined;
    const row = this.ledger().find((r) => r.item.toLowerCase() === key);
    if (row) return { facts: row.facts, summary: this.lines().get(row.item)!.summary, card: this.lines().get(row.item)!.card };
    const hit = this.found().items.find((i) => i.item.toLowerCase() === key);
    if (hit) {
      const facts = factsOf(hit);
      return { facts, summary: summary(facts), card: bankCard({ item: hit.item, facts, own: !!hit.own }) };
    }
    return this.found().typed.toLowerCase() === key ? null : undefined;
  });

  protected pick(item: string): void {
    this.set('item', item);
    this.set('picked', true);
    this.formError.set('');
  }

  /** Enter in the item box picks the first match, rather than saving half a name. */
  protected enterItem(e: Event): void {
    const f = this.form();
    const list = this.choices();
    if (!f || f.picked || !list.length) return;
    e.preventDefault();
    const key = f.item.trim().toLowerCase();
    this.pick((list.find((c) => c.item.toLowerCase() === key) ?? list[0]).item);
  }

  /** How many of the form's item are at its location now. */
  protected readonly there = computed(() => {
    const f = this.form();
    return f ? this.countOf(f.item, f.locationId) : 0;
  });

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
      this.show(this.savedText(f));
    }, this.formError);
  }

  /** Said once an entry is saved. */
  protected savedText(_f: BankForm): string {
    return 'Entered in the ledger';
  }

  protected request(item: string): void {
    this.guild.requestItem(item);
  }

  /** The history of one item. */
  protected historyOf(item: string): void {
    this.search.set(item);
    this.place.set('');
    this.tab.set('history');
  }

  protected toTab(tab: 'stock' | 'history' | 'places'): void {
    // A search of one kind means nothing to the other.
    if (tab !== this.tab()) this.search.set('');
    this.tab.set(tab);
  }

  protected showPlace(id: string): void {
    this.clear();
    this.place.set(id);
    this.toTab('stock');
  }

  // ---------- items of the guild's own ----------

  /** Makes an item the databases don't have, for the form. */
  protected async createItem(name: string): Promise<void> {
    const saved = await this.editor.open({ target: this.editorFor({ item: name.trim(), known: '', own: '', version: 0 }, false) });
    if (!saved) return;
    if (this.form()) {
      this.pick(saved.name);
      await this.look();
    }
  }

  /** Enters or corrects an item's stats. */
  protected async editItem(name: string): Promise<void> {
    const key = name.trim().toLowerCase();
    const inBank = this.bank()?.items?.find((i) => i.item.toLowerCase() === key);
    let item: LookupItem | undefined = inBank ?? this.found().items.find((i) => i.item.toLowerCase() === key);
    if (!item) {
      const ok = await this.run(async () => {
        item = (await this.guild.guildRequest<LookupItem[]>('GET', `lookup?q=${encodeURIComponent(name.trim())}`)).find((i) => i.item.toLowerCase() === key);
      });
      if (!ok) return;
    }
    const saved = await this.editor.open({ target: this.editorFor(item ?? { item: name.trim(), known: '', own: '', version: 0 }, true) });
    if (saved && this.form()) await this.look();
  }

  private editorFor(i: LookupItem, lockName: boolean) {
    const f = factsOf(i);
    const draft: ItemDraft = { name: i.item, icon: f?.icon ?? null, slots: f?.slots ?? [], stats: f?.stats ?? {}, dmg: f?.dmg ?? 0, delay: f?.delay ?? 0, twoHand: !!f?.twoHand, source: f?.source ?? '' };
    const guild = this.guildName();
    return {
      title: `🛠 ${guild} item`,
      lead: i.known
        ? `The item databases know this one. What you enter here is ${guild}'s correction: everyone sees it in the Guild Bank instead.`
        : `For items the databases don't have yet. Its stats are kept with ${guild}'s bank, where everyone can see and search them.`,
      draft,
      lockName,
      saveLabel: lockName ? 'Save' : 'Add item',
      save: async (d: ItemDraft) => {
        const facts: OwnFacts = { ...(d.icon ? { icon: d.icon } : {}), slots: d.slots, stats: ownStats(d.stats), dmg: d.dmg, delay: d.delay, twoHand: d.twoHand, source: d.source };
        return this.saveDetails(d.name, i.version, facts, lockName);
      },
      ...(i.own
        ? {
            revert: i.known
              ? { label: "Use the database's", hint: "Drop the guild's correction", run: () => this.saveDetails(i.item, i.version, null, true) }
              : { label: 'Remove stats', hint: 'The item stays in the bank, by name only', run: () => this.saveDetails(i.item, i.version, null, true) },
          }
        : {}),
    };
  }

  private async saveDetails(item: string, version: number, facts: OwnFacts | null, existing: boolean): Promise<string> {
    try {
      await this.guild.guildRequest<BankItem>('POST', 'bank/items', { item, version, facts });
    } catch (e) {
      if (e instanceof GuildError && e.status === 409) {
        await this.load();
        return existing ? 'Someone else changed this item in the meantime. Close this and open it again to see theirs.' : `The guild already has an item called “${item.trim()}”.`;
      }
      return (e as Error).message;
    }
    await this.load();
    this.guild.nudge();
    this.show('Saved');
    return '';
  }

  // ---------- locations ----------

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

  /** What each location holds, for the Locations tab. */
  protected readonly holdings = computed(() => {
    const b = this.bank();
    return (b?.locations ?? []).map((l) => {
      const here = b!.stock.filter((s) => s.locationId === l.id);
      return { ...l, items: here.length, count: here.reduce((n, s) => n + s.count, 0) };
    });
  });

  // ---------- history ----------

  /** The changes, by day. */
  protected readonly days = computed(() => {
    const out: { day: string; moves: BankMove[] }[] = [];
    for (const m of this.moves()?.moves ?? []) {
      const day = new Date(m.at).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
      if (out[out.length - 1]?.day === day) out[out.length - 1].moves.push(m);
      else out.push({ day, moves: [m] });
    }
    return out;
  });

  protected time(ms: number): string {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  protected cardOf(item: string) {
    return this.lines().get(item)?.card;
  }

  protected label(m: BankMove): string {
    return { add: 'Added', remove: 'Taken out', move: m.delta < 0 ? 'Moved out' : 'Moved in', set: 'Corrected' }[m.action];
  }

  protected countOf(item: string, locationId: string): number {
    const k = item.trim().toLowerCase();
    return this.bank()?.stock.find((s) => s.locationId === locationId && s.item.toLowerCase() === k)?.count ?? 0;
  }

  protected slotLabel(s: string): string {
    return SLOT_LABEL[s as SlotType] ?? s;
  }
}

/** The stats the editor has: the rest (haste and the like) stay as the databases have them. */
function ownStats(stats: ItemDraft['stats']): Record<string, number> {
  return Object.fromEntries(Object.entries(stats).filter(([k, v]) => v && STATS.includes(k as Stat))) as Record<string, number>;
}
