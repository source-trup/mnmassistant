import { Injectable, inject } from '@angular/core';
import type { PlayerListKind } from '../models';
import { TrackerStore } from '../tracker.store';

/** Something a panel in its own tab asks the board to do: only the board changes and saves what's yours. */
export type BoardTask =
  | { do: 'player'; list: PlayerListKind; name: string; note: string }
  | { do: 'checklist'; title: string; items: { text: string; qty: number }[] };

const CHANNEL = 'mnm-assistant.board';
/** How long a tab waits for the board; a board that only wakes up later leaves it alone. */
const WAIT_MS = 1500;

/** Passes things from a panel's own tab to the board in another tab of this browser. */
@Injectable({ providedIn: 'root' })
export class BoardLink {
  private readonly store = inject(TrackerStore);

  /** The board: does what tabs ask. */
  listen(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (e) => {
      // The tab that has the board now does it.
      if (this.store.storage.paused()) return;
      const m = e.data as { ask?: unknown; at?: unknown; task?: unknown } | null;
      if (!m || typeof m.ask !== 'string' || typeof m.at !== 'number' || Date.now() - m.at > WAIT_MS) return;
      if (this.perform(m.task)) channel.postMessage({ done: m.ask });
    };
  }

  /** A tab: whether a board did it. */
  ask(task: BoardTask): Promise<boolean> {
    if (typeof BroadcastChannel === 'undefined') return Promise.resolve(false);
    const channel = new BroadcastChannel(CHANNEL);
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        channel.close();
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), WAIT_MS);
      channel.onmessage = (e) => {
        if ((e.data as { done?: unknown } | null)?.done === id) finish(true);
      };
      channel.postMessage({ ask: id, at: Date.now(), task });
    });
  }

  private perform(task: unknown): boolean {
    const t = task as Partial<Record<string, unknown>> | null;
    const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
    if (t?.['do'] === 'player') {
      const { list, name, note } = t;
      if ((list !== 'naughty' && list !== 'nice') || !text(name, 60) || !name.trim() || !text(note, 300)) return false;
      this.store.copyPlayer(list, name, note);
      return true;
    }
    if (t?.['do'] === 'checklist') {
      const { title, items } = t;
      if (!text(title, 80) || !Array.isArray(items) || items.length > 50) return false;
      if (!items.every((i) => i && text(i.text, 200) && Number.isInteger(i.qty) && i.qty > 0)) return false;
      this.store.addChecklist(title, items.map((i) => ({ text: i.text, qty: i.qty })));
      return true;
    }
    return false;
  }
}
