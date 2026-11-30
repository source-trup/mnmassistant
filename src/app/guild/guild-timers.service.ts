import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { TimerItem } from '../models';
import { spokenDuration } from '../time';
import { TrackerStore } from '../tracker.store';
import { GuildError, GuildService, newRequestId } from './guild.service';
import type { SharedTimer, TimerOp, TimerState } from './shared/types';

/** A shared timer in this computer's time, and what you may do with it. */
export interface GuildTimerView extends SharedTimer {
  mine: boolean;
  canWork: boolean;
  canEnd: boolean;
  /** Your own timer on this board that it comes from, if it does. */
  localId: string | null;
}

/**
 * Shared timers. A timer you share stays your own timer: this keeps the guild's copy the same as yours, and yours the same
 * as what others do to it. Everyone else sees the guild's copy in a panel of its own.
 *
 * If both changed at once, what's on the server wins: someone pressed that button, and it has already reached others.
 */
@Injectable({ providedIn: 'root' })
export class GuildTimers {
  private readonly store = inject(TrackerStore);
  private readonly guild = inject(GuildService);

  /** Set while a request is being made about a timer (by your timer's id). */
  readonly busy = signal<ReadonlySet<string>>(new Set());
  readonly problem = signal('');

  readonly all = computed<GuildTimerView[]>(() => {
    const me = this.guild.memberId();
    const offset = this.guild.clockOffset();
    const local = new Map(this.store.timers().flatMap((t) => (t.shared ? [[t.shared.id, t.id] as const] : [])));
    return this.guild.timers().map((t) => {
      const mine = t.owner.id === me;
      return {
        ...t,
        endsAt: t.endsAt === null ? null : t.endsAt - offset,
        mine,
        canWork: mine || t.open,
        canEnd: mine || this.guild.can('timers.manage'),
        localId: mine ? (local.get(t.id) ?? null) : null,
      };
    });
  });

  /** What each timer you share looked like here when it last agreed with the server, and the server's version then. */
  private readonly agreed = new Map<string, { local: string; version: number }>();
  private readonly pushing = new Set<string>();
  /** Shared timers seen on your board, so that deleting one stops sharing it. */
  private known = new Map<string, true>();
  private readonly told = new Set<string>();

  constructor() {
    effect(() => {
      this.store.timers();
      this.store.counters();
      this.guild.timers();
      this.guild.pulses();
      if (this.guild.can('timers.use') && this.guild.pulses()) untracked(() => this.sync());
    });
    effect(() => {
      this.store.now();
      untracked(() => this.alerts());
    });
  }

  view(id: string): GuildTimerView | undefined {
    return this.all().find((t) => t.id === id);
  }

  /** When it ends, counting a repeating one's later rounds. */
  endsAt(t: SharedTimer, now: number): number | null {
    if (t.endsAt === null || !t.repeat || t.endsAt > now) return t.endsAt;
    return t.endsAt + Math.ceil((now - t.endsAt + 1) / t.durationMs) * t.durationMs;
  }

  // ---------- sharing your own ----------

  async share(timer: TimerItem): Promise<void> {
    const camp = this.store.campOfTimer(timer.id);
    await this.about(timer.id, async () => {
      const t = await this.guild.guildRequest<SharedTimer>('POST', 'timers', { requestId: newRequestId(), kind: camp ? 'camp' : 'timer', open: true, ...this.toServer(this.local(timer)) });
      this.guild.setTimer(t.id, t);
      this.store.updateTimer(timer.id, { shared: { id: t.id, lastKill: 0 } });
      const now = this.store.timers().find((x) => x.id === timer.id);
      if (now) this.agreed.set(t.id, { local: JSON.stringify(this.local(now)), version: t.version });
    });
  }

  async unshare(timer: TimerItem): Promise<void> {
    const id = timer.shared?.id;
    if (!id) return;
    await this.about(timer.id, async () => {
      await this.end(id);
      this.unlink(timer.id, id);
    });
  }

  async setOpen(id: string, open: boolean, timerId = id): Promise<void> {
    await this.about(timerId, async () => {
      const t = await this.guild.guildRequest<SharedTimer>('PATCH', `timers/${id}`, { open });
      const a = this.agreed.get(id);
      // Nothing about the countdown changed, unless others worked it just before.
      if (a && t.version === a.version + 1) a.version = t.version;
      this.guild.setTimer(id, this.keepKills(t));
    });
  }

  // ---------- working anyone's ----------

  async op(id: string, op: TimerOp): Promise<void> {
    try {
      const t = await this.guild.guildRequest<SharedTimer>('POST', `timers/${id}/op`, op);
      this.guild.setTimer(id, this.keepKills(t));
      this.problem.set('');
    } catch (e) {
      this.problem.set((e as Error).message);
      if (e instanceof GuildError && e.status === 404) this.guild.setTimer(id, null);
    }
  }

  /** Stops sharing it, for everyone. */
  async end(id: string): Promise<void> {
    try {
      await this.guild.guildRequest('DELETE', `timers/${id}`);
    } catch (e) {
      if (!(e instanceof GuildError && e.status === 404)) throw e; // already gone is fine
    }
    this.known.delete(id);
    this.guild.setTimer(id, null);
  }

