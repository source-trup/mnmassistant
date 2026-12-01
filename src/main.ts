import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { OWN_TAB } from './app/guild/own-tab';

// The board, or the guild's own site (only downloaded then).
const root = OWN_TAB ? import('./app/guild/site/guild-site').then((m) => m.GuildSite) : Promise.resolve(App);
root.then((component) => bootstrapApplication(component, appConfig)).catch((err) => console.error(err));
