import { Component, computed, inject, input, output } from '@angular/core';
import { TrackerStore } from '../../tracker.store';
import { GuildService } from '../guild.service';
import { ApplicationsPage } from './applications-page';
import { LinksPage } from './links-page';

export type AdminPart = 'applications' | 'links';

/**
 * What only some ranks look after, in one place along the top: applications to join (Captains and the Council) and
 * sign-in links (the Council). Each part has an address of its own; someone who may see only one just sees that.
 */
@Component({
  selector: 'app-admin-page',
  imports: [ApplicationsPage, LinksPage],
  template: `
    @if (both()) {
      <div class="parts" role="group" aria-label="Admin">
        <button [class.on]="shown() === 'applications'" [attr.aria-pressed]="shown() === 'applications'" (click)="partChange.emit('applications')">
          📝 Applications
          @if (guild.applications()) {
            <span class="count">{{ guild.applications() }}</span>
          }
        </button>
        <button [class.on]="shown() === 'links'" [attr.aria-pressed]="shown() === 'links'" (click)="partChange.emit('links')">🔗 Sign-in Links</button>
      </div>
    }
    @if (shown() === 'applications') {
      <app-applications-page />
    } @else {
      <app-links-page />
    }
  `,
  styleUrl: './site.scss',
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 1.2rem;
    }
    .parts {
      display: flex;
      flex-wrap: wrap;
      gap: 0.6rem;

      button {
        min-height: 3.1rem;
        font-size: 1.08rem;

        &.on {
          border-color: var(--spirit);
          color: var(--bone);
          background: var(--spirit-soft);
        }
      }
    }
  `,
})
export class AdminPage {
  protected readonly guild = inject(GuildService);
  private readonly store = inject(TrackerStore);
  readonly part = input<AdminPart>('applications');
  readonly partChange = output<AdminPart>();

  protected readonly both = computed(() => this.store.guildAccess().applications && this.store.guildAccess().links);
  /** The part asked for, or the other if that's the only one you may see. */
  protected readonly shown = computed<AdminPart>(() => {
    const a = this.store.guildAccess();
    return this.part() === 'links' ? (a.links ? 'links' : 'applications') : a.applications ? 'applications' : 'links';
  });
}
