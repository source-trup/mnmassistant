import { Component } from '@angular/core';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { CraftersLogic } from './crafters-logic';

/** Who in the guild can make what: skills and levels, things they feature, and how those are made. */
@Component({
  selector: 'app-guild-crafters-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-crafters-card.html',
  styleUrl: './guild-card.scss',
})
export class GuildCraftersCard extends CraftersLogic {}
