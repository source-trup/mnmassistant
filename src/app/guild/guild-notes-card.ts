import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { GuildPanelBase } from './guild-panel';
import { GuildError, newRequestId } from './guild.service';
import { leaving } from './own-tab';
import type { GuildNote, GuildNoteInfo, GuildNoteVersion, NoteScope } from './shared/types';

interface Draft {
  /** Null for a note that isn't saved yet. */
  id: string | null;
  requestId: string;
  scope: NoteScope;
  title: string;
  body: string;
  /** The version being changed. */
  version: number;
}

/** The guild's notes, and (for those allowed) the leaders' own. */
@Component({
  selector: 'app-guild-notes-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-notes-card.html',
  styleUrl: './guild-card.scss',
})
export class GuildNotesCard extends GuildPanelBase {
  protected readonly notes = signal<GuildNoteInfo[] | null>(null);
  protected readonly search = signal('');
  /** The note being read. */
  protected readonly open = signal<GuildNote | null>(null);
  /** The note being written. */
  protected readonly draft = signal<Draft | null>(null);
  /** Someone else saved while you were writing: their version is in `open`. */
  protected readonly clash = signal(false);
  protected readonly history = signal<GuildNoteVersion[] | null>(null);

  protected readonly leaders = computed(() => this.guild.style()?.leaders ?? 'Leaders');
  protected readonly canLead = computed(() => this.guild.can('notes.leaders'));
  protected readonly shown = computed(() => {
    const q = this.search().trim().toLowerCase();
    return (this.notes() ?? []).filter((n) => !q || n.title.toLowerCase().includes(q));
  });
  protected readonly dirty = computed(() => {
    const d = this.draft();
    const o = this.open();
    return !!d && (d.id === null ? !!(d.title.trim() || d.body.trim()) : d.title !== o?.title || d.body !== o?.body);
  });
  protected readonly canRemove = computed(() => {
    const n = this.open();
    return !!n && (n.createdBy.id === this.myId() || this.guild.can('notes.manage'));
  });

  constructor() {
    super('notes');
    if (this.guild.ownTab) {
      // Closing the tab, or following a link out of it, with something unsaved: the browser asks first.
      const ask = (e: BeforeUnloadEvent) => this.dirty() && e.preventDefault();
      window.addEventListener('beforeunload', ask);
      leaving.unsaved = () => this.dirty();
      inject(DestroyRef).onDestroy(() => {
        window.removeEventListener('beforeunload', ask);
        leaving.unsaved = () => false;
      });
    }
  }

  protected async fetch(): Promise<void> {
    const notes = await this.guild.guildRequest<GuildNoteInfo[]>('GET', 'notes');
    this.notes.set(notes);
    const o = this.open();
    if (!o) return;
    const now = notes.find((n) => n.id === o.id);
    if (!now) {
      // Removed by someone. What you were writing stays, as a new note.
      this.open.set(null);
      this.history.set(null);
      this.draft.update((d) => d && { ...d, id: null, requestId: newRequestId() });
    } else if (now.version !== o.version && !this.draft()) {
      this.open.set(await this.guild.guildRequest<GuildNote>('GET', `notes/${o.id}`));
    }
  }

  protected async read(id: string): Promise<void> {
    if (!(await this.leaveDraft())) return;
    this.history.set(null);
    await this.run(async () => {
      this.open.set(await this.guild.guildRequest<GuildNote>('GET', `notes/${id}`));
    });
  }

  protected async back(): Promise<void> {
    if (!(await this.leaveDraft())) return;
    this.open.set(null);
    this.history.set(null);
  }

  protected write(note: GuildNote | null = null): void {
    this.formError.set('');
    this.clash.set(false);
    this.history.set(null);
    if (!note) this.open.set(null);
    this.draft.set({ id: note?.id ?? null, requestId: newRequestId(), scope: note?.scope ?? 'all', title: note?.title ?? '', body: note?.body ?? '', version: note?.version ?? 0 });
  }

  protected set<K extends keyof Draft>(key: K, value: Draft[K]): void {
    this.draft.update((d) => d && { ...d, [key]: value });
  }

  protected async save(): Promise<void> {
    const d = this.draft();
    if (!d || this.busy()) return;
    if (!d.title.trim()) return this.formError.set('Give it a title.');
    await this.run(async () => {
      try {
        const n = d.id
          ? await this.guild.guildRequest<GuildNote>('PATCH', `notes/${d.id}`, { version: d.version, title: d.title, body: d.body })
          : await this.guild.guildRequest<GuildNote>('POST', 'notes', { requestId: d.requestId, scope: d.scope, title: d.title, body: d.body });
        this.open.set(n);
        this.draft.set(null);
        this.clash.set(false);
        this.show('Saved');
      } catch (e) {
        if (e instanceof GuildError && e.status === 409 && d.id) {
          this.open.set(await this.guild.guildRequest<GuildNote>('GET', `notes/${d.id}`));
          this.clash.set(true);
        }
        throw e;
      }
    }, this.formError);
  }

  /** After a clash: save yours over theirs (theirs stays in the history), or drop yours. */
  protected async keepMine(): Promise<void> {
    const o = this.open();
    if (!o) return;
    this.set('version', o.version);
    await this.save();
  }

  protected dropMine(): void {
    this.draft.set(null);
    this.clash.set(false);
    this.formError.set('');
  }

  protected async cancel(): Promise<void> {
    await this.leaveDraft();
  }

  /** True when it's fine to stop writing. */
  private async leaveDraft(): Promise<boolean> {
    if (!this.draft()) return true;
    if (this.dirty() && !(await this.confirm.ask('Discard your changes?', 'What you wrote since the last save will be lost.', 'Discard'))) return false;
    this.draft.set(null);
    this.clash.set(false);
    this.formError.set('');
    return true;
  }

  protected async remove(): Promise<void> {
    const n = this.open();
    if (!n || !(await this.confirm.ask('Remove this note?', `"${n.title}" will be gone for everyone who can see it.`, 'Remove'))) return;
    await this.run(async () => {
      await this.guild.guildRequest('DELETE', `notes/${n.id}`);
      this.open.set(null);
      this.history.set(null);
      this.show('Removed');
    });
  }

  protected async toggleHistory(): Promise<void> {
    const n = this.open();
    if (!n) return;
    if (this.history()) return this.history.set(null);
    await this.run(async () => {
      this.history.set(await this.guild.guildRequest<GuildNoteVersion[]>('GET', `notes/${n.id}/history`));
    });
  }

  /** Puts an old version in the editor, to look over and save. */
  protected restore(v: GuildNoteVersion): void {
    const n = this.open();
    if (!n) return;
    this.write(n);
    this.draft.update((d) => d && { ...d, title: v.title, body: v.body });
  }
}
