import { DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { CLASS_LIST } from '../classes/class-data';
import { GuildPanelBase } from './guild-panel';
import { newRequestId } from './guild.service';
import { guildNameKey } from './guild-players.service';
import { lootStats } from './loot-stats';
import { LOOT_LIMITS, type Bank, type LootItem, type LootKind, type LootLogEntry, type LootRoll, type LootSet, type LootSetInfo } from './shared/types';

export interface LootFormItem {
  key: string;
  item: string;
  count: number;
  /** From the bank: where, and how many are there. */
  locationId: string | null;
  location: string;
  max: number | null;
  classes: string[];
  note: string;
}

export interface LootForm {
  kind: LootKind;
  requestId: string;
  name: string;
  /** When rolls close: never by itself, at a time, or in some minutes (quick roll-offs). */
  end: 'none' | 'at' | 'in';
  /** For 'at', as a date-and-time box has it. */
  at: string;
  minutes: number;
  oneEach: boolean;
  announce: boolean;
  items: LootFormItem[];
  /** What's typed in the box for adding an item. */
  typed: string;
}

export type LootTab = 'items' | 'results' | 'hand-out' | 'log';

/** What each line of the record says, after the name. */
const DID: Record<string, string> = {
  start: 'started it',
  roll: 'rolled',
  withdrew: 'withdrew their roll',
  'took-back': 'wanted it after all',
  'gave-up': 'gave it up',
  close: 'closed it',
  cancel: 'called it off',
  tie: 'Tie! Rolled again',
  wins: 'wins',
  'must-choose': 'came out on top for',
  'no-longer-wins': 'no longer wins',
  chose: 'picked',
  'handed-out': 'handed it out to',
};

/** Quick roll-off lengths, in minutes. */
export const QUICK_MINUTES = [1, 2, 5, 10] as const;

export const LOOT_CLASSES: readonly string[] = CLASS_LIST.map((c) => c.name);

/** The set to open first: from a link (?loot=…), such as Discord's. */
function linked(): string | null {
  try {
    const id = new URLSearchParams(location.search).get('loot');
    return id && /^[\w-]{1,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * The guild's loot rolls: giveaways of several items, and quick roll-offs of one. Members roll (the server makes the
 * number), withdraw and pick; leaders start, close, call off and hand out. Everything but how it looks, which is the
 * panel's (guild-loot-card) or the page's (site/loot-page).
 */
export abstract class LootLogic extends GuildPanelBase {
  protected readonly CLASSES = LOOT_CLASSES;
  protected readonly QUICK = QUICK_MINUTES;
  protected readonly LOOT_LIMITS = LOOT_LIMITS;

  protected readonly sets = signal<LootSetInfo[] | null>(null);
  protected readonly openId = signal<string | null>(linked());
  /** The opened one, as last got. */
  protected readonly set = signal<LootSet | null>(null);
  protected readonly itemId = signal<string | null>(null);
  protected readonly tab = signal<LootTab>('items');
  protected readonly log = signal<LootLogEntry[] | null>(null);
  /** Your roll, while it plays out: null until the server has made it. */
  protected readonly rolling = signal<{ itemId: string; value: number | null } | null>(null);
  private rolledSet: LootSet | null = null;
  /** Looked away while it was rolling: say the number, rather than play it again. */
  private skipShow = false;

  protected readonly form = signal<LootForm | null>(null);
  protected readonly bank = signal<Bank | null>(null);

  /** The time now, by the server's clock, every second. */
  protected readonly tick = signal(Date.now());

  protected readonly canRun = computed(() => this.guild.can('loot.manage'));
  protected readonly canQuick = computed(() => this.guild.can('loot.quick') || this.guild.can('loot.manage'));
  protected readonly open = computed(() => (this.sets() ?? []).filter((s) => s.state === 'open'));
  protected readonly done = computed(() => (this.sets() ?? []).filter((s) => s.state !== 'open'));
  /** Sets where you came out on top of more than one item, and must pick. */
  protected readonly toPick = computed(() => (this.sets() ?? []).filter((s) => s.mine.choose));

  protected readonly item = computed(() => this.set()?.list.find((i) => i.id === this.itemId()) ?? null);
  /** In the opened set: what you came out on top for, when you must pick one. */
  protected readonly myPicks = computed(() => (this.set()?.list ?? []).filter((i) => i.waiting.includes(this.myId())));
  protected readonly stats = computed(() => {
    const s = this.set();
    return s && s.state === 'closed' ? lootStats(s) : null;
  });
  /** For those who hand things out: each winner of each item, and whether they have it yet. */
  protected readonly handOuts = computed(() =>
    (this.set()?.list ?? []).flatMap((i) => [
      ...i.winners.map((m) => ({ item: i, roll: i.rolls.find((r) => r.member.id === m)!, waiting: false })),
      ...i.waiting.map((m) => ({ item: i, roll: i.rolls.find((r) => r.member.id === m)!, waiting: true })),
    ]),
  );
  protected readonly leftToHand = computed(() => this.handOuts().filter((h) => !h.waiting && !h.roll.handed).length);

  constructor() {
    super('loot');
    const timer = setInterval(() => this.tick.set(Date.now() + this.guild.clockOffset()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
    // When an open one's time is up, it's closed on the server: get it again just after.
    effect(() => {
      const ends = (this.sets() ?? []).flatMap((s) => (s.state === 'open' && s.endsAt ? [s.endsAt] : []));
      if (!ends.length) return;
      const soonest = Math.min(...ends) - untracked(this.tick);
      if (soonest <= -15_000) return;
      const t = setTimeout(() => void this.load(), Math.max(soonest, 0) + 1500);
      return () => clearTimeout(t);
    });
  }

  protected async fetch(): Promise<void> {
    const id = this.openId();
    const [list, one] = await Promise.all([
      this.guild.guildRequest<LootSetInfo[]>('GET', 'loot'),
      id ? this.guild.guildRequest<LootSet>('GET', `loot/${encodeURIComponent(id)}`).catch(() => null) : Promise.resolve(null),
    ]);
    this.sets.set(list);
    if (id !== this.openId()) return;
    if (id && !one) {
      this.openId.set(null);
      this.set.set(null);
      return;
    }
    const was = this.set();
    this.set.set(one);
    // Opened at last: what's worth seeing first.
    if (one && was?.id !== one.id) this.tab.set(one.state === 'open' ? 'items' : 'results');
    // Only the one item: straight to it.
    if (one?.list.length === 1 && !this.itemId()) this.itemId.set(one.list[0].id);
    if (one && was && was.state === 'open' && one.state !== 'open' && this.tab() === 'items') this.tab.set('results');
    if (one && this.tab() === 'log') void this.loadLog();
  }

  // ---------- looking around ----------

  protected openSet(id: string | null): void {
    if (id === this.openId()) return;
    this.finishRoll();
    this.openId.set(id);
    this.set.set(null);
    this.itemId.set(null);
    this.log.set(null);
    this.tab.set('items');
    void this.load();
  }

  protected openItem(i: LootItem | null): void {
    if (i?.id !== this.itemId()) this.finishRoll();
    this.itemId.set(i?.id ?? null);
  }

  protected showTab(t: LootTab): void {
    if (t !== this.tab()) this.finishRoll();
    this.tab.set(t);
    if (t === 'log') void this.loadLog();
  }

  protected async loadLog(): Promise<void> {
    const id = this.openId();
    if (!id) return;
    try {
      const got = await this.guild.guildRequest<LootLogEntry[]>('GET', `loot/${encodeURIComponent(id)}/log`);
      if (id === this.openId()) this.log.set(got);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  /** "Closes in 4 min", "Open until it's closed", "Closed Dec 2". */
  protected timeText(s: { state: string; endsAt: number | null; closedAt: number | null }): string {
    if (s.state === 'cancelled') return 'Called off';
    if (s.state !== 'open') return s.closedAt ? `Closed ${this.when(s.closedAt)}` : 'Closed';
    if (!s.endsAt) return "Open until it's closed";
    const left = s.endsAt - this.tick();
    return left <= 0 ? 'Closing…' : `Closes in ${this.span(left)}`;
  }

  /** How long, said briefly: "45 sec", "4 min 10 sec", "3 h 5 min", "2 days". */
  protected span(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s} sec`;
    if (s < 600) return `${Math.floor(s / 60)} min ${s % 60} sec`;
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86_400) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
    const d = Math.round(s / 86_400);
    return d === 1 ? '1 day' : `${d} days`;
  }

  /** Nearly over: worth hurrying. */
  protected soon(s: { state: string; endsAt: number | null }): boolean {
    return s.state === 'open' && !!s.endsAt && s.endsAt - this.tick() < 5 * 60_000;
  }

  /** The rolls to show: yours is hidden while it's still rolling. */
  protected rollsOf(i: LootItem): LootRoll[] {
    const r = this.rolling();
    return r && r.itemId === i.id ? i.rolls.filter((x) => x.member.id !== this.myId()) : i.rolls;
  }

  protected myRoll(i: LootItem): LootRoll | null {
    const r = this.rolling();
    if (r && r.itemId === i.id) return null;
    return i.rolls.find((x) => x.member.id === this.myId()) ?? null;
  }

  /** Where a roll stands: 1 for the best. Null for one that no longer counts. */
  protected place(i: LootItem, roll: LootRoll): number | null {
    if (roll.out) return null;
    return i.rolls.filter((r) => !r.out).indexOf(roll) + 1;
  }

  /** While it's open: who'd win if it closed now. */
  protected leading(i: LootItem, roll: LootRoll): boolean {
    const p = this.place(i, roll);
    return p !== null && p <= i.count;
  }

  /** Two counting rolls the same: decided by rolling again when it closes (or already decided). */
  protected tied(i: LootItem, roll: LootRoll): boolean {
    return !roll.out && i.rolls.some((r) => r !== roll && !r.out && r.roll === roll.roll);
  }

  protected won(i: LootItem, roll: LootRoll): boolean {
    return i.winners.includes(roll.member.id);
  }

  protected waiting(i: LootItem, roll: LootRoll): boolean {
    return i.waiting.includes(roll.member.id);
  }

  /** Counting rolls, for the item list. */
  protected counted(i: LootItem): number {
    return i.rolls.filter((r) => !r.out).length;
  }

  protected outText(how: string): string {
    return how === 'withdrew' ? 'Withdrew' : how === 'gave-up' ? 'Gave it up' : how === 'chose' ? 'Picked another item' : 'Another item was picked for them';
  }

  protected winnerNames(i: LootItem): string {
    return i.winners.map((m) => i.rolls.find((r) => r.member.id === m)?.member.name ?? '').join(', ');
  }

  /** "Axe (90), Bow (77, on a tie-break)". */
  protected wonText(w: { won: { item: string; roll: number; tie: boolean }[] }): string {
    return w.won.map((x) => `${x.item} (${x.roll}${x.tie ? ', on a tie-break' : ''})`).join(', ');
  }

  protected classText(i: LootItem): string {
    return i.classes.length ? `Meant for ${i.classes.join(', ')}` : '';
  }

  // ---------- rolling ----------

  protected mayRoll(i: LootItem): boolean {
    const s = this.set();
    return !!s && s.state === 'open' && (!s.endsAt || s.endsAt > this.tick()) && !this.myRoll(i) && !this.rolling();
  }

  protected async roll(i: LootItem): Promise<void> {
    const s = this.set();
    if (!s || this.rolling() || this.busy()) return;
    this.error.set('');
    this.rolledSet = null;
    this.skipShow = false;
    this.rolling.set({ itemId: i.id, value: null });
    try {
      const r = await this.guild.guildRequest<{ roll: number; again: boolean; set: LootSet }>('POST', `loot/${encodeURIComponent(s.id)}/roll`, { itemId: i.id });
      this.rolledSet = r.set;
      this.rolling.update((x) => x && { ...x, value: r.roll });
      if (this.skipShow) this.said(i.item, r.roll);
    } catch (e) {
      this.rolling.set(null);
      this.error.set((e as Error).message);
      await this.load();
    }
  }

/**
   * Moving on while your roll plays out: it's over at once, and the number is said instead. Played again later, it would
   * look like a second roll (it never is: the server keeps the first).
   */
  private finishRoll(): void {
    const r = this.rolling();
    if (!r) return;
    const name = this.set()?.list.find((x) => x.id === r.itemId)?.item ?? 'it';
    if (r.value === null) this.skipShow = true;
    else this.said(name, r.value);
  }

  private said(item: string, roll: number): void {
    this.skipShow = false;
    this.show(`You rolled ${roll} for ${item}`);
    this.rolled();
  }

  /** The roll has been shown. */
  protected rolled(): void {
    const s = this.rolledSet;
    this.rolledSet = null;
    this.rolling.set(null);
    if (s && s.id === this.openId()) this.set.set(s);
    this.guild.nudge();
    void this.load();
  }

  protected async withdraw(i: LootItem): Promise<void> {
    const s = this.set();
    if (!s) return;
    if (s.state !== 'open') {
      const ok = await this.confirm.ask(`Give up ${i.item}?`, "It goes to the next in line. You can't take this back.", 'Give it up');
      if (!ok) return;
    }
    await this.run(async () => {
      this.set.set(await this.guild.guildRequest<LootSet>('POST', `loot/${encodeURIComponent(s.id)}/withdraw`, { itemId: i.id }));
      this.show(s.state === 'open' ? `Withdrawn: your roll for ${i.item} no longer counts` : `Given up: ${i.item} goes to the next in line`);
    });
  }

  protected async restore(i: LootItem): Promise<void> {
    const s = this.set();
    if (!s) return;
    await this.run(async () => {
      this.set.set(await this.guild.guildRequest<LootSet>('POST', `loot/${encodeURIComponent(s.id)}/restore`, { itemId: i.id }));
      this.show(`Your roll for ${i.item} counts again`);
    });
  }

  /** Keep this one; the others go to the next in line. A leader can pick for someone. */
  protected async choose(i: LootItem, memberId = this.myId(), name = 'You'): Promise<void> {
    const s = this.set();
    if (!s) return;
    const others = s.list.filter((x) => x.id !== i.id && x.waiting.includes(memberId)).map((x) => x.item);
    const mine = memberId === this.myId();
    const ok = await this.confirm.ask(
      mine ? `Keep ${i.item}?` : `Give ${name} ${i.item}?`,
      `${mine ? 'You' : name} will get ${i.item}${others.length ? `, and ${others.join(' and ')} will go to the next in line` : ''}. This can't be undone.`,
      mine ? `Keep ${i.item}` : `Give them ${i.item}`,
      'primary',
    );
    if (!ok) return;
    await this.run(async () => {
      this.set.set(await this.guild.guildRequest<LootSet>('POST', `loot/${encodeURIComponent(s.id)}/choose`, { itemId: i.id, ...(mine ? {} : { memberId }) }));
      this.show(mine ? `You picked ${i.item}` : `${name} gets ${i.item}`);
    });
  }

  // ---------- running one ----------

  protected async closeNow(): Promise<void> {
    const s = this.set();
    if (!s) return;
    const ok = await this.confirm.ask(`Close ${s.name} now?`, 'Nobody can roll after this. Ties are rolled off, the winners are worked out, and Discord is told who won.', 'Close it now', 'primary');
    if (!ok) return;
    await this.run(async () => {
      this.set.set(await this.guild.guildRequest<LootSet>('POST', `loot/${encodeURIComponent(s.id)}/close`));
      this.tab.set('results');
      this.show(`${s.name} is closed`);
    });
  }

  protected async callOff(): Promise<void> {
    const s = this.set();
    if (!s) return;
    const ok = await this.confirm.ask(`Call off ${s.name}?`, 'Nobody wins anything, and members no longer see it. The record of it is kept.', 'Call it off');
    if (!ok) return;
    await this.run(async () => {
      await this.guild.guildRequest('POST', `loot/${encodeURIComponent(s.id)}/cancel`);
      this.show(`${s.name} was called off`);
      this.openSet(null);
    });
  }

  protected async handOut(i: LootItem, roll: LootRoll, fromBank: boolean): Promise<void> {
    const s = this.set();
    if (!s) return;
    const ok = await this.confirm.ask(
      `Hand ${i.item} to ${roll.member.name}?`,
      fromBank && i.location ? `One ${i.item} is taken out of the bank (${i.location.name}), and this is marked as done.` : 'This is marked as done. The bank is not changed.',
      fromBank && i.location ? 'Hand it out and take it from the bank' : 'Hand it out',
      'primary',
    );
    if (!ok) return;
    await this.run(async () => {
      this.set.set(await this.guild.guildRequest<LootSet>('POST', `loot/${encodeURIComponent(s.id)}/hand-out`, { itemId: i.id, memberId: roll.member.id, bank: fromBank }));
      this.show(`${roll.member.name} has ${i.item}`);
    });
  }

  // ---------- starting one ----------

  protected startForm(kind: LootKind, item = ''): void {
    this.formError.set('');
    const tomorrow = new Date(Date.now() + 24 * 3_600_000);
    tomorrow.setMinutes(0, 0, 0);
    this.form.set({
      kind,
      requestId: newRequestId(),
      name: '',
      end: kind === 'quick' ? 'in' : 'at',
      at: localInput(tomorrow),
      minutes: 2,
      oneEach: kind === 'set',
      announce: true,
      items: [],
      typed: item,
    });
    if (item && kind === 'quick') this.addTyped();
    if (this.guild.can('bank.view')) void this.loadBank();
    void this.loadItems();
  }

  private async loadBank(): Promise<void> {
    try {
      this.bank.set(await this.guild.guildRequest<Bank>('GET', 'bank'));
    } catch {
      // Then only typed items.
    }
  }

  protected setForm<K extends keyof LootForm>(key: K, value: LootForm[K]): void {
    this.form.update((f) => f && { ...f, [key]: value });
  }

  /** What the bank has that matches what's typed, less what's already been added. */
  protected readonly stock = computed(() => {
    const b = this.bank();
    const f = this.form();
    if (!b || !f) return [];
    const where = new Map(b.locations.map((l) => [l.id, l.name]));
    const q = guildNameKey(f.typed);
    return b.stock
      .filter((s) => where.has(s.locationId) && (!q || guildNameKey(s.item).includes(q)))
      .map((s) => ({ ...s, location: where.get(s.locationId)!, left: s.count - f.items.filter((i) => i.locationId === s.locationId && guildNameKey(i.item) === guildNameKey(s.item)).reduce((n, i) => n + i.count, 0) }))
      .filter((s) => s.left > 0);
  });

  /** Item names to suggest for what's typed (not from the bank). */
  protected readonly typedHints = computed(() => this.suggest(this.form()?.typed ?? ''));

  protected addFromBank(s: { item: string; locationId: string; location: string; left: number }): void {
    const f = this.form();
    if (!f) return;
    const one: LootFormItem = { key: newRequestId(), item: s.item, count: 1, locationId: s.locationId, location: s.location, max: s.left, classes: [], note: '' };
    this.form.set({ ...f, items: f.kind === 'quick' ? [one] : [...f.items, one], typed: '' });
  }

  protected addTyped(name?: string): void {
    const f = this.form();
    const item = (name ?? f?.typed ?? '').trim().replace(/\s+/g, ' ');
    if (!f || !item) return;
    const one: LootFormItem = { key: newRequestId(), item, count: 1, locationId: null, location: '', max: null, classes: [], note: '' };
    this.form.set({ ...f, items: f.kind === 'quick' ? [one] : [...f.items, one], typed: '' });
  }

  protected setItem(key: string, patch: Partial<LootFormItem>): void {
    this.form.update((f) => f && { ...f, items: f.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) });
  }

  protected dropItem(key: string): void {
    this.form.update((f) => f && { ...f, items: f.items.filter((i) => i.key !== key) });
  }

  protected toggleClass(key: string, cls: string): void {
    const i = this.form()?.items.find((x) => x.key === key);
    if (i) this.setItem(key, { classes: i.classes.includes(cls) ? i.classes.filter((c) => c !== cls) : [...i.classes, cls] });
  }

  /** When rolls would close, by the server's clock; null: when someone closes it. Throws a message if it's not right. */
  protected endsAt(f: LootForm): number | null {
    if (f.end === 'none') return null;
    if (f.end === 'in') return Date.now() + this.guild.clockOffset() + f.minutes * 60_000;
    const t = new Date(f.at).getTime();
    if (!Number.isFinite(t)) throw new Error('When should rolls close? Pick a day and time.');
    if (t < Date.now() + 60_000) throw new Error('Pick a time that is still to come.');
    return t + this.guild.clockOffset();
  }

  protected async start(): Promise<void> {
    const f = this.form();
    if (!f || this.busy()) return;
    if (f.typed.trim() && !f.items.length) this.addTyped();
    const g = this.form()!;
    if (g.kind === 'set' && !g.name.trim()) return this.formError.set('Give it a name, such as “Spring Giveaway”.');
    if (!g.items.length) return this.formError.set('Add at least one item to roll for.');
    let endsAt: number | null;
    try {
      endsAt = this.endsAt(g);
    } catch (e) {
      return this.formError.set((e as Error).message);
    }
    let made: LootSet | null = null;
    const ok = await this.run(async () => {
      made = await this.guild.guildRequest<LootSet>('POST', 'loot', {
        requestId: g.requestId,
        kind: g.kind,
        name: g.kind === 'set' ? g.name.trim() : undefined,
        endsAt,
        oneEach: g.oneEach,
        announce: g.announce,
        items: g.items.map((i) => ({ item: i.item, count: i.count, locationId: i.locationId, classes: i.classes, note: i.note })),
      });
    }, this.formError);
    if (!ok || !made) return;
    const m = made as LootSet;
    this.form.set(null);
    this.openSet(m.id);
    if (m.kind === 'quick') this.itemId.set(m.list[0]?.id ?? null);
    this.show(`${m.kind === 'quick' ? 'Roll-off' : m.name} started${g.announce ? ', and Discord was told' : ''}`);
  }

  // ---------- the record ----------

  protected logText(l: LootLogEntry): string {
    const d = l.detail;
    const who = l.by || 'The server';
    if (l.action === 'roll') return `${who} rolled ${d['roll']}${l.item ? ` for ${l.item}` : ''}`;
    if (l.action === 'tie') {
      const rolls = (d['rolls'] as { member: string; roll: number; rerolls: number[] }[] | undefined) ?? [];
      return `Tie${l.item ? ` for ${l.item}` : ''}! Rolled again: ${rolls.map((r) => `${r.member} ${r.roll} → ${r.rerolls.join(' → ')}`).join(', ')}`;
    }
    if (l.action === 'must-choose') return `${l.for} came out on top for ${l.item}, along with something else: must pick one`;
    if (l.action === 'wins' || l.action === 'no-longer-wins') return `${l.for} ${DID[l.action]}${l.item ? ` ${l.item}` : ''}`;
    if (l.action === 'chose') {
      const gave = (d['gaveUp'] as string[] | undefined)?.filter(Boolean) ?? [];
      return `${who} picked ${l.item}${l.for ? ` for ${l.for}` : ''}${gave.length ? `, giving up ${gave.join(', ')}` : ''}`;
    }
    if (l.action === 'handed-out') return `${who} handed ${l.item} out to ${l.for}${d['bank'] ? `, taking it from the bank (${d['bank']})` : ''}`;
    if (l.action === 'close') return d['time'] ? 'Its time was up, so it closed' : `${who} closed it${d['early'] ? ' early' : ''}`;
    if (l.action === 'start') return `${who} started it`;
    return `${who} ${DID[l.action] ?? l.action}${l.item ? `: ${l.item}` : ''}`;
  }

  protected logWhen(ms: number): string {
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
  }
}

/** A time as a date-and-time box wants it. */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
