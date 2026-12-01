import { Component } from '@angular/core';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { PlayersLogic } from './players-logic';

/**
 * The guild's naughty and nice lists. Anyone adds; entries show at once, and say so until an officer has approved them.
 * And its banned (do not recruit) list, which everyone sees and only officers change.
 */
@Component({
  selector: 'app-guild-players-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-players-card.html',
  styleUrls: ['./guild-card.scss', './guild-players-card.scss'],
})
export class GuildPlayersCard extends PlayersLogic {}
