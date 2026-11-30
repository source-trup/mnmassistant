import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { OWN_TAB } from './app/guild/own-tab';

// The board, or one guild panel in a tab of its own (only downloaded then).
const root = OWN_TAB ? import('./app/guild/own-tab-app').then((m) => m.OwnTabApp) : Promise.resolve(App);
root.then((component) => bootstrapApplication(component, appConfig)).catch((err) => console.error(err));
