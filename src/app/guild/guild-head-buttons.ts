import { Component, computed, inject, input } from '@angular/core';
import type { GuildPanelKind } from '../models';
import { TrackerStore } from '../tracker.store';
import { OWN_TAB_TITLE, tabHref } from './own-tab';

/** The end of a guild panel's title bar: open its page of the guild's site, and hide it. */
@Component({
  selector: 'app-guild-head-buttons',
  host: { style: 'display: contents' },
  template: `
    <a class="icon" [href]="href()" target="_blank" rel="noopener" [attr.aria-label]="'Open ' + title() + ' in its own tab'" title="Open in its own tab (a link you can bookmark)">↗</a>
    <button class="icon" (click)="store.toggleGuildPanel(kind())" title="Hide (show it again from the guild menu)">✕</button>
  `,
})
export class GuildHeadButtons {
  readonly kind = input.required<GuildPanelKind>();
  protected readonly store = inject(TrackerStore);
  protected readonly title = computed(() => OWN_TAB_TITLE[this.kind()]);
  protected readonly href = computed(() => tabHref(this.kind(), location.search));
}
