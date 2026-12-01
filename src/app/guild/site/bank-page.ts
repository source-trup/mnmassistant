import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ItemCard } from '../../item-card/item-card';
import { firstDir, type Sort } from '../bank-ledger';
import { BankLogic, type BankForm } from '../bank-logic';
import { GuildMascot } from '../guild-mascot';
import type { BankAction, BankMove } from '../shared/types';
import { BankRequests } from './bank-requests';
import { ItemIcon, SiteDialog, SiteToast, Stepper } from './site-bits';
import { SiteWindow } from './site-window';

type Section = 'items' | 'requests' | 'history' | 'places';

/** The guild bank as a page of the guild's site: what's there, asking for it, and (for those who keep it) changing it. */
@Component({
  selector: 'app-bank-page',
  imports: [BankRequests, GuildMascot, ItemCard, ItemIcon, NgTemplateOutlet, SiteDialog, SiteToast, Stepper],
  templateUrl: './bank-page.html',
  styleUrls: ['./site.scss', './site-shelf.scss', './bank-page.scss'],
})
export class BankPage extends BankLogic {
  protected readonly win = inject(SiteWindow);
  /** Which address it's at: requests have their own. */
  readonly part = input<'bank' | 'requests'>('bank');
  readonly partChange = output<'bank' | 'requests'>();
  protected override readonly itemFirst = true;
  protected override readonly flashMs = 7000;

  protected readonly section = signal<Section>('items');
  /** The item being looked at. */
  protected readonly chosen = signal('');
  /** On a narrow window, the ways to narrow the list down are put away until asked for. */
  protected readonly finder = signal(false);

  constructor() {
    super();
    effect(() => {
      const asked = this.part() === 'requests';
      untracked(() => {
        if (asked !== (this.section() === 'requests')) this.section.set(asked ? 'requests' : 'items');
      });
    });
  }

  protected goTo(section: Section): void {
    this.toTab(section === 'history' ? 'history' : section === 'places' ? 'places' : 'stock');
    this.section.set(section);
    this.partChange.emit(section === 'requests' ? 'requests' : 'bank');
  }

  protected num(n: number): string {
    return n.toLocaleString();
  }

  protected readonly openRequests = this.guild.openRequests;
  protected readonly allCount = computed(() => this.ledger().reduce((n, r) => n + r.total, 0));

  protected readonly detail = computed(() => {
    const row = this.ledger().find((r) => r.item === this.chosen());
    return row ? { row, card: this.lines().get(row.item)!.card } : null;
  });

  /** Some of it has been there longer than the rest. */
  protected lotsDiffer(row: { places: readonly { lots: readonly unknown[] }[] }): boolean {
    return row.places.some((p) => p.lots.length > 1);
  }

  protected choose(item: string): void {
    this.chosen.set(item);
  }

  protected override request(item: string): void {
    this.guild.requestDraft.set({ item });
  }

  protected seeHistory(item: string): void {
    if (!this.win.wide()) this.chosen.set('');
    this.goTo('history');
    this.search.set(item);
    this.place.set('');
  }

  protected seePlace(id: string): void {
    this.goTo('items');
    this.clear();
    this.place.set(id);
  }

  // ---------- the list ----------

  /** Ways to sort it, in words. */
  protected readonly sortChoices = computed(() => [
    { id: 'name:1', label: 'Name, A to Z' },
    { id: 'qty:-1', label: 'Most of it first' },
    { id: 'qty:1', label: 'Least of it first' },
    ...(this.canTimes()
      ? [
          { id: 'age:-1', label: 'Longest in the bank first' },
          { id: 'age:1', label: 'Newest in the bank first' },
          { id: 'here:-1', label: 'Longest in its place first' },
        ]
      : []),
    ...[...new Set([...this.columns(), ...this.statChoices()])].map((k) => ({ id: `${k}:${firstDir(k)}`, label: `Best ${this.KEY_LABEL[k]} first` })),
  ]);
  protected readonly sortId = computed(() => `${this.sort().by}:${this.sort().dir}`);

  protected sortAs(id: string): void {
    const [by, dir] = id.split(':');
    this.sorted.set({ by, dir: Number(dir) } as Sort);
  }

  protected readonly flat = computed(() => this.drawn().flatMap((g) => g.lines));

  // ---------- entries ----------

  private readonly VERB: Record<BankAction, string> = { add: 'Put items in', remove: 'Take items out', move: 'Move items', set: 'Fix a count' };
  private readonly WITH: Record<BankAction, string> = { add: 'Put in', remove: 'Take out', move: 'Move', set: 'Fix the count of' };

