import { Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';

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
      min-height: 2.6rem;
      padding: 0 1rem;
      border-radius: 8px;
      font-size: 1rem;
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
