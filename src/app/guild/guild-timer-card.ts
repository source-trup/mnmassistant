import { Component, ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { ConfirmService } from '../confirm.service';
import { GuildTimerPanel, TimerStatus } from '../models';
import { formatAgo, formatDuration, parseDuration } from '../time';
import { TrackerStore } from '../tracker.store';
import { GuildMascot } from './guild-mascot';
import { GuildService, newRequestId } from './guild.service';
import { GuildTimers } from './guild-timers.service';

/** A timer someone in the guild shares, on your board. Its buttons work everyone's copy, if its owner allows that. */
@Component({
  selector: 'app-guild-timer-card',
  imports: [GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-timer-card.html',
  styleUrls: ['./guild-timer-card.scss'],
})
export class GuildTimerCard {
  readonly panel = input.required<GuildTimerPanel>();
  protected readonly store = inject(TrackerStore);
  protected readonly guild = inject(GuildService);
  protected readonly timers = inject(GuildTimers);
  private readonly confirm = inject(ConfirmService);

  protected readonly t = computed(() => this.timers.view(this.panel().id));
  protected readonly endsAt = computed(() => {
    const t = this.t();
    return t ? this.timers.endsAt(t, this.store.now()) : null;
  });
  protected readonly status = computed<TimerStatus>(() => {
    const t = this.t();
    if (!t) return 'idle';
    if (t.pausedMs !== null) return 'paused';
    const end = this.endsAt();
    return end === null ? 'idle' : end <= this.store.now() ? 'done' : 'running';
  });
  protected readonly left = computed(() => {
    const t = this.t();
    switch (this.status()) {
      case 'paused':
        return t!.pausedMs!;
      case 'running':
        return this.endsAt()! - this.store.now();
      case 'done':
        return 0;
      default:
        return t?.durationMs ?? 0;
    }
  });
  protected readonly display = computed(() => formatDuration(this.left()));
  protected readonly length = computed(() => formatDuration(this.t()?.durationMs ?? 0));
  protected readonly over = computed(() => (this.status() === 'done' ? '+' + formatDuration(this.store.now() - this.endsAt()!, false) : ''));
  protected readonly progress = computed(() => Math.min(1, Math.max(0, this.left() / (this.t()?.durationMs || 1))));
  protected readonly warning = computed(() => {
    const t = this.t();
    return this.status() === 'running' && !!t?.warnMs && t.warnMs < t.durationMs && this.left() <= t.warnMs;
  });
  protected readonly changed = computed(() => {
    const t = this.t();
    return t && t.version > 1 ? `Last changed by ${t.updatedBy} ${formatAgo(Math.max(0, this.store.now() - (t.updatedAt - this.guild.clockOffset())))} ago` : '';
  });

  /** A button is waiting for the server. */
  protected readonly waiting = signal(false);
  protected readonly editing = signal(false);
  protected editStart = '';
  private readonly box = viewChild<ElementRef<HTMLInputElement>>('box');

  protected async op(op: 'start' | 'pause' | 'resume' | 'reset' | 'ph' | 'named'): Promise<void> {
    await this.run(op === 'ph' || op === 'named' ? { op, requestId: newRequestId() } : { op });
  }

  protected async adjust(ms: number): Promise<void> {
    await this.run({ op: 'adjust', ms });
  }

  protected primary(): void {
    void this.op(this.status() === 'paused' ? 'resume' : 'start');
  }

  protected editLeft(e: Event): void {
    e.preventDefault();
    if (!this.t()?.canWork) return;
    this.editStart = this.status() === 'running' || this.status() === 'paused' ? this.display() : '';
    this.editing.set(true);
    setTimeout(() => this.box()?.nativeElement.select());
  }

  protected async applyLeft(input: HTMLInputElement): Promise<void> {
    if (!this.editing()) return;
    const text = input.value.trim();
    const ms = text ? parseDuration(text) : null;
    if (text && ms === null) {
      input.classList.add('invalid');
      return;
    }
    this.editing.set(false);
    if (ms) await this.run({ op: 'left', ms });
  }

  protected async stopSharing(): Promise<void> {
    const t = this.t();
    if (!t) return;
    if (!(await this.confirm.ask('Stop sharing?', `"${t.name}" will leave everyone's board${t.mine ? '' : `. ${t.owner.name} keeps their own timer`}.`, 'Stop sharing'))) return;
    try {
      await this.timers.end(t.id);
      this.store.toggleGuildTimer(t.id);
    } catch (e) {
      this.timers.problem.set((e as Error).message);
    }
  }

  private async run(op: Parameters<GuildTimers['op']>[1]): Promise<void> {
    if (this.waiting() || !this.t()?.canWork) return;
    this.waiting.set(true);
    await this.timers.op(this.panel().id, op);
    this.waiting.set(false);
  }
}
