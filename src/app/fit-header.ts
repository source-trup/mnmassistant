import { DestroyRef, Directive, ElementRef, afterNextRender, inject } from '@angular/core';

/** Room a wider form must have to spare before it comes back, so a clock digit can't make it flip to and fro. */
const SLACK = 12;

/**
 * Keeps the header on one row. It measures itself and sets data-fit to the first of these that fits (the looks are in
 * styles.scss, app.scss and header-clock.scss), so it works whatever the fonts, theme, zoom or number of tools:
 *
 *   0  everything: each tool's icon with a caption
 *   1  without the app's name
 *   2  tools as icons only
 *   3  a shorter clock and ＋ button, too
 *   4  nothing fits on one row: the tools get one row of their own, sharing its width
 *
 * Also keeps the tools' tooltips on screen.
 */
@Directive({ selector: 'header[appFitHeader]', host: { '(pointerover)': 'placeTip($event)', '(focusin)': 'placeTip($event)' } })
export class FitHeader {
  private readonly header = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private frame = 0;

  constructor() {
    const destroyed = inject(DestroyRef);
    afterNextRender(() => {
      this.fit();
      // The window, the tools shown, the clock's text, the number on ＋ Add: anything that changes a width.
      const sizes = new ResizeObserver(() => this.later());
      sizes.observe(this.header);
      for (const child of Array.from(this.header.children)) sizes.observe(child);
      void document.fonts?.ready.then(() => this.later());
      destroyed.onDestroy(() => {
        sizes.disconnect();
        cancelAnimationFrame(this.frame);
      });
    });
  }

  private later(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.fit());
  }

  private fit(): void {
    const now = Number(this.header.dataset['fit'] ?? 0);
    for (let level = 0; level < 4; level++) {
      this.header.dataset['fit'] = String(level);
      if (this.fits(level < now ? SLACK : 0)) return;
    }
    this.header.dataset['fit'] = '4';
  }

  private fits(slack: number): boolean {
    const last = this.header.querySelector('.group');
    if (!last) return true;
    const edge = this.header.getBoundingClientRect().right - parseFloat(getComputedStyle(this.header).paddingRight);
    // The stretchy gap takes up whatever is left over, so its width is the room to spare.
    const spare = this.header.querySelector('.spacer')?.getBoundingClientRect().width ?? 0;
    return last.getBoundingClientRect().right <= edge + 0.5 && spare >= slack;
  }

  /** Moves a tooltip sideways by as much as it would stick out of the window. */
  protected placeTip(e: Event): void {
    const wrap = (e.target as Element).closest<HTMLElement>('.tool-wrap');
    const tip = wrap?.querySelector<HTMLElement>('.tool-tip');
    if (!wrap || !tip) return;
    const box = wrap.getBoundingClientRect();
    const center = box.left + box.width / 2;
    const half = tip.offsetWidth / 2 + 8;
    const wanted = Math.max(half, Math.min(document.documentElement.clientWidth - half, center));
    tip.style.setProperty('--shift', `${Math.round(wanted - center)}px`);
  }
}
