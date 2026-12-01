import { Component, computed, inject, signal } from '@angular/core';
import { BoardLink } from './board-link.service';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { GuildPanelBase } from './guild-panel';
import type { PlayerListKind } from '../models';
import { GuildPlayers, PLAYER_LIST_INFO, guildNameKey } from './guild-players.service';
import { newRequestId } from './guild.service';
import type { GuildPlayer, PlayerChange, PlayerList } from './shared/types';

type View = 'all' | PlayerList | 'review';

interface Form {
  /** Null for someone new. */
  editing: GuildPlayer | null;
  requestId: string;
  name: string;
  list: PlayerList;
  reason: string;
  version: number;
  /** Someone else changed it while you were: how it is now. */
  theirs: GuildPlayer | null;
}

const ACTIONS: Record<string, string> = { edit: 'Changed', approve: 'Approved', remove: 'Removed' };

/**
 * The guild's naughty and nice lists. Anyone adds; entries show at once, and say so until an officer has approved them.
 * And its banned (do not recruit) list, which everyone sees and only officers change.
 */
@Component({
  selector: 'app-guild-players-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-players-card.html',
  styleUrls: ['./guild-card.scss', './guild-players-card.scss'],
})
export class GuildPlayersCard extends GuildPanelBase {
  protected readonly players = inject(GuildPlayers);
  private readonly board = inject(BoardLink);
  protected readonly INFO = PLAYER_LIST_INFO;
  protected readonly LISTS: readonly PlayerList[] = ['naughty', 'nice', 'banned'];
  /** The ones you may put someone on. */
  protected readonly yours = computed(() => this.LISTS.filter((l) => l !== 'banned' || this.canManage()));

  protected readonly query = signal('');
  protected readonly view = signal<View>('all');
  protected readonly form = signal<Form | null>(null);
  /** The entry that's opened up, and the note being written on it. */
  protected readonly open = signal<string | null>(null);
  protected readonly note = signal('');
  private noteRequest = newRequestId();
  protected readonly history = signal<PlayerChange[] | null>(null);

  protected readonly canManage = computed(() => this.guild.can('players.manage'));
  protected readonly all = computed(() => this.players.list() ?? []);
  protected readonly unreviewed = computed(() => this.all().filter((p) => !p.reviewed).length);
  protected readonly notReviewed = computed(() => `Not reviewed yet: ${this.players.reviewers()} needs to review and approve this entry. Until then, it's only the word of whoever added it.`);

  /** What's typed, checked against the lists. */
  protected readonly check = computed(() => {
    const name = this.query().trim().replace(/\s+/g, ' ');
    return name && this.players.list() ? { name, found: this.players.find(name) } : null;
  });

