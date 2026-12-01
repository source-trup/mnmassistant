import { Component } from '@angular/core';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { SalesLogic } from './sales-logic';

/** Guild members' sales and purchases: enter yours, look through everyone's, and (for officers) correct them. */
@Component({
  selector: 'app-guild-sales-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-sales-card.html',
  styleUrl: './guild-card.scss',
})
export class GuildSalesCard extends SalesLogic {}
