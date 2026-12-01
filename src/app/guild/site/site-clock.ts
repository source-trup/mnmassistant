import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DEFAULT_SPEED, formatGameClock, formatGameHour, gameTime, msUntilGameMinute } from '../../game-clock/game-time';
import { TrackerStore } from '../../tracker.store';

/** Your time and the game's, as on the board's toolbar, but only to read: there's nothing here to set. */
@Component({
  selector: 'app-site-clock',
  template: `
    <span class="part">
      <span class="lbl">Your time</span>
      <span class="t">{{ local() }}</span>
    </span>
    <span class="part game">
      <span class="lbl">Game time</span>
      <span class="t">{{ game() }}</span>
    </span>
    <span class="part next">
      @for (m of marks(); track m.label) {
        <span>{{ m.label }} in {{ m.text }}</span>
      }
    </span>
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0 1.1rem;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .part {
      display: flex;
      flex-direction: column;
      line-height: 1.25;
    }
    .lbl,
    .next {
      font-size: 0.8rem;
      color: var(--text);
    }
    .t {
      font-size: 1.15rem;
      font-weight: 700;
      color: var(--bone);
    }
    .game .t {
      color: var(--spirit);
    }
    /* A phone's bar has room for the two times; its menu has the rest. */
    @container win (max-width: 46rem) {
      :host(:not(.full)) {
        flex-wrap: nowrap;
        gap: 0 0.7rem;
        overflow: hidden;
      }
      :host(:not(.full)) .next {
        display: none;
      }
      :host(:not(.full)) .t {
        font-size: 1rem;
      }
      :host(:not(.full)) .lbl {
        font-size: 0.72rem;
      }
    }
  `,
})
export class SiteClock {
  private readonly store = inject(TrackerStore);
  private readonly now = signal(Date.now());
  private readonly offset = computed(() => this.store.gameClock().offset);

  protected readonly local = computed(() => new Date(this.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  protected readonly game = computed(() => formatGameClock(gameTime(this.now(), DEFAULT_SPEED, this.offset()).minutes));
  /** Nightfall and morning, soonest first. */
  protected readonly marks = computed(() =>
    [18, 6]
      .map((hour) => ({ label: formatGameHour(hour), ms: msUntilGameMinute(this.now(), hour * 60, DEFAULT_SPEED, this.offset()) }))
      .sort((a, b) => a.ms - b.ms)
      .map((m) => ({ label: m.label, text: inMinutes(m.ms) })),
  );

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}

function inMinutes(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m === 0) return 'under 1 min';
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
