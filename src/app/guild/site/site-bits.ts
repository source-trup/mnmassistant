import { Component, ElementRef, OnInit, afterNextRender, effect, input, output, signal, viewChild } from '@angular/core';
import { exactCoin, parseCoin } from '../shared/money';

/** Small parts the guild site's pages share. */

let dialogs = 0;

/**
 * A dialog over the page, for one thing at a time. A click beside it doesn't close it, so nothing half filled in is lost
 * to a slip of the mouse.
 */
@Component({
  selector: 'app-site-dialog',
  host: { style: 'display: contents' },
  template: `
    <dialog #dlg [attr.aria-labelledby]="id" (cancel)="$event.preventDefault(); closed.emit()" (close)="closed.emit()">
      <header>
        <h2 [id]="id">{{ heading() }}</h2>
        <button type="button" (click)="closed.emit()">✕ Close</button>
      </header>
      <ng-content />
    </dialog>
  `,
  styles: `
    dialog {
      width: min(46rem, calc(100vw - 24px));
      max-height: calc(100dvh - 24px);
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 0 1.4rem 1.4rem;
      border: 2px solid var(--line);
      border-radius: 14px;
      font-size: 1rem;
    }
    dialog::backdrop {
      background: rgb(0 0 0 / 0.7);
    }
    header {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 1rem;
      margin: 0 -1.4rem 1rem;
      padding: 0.9rem 1.4rem;
      border-bottom: 2px solid var(--line);
      background: var(--dialog-bg);
    }
    h2 {
      flex: 1;
      min-width: 0;
      margin: 0;
      font-family: var(--font-display);
      font-size: 1.35rem;
      color: var(--bone);
      overflow-wrap: anywhere;
    }
    button {
      flex: none;
      min-height: 2.8rem;
      padding: 0 1rem;
      border-radius: 8px;
      font-size: 1rem;
    }
    /* On a phone it's all there is. */
    @container win (max-width: 46rem) {
      dialog {
        width: 100vw;
        max-width: none;
        height: 100vh;
        height: 100dvh;
        max-height: none;
        margin: 0;
        padding: 0 0.9rem 1.2rem;
        border: none;
        border-radius: 0;
      }
      header {
        margin: 0 -0.9rem 0.9rem;
        padding: 0.6rem 0.9rem;
      }
      h2 {
        font-size: 1.15rem;
      }
    }
  `,
})
export class SiteDialog {
  readonly heading = input.required<string>();
  /** ✕ Close or Escape. */
  readonly closed = output();
  protected readonly id = `site-dialog-${++dialogs}`;
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');

  constructor() {
    afterNextRender(() => this.dlg().nativeElement.showModal());
  }
}

/**
 * What has just been done (or gone wrong), over everything else on the screen, dialogs too. It's read out as well: a popover
 * that appears isn't, so the words are also somewhere that's always there.
 */
@Component({
  selector: 'app-site-toast',
  template: `
    <span class="read" [attr.role]="kind() === 'problem' ? 'alert' : 'status'">{{ text() }}</span>
    <div #pop popover="manual" class="toast" [attr.data-kind]="kind()" aria-hidden="true" (click)="pop.hidePopover()">
      <span>{{ text() }}</span>
      @if (kind() === 'problem') {
        <button type="button" tabindex="-1" (click)="closed.emit()">✕ Close</button>
      }
    </div>
  `,
  styles: `
    :host {
      display: contents;
    }
    .read {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .toast {
      position: fixed;
      inset: auto auto 4.2rem 50%;
      transform: translateX(-50%);
      width: max-content;
      max-width: min(40rem, calc(100vw - 24px));
      margin: 0;
      padding: 0.9rem 1.5rem;
      border: 2px solid #7fe0a0;
      border-radius: 12px;
      font-size: 1.1rem;
      font-weight: 600;
      line-height: 1.35;
      color: var(--bone);
      background: color-mix(in srgb, #7fe0a0 18%, var(--bg));
      box-shadow: 0 10px 34px rgb(0 0 0 / 0.6);
    }
    @container win (max-width: 46rem) {
      .toast {
        bottom: 1rem;
      }
    }
    .toast[data-kind='problem'] {
      border-color: var(--paused);
      background: color-mix(in srgb, var(--paused) 16%, var(--bg));
    }
    .toast:popover-open {
      display: flex;
      align-items: center;
      gap: 1rem;
    }
    button {
      flex: none;
      min-height: 2.6rem;
      padding: 0 0.9rem;
      border-radius: 8px;
      font-size: 1rem;
    }
  `,
})
export class SiteToast {
  readonly text = input.required<string>();
  readonly kind = input<'done' | 'problem'>('done');
  readonly closed = output();
  private readonly pop = viewChild.required<ElementRef<HTMLElement>>('pop');

