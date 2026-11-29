/** The guild server's address. */
const SERVER = 'https://mnm-guild.source-trup.workers.dev';

/** Whether the live site uses it. Until then the whole guild feature is off there (no sign-in, no panels). */
const LIVE = false;

const LOCAL_SERVER = 'http://localhost:8787';
const LOCAL_KEY = 'mnm-assistant.guild-api';

/**
 * On localhost only, opening the app with ?guild=local uses a guild server running on this computer, and ?guild=online
 * the one on the internet (remembered until ?guild=off). The live site never takes the choice from anywhere but LIVE.
 */
export function guildApiUrl(): string {
  const usual = LIVE ? SERVER : '';
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return usual;
  try {
    const want = new URLSearchParams(location.search).get('guild');
    if (want === 'local' || want === 'online') localStorage.setItem(LOCAL_KEY, want);
    else if (want === 'off') localStorage.removeItem(LOCAL_KEY);
    const use = localStorage.getItem(LOCAL_KEY);
    return use === 'local' ? LOCAL_SERVER : use === 'online' ? SERVER : usual;
  } catch {
    return usual;
  }
}
