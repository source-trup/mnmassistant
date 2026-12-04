import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { GuildActivity } from '../guild-activity.service';
import { GuildMascot } from '../guild-mascot';
import { GuildService } from '../guild.service';
import type { SiteKind } from '../own-tab';
import type { SitePage } from './site-pages';

/** A page that can be gone to, and where it is. */
export interface SiteLink extends SitePage {
  href: string;
  badge: number;
}

/** Where the guild's site starts: what needs you, what's new, and a way to each page. */
@Component({
  selector: 'app-home-page',
  imports: [GuildMascot],
  templateUrl: './home-page.html',
  styleUrls: ['./site.scss', './home-page.scss'],
})
export class HomePage {
  protected readonly guild = inject(GuildService);
  protected readonly news = inject(GuildActivity);
  readonly links = input.required<readonly SiteLink[]>();
  readonly go = output<SiteKind>();

  protected readonly pages = computed(() => this.links().filter((l) => l.kind !== 'home'));

  /** What's waiting for you, or that you're waiting for. */
  protected readonly todo = computed(() => {
    const out: { kind: SiteKind; text: string; button: string; yours: boolean }[] = [];
    const asked = this.guild.openRequests();
    if (asked && this.guild.can('requests.manage')) out.push({ kind: 'requests', text: `${asked === 1 ? 'A request is' : `${asked} requests are`} waiting for an answer.`, button: asked === 1 ? 'Answer it' : 'Answer them', yours: true });
    else if (asked) out.push({ kind: 'requests', text: `You're waiting for an answer about ${asked === 1 ? 'something you asked for' : `${asked} things you asked for`}.`, button: asked === 1 ? 'See it' : 'See them', yours: false });
    const review = this.guild.unreviewed();
    const apps = this.guild.can('applications.review') ? this.guild.applications() : 0;
    if (apps) out.push({ kind: 'applications', text: `${apps === 1 ? 'An application to join is' : `${apps} applications to join are`} waiting for you (new, or to invite).`, button: apps === 1 ? 'Look at it' : 'Look at them', yours: true });
    if (review) out.push({ kind: 'players', text: `${review === 1 ? 'A Naughty or Nice entry needs' : `${review} Naughty or Nice entries need`} approving.`, button: review === 1 ? 'Look at it' : 'Look at them', yours: true });
    return out;
  });

  /** What was new when it was shown here: it stays marked while you're looking, though it counts as seen. */
  private readonly marked = signal<ReadonlySet<string>>(new Set());
  protected readonly items = computed(() => this.news.items().map((i) => ({ ...i, isNew: i.fresh || this.marked().has(i.id) })));

  constructor() {
    effect(() => {
      const fresh = this.news.items().filter((i) => i.fresh);
      if (!fresh.length) return;
      untracked(() => {
        this.marked.update((m) => new Set([...m, ...fresh.map((i) => i.id)]));
        this.news.see();
      });
    });
  }

  protected follow(e: MouseEvent, kind: SiteKind): void {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    this.go.emit(kind);
  }

  protected when(ms: number): string {
    const d = new Date(ms);
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return days === 0 ? `Today, ${time}` : days === 1 ? `Yesterday, ${time}` : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  }
}
