import { Component } from '@angular/core';
import { ApplicationsLogic } from '../applications-logic';
import { GuildMascot } from '../guild-mascot';
import { SiteToast } from './site-bits';

/** Applications to join, as a page of the guild's site (for those who review them). */
@Component({
  selector: 'app-applications-page',
  imports: [GuildMascot, SiteToast],
  templateUrl: './applications-page.html',
  styleUrls: ['./site.scss', './applications-page.scss'],
})
export class ApplicationsPage extends ApplicationsLogic {
  protected override readonly flashMs = 7000;
}
