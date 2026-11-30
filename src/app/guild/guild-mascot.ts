import { Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, signal } from '@angular/core';
import { guildPicture, type GuildArt } from './guild-style';
import { GuildService } from './guild.service';

/**
 * The guild's mascot. Still until you use what it's in (point at it, or work in it with the keyboard), and always still
 * for people who prefer less motion. The moving picture isn't downloaded until then. Nothing at all for a guild without
 * pictures. Decoration only, so screen readers skip it.
 */
@Component({
  selector: 'app-guild-mascot',
  host: { 'aria-hidden': 'true', '[style.width.px]': 'size()', '[style.height.px]': 'size()', '[class.none]': '!picture()' },
  template: `
    @if (picture(); as p) {
      <img class="still" [src]="p.still" alt="" draggable="false" [class.hidden]="moving() && ready()" />
      @if (moving() && p.moving) {
        <img class="moving" [src]="p.moving" alt="" draggable="false" [class.hidden]="!ready()" (load)="ready.set(true)" />
      }
    }
  `,
  styles: `
    :host {
      position: relative;
      display: inline-block;
      flex: none;
      vertical-align: middle;
      pointer-events: none;
      user-select: none;
    }
    :host(.none) {
      display: none;
    }
    img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
    .hidden {
      visibility: hidden;
    }
  `,
})
export class GuildMascot {
  readonly art = input<GuildArt>('crest');
  readonly size = input(24);

  private readonly guild = inject(GuildService);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly picture = computed(() => guildPicture(this.guild.style(), this.art()));
  protected readonly moving = signal(false);
  /** The moving picture has loaded (until then the still one stays). */
  protected readonly ready = signal(false);

  constructor() {
    const destroyed = inject(DestroyRef);
    afterNextRender(() => {
      const stage = this.el.closest<HTMLElement>('.card, .menu, .tool-wrap');
      if (!stage) return;
      const calm = matchMedia('(prefers-reduced-motion: reduce)');
      const update = () => this.set(!calm.matches && (stage.matches(':hover') || stage.matches(':focus-within')));
      const stop = new AbortController();
      for (const type of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) {
        // After the event, so :hover and :focus-within have settled.
        stage.addEventListener(type, () => setTimeout(update), { signal: stop.signal });
      }
      destroyed.onDestroy(() => stop.abort());
    });
  }

  private set(moving: boolean): void {
    if (moving === this.moving()) return;
    this.ready.set(false);
    this.moving.set(moving);
  }
}
