import { Component } from '@angular/core';
import { GuildHeadButtons } from './guild-head-buttons';
import { GuildMascot } from './guild-mascot';
import { NotesLogic } from './notes-logic';

/** The guild's notes, and (for those allowed) the leaders' own. */
@Component({
  selector: 'app-guild-notes-card',
  imports: [GuildHeadButtons, GuildMascot],
  host: { '[class.guild-styled]': '!!guild.style()', '[style]': 'guild.styleVars()' },
  templateUrl: './guild-notes-card.html',
  styleUrl: './guild-card.scss',
})
export class GuildNotesCard extends NotesLogic {}
