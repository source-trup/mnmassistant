import { Component, computed, inject, input } from '@angular/core';
import type { GuildPanelKind } from '../models';
import { TrackerStore } from '../tracker.store';
import { GuildService } from './guild.service';
import { OWN_TAB_TITLE, tabHref } from './own-tab';

/** The end of a guild panel's title bar: open it in its own tab, and hide it. Neither means anything once it's in its own tab. */
@Component({
  selector: 'app-guild-head-buttons',
  host: { style: 'display: contents' },
  template: `
    @if (!guild.ownTab) {
      <a class="icon" [href]="href()" target="_blank" rel="noopener" [attr.aria-label]="'Open ' + title() + ' in its own tab'" title="Open in its own tab (a link you can bookmark)">↗</a>
      <button class="icon" (click)="store.toggleGuildPanel(kind())" title="Hide (show it again from the guild menu)">✕</button>
    }
  `,
})
export class GuildHeadButtons {
  readonly kind = input.required<GuildPanelKind>();
  protected readonly store = inject(TrackerStore);
  protected readonly guild = inject(GuildService);
  protected readonly title = computed(() => OWN_TAB_TITLE[this.kind()]);
  protected readonly href = computed(() => tabHref(this.kind(), location.search));
}
