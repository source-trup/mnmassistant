import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { CraftersLogic, type CrafterForm } from '../crafters-logic';
import { GuildMascot } from '../guild-mascot';
import type { CraftItem, Crafter, KnownRecipe } from '../shared/types';
import { SiteDialog, SiteToast } from './site-bits';
import { SiteWindow } from './site-window';

/** Who in the guild can make what, as a page of the guild's site. */
@Component({
  selector: 'app-crafters-page',
  imports: [GuildMascot, NgTemplateOutlet, SiteDialog, SiteToast],
  templateUrl: './crafters-page.html',
  styleUrls: ['./site.scss', './site-shelf.scss', './crafters-page.scss'],
})
export class CraftersPage extends CraftersLogic {
  protected readonly win = inject(SiteWindow);
  protected override readonly flashMs = 7000;
  protected readonly finder = signal(false);
  /** The character being looked at. */
  protected readonly chosen = signal('');
  protected readonly mine = signal(false);
  /** Which item box is being typed in, for its suggestions. */
  protected readonly typingIn = signal(0);
  /** The form as it was opened, to know whether anything would be lost. */
  private opened = '';

  protected readonly filtered = computed(() => !!(this.search().trim() || this.skill() || this.mine()));
  protected readonly people = computed(() => this.shown().filter((c) => !this.mine() || c.member?.id === this.myId()));
  protected readonly detail = computed(() => (this.crafters() ?? []).find((c) => c.id === this.chosen()) ?? null);
  /** Skills, with how many have each. */
  protected readonly skills = computed(() => this.known().map((skill) => ({ skill, n: (this.crafters() ?? []).filter((c) => c.skills.some((s) => s.skill === skill)).length })));

  /** Things with the searched-for name that someone makes, and who; the best at it first. */
  protected readonly makes = computed(() => {
    const q = this.search().trim().toLowerCase();
    if (q.length < 2) return [];
    return this.people()
      .flatMap((c) => c.items.filter((i) => i.item.toLowerCase().includes(q)).map((i) => ({ c, i, level: this.level(c, i.skill) })))
      .sort((a, b) => a.i.item.localeCompare(b.i.item) || b.level - a.level);
  });

  /** How the item databases say it's made, when nobody lists it. */
  private readonly recipes = signal<{ item: string; list: KnownRecipe[] }>({ item: '', list: [] });
  protected readonly recipe = computed(() => {
    const r = this.recipes();
    const first = r.list[0];
    if (!first || this.makes().length || r.item !== this.search().trim()) return null;
    const able = (this.crafters() ?? [])
      .map((c) => ({ c, level: this.level(c, first.skill) }))
      .filter((x) => x.level > 0)
      .sort((a, b) => b.level - a.level);
    return { item: r.item, ...first, able, need: first.items.filter((m) => !m.alternative).map((m) => `${m.qty} × ${m.name}`).join(', ') };
  });

  constructor() {
    super();
    effect((onCleanup) => {
      const item = this.search().trim();
      if (item.length < 3 || this.makes().length) return;
      const timer = setTimeout(() => untracked(() => void this.lookUp(item)), 400);
      onCleanup(() => clearTimeout(timer));
    });
  }

  private async lookUp(item: string): Promise<void> {
    try {
      const list = await this.guild.guildRequest<KnownRecipe[]>('GET', `recipes?item=${encodeURIComponent(item)}`);
      if (item === this.search().trim()) this.recipes.set({ item, list });
    } catch {
      // Only a hint.
    }
  }

  private level(c: Crafter, skill: string): number {
    return c.skills.find((s) => s.skill.toLowerCase() === skill.toLowerCase())?.level ?? 0;
  }

  protected clear(): void {
    this.search.set('');
    this.skill.set('');
    this.mine.set(false);
  }

  /** The member behind a character, unless they go by the same name. */
  protected behind(c: Crafter): string {
    if (!c.member) return '';
    if (c.member.id === this.myId()) return 'yours';
    return c.member.name.toLowerCase() === c.name.toLowerCase() ? '' : c.member.name;
  }

  protected makesText(c: Crafter): string {
    const first = [...c.items].sort((a, b) => Number(b.featured) - Number(a.featured)).slice(0, 3);
    const more = c.items.length - first.length;
    return first.map((i) => i.item).join(', ') + (more > 0 ? `, and ${more} more` : '');
  }

  protected skillsText(c: Crafter): string {
    return c.skills.map((s) => `${s.skill} ${s.level}`).join(', ');
  }

  protected needs(i: CraftItem): string {
    return i.recipe.map((r) => `${r.qty} × ${r.text}`).join(', ');
  }

  // ---------- entering ----------

  protected begin(c: Crafter | null = null): void {
    this.typingIn.set(0);
    this.openForm(c);
    this.opened = JSON.stringify(this.form());
  }

  /** Closing the form with something in it that isn't saved asks first. */
  protected async stop(): Promise<void> {
    if (JSON.stringify(this.form()) !== this.opened && !(await this.confirm.ask('Stop without saving?', 'What you changed here will be lost.', 'Yes, stop'))) return;
    this.form.set(null);
  }

  protected skillChoices(now: string): string[] {
    return now && !this.SKILLS.includes(now) ? [now, ...this.SKILLS] : this.SKILLS;
  }

  protected typeItem(key: number, text: string): void {
    this.setItem(key, { item: text });
    this.typed.set(text);
    this.typingIn.set(key);
  }

  protected async take(key: number, name: string): Promise<void> {
    this.setItem(key, { item: name });
    this.typingIn.set(0);
    await this.fillRecipe(key);
  }

  protected override savedText(f: CrafterForm): string {
    return `✓ ${f.name.trim()} is saved.`;
  }
}
