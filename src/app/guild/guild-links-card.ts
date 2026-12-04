import { Component } from '@angular/core';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { LinksLogic } from './links-logic';

/** Sign-in links, for members who can't sign in with Discord (the leaders only). */
@Component({
  selector: 'app-guild-links-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-links-card.html',
  styleUrl: './guild-card.scss',
  styles: `
    .grow-hint {
      flex: 1;
      align-self: center;
      padding: 0;
    }
    .url {
      font-family: ui-monospace, monospace;
      font-size: 0.78rem;
    }
    .choices button.on {
      background: var(--spirit-soft);
      color: var(--spirit);
    }
  `,
})
export class GuildLinksCard extends LinksLogic {}
