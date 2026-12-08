import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { GuildService } from './guild.service';
import { REACTION_EMOJI, guildPicture, type GuildReaction } from './guild-style';

const calm = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A little reaction: the guild's own emote (moving, unless you prefer less motion), or an emoji for a guild without one.
 * Decoration only: say what it means in words beside it.
 */
@Component({
  selector: 'app-guild-react',
  host: { 'aria-hidden': 'true', '[style.width.px]': 'size()', '[style.height.px]': 'size()' },
  template: `
    @if (picture(); as p) {
      <img [src]="still || rest() ? p.still : (p.moving ?? p.still)" alt="" draggable="false" />
    } @else {
      <span [style.font-size.px]="size() * 0.78">{{ emoji() }}</span>
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      vertical-align: middle;
      user-select: none;
      pointer-events: none;
    }
    img {
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
    span {
      line-height: 1;
    }
  `,
})
export class GuildReact {
  /** A reaction, or 'loot' for the loot rolls' own picture. */
  readonly name = input.required<GuildReaction | 'loot'>();
  readonly size = input(28);
  /** Still, where many sit together (a list's reactions). */
  readonly rest = input(false);
  private readonly guild = inject(GuildService);
  protected readonly still = calm();
  protected readonly picture = computed(() => {
    const n = this.name();
    const style = this.guild.style();
    return n === 'loot' ? (style?.art?.loot ?? null) : (style?.reactions?.[n] ?? null);
  });
  protected readonly emoji = computed(() => {
    const n = this.name();
    return n === 'loot' ? '🎲' : REACTION_EMOJI[n];
  });
}

/** What a roll deserves. */
export function rollReaction(n: number): { react: GuildReaction | null; say: string } {
  if (n === 100) return { react: 'party', say: 'A perfect 100!' };
  if (n >= 90) return { react: 'hype', say: 'What a roll!' };
  if (n === 1) return { react: 'oops', say: 'A 1. Ouch!' };
  if (n <= 5) return { react: 'oops', say: 'Ouch!' };
  return { react: null, say: '' };
}

const COUNT_MS = 480;
const SPIN_MS = 900;
const STOP_GAP_MS = 380;
const HOLD_MS = 2200;

/**
 * Your roll, played out like a slot machine: a countdown, three reels spinning, then stopping one by one on the number.
 * Starts as soon as it's shown (while the server makes the roll); `value` arrives when it has. With less motion, the
 * number just appears. Says what it rolled to screen readers. `done` when it has been shown long enough (or clicked).
 */
@Component({
  selector: 'app-loot-dice',
  imports: [GuildReact],
  host: { '(click)': 'finish()', '[class.revealed]': 'phase() === "shown"' },
  template: `
    <div class="machine" aria-hidden="true">
      @if (phase() === 'count') {
        <div class="count">
          <app-guild-react name="loot" [size]="big() ? 72 : 52" />
          @for (n of [counter()]; track n) {
            <span class="n">{{ n }}</span>
          }
        </div>
      } @else {
        <div class="reels">
          @for (d of digits(); track $index) {
            <span class="reel" [class.spin]="!stopped()[$index]" [class.dim]="dimmed($index)" [class.thunk]="stopped()[$index]">{{ d }}</span>
          }
        </div>
      }
    </div>
    @if (phase() === 'shown') {
      <p class="say" aria-hidden="true">
        @if (reaction().react; as r) {
          <app-guild-react [name]="r" [size]="big() ? 64 : 44" />
        }
        <span>{{ reaction().say || 'You rolled ' + value() }}</span>
      </p>
    }
    <p class="sr" aria-live="assertive">{{ spoken() }}</p>
  `,
  styleUrl: './loot-dice.scss',
})
export class LootDice {
  readonly value = input<number | null>(null);
  /** Bigger, for the guild site. */
  readonly big = input(false);
  readonly done = output<void>();

  protected readonly phase = signal<'count' | 'spin' | 'shown'>(calm() ? 'spin' : 'count');
  protected readonly counter = signal(3);
  protected readonly digits = signal(['0', '0', '0']);
  protected readonly stopped = signal([false, false, false]);
  protected readonly spoken = signal('Rolling…');
  protected readonly reaction = computed(() => rollReaction(this.value() ?? 50));

  private readonly timers: ReturnType<typeof setTimeout>[] = [];
  private spinner?: ReturnType<typeof setInterval>;
  private spinFrom = 0;
  private stopping = false;
  private finished = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clear());
    if (this.phase() === 'count') {
      this.later(() => this.counter.set(2), COUNT_MS);
      this.later(() => this.counter.set(1), COUNT_MS * 2);
      this.later(() => this.spin(), COUNT_MS * 3);
    } else this.spin();
    // Once it has spun a while and the number is here, the reels stop.
    effect(() => {
      const v = this.value();
      if (v !== null && this.phase() === 'spin') this.later(() => this.stop(v), Math.max(0, this.spinFrom + (calm() ? 0 : SPIN_MS) - Date.now()));
    });
  }

  protected dimmed(i: number): boolean {
    const v = this.value();
    // The leading zeros, once stopped: 007 reads as 7.
    return this.stopped()[i] && v !== null && ((i === 0 && v < 100) || (i === 1 && v < 10));
  }

  private spin(): void {
    this.phase.set('spin');
    this.spinFrom = Date.now();
    if (calm()) return;
    this.spinner = setInterval(() => {
      const s = this.stopped();
      this.digits.update((d) => d.map((x, i) => (s[i] ? x : String(Math.floor(Math.random() * 10)))));
    }, 55);
  }

  private stop(v: number): void {
    if (this.stopping) return;
    this.stopping = true;
    const final = String(v).padStart(3, '0').split('');
    const gap = calm() ? 0 : STOP_GAP_MS;
    final.forEach((d, i) =>
      this.later(() => {
        this.digits.update((x) => x.map((y, j) => (j === i ? d : y)));
        this.stopped.update((x) => x.map((y, j) => j === i || y));
      }, gap * i),
    );
    this.later(() => {
      clearInterval(this.spinner);
      this.phase.set('shown');
      const r = rollReaction(v);
      this.spoken.set(`You rolled ${v}.${r.say && !r.say.startsWith('A ') ? ` ${r.say}` : ''}`);
    }, gap * 2 + 120);
    this.later(() => this.finish(), gap * 2 + HOLD_MS);
  }

  /** Clicking it once it's shown moves on at once. */
  protected finish(): void {
    if (this.finished || this.phase() !== 'shown') return;
    this.finished = true;
    this.clear();
    this.done.emit();
  }

  private later(fn: () => void, ms: number): void {
    this.timers.push(setTimeout(fn, ms));
  }

  private clear(): void {
    this.timers.forEach(clearTimeout);
    clearInterval(this.spinner);
  }
}
