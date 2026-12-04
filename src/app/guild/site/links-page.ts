import { NgTemplateOutlet } from '@angular/common';
import { Component } from '@angular/core';
import { GuildMascot } from '../guild-mascot';
import { LinksLogic } from '../links-logic';
import { SiteDialog, SiteToast } from './site-bits';

/** Sign-in links, as a page of the guild's site (the leaders only). */
@Component({
  selector: 'app-links-page',
  imports: [GuildMascot, NgTemplateOutlet, SiteDialog, SiteToast],
  templateUrl: './links-page.html',
  styleUrls: ['./site.scss', './links-page.scss'],
})
export class LinksPage extends LinksLogic {
  protected override readonly flashMs = 7000;
}
