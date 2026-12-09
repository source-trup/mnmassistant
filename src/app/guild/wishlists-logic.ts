import { computed, signal } from '@angular/core';
import { ZONES, ZONES_SOURCE, type ZoneFacts } from '../map/zones-data';
import { atlasFindUrl, atlasPlaceUrl } from '../map/atlas';
import { itemSources } from '../prices/price.service';
import { GuildPanelBase } from './guild-panel';
import { newRequestId } from './guild.service';
import type { GuildReaction } from './guild-style';
import { hotspots, placeWish, zoneIn, zoneWikiUrl, type Hotspot, type PlacedWish } from './wish-zones';
import { WISH_EMOTES, WISH_LIMITS, type Wish, type WishComment, type WishEmote, type WishReaction } from './shared/types';

export type WishView = 'all' | 'mine' | 'farm';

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

/** How many comments show before "Show all". */
export const COMMENTS_SHOWN = 3;
/** How many reactions show on a closed item before "+ more". */
export const REACTIONS_SHOWN = 4;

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
  protected readonly ZONE_NAMES = ZONES.map((z) => z.name);
  protected readonly ZONES_SOURCE = ZONES_SOURCE;
  protected readonly COMMENTS_SHOWN = COMMENTS_SHOWN;
  protected readonly REACTIONS_SHOWN = REACTIONS_SHOWN;

  /** Wishes that are open, showing their comments. */
  protected readonly opened = signal<ReadonlySet<string>>(new Set());
  /** What the reaction picker is open on: "wish/comment" ('' for the wish itself). */
  protected readonly picking = signal<string | null>(null);
  /** Comments being written, by wish. */
  protected readonly drafts = signal<Record<string, string>>({});
  private readonly commentIds: Record<string, string> = {};
  /** Wishes showing all their comments, not only the latest. */
  protected readonly allComments = signal<ReadonlySet<string>>(new Set());
  /** The wish the pointer is on (or that has the keyboard): its guild emotes move. */
  protected readonly hot = signal<string | null>(null);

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

  /** By member, you first. */
  protected readonly groups = computed(() => {
    const byKey = new Map<string, { key: string; title: string; wishes: Wish[] }>();
    for (const w of this.shown()) {
      const g = byKey.get(w.member.id) ?? { key: w.member.id, title: w.member.name, wishes: [] };
      g.wishes.push(w);
      byKey.set(w.member.id, g);
    }
    const groups = [...byKey.values()];
    for (const g of groups) g.wishes.sort((a, b) => Number(!!a.got) - Number(!!b.got) || b.at - a.at);
    return groups.sort((a, b) => Number(b.key === this.myId()) - Number(a.key === this.myId()) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  });

  // ---------- where to farm ----------

  /** What's still wanted, and the zones it drops in: as its owner said, or else as MnMdb knows it. */
  protected readonly placed = computed<PlacedWish[]>(() => {
    this.prices.status();
    return this.all()
      .filter((w) => !w.got)
      .map((w) => placeWish(w, itemSources(this.prices.find(w.item)).zones));
  });
  protected readonly spots = computed(() => hotspots(this.placed()));
  /** What's wanted from somewhere that isn't a zone we know. */
  protected readonly unplaced = computed(() => this.placed().filter((p) => !p.zones.length));
  /** Zones nothing wanted drops in. */
  protected readonly quietZones = computed(() => {
    const busy = new Set(this.spots().map((s) => s.zone.name));
    return ZONES.filter((z) => !busy.has(z.name)).map((z) => z.name);
  });

  constructor() {
    super('wishlists');
    void this.loadItems();
  }

  protected async fetch(): Promise<void> {
    this.wishes.set(await this.guild.guildRequest<Wish[]>('GET', 'wishlists'));
  }

  /** The zone a place names, if it names one. */
  protected zoneOf(where: string): string | null {
    return zoneIn(where)?.name ?? null;
  }

  protected wikiUrl(zone: string): string {
    return zoneWikiUrl(zone);
  }

  /** The place on MnM Atlas: the zone's map, or a search for what was written. */
  protected atlasPlace(where: string): string | null {
    return atlasPlaceUrl(where);
  }

  /** MnM Atlas opened at whoever drops it, on the zone's map when the wish says which. */
  protected atlasFind(mob: string, where: string): string {
    return atlasFindUrl(mob, where);
  }

  /** "Szuur · Dungeon · Levels 10–35". */
  protected zoneLine(z: ZoneFacts): string {
    const kind = { outdoors: 'Outdoors', city: 'City', dungeon: 'Dungeon', '': '' }[z.kind];
    return [z.region, kind, z.levels && `Levels ${z.levels}`].filter(Boolean).join(' · ');
  }

  /** How many wanted items drop in a zone next door. */
  protected nearCount(s: Hotspot, zone: string): number {
    return s.near.find((n) => n.zone === zone)?.count ?? 0;
  }

  // ---------- adding and changing ----------

  protected openForm(editing: Wish | null = null): void {
    this.formError.set('');
    this.form.set({ editing, requestId: newRequestId(), item: editing?.item ?? '', where: editing?.where ?? '', character: editing?.character ?? '', note: editing?.note ?? '' });
  }

  protected set<K extends keyof WishForm>(key: K, value: WishForm[K]): void {
    this.form.update((f) => f && { ...f, [key]: value });
  }

  /** The zones MnMdb says the item drops in, named as the zone list names them. Empty for an item it doesn't know. */
  protected placesFor(item: string): string[] {
    const s = itemSources(this.prices.find(item.trim()));
    return [...new Set(s.zones.map((z) => zoneIn(z)?.name ?? z))].filter((p) => p.length <= WISH_LIMITS.where).slice(0, 8);
  }

  /** What MnMdb says drops the item, if it knows. */
  protected droppedBy(item: string): string[] {
    return itemSources(this.prices.find(item.trim())).drops.map((d) => d.mob);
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

  protected toggleOpen(w: Wish): void {
    this.opened.update((s) => flip(s, w.id));
    this.picking.set(null);
  }

  protected allShown(w: Wish): boolean {
    return this.allComments().has(w.id);
  }

  protected showAllComments(w: Wish): void {
    this.allComments.update((s) => flip(s, w.id));
  }

  /** The comments shown: the latest few, or all of them. */
  protected visibleComments(w: Wish): WishComment[] {
    return this.allShown(w) ? w.comments : w.comments.slice(-COMMENTS_SHOWN);
  }

  /** Whether a wish's guild emotes move: while the pointer's on it, or it has the keyboard. */
  protected moving(w: Wish): boolean {
    return this.hot() === w.id;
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

  /** The reactions on a closed item: the most popular few. */
  protected topReactions(w: Wish): WishReaction[] {
    return [...w.reactions].sort((a, b) => b.by.length - a.by.length).slice(0, REACTIONS_SHOWN);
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

function flip(s: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(s);
  if (!next.delete(id)) next.add(id);
  return next;
}
