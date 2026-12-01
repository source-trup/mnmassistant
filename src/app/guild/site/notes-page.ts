import { Component, DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import { GuildMascot } from '../guild-mascot';
import { NotesLogic } from '../notes-logic';
import type { GuildNoteVersion } from '../shared/types';
import { SiteToast } from './site-bits';
import { SiteWindow } from './site-window';

/** The guild's notes, as a page of its site: the list beside the note, or one at a time where there isn't room. */
@Component({
  selector: 'app-notes-page',
  imports: [GuildMascot, SiteToast],
  templateUrl: './notes-page.html',
  styleUrls: ['./site.scss', './notes-page.scss'],
})
export class NotesPage extends NotesLogic {
  protected override readonly flashMs = 7000;

  /** Something is being read or written: on a narrow window, the list makes way for it. */
  protected readonly busyWith = computed(() => !!this.draft() || !!this.open());
  protected readonly forAll = computed(() => this.shown().filter((n) => n.scope === 'all'));
  protected readonly forLeaders = computed(() => this.shown().filter((n) => n.scope === 'leaders'));

  private readonly win = inject(SiteWindow);
  /** A step was added to the browser's history, so that Back leads to the list. */
  private stepped = false;

  constructor() {
    super();
    // Going to a note, or back to the list, starts at the top. Where only one of them fits, going to a note is a step the
    // browser's Back (and a phone's) undoes.
    effect(() => {
      const busy = this.busyWith();
      untracked(() => {
        this.win.toTop();
        if (busy && !this.stepped && !this.win.roomy()) {
          this.stepped = true;
          history.pushState(null, '', location.href);
        } else if (!busy && this.stepped) {
          this.stepped = false;
          history.back();
        }
      });
    });
    const wentBack = () => {
      if (!this.stepped) return;
      this.stepped = false;
      void this.back().then(() => {
        if (!this.busyWith() || this.stepped) return;
        // Staying, after all, with what's being written.
        this.stepped = true;
        history.pushState(null, '', location.href);
      });
    };
    window.addEventListener('popstate', wentBack);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('popstate', wentBack));
  }

  protected async begin(): Promise<void> {
    if (this.draft() && !this.dirty()) this.draft.set(null);
    if (this.draft()) return;
    this.write();
  }

  /** An old version's text, in the editor to look over and save. */
  protected async bringBack(v: GuildNoteVersion): Promise<void> {
    this.restore(v);
    this.show('This is the older version. Press Save to bring it back.');
  }
}