  constructor() {
    effect(() => {
      const el = this.pop().nativeElement;
      const show = !!this.text();
      // Shown afresh each time, so it's over whatever has been opened since.
      if (el.matches(':popover-open')) el.hidePopover();
      if (show) el.showPopover();
    });
  }
}

/** A number, with big buttons either side. */
@Component({
  selector: 'app-stepper',
  template: `
    <button type="button" (click)="step(-1)" [disabled]="number() <= min()" aria-label="One fewer">−</button>
    <input inputmode="numeric" [attr.aria-label]="label()" [value]="value()" (input)="valueChange.emit($any($event.target).value)" autocomplete="off" />
    <button type="button" (click)="step(1)" [disabled]="number() >= max()" aria-label="One more">＋</button>
  `,
  styles: `
    :host {
      display: inline-flex;
      gap: 6px;
    }
    button,
    input {
      height: 3rem;
      border: 2px solid var(--line);
      border-radius: 8px;
      font-size: 1.25rem;
      font-weight: 700;
    }
    button {
      width: 3rem;
      padding: 0;
    }
    button:disabled {
      opacity: 0.4;
      cursor: default;
    }
    input {
      width: 6rem;
      text-align: center;
    }
  `,
})
export class Stepper {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  readonly min = input(1);
  readonly max = input(Number.MAX_SAFE_INTEGER);
  readonly valueChange = output<string>();

  protected number(): number {
    return Number(this.value()) || 0;
  }

  protected step(by: 1 | -1): void {
    this.valueChange.emit(String(Math.min(this.max(), Math.max(this.min(), this.number() + by))));
  }
}

const COINS = [
  { unit: 'p', name: 'Platinum' },
  { unit: 'g', name: 'Gold' },
  { unit: 's', name: 'Silver' },
  { unit: 'c', name: 'Copper' },
] as const;

/** An amount of money, a box for each kind of coin, so nobody has to know how to write one. Its value is text: "2g 35s". */
@Component({
  selector: 'app-coin-input',
  template: `
    @for (c of COINS; track c.unit; let i = $index) {
      <label>
        <input inputmode="numeric" [attr.aria-label]="c.name" placeholder="0" maxlength="7" [value]="boxes()[i]" (input)="put(i, $any($event.target).value)" autocomplete="off" />
        <span>{{ c.name }}</span>
      </label>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 8rem));
      gap: 0.6rem;
    }
    label {
      display: flex;
      flex-direction: column;
      gap: 0.2rem;
      text-align: center;
    }
    input {
      width: 100%;
      min-width: 0;
      height: 3rem;
      padding: 0 0.3rem;
      border: 2px solid var(--line);
      border-radius: 8px;
      text-align: center;
      font-size: 1.25rem;
      font-weight: 700;
    }
    span {
      font-size: 0.9rem;
      color: var(--muted);
    }
  `,
})
export class CoinInput implements OnInit {
  readonly value = input.required<string>();
  readonly valueChange = output<string>();
  protected readonly COINS = COINS;
  protected readonly boxes = signal(['', '', '', '']);

  ngOnInit(): void {
    const copper = parseCoin(this.value());
    if (copper === null) return;
    const text = exactCoin(copper);
    this.boxes.set(COINS.map((c) => new RegExp(`(\\d+)${c.unit}`).exec(text)?.[1] ?? ''));
  }

  protected put(i: number, text: string): void {
    this.boxes.update((b) => b.map((x, j) => (j === i ? text : x)));
    this.valueChange.emit(
      this.boxes()
        .map((n, j) => (n.trim() ? `${n.trim()}${COINS[j].unit}` : ''))
        .filter(Boolean)
        .join(' '),
    );
  }
}

/** An item's picture, or its first letter. */
@Component({
  selector: 'app-item-icon',
  host: { 'aria-hidden': 'true' },
  template: `
    @if (src(); as s) {
      <img [src]="s" alt="" loading="lazy" referrerpolicy="no-referrer" (error)="$any($event.target).hidden = true" />
    } @else {
      {{ name().charAt(0) }}
    }
  `,
  styles: `
    :host {
      flex: none;
      display: grid;
      place-items: center;
      width: 2.8rem;
      height: 2.8rem;
      border: 1px solid var(--line);
      border-radius: 8px;
      font-weight: 700;
      color: var(--muted);
      background: rgb(0 0 0 / 0.35);
    }
    img {
      width: 2.2rem;
      height: 2.2rem;
      object-fit: contain;
    }
  `,
})
export class ItemIcon {
  readonly src = input<string | null | undefined>(null);
  readonly name = input.required<string>();
}
