import { Component } from '@angular/core';
import { ItemTip } from '../item-card/item-tip';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { GuildReact, LootDice } from './loot-bits';
import { LootLogic } from './loot-logic';

/** The guild's loot rolls: giveaways and quick roll-offs, rolled for by the guild. */
@Component({
  selector: 'app-guild-loot-card',
  imports: [GuildHeadButtons, GuildMascot, GuildReact, LootDice, ItemTip],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-loot-card.html',
  styleUrls: ['./guild-card.scss', './guild-loot-card.scss'],
})
export class GuildLootCard extends LootLogic {}
