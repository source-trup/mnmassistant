import { computed, effect, inject, signal, untracked } from '@angular/core';
import { ConfirmService } from '../confirm.service';
import { PriceService } from '../prices/price.service';
import { TrackerStore } from '../tracker.store';
import { GuildError, GuildService } from './guild.service';
import { LIMITS, type GuildArea } from './shared/types';

/** What the guild's panels have in common: loading when their part of the data changes, and doing one thing at a time. */
export abstract class GuildPanelBase {
  protected readonly store = inject(TrackerStore);
  protected readonly guild = inject(GuildService);
  protected readonly confirm = inject(ConfirmService);
  protected readonly prices = inject(PriceService);
  protected readonly LIMITS = LIMITS;

  protected readonly error = signal('');
  protected readonly formError = signal('');
  protected readonly busy = signal(false);
  protected readonly flash = signal('');
  /** How long it stays. */
  protected readonly flashMs: number = 3000;
  protected readonly myId = this.guild.memberId;
  /** Item names the guild has used. */
  protected readonly items = signal<string[]>([]);

  private seq = 0;
  private flashTimer?: ReturnType<typeof setTimeout>;

  protected constructor(area: GuildArea) {
    effect(() => {
      this.guild.guildId();
      this.guild.rev(area);
      untracked(() => void this.load());
    });
  }

  /** Gets what the panel shows. Throws a GuildError with a message fit to show. */
  protected abstract fetch(): Promise<void>;

  protected async load(): Promise<void> {
    if (!this.guild.current()) return;
    const n = ++this.seq;
    try {
      await this.fetch();
      if (n === this.seq) this.error.set('');
    } catch (e) {
      if (n === this.seq) this.error.set((e as Error).message);
    }
  }

  /** Does something, then reloads. What went wrong is shown in `problem` (and stays there, even after the reload). */
  protected async run(work: () => Promise<void>, problem = this.error): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    problem.set('');
    try {
      await work();
      await this.load();
      this.guild.nudge();
      return true;
    } catch (e) {
      const why = (e as Error).message;
      if (e instanceof GuildError && (e.status === 409 || e.status === 404)) await this.load();
      problem.set(why);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected show(text: string): void {
    this.flash.set(text);
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => this.flash.set(''), this.flashMs);
  }

  /** Item names for a suggestion list: ones the guild has used, then MnMdb's. */
  protected suggest(typed: string): string[] {
    const q = typed.trim().toLowerCase();
    if (q.length < 2) return [];
    const all = new Map<string, string>();
    for (const n of [...this.items(), ...this.prices.names()]) if (!all.has(n.toLowerCase())) all.set(n.toLowerCase(), n);
    const hits = [...all].filter(([k]) => k.includes(q) && k !== q);
    return hits
      .sort(([a], [b]) => Number(b.startsWith(q)) - Number(a.startsWith(q)))
      .slice(0, 12)
      .map(([, n]) => n);
  }

  protected async loadItems(): Promise<void> {
    void this.prices.load();
    try {
      this.items.set(await this.guild.guildRequest<string[]>('GET', 'items'));
    } catch {
      // Only suggestions.
    }
  }

  protected day(ms: number): string {
    const d = new Date(ms);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  }

  protected when(ms: number): string {
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  protected readonly guildName = computed(() => this.guild.current()?.name ?? 'the guild');
}
