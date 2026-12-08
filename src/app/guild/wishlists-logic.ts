import { computed, signal } from '@angular/core';
import { itemSources } from '../prices/price.service';
import { GuildPanelBase } from './guild-panel';
import { newRequestId } from './guild.service';
import type { GuildReaction } from './guild-style';
import { WISH_EMOTES, WISH_LIMITS, type Wish, type WishComment, type WishEmote, type WishReaction } from './shared/types';

export type WishView = 'all' | 'mine' | 'where';

export interface WishForm {
  /** Null for something new. */
  editing: Wish | null;
  requestId: string;
  item: string;
  where: string;
  character: string;
  note: string;
}

/** How each reaction looks and reads: an emoji, or the guild's own emote (`knight`) where it has one. */
export const EMOTE_INFO: Record<WishEmote, { emoji: string; label: string; knight?: GuildReaction }> = {
  up: { emoji: '👍', label: 'Thumbs up' },
  down: { emoji: '👎', label: 'Thumbs down' },
  plus: { emoji: '+1', label: '+1 (me too)' },
  heart: { emoji: '❤️', label: 'Love it' },
  laugh: { emoji: '😂', label: 'Funny' },
  eyes: { emoji: '👀', label: 'Watching for it' },
  hype: { emoji: '🔥', label: 'Hype', knight: 'hype' },
  gg: { emoji: '🤝', label: 'GG', knight: 'gg' },
  money: { emoji: '💰', label: 'Worth a lot', knight: 'wanted' },
  cry: { emoji: '😢', label: 'Sad', knight: 'sad' },
};

/** Where nothing was said. */
const NOWHERE = '';

/**
 * The guild's wishlists: what each member is after and where it drops, with comments and reactions from everyone. Every
 * item can be typed in as it is: suggestions only help.
 */
export abstract class WishlistsLogic extends GuildPanelBase {
  protected readonly WISH_LIMITS = WISH_LIMITS;
  protected readonly EMOTES = WISH_EMOTES;
  protected readonly EMOTE_INFO = EMOTE_INFO;

  protected readonly wishes = signal<Wish[] | null>(null);
  protected readonly view = signal<WishView>('all');
  protected readonly query = signal('');
  /** Show what people have got already, too. */
  protected readonly showGot = signal(false);
  protected readonly form = signal<WishForm | null>(null);
  /** Wishes whose comments are open. */
  protected readonly opened = signal<ReadonlySet<string>>(new Set());
  /** What the reaction picker is open on: "wish/comment" ('' for the wish itself). */
  protected readonly picking = signal<string | null>(null);
  /** Comments being written, by wish. */
  protected readonly drafts = signal<Record<string, string>>({});
  private readonly commentIds: Record<string, string> = {};

  protected readonly canManage = computed(() => this.guild.can('wishlist.manage'));
  protected readonly all = computed(() => this.wishes() ?? []);
  protected readonly mine = computed(() => this.all().filter((w) => w.member.id === this.myId()));

  /** What's shown: still wanted (unless asked), and matching what's typed. */
  protected readonly shown = computed(() => {
    const q = this.query().trim().toLowerCase();
    const view = this.view();
    return this.all().filter(
      (w) =>
        (view !== 'mine' || w.member.id === this.myId()) &&
        (!w.got || this.showGot() || view === 'mine') &&
        (!q || [w.item, w.where, w.character, w.member.name, w.note].some((t) => t.toLowerCase().includes(q))),
    );
  });

