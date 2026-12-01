import { Component, computed } from '@angular/core';
import { GuildMascot } from '../guild-mascot';
import { PlayersLogic, type PlayerForm } from '../players-logic';
import type { GuildPlayer, PlayerList } from '../shared/types';
import { SiteDialog, SiteToast } from './site-bits';

/** The guild's naughty, nice and banned lists, as a page of its site: first of all, a place to check a name. */
@Component({
  selector: 'app-players-page',
  imports: [GuildMascot, SiteDialog, SiteToast],
  templateUrl: './players-page.html',
  styleUrls: ['./site.scss', './players-page.scss'],
})
export class PlayersPage extends PlayersLogic {
  protected override readonly flashMs = 7000;

  /** What each list is for, and what being on it means. */
  protected readonly MEANS: Record<PlayerList, { what: string; pick: string }> = {
    naughty: { what: 'Better avoided', pick: 'Others should avoid them' },
    nice: { what: 'Good to group with', pick: 'Others should group with them' },
    banned: { what: 'Not to be let into the guild', pick: 'Not to be let into the guild' },
  };

  protected readonly detail = computed(() => this.all().find((p) => p.id === this.open()) ?? null);
  /** Entries whose names are like what's typed, when none is exactly it. */
  protected readonly near = computed(() => (this.check() && !this.check()!.found ? this.groups().reduce((n, g) => n + g.entries.length, 0) : 0));

  protected see(p: GuildPlayer): void {
    if (this.open() !== p.id) this.toggle(p);
  }

  protected change(p: GuildPlayer): void {
    this.open.set(null);
    this.openForm(p.list, '', p);
  }

  protected async takeOff(p: GuildPlayer): Promise<void> {
    await this.remove(p);
    if (!this.all().some((x) => x.id === p.id)) this.open.set(null);
  }

  protected heading(f: PlayerForm): string {
    return f.editing ? `Change ${f.editing.name}` : 'Add a player';
  }

  protected override savedText(f: PlayerForm): string {
    return f.editing ? '✓ Saved.' : `✓ ${f.name.trim()} is on the ${this.INFO[f.list].full} list.`;
  }
}
