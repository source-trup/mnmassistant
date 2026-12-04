import { computed, signal } from '@angular/core';
import { GuildPanelBase } from './guild-panel';
import { EXPERIENCE, PLAY_TIMES, type Application, type ApplicationStatus, type ApplicationStep } from './shared/types';

export type ApplicationsTab = 'new' | 'invite' | 'done';

/** A step that can be taken from where an application is: its button, and what it's called. */
export interface ApplicationMove {
  to: ApplicationStatus;
  label: string;
  /** good: a yes. bad: a no. plain: seldom needed. */
  tone: 'good' | 'bad' | 'plain' | '';
  /** What it says once done. */
  done: string;
}

const MOVES: Record<ApplicationStatus, ApplicationMove[]> = {
  new: [
    { to: 'invite', label: '✓ Accept: invite them', tone: 'good', done: 'Accepted. It stays under To invite until they join.' },
    { to: 'joined', label: '✓ Accept: already in the guild', tone: '', done: 'Accepted, and in the guild.' },
    { to: 'declined', label: '✕ Decline', tone: 'bad', done: 'Declined.' },
  ],
  invite: [
    { to: 'joined', label: '✓ They’ve joined', tone: 'good', done: 'Marked as joined.' },
    { to: 'declined', label: '✕ They never joined', tone: 'bad', done: 'Closed: they never joined.' },
  ],
  joined: [{ to: 'new', label: 'Open it again', tone: 'plain', done: 'Opened again: it’s back under New.' }],
  declined: [{ to: 'new', label: 'Open it again', tone: 'plain', done: 'Opened again: it’s back under New.' }],
};

const STEP_TEXT: Record<ApplicationStep['action'], string> = {
  accepted: 'Accepted',
  joined: 'Joined',
  declined: 'Declined',
  cancelled: 'Never joined',
  reopened: 'Opened again',
};

/** Applications to join: what the Applications panel and the site's page share. For those who review them. */
export abstract class ApplicationsLogic extends GuildPanelBase {
  protected readonly list = signal<Application[] | null>(null);
  protected readonly tab = signal<ApplicationsTab>('new');
  protected readonly fresh = computed(() => (this.list() ?? []).filter((a) => a.status === 'new'));
  protected readonly toInvite = computed(() => (this.list() ?? []).filter((a) => a.status === 'invite'));
  protected readonly finished = computed(() => (this.list() ?? []).filter((a) => a.status === 'joined' || a.status === 'declined'));
  protected readonly shown = computed(() => (this.tab() === 'new' ? this.fresh() : this.tab() === 'invite' ? this.toInvite() : this.finished()));

  constructor() {
    super('applications');
  }

  protected async fetch(): Promise<void> {
    this.list.set(await this.guild.guildRequest<Application[]>('GET', 'applications'));
  }

  protected moves(a: Application): ApplicationMove[] {
    return MOVES[a.status];
  }

  protected async move(a: Application, m: ApplicationMove): Promise<void> {
    if (await this.run(() => this.guild.guildRequest('POST', `applications/${a.id}/status`, { from: a.status, status: m.to }))) this.show(`${a.character}: ${m.done}`);
  }

  // ---------- saying things ----------

  protected statusText(a: Application): string {
    if (a.status === 'new') return 'New';
    if (a.status === 'invite') return 'Accepted · to invite';
    if (a.status === 'joined') return 'Joined';
    return a.history.at(-1)?.action === 'cancelled' ? 'Never joined' : 'Declined';
  }

  /** For the status's colour: open, in (accepted), declined or approved. */
  protected statusKind(a: Application): string {
    return a.status === 'new' ? 'open' : a.status === 'invite' ? 'in' : a.status === 'joined' ? 'approved' : 'declined';
  }

  protected whoText(a: Application): string {
    return `Level ${a.level} ${a.className}`;
  }

  protected timesText(a: Application): string {
    return a.times.map((t) => PLAY_TIMES[t]).join(', ');
  }

  protected experienceText(a: Application): string {
    return EXPERIENCE[a.experience];
  }

  protected historyText(a: Application): string {
    return a.history.map((h) => `${STEP_TEXT[h.action]} by ${h.by}, ${this.day(h.at)}`).join(' · ');
  }
}