  /** The lists to show, each with who's on it. */
  protected readonly groups = computed(() => {
    const q = guildNameKey(this.query());
    const view = this.view();
    const hits = this.all().filter((p) => (!q || guildNameKey(p.name).includes(q)) && (view !== 'review' || !p.reviewed));
    return this.LISTS.filter((l) => view === 'all' || view === 'review' || view === l)
      .map((list) => ({ list, entries: hits.filter((p) => p.list === list).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })) }))
      .filter((g) => g.entries.length || (view !== 'review' && !q));
  });

  constructor() {
    super('players');
  }

  protected fetch(): Promise<void> {
    return this.players.load();
  }

  protected count(list: PlayerList): number {
    return this.all().filter((p) => p.list === list).length;
  }

  protected canEdit(p: GuildPlayer): boolean {
    return this.canManage() || (p.list !== 'banned' && p.addedBy.id === this.myId());
  }

  /** Whether you may add a note (and take your own away). */
  protected canNote(p: GuildPlayer): boolean {
    return this.canManage() || p.list !== 'banned';
  }

  /** The list ＋ Add starts with: the one you're looking at. */
  protected startList(): PlayerList {
    return this.yours().find((l) => l === this.view()) ?? 'naughty';
  }

  // ---------- adding and changing ----------

  protected openForm(list: PlayerList, name = '', editing: GuildPlayer | null = null): void {
    this.formError.set('');
    this.form.set({ editing, requestId: newRequestId(), name: editing?.name ?? name, list, reason: editing?.reason ?? '', version: editing?.version ?? 0, theirs: null });
  }

  protected set<K extends keyof Form>(key: K, value: Form[K]): void {
    this.form.update((f) => f && { ...f, [key]: value });
  }

  /** What becomes of the entry's review once it's saved. */
  protected reviewHint(f: Form): string {
    if (f.list === 'banned') return `Everyone in the guild can see this list. Only ${this.players.reviewers()} can change it.`;
    if (this.canManage()) return '';
    return f.editing?.reviewed
      ? `It was approved as it is: a change has to be reviewed again by ${this.players.reviewers()}.`
      : `It shows right away, marked “Not reviewed” until ${this.players.reviewers()} approves it.`;
  }

  protected async save(): Promise<void> {
    const f = this.form();
    if (!f || this.busy()) return;
    if (!f.name.trim()) return this.formError.set("Who is it? Type the player's name.");
    if (!f.reason.trim()) return this.formError.set('Say why, so others know what happened.');
    const body = { name: f.name, list: f.list, reason: f.reason };
    const ok = await this.run(async () => {
      if (f.editing) await this.guild.guildRequest('PATCH', `players/${f.editing.id}`, { version: f.version, ...body });
      else await this.guild.guildRequest('POST', 'players', { requestId: f.requestId, ...body });
      this.form.set(null);
      this.query.set('');
      this.history.set(null);
      if (this.view() !== f.list) this.view.set('all');
      this.show(f.editing ? 'Saved' : `Added ${f.name.trim()}`);
    }, this.formError);
    if (ok || !f.editing) return;
    // Someone else changed or removed it: what you wrote stays, next to how it is now.
    const id = f.editing.id;
    const now = this.players.list()?.find((p) => p.id === id);
    if (now && now.version !== f.version) this.form.update((x) => x && { ...x, version: now.version, theirs: now });
    else if (!now && this.players.list()) this.form.update((x) => x && { ...x, editing: null, requestId: newRequestId(), theirs: null });
  }

  protected async approve(p: GuildPlayer): Promise<void> {
    await this.run(async () => {
      await this.guild.guildRequest('POST', `players/${p.id}/approve`, { version: p.version });
      this.history.set(null);
      this.show(`Approved ${p.name}`);
    });
  }

  protected async remove(p: GuildPlayer): Promise<void> {
    if (!(await this.confirm.ask(`Remove ${p.name}?`, `${p.name} will be off the guild's ${PLAYER_LIST_INFO[p.list].full} list for everyone, along with any notes.`, 'Remove'))) return;
    await this.run(async () => {
      await this.guild.guildRequest('DELETE', `players/${p.id}`);
      this.show(`Removed ${p.name}`);
    });
  }

  // ---------- the opened entry ----------

  protected toggle(p: GuildPlayer): void {
    this.open.set(this.open() === p.id ? null : p.id);
    this.note.set('');
    this.noteRequest = newRequestId();
    this.history.set(null);
  }

  protected async addNote(p: GuildPlayer): Promise<void> {
    const note = this.note().trim();
    if (!note) return;
    await this.run(async () => {
      await this.guild.guildRequest('POST', `players/${p.id}/notes`, { requestId: this.noteRequest, note });
      this.note.set('');
      this.noteRequest = newRequestId();
    });
  }

  protected async dropNote(p: GuildPlayer, noteId: string): Promise<void> {
    await this.run(async () => {
      await this.guild.guildRequest('POST', `players/${p.id}/drop-note`, { noteId });
    });
  }

  protected async toggleHistory(p: GuildPlayer): Promise<void> {
    if (this.history()) return this.history.set(null);
    await this.run(async () => {
      const h = await this.guild.guildRequest<PlayerChange[]>('GET', `players/${p.id}/history`);
      if (this.open() === p.id) this.history.set(h);
    });
  }

  protected changeText(c: PlayerChange): string {
    const what = `${ACTIONS[c.action] ?? c.action} by ${c.by || 'someone'}, ${this.when(c.at)}`;
    return c.action === 'edit' && c.before ? `${what}. It was ${PLAYER_LIST_INFO[c.before.list].icon} ${c.before.name}: ${c.before.reason}` : what;
  }

  // ---------- your own lists ----------

  /** Which of your own lists they'd go on. */
  protected ownKind(p: GuildPlayer): PlayerListKind {
    return p.list === 'nice' ? 'nice' : 'naughty';
  }

  /** Already on it. */
  protected mine(p: GuildPlayer): boolean {
    return this.store.findPlayer(p.name)?.kind === this.ownKind(p);
  }

  protected async copyToMine(p: GuildPlayer): Promise<void> {
    const kind = this.ownKind(p);
    const had = this.store.findPlayer(p.name);
    if (had && had.kind !== kind) {
      const ok = await this.confirm.ask(`Move ${p.name}?`, `${p.name} is on your own ${PLAYER_LIST_INFO[had.kind].name} list. Move them to your ${PLAYER_LIST_INFO[kind].name} list?`, 'Move', 'primary');
      if (!ok) return;
    }
    if (!this.guild.ownTab) this.store.copyPlayer(kind, p.name, p.reason);
    else if (!(await this.board.ask({ do: 'player', list: kind, name: p.name, note: p.reason }))) return this.show('Open your board in another tab first');
    this.show(`Now on your own ${PLAYER_LIST_INFO[kind].name} list`);
  }
}
