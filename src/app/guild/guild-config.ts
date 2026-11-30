/** The guild server's address. */
const SERVER = 'https://mnm-guild.source-trup.workers.dev';

/** Whether the live site uses it. When false, the whole guild feature is off there (no sign-in, no panels). */
const LIVE = true;

const LOCAL_SERVER = 'http://localhost:8787';
const LOCAL_KEY = 'mnm-assistant.guild-api';

/**
 * On localhost the feature is off, unless the app is opened with ?guild=local: that uses a guild server running on this
 * computer (remembered until ?guild=off). The live server only answers the live site, and the live site never takes the
 * choice from anywhere but LIVE.
 */
export function guildApiUrl(): string {
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return LIVE ? SERVER : '';
  try {
    const want = new URLSearchParams(location.search).get('guild');
    if (want === 'local') localStorage.setItem(LOCAL_KEY, want);
    else if (want === 'off') localStorage.removeItem(LOCAL_KEY);
    return localStorage.getItem(LOCAL_KEY) === 'local' ? LOCAL_SERVER : '';
  } catch {
    return '';
  }
}
