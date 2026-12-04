import { Component, signal } from '@angular/core';
import { ApplicationsLogic } from './applications-logic';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';

/** Applications to join, on the board: one opened up at a time. */
@Component({
  selector: 'app-guild-applications-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-applications-card.html',
  styleUrl: './guild-card.scss',
  styles: `
    summary {
      cursor: pointer;
      list-style: none;
    }
    summary::-webkit-details-marker {
      display: none;
    }
    .detail {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 6px 0 4px;
      font-size: 0.82rem;
      overflow-wrap: anywhere;

      p {
        margin: 0;
      }
    }
    .words {
      padding: 4px 8px;
      border-radius: 4px;
      white-space: pre-wrap;
      background: var(--panel-2);
    }
    .line button {
      font-size: 0.8rem;
    }
    .tag[data-kind='in'] {
      color: #06150b;
      background: #7fe0a0;
    }
  `,
})
export class GuildApplicationsCard extends ApplicationsLogic {
  protected readonly openId = signal<string | null>(null);

  protected toggled(id: string, open: boolean): void {
    if (open) this.openId.set(id);
    else if (this.openId() === id) this.openId.set(null);
  }
}
