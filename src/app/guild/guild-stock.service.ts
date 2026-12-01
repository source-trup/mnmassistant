import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { SLOT_TYPES, STATS, type GearItem, type SlotType } from '../gear/gear';
import { cardFromFacts, type CardData } from '../item-card/card-data';
import { factsOf } from './bank-ledger';
import { guildNameKey } from './guild-players.service';
import { GuildService } from './guild.service';
import type { Bank } from './shared/types';

/**
 * The guild bank, for the tools that aren't the guild's: the Wishlist and Gear Planner say what it has, and the Gear Planner
 * knows the items the guild made itself. Nothing of it when you're not signed in, or may not see the bank.
 */
@Injectable({ providedIn: 'root' })
export class GuildStock {
  private readonly guild = inject(GuildService);
  private readonly got = signal<{ guild: string; bank: Bank } | null>(null);
  private readonly allowed = computed(() => this.guild.can('bank.view'));
  private readonly bank = computed(() => {
    const g = this.got();
    return g && this.allowed() && g.guild === this.guild.guildId() ? g.bank : null;
  });
  /** There's a bank to say something about. */
  readonly known = computed(() => this.bank() !== null);
  /** Whether you may ask for what it has. */
  readonly canAsk = computed(() => this.guild.can('requests.add'));

  private readonly counts = computed(() => {
    const out = new Map<string, number>();
    for (const s of this.bank()?.stock ?? []) {
      const key = guildNameKey(s.item);
      out.set(key, (out.get(key) ?? 0) + s.count);
    }
    return out;
  });

  /** Items the databases don't have, as the guild entered them. */
  private readonly made = computed(() => (this.bank()?.items ?? []).filter((i) => i.own && !i.known).map((i) => ({ name: i.item, facts: factsOf(i) })));
  private readonly cards = computed(() => new Map(this.made().flatMap((m) => (m.facts ? [[guildNameKey(m.name), cardFromFacts(m.name, m.facts, true)] as const] : []))));
  /** The ones that can be worn, for the Gear Planner. */
  readonly gear = computed<readonly GearItem[]>(() => this.made().flatMap((m) => toGear(m.name, m.facts) ?? []));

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

  /** How many of an item the bank has. */
  count(name: string): number {
    return this.counts().get(guildNameKey(name)) ?? 0;
  }

  /** The card of an item the guild made. */
  card(name: string): CardData | null {
    return this.cards().get(guildNameKey(name)) ?? null;
  }

  /** Opens Bank Requests with the item filled in. */
  ask(name: string): void {
    const key = guildNameKey(name);
    // As the bank spells it.
    const item = this.bank()?.stock.find((s) => guildNameKey(s.item) === key)?.item;
    if (item) this.guild.requestItem(item);
  }

  /**
   * Gets the bank unless what's here is up to date. Call it in an effect: it asks again when the bank changes (or at the next
   * check-in, if that failed). Never fails: it's only a hint beside someone's own things.
   */
  keepFresh(): void {
    if (!this.guild.pulses()) return; // the first check-in says how far along the bank is
    const rev = this.guild.rev('bank');
    const guild = this.guild.guildId();
    if (!this.allowed() || !guild || (this.gotRev === rev && this.got()?.guild === guild)) return;
    const n = ++this.asked;
    this.guild.guildRequest<Bank>('GET', 'bank').then(
      (bank) => {
        if (n !== this.asked) return; // a later answer is on its way
        this.gotRev = rev;
        this.got.set({ guild, bank });
      },
      () => undefined,
    );
  }
}

function toGear(name: string, f: ReturnType<typeof factsOf>): GearItem | null {
  const slots = (f?.slots ?? []).filter((s): s is SlotType => (SLOT_TYPES as readonly string[]).includes(s));
  if (!f || !slots.length) return null;
  return {
    id: guildItemId(name),
    name,
    slots,
    stats: Object.fromEntries(STATS.filter((k) => f.stats?.[k]).map((k) => [k, f.stats![k]])),
    dmg: f.dmg ?? 0,
    delay: f.delay ?? 0,
    twoHand: f.twoHand ?? false,
    classes: f.classes ?? [],
    races: f.races ?? [],
    flags: f.flags ?? [],
    crafted: null,
    drops: [],
    icon: null,
    custom: { iconUrl: f.icon ?? null, source: f.source ?? '', guild: true },
  };
}

/**
 * Always the same for the same name, so a character goes on wearing it. Below the ids of your own items (which are negative,
 * down to −2⁴⁰), and 40 bits long.
 */
export function guildItemId(name: string): number {
  const hash = (seed: number) => {
    let h = seed >>> 0;
    for (const c of guildNameKey(name)) h = Math.imul(h ^ c.codePointAt(0)!, 16_777_619) >>> 0;
    return h;
  };
  return -(2 ** 41 + hash(2_166_136_261) * 256 + (hash(40_389) & 255));
}