  /** Starts an entry: for an item (then it's about where most of it is), or for one to be chosen. */
  protected begin(action: BankAction, item = ''): void {
    const row = item ? this.ledger().find((r) => r.item === item) : null;
    const most = [...(row?.places ?? [])].sort((a, b) => b.count - a.count)[0];
    this.openForm(action, item, most?.id ?? '');
  }

  protected heading(f: BankForm): string {
    return f.picked && f.item ? `${this.WITH[f.action]} ${f.item}` : this.VERB[f.action];
  }

  protected override pick(item: string): void {
    super.pick(item);
    const f = this.form();
    const row = this.ledger().find((r) => r.item.toLowerCase() === item.trim().toLowerCase());
    if (!f || f.action === 'add' || !row) return;
    this.setWhere([...row.places].sort((a, b) => b.count - a.count)[0].id);
  }

  /** Back to choosing the item. */
  protected unpick(): void {
    this.typeItem('');
  }

  protected setWhere(id: string): void {
    this.set('locationId', id);
    const f = this.form();
    if (f?.action === 'set') this.set('count', String(this.countOf(f.item, id)));
    if (f?.toLocationId === id) this.set('toLocationId', '');
  }

  /** Where it can be taken from, or put: each location with how many are there. */
  protected readonly wheres = computed(() => {
    const f = this.form();
    if (!f) return [];
    return (this.bank()?.locations ?? []).map((l) => ({ ...l, count: this.countOf(f.item, l.id) })).filter((l) => !this.fromStock() || l.count > 0);
  });

  protected readonly tos = computed(() => {
    const f = this.form();
    return (this.bank()?.locations ?? []).filter((l) => l.id !== f?.locationId).map((l) => ({ ...l, count: f ? this.countOf(f.item, l.id) : 0 }));
  });

  /** What saving will do, in a sentence; or why it can't be. */
  protected readonly outcome = computed<{ text: string; bad: boolean } | null>(() => {
    const f = this.form();
    if (!f?.picked || !f.item.trim()) return null;
    const n = Number(f.count);
    const bad = (text: string) => ({ text, bad: true });
    const name = (id: string) => this.bank()?.locations.find((l) => l.id === id)?.name ?? '';
    const there = this.there();
    if (!f.locationId) return bad(this.fromStock() ? 'The bank has none of these.' : 'Choose where.');
    if (!f.count.trim() || !Number.isInteger(n) || n < (f.action === 'set' ? 0 : 1)) return bad('How many? Type a whole number.');
    switch (f.action) {
      case 'add':
        return { text: `${name(f.locationId)} will go from ${there} to ${there + n}.`, bad: false };
      case 'remove':
        return n > there ? bad(`${name(f.locationId)} only has ${there}.`) : { text: `${name(f.locationId)} will go from ${there} to ${there - n}.`, bad: false };
      case 'move':
        if (n > there) return bad(`${name(f.locationId)} only has ${there}.`);
        if (!f.toLocationId) return bad('Choose where they’re going.');
        return { text: `${n} will move from ${name(f.locationId)} to ${name(f.toLocationId)}.`, bad: false };
      default:
        return n === there ? bad(`${name(f.locationId)} already says ${there}. Change the number if it’s wrong.`) : { text: `${name(f.locationId)} will change from ${there} to ${n}.`, bad: false };
    }
  });

  protected submitLabel(f: BankForm): string {
    switch (f.action) {
      case 'add':
        return `Put in ${f.count} × ${f.item}`;
      case 'remove':
        return `Take out ${f.count} × ${f.item}`;
      case 'move':
        return `Move ${f.count} × ${f.item}`;
      default:
        return `Change the count to ${f.count}`;
    }
  }

  protected async enter(): Promise<void> {
    const f = this.form();
    const o = this.outcome();
    if (!f || !o) return;
    if (o.bad) return this.formError.set(o.text);
    await this.save();
  }

  protected override savedText(f: BankForm): string {
    const at = this.bank()?.locations.find((l) => l.id === f.locationId)?.name ?? '';
    const to = this.bank()?.locations.find((l) => l.id === f.toLocationId)?.name ?? '';
    switch (f.action) {
      case 'add':
        return `✓ Put ${f.count} × ${f.item} in ${at}.`;
      case 'remove':
        return `✓ Took ${f.count} × ${f.item} out of ${at}.`;
      case 'move':
        return `✓ Moved ${f.count} × ${f.item} from ${at} to ${to}.`;
      default:
        return `✓ ${at} now has ${f.count} × ${f.item}.`;
    }
  }

  // ---------- history ----------

  /** What happened, in words. */
  protected happened(m: BankMove): string {
    return { add: 'Put in', remove: 'Taken out', move: m.delta < 0 ? 'Moved away' : 'Moved here', set: 'Count fixed' }[m.action];
  }
}
