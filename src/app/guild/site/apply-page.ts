import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { GuildMascot } from '../guild-mascot';
import { GuildService, newRequestId } from '../guild.service';
import { leaving } from '../own-tab';
import { APPLY_LIMITS, EXPERIENCE, GAME_CLASSES, PLAY_TIMES, type Experience, type NewApplication, type PlayTime } from '../shared/types';
import { SiteWindow } from './site-window';

interface ApplyForm {
  character: string;
  className: string;
  level: string;
  age: string;
  times: PlayTime[];
  experience: Experience | '';
  why: string;
  discord: string;
  comments: string;
  /** Left empty: only bots fill it in. */
  website: string;
}

const EMPTY: ApplyForm = { character: '', className: '', level: '', age: '', times: [], experience: '', why: '', discord: '', comments: '', website: '' };

/** Asking to join the guild: for anyone, signed in or not. */
@Component({
  selector: 'app-apply-page',
  imports: [GuildMascot],
  templateUrl: './apply-page.html',
  styleUrls: ['./site.scss', './apply-page.scss'],
})
export class ApplyPage {
  protected readonly guild = inject(GuildService);
  private readonly win = inject(SiteWindow);
  protected readonly CLASSES = GAME_CLASSES;
  protected readonly TIMES = Object.entries(PLAY_TIMES) as [PlayTime, string][];
  protected readonly LEVELS = Object.entries(EXPERIENCE) as [Experience, string][];
  protected readonly LIMITS = APPLY_LIMITS;

  protected readonly form = signal<ApplyForm>({ ...EMPTY });
  protected readonly problem = signal('');
  protected readonly busy = signal(false);
  /** Sent: the name it was sent as. */
  protected readonly sent = signal('');
  /** The same one, however many times Send is pressed. */
  private requestId = newRequestId();

  protected readonly target = computed(() => this.guild.current() ?? this.guild.openGuilds()?.[0] ?? null);
  protected readonly guildName = computed(() => this.target()?.name ?? 'the guild');

  constructor() {
    void this.guild.loadOpenGuilds();
    // Leaving with it half filled in: the browser, or the site, asks first.
    const dirty = () => !this.sent() && Object.entries(this.form()).some(([k, v]) => k !== 'website' && (Array.isArray(v) ? v.length : !!String(v).trim()));
    const ask = (e: BeforeUnloadEvent) => dirty() && e.preventDefault();
    window.addEventListener('beforeunload', ask);
    leaving.unsaved = dirty;
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('beforeunload', ask);
      leaving.unsaved = () => false;
    });
  }

  protected set<K extends keyof ApplyForm>(key: K, value: ApplyForm[K]): void {
    this.problem.set('');
    this.form.update((f) => ({ ...f, [key]: value }));
  }

  protected toggleTime(t: PlayTime): void {
    const now = this.form().times;
    this.set('times', now.includes(t) ? now.filter((x) => x !== t) : [...now, t]);
  }

  /** What's missing or wrong, in words; empty when it can be sent. */
  private check(f: ApplyForm): string {
    const level = Number(f.level);
    const age = f.age.trim() ? Number(f.age) : null;
    if (!f.character.trim()) return "Please type your main character's name.";
    if (!f.className) return "Please pick your main character's class.";
    if (!f.level.trim() || !Number.isInteger(level) || level < 1 || level > APPLY_LIMITS.level) return `Please type your main character's level (a number from 1 to ${APPLY_LIMITS.level}).`;
    if (age !== null && (!Number.isInteger(age) || age < 1 || age > APPLY_LIMITS.age)) return 'Your age should be a number (or leave it empty).';
    if (!f.times.length) return 'Please pick at least one of when you usually play.';
    if (!f.experience) return 'Please pick how much experience you have.';
    if (!f.why.trim()) return `Please tell us why you'd like to join ${this.guildName()}.`;
    return '';
  }

  protected async send(): Promise<void> {
    const f = this.form();
    const g = this.target();
    const wrong = this.check(f) || (g ? '' : "The guild can't be reached just now. Please try again in a minute.");
    if (wrong) {
      this.problem.set(wrong);
      return;
    }
    if (this.busy()) return;
    this.busy.set(true);
    this.problem.set('');
    const body: NewApplication = {
      requestId: this.requestId,
      character: f.character.trim(),
      className: f.className,
      level: Number(f.level),
      age: f.age.trim() ? Number(f.age) : null,
      times: f.times,
      experience: f.experience as Experience,
      why: f.why,
      comments: f.comments,
      discord: f.discord.trim(),
      website: f.website,
    };
    try {
      await this.guild.apply(g!.id, body);
      this.sent.set(body.character);
      this.win.toTop();
    } catch (e) {
      this.problem.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  /** Another, for another character (or another person at the same computer). */
  protected again(): void {
    this.form.set({ ...EMPTY });
    this.requestId = newRequestId();
    this.sent.set('');
  }
}
