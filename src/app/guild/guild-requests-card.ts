import { Component } from '@angular/core';
import { ItemTip } from '../item-card/item-tip';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { RequestsLogic } from './requests-logic';

/** Bank requests, as a panel on the board. */
@Component({
  selector: 'app-guild-requests-card',
  imports: [GuildHeadButtons, GuildMascot, ItemTip],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-requests-card.html',
  styleUrl: './guild-card.scss',
})
export class GuildRequestsCard extends RequestsLogic {}