  /** By member (you first), or by where it drops (the place most is wanted from first). */
  protected readonly groups = computed(() => {
    const byKey = new Map<string, { key: string; title: string; wishes: Wish[] }>();
    const where = this.view() === 'where';
    for (const w of this.shown()) {
      const key = where ? placeKey(w.where) : w.member.id;
      const g = byKey.get(key) ?? { key, title: where ? w.where || NOWHERE : w.member.name, wishes: [] };
      g.wishes.push(w);
      byKey.set(key, g);
    }
    const groups = [...byKey.values()];
    for (const g of groups) g.wishes.sort((a, b) => Number(!!a.got) - Number(!!b.got) || (where ? a.item.localeCompare(b.item) : b.at - a.at));
    return where
      ? groups.sort((a, b) => Number(!a.key) - Number(!b.key) || b.wishes.length - a.wishes.length || a.title.localeCompare(b.title))
      : groups.sort((a, b) => Number(b.key === this.myId()) - Number(a.key === this.myId()) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  });

  constructor() {
    super('wishlists');
    void this.loadItems();
  }

  protected async fetch(): Promise<void> {
    this.wishes.set(await this.guild.guildRequest<Wish[]>('GET', 'wishlists'));
  }

  // ---------- adding and changing ----------

  protected openForm(editing: Wish | null = null): void {
    this.formError.set('');
    this.form.set({ editing, requestId: newRequestId(), item: editing?.item ?? '', where: editing?.where ?? '', character: editing?.character ?? '', note: editing?.note ?? '' });
  }

  protected set<K extends keyof WishForm>(key: K, value: WishForm[K]): void {
    this.form.update((f) => f && { ...f, [key]: value });
  }

  /** Where MnMdb says the item comes from: zones, then what drops it. Empty for an item it doesn't know. */
  protected placesFor(item: string): string[] {
    const s = itemSources(this.prices.find(item.trim()));
    return [...new Set([...s.zones, ...s.drops.map((d) => d.mob)])].filter((p) => p.length <= WISH_LIMITS.where).slice(0, 8);
  }

  protected async save(): Promise<void> {
    const f = this.form();
    if (!f || this.busy()) return;
    if (!f.item.trim()) return this.formError.set("What's the item? Type its name.");
    const body = { item: f.item, where: f.where, character: f.character, note: f.note };
    await this.run(async () => {
      if (f.editing) await this.guild.guildRequest('PATCH', `wishlists/${f.editing.id}`, body);
      else await this.guild.guildRequest('POST', 'wishlists', { requestId: f.requestId, ...body });
      this.form.set(null);
      this.show(f.editing ? '✓ Saved.' : `✓ ${f.item.trim()} is on your wishlist.`);
    }, this.formError);
  }

  protected async setGot(w: Wish, got: boolean): Promise<void> {
    if (await this.run(() => this.guild.guildRequest('PATCH', `wishlists/${w.id}`, { got }))) this.show(got ? `✓ Got ${w.item}. Congratulations!` : `${w.item} is wanted again.`);
  }

  protected async remove(w: Wish): Promise<void> {
    const yours = w.member.id === this.myId();
    const what = yours ? `${w.item} will come off your wishlist, with its comments.` : `${w.item} will come off ${w.member.name}'s wishlist, with its comments.`;
    if (!(await this.confirm.ask(`Take ${w.item} off?`, what, 'Take it off'))) return;
    if (await this.run(() => this.guild.guildRequest('DELETE', `wishlists/${w.id}`))) this.show(`${w.item} is off the wishlist.`);
  }

  // ---------- comments ----------

  protected isOpen(w: Wish): boolean {
    return this.opened().has(w.id);
  }

  protected toggleComments(w: Wish): void {
    this.opened.update((s) => {
      const next = new Set(s);
      if (!next.delete(w.id)) next.add(w.id);
      return next;
    });
  }

  protected draft(w: Wish): string {
    return this.drafts()[w.id] ?? '';
  }

  protected setDraft(w: Wish, text: string): void {
    this.drafts.update((d) => ({ ...d, [w.id]: text }));
  }

  protected async comment(w: Wish): Promise<void> {
    const text = this.draft(w).trim();
    if (!text) return;
    const requestId = (this.commentIds[w.id] ??= newRequestId());
    const ok = await this.run(() => this.guild.guildRequest('POST', `wishlists/${w.id}/comments`, { requestId, text }));
    if (!ok) return;
    delete this.commentIds[w.id];
    this.setDraft(w, '');
  }

  protected async dropComment(w: Wish, c: WishComment): Promise<void> {
    if (!(await this.confirm.ask('Remove this comment?', `“${c.text.length > 80 ? c.text.slice(0, 80) + '…' : c.text}”`, 'Remove'))) return;
    await this.run(() => this.guild.guildRequest('POST', `wishlists/${w.id}/drop-comment`, { commentId: c.id }));
  }

  protected mayDrop(c: WishComment): boolean {
    return c.by.id === this.myId() || this.canManage();
  }

  // ---------- reactions ----------

  protected pickerKey(w: Wish, c?: WishComment): string {
    return `${w.id}/${c?.id ?? ''}`;
  }

  protected togglePicker(key: string): void {
    this.picking.update((k) => (k === key ? null : key));
  }

  protected mineIn(r: WishReaction): boolean {
    return r.by.some((b) => b.id === this.myId());
  }

  protected async react(w: Wish, emote: WishEmote, c?: WishComment): Promise<void> {
    const on = !(c ?? w).reactions.some((r) => r.emote === emote && this.mineIn(r));
    this.picking.set(null);
    await this.run(() => this.guild.guildRequest('POST', `wishlists/${w.id}/react`, { emote, on, commentId: c?.id ?? '' }));
  }

  protected info(e: WishEmote): (typeof EMOTE_INFO)[WishEmote] {
    return EMOTE_INFO[e];
  }

  /** Who reacted, as it reads on pointing at it. */
  protected whoText(r: WishReaction): string {
    const names = r.by.map((b) => (b.id === this.myId() ? 'You' : b.name));
    return `${this.EMOTE_INFO[r.emote].label}: ${names.join(', ')}`;
  }

  // ---------- saying things ----------

  protected count(view: WishView): number {
    return view === 'mine' ? this.mine().filter((w) => !w.got).length : this.all().filter((w) => !w.got).length;
  }

  protected heading(f: WishForm): string {
    return f.editing ? `Change ${f.editing.item}` : 'Add to my wishlist';
  }
}

/** Places compared loosely: "Rotting Woods" and "rotting woods." are one. */
function placeKey(where: string): string {
  return where.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
