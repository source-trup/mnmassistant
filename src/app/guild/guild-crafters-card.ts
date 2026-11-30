import { Component, computed, inject, signal } from '@angular/core';
import { parseChecklist } from '../note-card/checklist-parse';
import { BoardLink } from './board-link.service';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { GuildPanelBase } from './guild-panel';
import { newRequestId } from './guild.service';
import type { CraftItem, Crafter, KnownRecipe } from './shared/types';

/** The game's crafting skills, as the item databases name them. */
export const CRAFT_SKILLS = ['Alchemy', 'Blacksmithing', 'Carpentry', 'Cooking', 'Enchanting', 'Fletching', 'Jewelcrafting', 'Leatherworking', 'Smelting', 'Smithing', 'Stone Cutting', 'Survival', 'Tailoring', 'Tanning', 'Tinkering', 'Woodworking'];

interface FormItem {
  /** Only for keeping rows apart on the page. */
  key: number;
  item: string;
  featured: boolean;
  note: string;
  skill: string;
  trivial: number | null;
  /** One material per line: "2x Copper Bar". */
  recipe: string;
}

interface Form {
  editing: Crafter | null;
  requestId: string;
  name: string;
  /** '' for nobody yet (officers only). */
  memberId: string;
  note: string;
  skills: { key: number; skill: string; level: string }[];
  items: FormItem[];
}

/** Who in the guild can make what: skills and levels, things they feature, and how those are made. */
@Component({
  selector: 'app-guild-crafters-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-crafters-card.html',
  styleUrl: './guild-card.scss',
})
export class GuildCraftersCard extends GuildPanelBase {
  private readonly board = inject(BoardLink);
  protected readonly SKILLS = CRAFT_SKILLS;
  protected readonly crafters = signal<Crafter[] | null>(null);
  protected readonly members = signal<{ id: string; name: string }[]>([]);
  protected readonly search = signal('');
  protected readonly skill = signal('');
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly form = signal<Form | null>(null);
  /** What's being typed in an item box, for its suggestions. */
  protected readonly typed = signal('');
  protected readonly typing = computed(() => this.suggest(this.typed()));
  private nextKey = 1;

  protected readonly canManage = computed(() => this.guild.can('crafters.manage'));
  protected readonly canAdd = computed(() => this.guild.can('crafters.edit'));

  /** Skills someone has, for the filter. */
  protected readonly known = computed(() => [...new Set((this.crafters() ?? []).flatMap((c) => c.skills.map((s) => s.skill)))].sort((a, b) => a.localeCompare(b)));

  /** Best at the chosen skill first; otherwise by name. */
  protected readonly shown = computed(() => {
    const q = this.search().trim().toLowerCase();
    const skill = this.skill();
    const level = (c: Crafter) => c.skills.find((s) => s.skill === skill)?.level ?? -1;
    return (this.crafters() ?? [])
      .filter((c) => !skill || level(c) >= 0)
      .filter((c) => !q || this.matches(c, q))
      .sort((a, b) => (skill ? level(b) - level(a) : 0) || a.name.localeCompare(b.name));
  });

  constructor() {
    super('crafters');
  }

  protected async fetch(): Promise<void> {
    this.crafters.set(await this.guild.guildRequest<Crafter[]>('GET', 'crafters'));
    if (this.canManage() && this.guild.can('sales.view')) this.members.set(await this.guild.guildRequest<{ id: string; name: string }[]>('GET', 'members'));
  }

  private matches(c: Crafter, q: string): boolean {
    const has = (t: string) => t.toLowerCase().includes(q);
    return has(c.name) || has(c.member?.name ?? '') || c.skills.some((s) => has(s.skill)) || c.items.some((i) => has(i.item));
  }

  /** Whether an item is what was searched for (those are shown even when the crafter is folded up). */
  protected found(i: CraftItem): boolean {
    const q = this.search().trim().toLowerCase();
    return q.length > 1 && i.item.toLowerCase().includes(q);
  }

  protected visibleItems(c: Crafter): CraftItem[] {
    return this.expanded().has(c.id) ? c.items : c.items.filter((i) => i.featured || this.found(i));
  }

