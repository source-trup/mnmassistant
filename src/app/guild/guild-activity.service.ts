import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { GuildService } from './guild.service';
import type { Activity, ActivityItem } from './shared/types';

/** What others in the guild have done lately, and how much of it you haven't looked at. */
@Injectable({ providedIn: 'root' })
export class GuildActivity {
  private readonly guild = inject(GuildService);
  private readonly got = signal<{ guild: string; activity: Activity } | null>(null);
  private readonly current = computed(() => {
    const g = this.got();
    return g && g.guild === this.guild.guildId() ? g.activity : null;
  });

  /** Newest first; only what your rank may see now. */
  readonly items = computed(() => {
    const a = this.current();
    if (!a) return [];
    const sees: Record<ActivityItem['area'], boolean> = { bank: this.guild.can('bank.view'), notes: this.guild.can('notes.edit'), players: this.guild.can('players.add'), wishlists: this.guild.can('wishlist.use') };
    return a.items.filter((i) => sees[i.area]).map((i) => ({ ...i, fresh: i.at > a.seenAt }));
  });
  readonly fresh = computed(() => this.items().filter((i) => i.fresh).length);

  private asked = 0;
  /** After the first check-in, so it isn't asked for twice. */
  private readonly ready = computed(() => this.guild.pulses() > 0);

  constructor() {
    effect(() => {
      const ready = this.ready() && !!this.guild.guildId();
      for (const area of ['bank', 'notes', 'players', 'wishlists'] as const) this.guild.rev(area);
      this.guild.can('notes.leaders'); // the list may have been theirs
      untracked(() => {
        if (ready) void this.load();
        else {
          this.asked++;
          this.got.set(null);
        }
      });
    });
  }

  private async load(): Promise<void> {
    const n = ++this.asked;
    const guild = this.guild.guildId();
    try {
      const activity = await this.guild.guildRequest<Activity>('GET', 'activity');
      if (n === this.asked) this.got.set({ guild, activity });
    } catch {
      // Only news: the next change asks again.
    }
  }

  /** You've looked at what's listed. */
  see(): void {
    const g = this.got();
    if (!g || !this.fresh()) return;
    const at = g.activity.now;
    this.asked++; // an answer on its way would bring the marks back
    this.got.set({ ...g, activity: { ...g.activity, seenAt: at } });
    void this.guild.guildRequest('POST', 'activity/seen', { at }).catch(() => undefined);
  }
}
