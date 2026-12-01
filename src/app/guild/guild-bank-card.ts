import { Component } from '@angular/core';
import { ItemTip } from '../item-card/item-tip';
import { BankLogic } from './bank-logic';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';

/** The guild bank, as a panel on the board. */
@Component({
  selector: 'app-guild-bank-card',
  imports: [GuildHeadButtons, GuildMascot, ItemTip],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-bank-card.html',
  styleUrls: ['./guild-card.scss', './guild-bank-card.scss'],
})
export class GuildBankCard extends BankLogic {}
