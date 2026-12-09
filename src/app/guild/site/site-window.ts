import { Injectable, computed, effect, signal } from '@angular/core';

/** How big the site's text is: a preference of this browser's, and nothing more. */
export const TEXT_SIZES = [
  { id: 'small', label: 'Small', px: 14 },
  { id: 'normal', label: 'Normal', px: 17 },
  { id: 'large', label: 'Large', px: 20 },
  { id: 'largest', label: 'Largest', px: 23 },
] as const;
export type TextSize = (typeof TEXT_SIZES)[number]['id'];

const SIZE_KEY = 'mnm-assistant.guild-text-size';

/** How much room there is, measured in the text's own size: bigger text leaves less, just as a smaller window does. */
@Injectable({ providedIn: 'root' })
export class SiteWindow {
  readonly size = signal<TextSize>(saved());
  private readonly px = computed(() => TEXT_SIZES.find((s) => s.id === this.size())!.px);
  private readonly width = signal(innerWidth);
  private readonly rems = computed(() => this.width() / this.px());
  /** Room for what's chosen beside the list it's chosen from (the same width as in site-shelf.scss). */
  readonly wide = computed(() => this.rems() >= 86);
  /** Room for a list beside what it's a list of. */
  readonly roomy = computed(() => this.rems() >= 56);
  /** A phone, or as good as (the same width as in guild-site.scss). */
  readonly phone = computed(() => this.rems() <= 46);

  constructor() {
    window.addEventListener('resize', () => this.width.set(innerWidth));
    effect(() => document.documentElement.style.setProperty('--site-text', `${this.px()}px`));
  }

  /** Back to the top: something else is being shown. */
  toTop(): void {
    for (const el of document.querySelectorAll('app-root, app-root .scroller')) el.scrollTo(0, 0);
  }

  setSize(id: TextSize): void {
    this.size.set(id);
    try {
      localStorage.setItem(SIZE_KEY, id);
    } catch {
      // Only for this visit, then.
    }
  }
}

function saved(): TextSize {
  try {
    const id = localStorage.getItem(SIZE_KEY);
    return TEXT_SIZES.find((s) => s.id === id)?.id ?? 'normal';
  } catch {
    return 'normal';
  }
}