  private keepKills(t: SharedTimer): SharedTimer {
    const kills = this.guild.timers().find((x) => x.id === t.id)?.kills;
    return kills ? { ...t, kills } : t;
  }

  private async about(timerId: string, work: () => Promise<void>): Promise<void> {
    if (this.busy().has(timerId)) return;
    this.busy.update((s) => new Set(s).add(timerId));
    try {
      await work();
      this.problem.set('');
    } catch (e) {
      this.problem.set((e as Error).message);
    } finally {
      this.busy.update((s) => new Set([...s].filter((x) => x !== timerId)));
    }
  }

  // ---------- keeping yours and the guild's the same ----------

  private sync(): void {
    const me = this.guild.memberId();
    const remote = new Map(this.guild.timers().map((t) => [t.id, t]));
    const here = new Map<string, true>();
    for (const timer of this.store.timers()) {
      const id = timer.shared?.id;
      if (!id || this.busy().has(timer.id)) {
        if (id) here.set(id, true);
        continue;
      }
      const t = remote.get(id);
      if (!t || t.owner.id !== me) {
        // An officer stopped it, or this board was loaded from someone else's layout file.
        this.unlink(timer.id, id);
        continue;
      }
      here.set(id, true);
      const a = this.agreed.get(id);
      const now = JSON.stringify(this.local(timer));
      if (!a || t.version > a.version) this.follow(timer, t);
      else if (now !== a.local && !this.pushing.has(id)) void this.push(timer, id, a.version, now);
    }
    // One that was on your board and isn't any more: you deleted it.
    for (const id of this.known.keys()) if (!here.has(id) && remote.has(id)) void this.end(id).catch(() => {});
    this.known = here;
  }

  private follow(timer: TimerItem, t: SharedTimer): void {
    const offset = this.guild.clockOffset();
    this.store.applyShared(
      timer.id,
      { endsAt: t.endsAt === null ? null : t.endsAt - offset, pausedRemainingMs: t.pausedMs, ph: t.ph, named: t.named, phSinceNamed: t.phSince },
      (t.kills ?? []).map((k) => ({ ...k, at: k.at - offset })),
    );
    const now = this.store.timers().find((x) => x.id === timer.id);
    if (now) this.agreed.set(t.id, { local: JSON.stringify(this.local(now)), version: t.version });
  }

  private async push(timer: TimerItem, id: string, version: number, local: string): Promise<void> {
    this.pushing.add(id);
    try {
      const t = await this.guild.guildRequest<SharedTimer>('PATCH', `timers/${id}`, { version, ...this.toServer(this.local(timer)) });
      this.agreed.set(id, { local, version: t.version });
      this.pushing.delete(id);
      this.guild.setTimer(id, this.keepKills(t));
    } catch (e) {
      this.pushing.delete(id);
      if (e instanceof GuildError && (e.status === 409 || e.status === 404)) this.guild.nudge(); // others were first: follow them
      else this.problem.set((e as Error).message); // tried again at the next check-in
    }
  }

  private unlink(timerId: string, id: string): void {
    this.known.delete(id);
    this.agreed.delete(id);
    this.store.updateTimer(timerId, { shared: undefined });
  }

  /** Everything about your timer that the guild's copy has, in this computer's time. */
  private local(t: TimerItem): TimerState {
    const camp = this.store.campOfTimer(t.id);
    return {
      name: t.name.slice(0, 60),
      durationMs: t.durationMs,
      endsAt: t.endsAt,
      pausedMs: t.pausedRemainingMs,
      repeat: t.repeat,
      warnMs: t.warnMs ?? null,
      ph: camp?.ph ?? 0,
      named: camp?.named ?? 0,
      phSince: camp?.phSinceNamed ?? 0,
    };
  }

  private toServer(s: TimerState): TimerState {
    const offset = this.guild.clockOffset();
    return { ...s, endsAt: s.endsAt === null ? null : Math.max(0, Math.round(s.endsAt + offset)), pausedMs: s.pausedMs === null ? null : Math.round(s.pausedMs), durationMs: Math.round(s.durationMs) };
  }

  // ---------- alerts for shared timers on your board ----------

  private alerts(): void {
    if (!this.store.guildTimersOn()) return;
    const now = this.store.now();
    const board = new Set(this.store.guildTimers().map((p) => p.id));
    for (const t of this.all()) {
      if (!board.has(t.id) || t.localId || t.endsAt === null) continue;
      const left = t.endsAt - now;
      const up = `${t.id}:${t.endsAt}`;
      if (left <= 0) {
        // Only as it happens: not for one that was up before the page opened.
        if (!this.told.has(up) && left > -15_000) this.store.announce(`${t.name} is up`);
        this.told.add(up);
      } else if (t.warnMs && t.warnMs < t.durationMs && left <= t.warnMs && !this.told.has(`w${up}`)) {
        if (left > t.warnMs - 15_000) this.store.announce(`${t.name} is up in ${spokenDuration(left)}`);
        this.told.add(`w${up}`);
      }
    }
  }
}
