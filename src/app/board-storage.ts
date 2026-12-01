import { Injectable, signal, untracked } from '@angular/core';

export const STORAGE_KEY = 'mnm-assistant.state.v1';
/** Which tab has the board: only that one saves it. */
export const OWNER_KEY = 'mnm-assistant.board-tab';
/** Boards that couldn't be read, kept until you've decided about them (this, then when it happened). */
export const UNREADABLE_PREFIX = 'mnm-assistant.unreadable.';

export interface UnreadableBoard {
  key: string;
  at: number;
}

/**
 * Where the board is kept in this browser (localStorage), and what can go wrong there.
 *
 * - Open in two tabs, each would save over the other. The one opened last has it; the other stops (`paused`).
 * - A board that can't be read is set aside rather than saved over (`unreadable`).
 * - When saving doesn't work, that's said (`problem`).
 */
@Injectable({ providedIn: 'root' })
export class BoardStorage {
  /** Another tab has the board: this one is frozen as it was, and saves nothing. */
  readonly paused = signal(false);
  /** Why changes aren't being saved: there's no room, or the browser doesn't allow it. */
  readonly problem = signal<'full' | 'blocked' | null>(null);
  /** Boards set aside, newest first. */
  readonly unreadable = signal<UnreadableBoard[]>([]);

  private readonly tab = crypto.randomUUID();
  private claimed = false;
  /** Saving would lose a board that couldn't be read and couldn't be set aside either. */
  private hold = false;

  /** This tab takes the board. Call before reading it: what another tab saved until then is read, and nothing after. */
  claim(): void {
    try {
      localStorage.setItem(OWNER_KEY, this.tab);
      this.claimed = localStorage.getItem(OWNER_KEY) === this.tab;
      this.unreadable.set(this.findUnreadable());
    } catch {
      // Storage is full or not allowed: then this tab can't tell, and saving says what's wrong.
    }
    addEventListener('storage', (e) => {
      if (e.key === OWNER_KEY) this.mine();
    });
    // A tab that was asleep meanwhile.
    for (const type of ['visibilitychange', 'pageshow', 'focus']) addEventListener(type, () => this.mine());
  }

  /** Whether this tab (still) has the board. */
  private mine(): boolean {
    if (this.paused()) return false;
    if (!this.claimed) return true;
    let owner: string | null = null;
    try {
      owner = localStorage.getItem(OWNER_KEY);
      // The site's data was cleared.
      if (owner === null) localStorage.setItem(OWNER_KEY, (owner = this.tab));
    } catch {
      return true;
    }
    if (owner === this.tab) return true;
    this.paused.set(true);
    return false;
  }

  read(): string | null {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  }

  save(state: () => unknown): void {
    // Always looked at, so saving is tried again whenever it changes.
    const now = state();
    untracked(() => {
      if (!this.mine() || this.hold) return;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(now));
        this.problem.set(null);
      } catch (e) {
        this.problem.set(isFull(e) ? 'full' : 'blocked');
      }
    });
  }

  // ---------- boards that couldn't be read ----------

  setAside(raw: string): void {
    const at = Date.now();
    const key = UNREADABLE_PREFIX + at;
    try {
      try {
        localStorage.setItem(key, raw);
      } catch {
        // No room for both: it's about to be replaced anyway.
        localStorage.removeItem(STORAGE_KEY);
        localStorage.setItem(key, raw);
      }
      this.unreadable.update((all) => [{ key, at }, ...all]);
    } catch {
      this.hold = true;
      this.problem.set('full');
      try {
        localStorage.setItem(STORAGE_KEY, raw);
      } catch {
        // It was there a moment ago, so this fits unless the browser stopped allowing it.
      }
    }
  }

  textOf(b: UnreadableBoard): string {
    try {
      return localStorage.getItem(b.key) ?? '';
    } catch {
      return '';
    }
  }

  forget(b: UnreadableBoard): void {
    try {
      localStorage.removeItem(b.key);
    } catch {
      // It stays.
    }
    this.unreadable.update((all) => all.filter((x) => x.key !== b.key));
  }

  private findUnreadable(): UnreadableBoard[] {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(UNREADABLE_PREFIX))
      .map((key) => ({ key, at: Number(key.slice(UNREADABLE_PREFIX.length)) || 0 }))
      .sort((a, b) => b.at - a.at);
  }
}

function isFull(e: unknown): boolean {
  return e instanceof DOMException && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED');
}