  protected toggle(id: string): void {
    this.expanded.update((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)));
  }

  protected canEdit(c: Crafter): boolean {
    return this.canManage() || (this.canAdd() && c.member?.id === this.myId());
  }

  protected recipeText(i: CraftItem): string {
    return i.recipe.map((r) => `${r.qty}× ${r.text}`).join(', ');
  }

  /** A checklist of your own, with what this takes to make. */
  protected async toChecklist(i: CraftItem): Promise<void> {
    const items = i.recipe.map((r) => ({ text: r.text, qty: r.qty }));
    if (!this.guild.ownTab) this.store.addChecklist(i.item, items);
    else if (!(await this.board.ask({ do: 'checklist', title: i.item, items }))) return this.show('Open your board in another tab first');
    this.show('Added a checklist to your board');
  }

  // ---------- entering and changing ----------

  protected openForm(c: Crafter | null = null): void {
    void this.loadItems();
    this.formError.set('');
    this.form.set({
      editing: c,
      requestId: newRequestId(),
      name: c?.name ?? '',
      memberId: c ? (c.member?.id ?? '') : this.myId(),
      note: c?.note ?? '',
      skills: (c?.skills ?? [{ skill: '', level: 0 }]).map((s) => ({ key: this.nextKey++, skill: s.skill, level: s.skill ? String(s.level) : '' })),
      items: (c?.items ?? []).map((i) => ({ key: this.nextKey++, item: i.item, featured: i.featured, note: i.note, skill: i.skill, trivial: i.trivial, recipe: i.recipe.map((r) => `${r.qty}x ${r.text}`).join('\n') })),
    });
  }

  protected set<K extends keyof Form>(key: K, value: Form[K]): void {
    this.form.update((f) => f && { ...f, [key]: value });
  }

  protected setSkill(key: number, patch: Partial<Form['skills'][number]>): void {
    this.form.update((f) => f && { ...f, skills: f.skills.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  }

  protected addSkill(): void {
    this.form.update((f) => f && { ...f, skills: [...f.skills, { key: this.nextKey++, skill: '', level: '' }] });
  }

  protected dropSkill(key: number): void {
    this.form.update((f) => f && { ...f, skills: f.skills.filter((s) => s.key !== key) });
  }

  protected setItem(key: number, patch: Partial<FormItem>): void {
    this.form.update((f) => f && { ...f, items: f.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) });
  }

  protected addItem(): void {
    this.form.update((f) => f && { ...f, items: [...f.items, { key: this.nextKey++, item: '', featured: true, note: '', skill: '', trivial: null, recipe: '' }] });
  }

  protected dropItem(key: number): void {
    this.form.update((f) => f && { ...f, items: f.items.filter((i) => i.key !== key) });
  }

  /** Fills in how an item is made, when the item databases know and nothing is written yet. */
  protected async fillRecipe(key: number): Promise<void> {
    const i = this.form()?.items.find((x) => x.key === key);
    if (!i || !i.item.trim() || i.recipe.trim()) return;
    try {
      const [r] = await this.guild.guildRequest<KnownRecipe[]>('GET', `recipes?item=${encodeURIComponent(i.item.trim())}`);
      const now = this.form()?.items.find((x) => x.key === key);
      if (!r || !now || now.recipe.trim() || now.item !== i.item) return;
      this.setItem(key, { skill: r.skill, trivial: r.trivial, recipe: r.items.filter((m) => !m.alternative).map((m) => `${m.qty}x ${m.name}`).join('\n') });
    } catch {
      // It can be typed in.
    }
  }

  protected async save(): Promise<void> {
    const f = this.form();
    if (!f || this.busy()) return;
    if (!f.name.trim()) return this.formError.set("What's the character's name?");
    const skills: { skill: string; level: number }[] = [];
    for (const s of f.skills.filter((x) => x.skill.trim())) {
      const level = Number(s.level || 0);
      if (!Number.isInteger(level) || level < 0 || level > 1000) return this.formError.set(`${s.skill}: the level should be a whole number.`);
      skills.push({ skill: s.skill, level });
    }
    const items: CraftItem[] = f.items
      .filter((i) => i.item.trim())
      .map((i) => ({
        item: i.item,
        featured: i.featured,
        note: i.note,
        skill: i.skill,
        trivial: i.trivial,
        recipe: parseChecklist(i.recipe).slice(0, this.LIMITS.recipe).map((r) => ({ text: r.text.slice(0, this.LIMITS.item), qty: Math.min(9999, Math.max(1, r.qty ?? 1)) })),
      }));
    const body = { name: f.name, note: f.note, skills, items, ...(this.canManage() ? { memberId: f.memberId || null } : {}) };
    await this.run(async () => {
      if (f.editing) await this.guild.guildRequest('PATCH', `crafters/${f.editing.id}`, { version: f.editing.version, ...body });
      else await this.guild.guildRequest('POST', 'crafters', { requestId: f.requestId, ...body });
      this.form.set(null);
      this.show('Saved');
    }, this.formError);
  }

  protected async remove(c: Crafter): Promise<void> {
    if (!(await this.confirm.ask('Remove this crafter?', `${c.name} and everything listed for them will be removed.`, 'Remove'))) return;
    await this.run(async () => {
      await this.guild.guildRequest('DELETE', `crafters/${c.id}`);
      this.form.set(null);
      this.show('Removed');
    });
  }
}
