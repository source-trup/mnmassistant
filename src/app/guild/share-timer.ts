import { Component, ElementRef, computed, inject, input, viewChild } from '@angular/core';
import { TimerItem } from '../models';
import { GuildService } from './guild.service';
import { GuildTimers } from './guild-timers.service';

/** The 👥 button on your own timers, for signed-in guild members: share it with the guild, and whether others may work it. */
@Component({
  selector: 'app-share-timer',
  template: `
    @if (guild.can('timers.use')) {
      <button
        class="icon share"
        [class.on]="!!timer().shared"
        (click)="open()"
        [title]="timer().shared ? 'Shared with ' + guildName() : 'Share with ' + guildName()"
        [attr.aria-label]="timer().shared ? 'Shared with ' + guildName() : 'Share with ' + guildName()"
      >👥</button>
      <dialog #dlg (pointerdown)="$event.stopPropagation()">
        <h3>Share “{{ timer().name }}”</h3>
        <div class="edit">
          <label class="check">
            <input type="checkbox" [checked]="!!timer().shared" [disabled]="busy()" (change)="setShared($any($event.target))" />
            Share with {{ guildName() }}
          </label>
          <label class="check" [class.off]="!timer().shared">
            <input type="checkbox" [checked]="view()?.open ?? true" [disabled]="busy() || !view()" (change)="setOpen($any($event.target).checked)" />
            Others can control it
          </label>
          <p class="hint">
            @if (!timer().shared) {
              Everyone in {{ guildName() }} can then put it on their board from the guild menu. It starts out controllable by all.
            } @else if (view()?.open) {
              Anyone can start, pause and adjust it, and log kills. What they do shows on yours too.
            } @else {
              Others can only watch it.
            }
            Your kill history stays yours.
          </p>
          @if (timers.problem()) {
            <p class="hint problem" role="alert">{{ timers.problem() }}</p>
          }
        </div>
        <div class="dialog-actions"><button class="primary" (click)="close()">Done</button></div>
      </dialog>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .share {
      filter: grayscale(1);
      opacity: 0.55;
    }
    .share.on {
      filter: none;
      opacity: 1;
    }
    .off {
      opacity: 0.5;
    }
    .problem {
      color: var(--done) !important;
    }
  `,
})
export class ShareTimer {
  readonly timer = input.required<TimerItem>();
  protected readonly guild = inject(GuildService);
  protected readonly timers = inject(GuildTimers);
  private readonly dlg = viewChild<ElementRef<HTMLDialogElement>>('dlg');

  protected readonly guildName = computed(() => this.guild.current()?.name ?? 'your guild');
  protected readonly view = computed(() => {
    const id = this.timer().shared?.id;
    return id ? this.timers.view(id) : undefined;
  });
  protected readonly busy = computed(() => this.timers.busy().has(this.timer().id));

  protected open(): void {
    this.timers.problem.set('');
    this.dlg()?.nativeElement.showModal();
  }

  protected close(): void {
    this.dlg()?.nativeElement.close();
  }

  protected async setShared(box: HTMLInputElement): Promise<void> {
    if (box.checked) await this.timers.share(this.timer());
    else await this.timers.unshare(this.timer());
    box.checked = !!this.timer().shared; // what came of it
  }

  protected async setOpen(open: boolean): Promise<void> {
    const id = this.timer().shared?.id;
    if (id) await this.timers.setOpen(id, open, this.timer().id);
  }
}
