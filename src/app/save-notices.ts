import { Component, ElementRef, effect, inject, output, signal, viewChild } from '@angular/core';
import { BoardStorage, UnreadableBoard } from './board-storage';
import { ConfirmService } from './confirm.service';

/** What to know about saving: the board is open in another tab, it isn't being saved, or a saved one couldn't be read. */
@Component({
  selector: 'app-save-notices',
  template: `
    <!-- Over everything, so nothing can be changed here that wouldn't be kept. -->
    <dialog #paused class="paused" aria-labelledby="paused-title" (cancel)="$event.preventDefault()" (close)="reopen()">
      <h3 id="paused-title">Your board is open in another tab</h3>
      <p>Only one tab runs it at a time, so nothing gets overwritten. Everything is saved. To carry on in this tab, or if you've closed the other one, use it here.</p>
      <div class="dialog-actions">
        <button class="primary" (click)="useHere()" autofocus>Use it here</button>
      </div>
    </dialog>

    <div class="save-notices">
      @if (storage.problem(); as why) {
        <div class="save-note bad" role="alert">
          @if (why === 'full') {
            <span><b>Your changes aren't being saved.</b> This browser has no room left for this site. Save your board to a file so you don't lose anything.</span>
          } @else {
            <span><b>Your changes aren't being saved.</b> This browser doesn't let this site save anything (a private window, or a setting). Save your board to a file before you close it.</span>
          }
          <button class="primary" (click)="save.emit()">💾 Save to file</button>
        </div>
      }
      @for (b of storage.unreadable(); track b.key) {
        <div class="save-note" role="alert">
          <span><b>Your saved board couldn't be read</b> ({{ when(b.at) }}), so you have a new one. The old one was kept: download it so it can be repaired.</span>
          <button class="primary" (click)="download(b)">⬇ Download it</button>
          <button class="icon" (click)="forget(b)" title="Delete the kept board" aria-label="Delete the kept board">✕</button>
        </div>
      }
    </div>
  `,
  styles: `
    .paused {
      max-width: 420px;
      text-align: center;

      .dialog-actions {
        justify-content: center;
      }
      &::backdrop {
        background: rgb(0 0 0 / 0.75);
      }
    }
    .save-notices {
      position: fixed;
      left: 50%;
      bottom: 16px;
      z-index: 40;
      transform: translateX(-50%);
      display: flex;
      flex-direction: column;
      gap: 8px;
      width: max-content;
      max-width: min(640px, calc(100vw - 32px));
    }
    .save-note {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-left: 4px solid var(--named);
      border-radius: 8px;
      background: var(--dialog-bg);
      box-shadow: 0 8px 24px rgb(0 0 0 / 0.5);

      &.bad {
        border-left-color: #e5484d;
      }
      > span {
        flex: 1;
        min-width: 0;
      }
      button {
        flex: none;
      }
    }
  `,
})
export class SaveNotices {
  protected readonly storage = inject(BoardStorage);
  private readonly confirm = inject(ConfirmService);
  /** "Save to file" was pressed. */
  readonly save = output<void>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('paused');
  private readonly downloaded = signal<ReadonlySet<string>>(new Set());

  constructor() {
    effect(() => {
      if (this.storage.paused()) this.reopen();
    });
  }

  /** Some browsers close a dialog on a second Escape, whatever it's told. */
  protected reopen(): void {
    const el = this.dialog().nativeElement;
    if (this.storage.paused() && !el.open) el.showModal();
  }

  /** Starts again from what the other tab saved, and takes the board (that tab then says the same as this one did). */
  protected useHere(): void {
    location.reload();
  }

  protected download(b: UnreadableBoard): void {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([this.storage.textOf(b)], { type: 'application/json' }));
    a.download = `mnm-board-unreadable-${new Date(b.at).toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    this.downloaded.update((s) => new Set(s).add(b.key));
  }

  protected async forget(b: UnreadableBoard): Promise<void> {
    const has = this.downloaded().has(b.key);
    if (await this.confirm.ask('Delete the kept board?', has ? 'You have downloaded it.' : "You haven't downloaded it here. Deleting it can't be undone.", 'Delete')) this.storage.forget(b);
  }

  protected when(at: number): string {
    return new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
}
