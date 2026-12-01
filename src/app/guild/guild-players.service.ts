import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { GuildService } from './guild.service';
import type { GuildPlayer, PlayerList } from './shared/types';

export const PLAYER_LIST_INFO: Record<PlayerList, { icon: string; name: string; full: string }> = {
  naughty: { icon: '😈', name: 'Naughty', full: 'Naughty' },
  nice: { icon: '😇', name: 'Nice', full: 'Nice' },
  banned: { icon: '⛔', name: 'Banned', full: 'Banned / Do not recruit' },
};

/** Two ways of typing a name that mean the same player (as the server has it). */
export function guildNameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
}

/** The guild's naughty, nice and banned lists: for its own panel, and for checking names in your own lists. */
@Injectable({ providedIn: 'root' })
export class GuildPlayers {
  private readonly guild = inject(GuildService);
  private readonly got = signal<{ guild: string; list: GuildPlayer[] } | null>(null);
  readonly allowed = computed(() => this.guild.can('players.add'));
  /** Null until they've been asked for, and when you may not see them (signed out, or your rank changed). */
  readonly list = computed(() => {
    const g = this.got();
    return g && this.allowed() && g.guild === this.guild.guildId() ? g.list : null;
  });
  /** Who approves entries, the way the guild would say it. */
  readonly reviewers = computed(() => this.guild.style()?.reviewers ?? 'a guild officer');
  private readonly byName = computed(() => new Map((this.list() ?? []).map((p) => [guildNameKey(p.name), p])));
  /** Which version of the lists was last got. */
  private gotRev = -1;
  private asked = 0;

  constructor() {
    // Nothing of the guild's is kept once you may not see it.
    effect(() => {
      if (this.allowed()) return;
      this.asked++;
      this.got.set(null);
    });
  }

  async load(): Promise<void> {
    const n = ++this.asked;
    const rev = this.guild.rev('players');
    const guild = this.guild.guildId();
    const list = await this.guild.guildRequest<GuildPlayer[]>('GET', 'players?banned=1');
    if (n !== this.asked) return; // a later answer is on its way
    this.gotRev = rev;
    this.got.set({ guild, list });
  }

  /** Gets them unless what's here is up to date. Never fails: it's only a hint beside someone's own lists. */
  async keepFresh(): Promise<void> {
    if (!this.allowed() || (this.list() && this.gotRev === this.guild.rev('players'))) return;
    await this.load().catch(() => undefined);
  }

  find(name: string): GuildPlayer | null {
    return this.byName().get(guildNameKey(name)) ?? null;
  }
}
