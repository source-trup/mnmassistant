/**
 * Where the guild server is. Empty: the whole guild feature is off (no sign-in, no panels), which is how it stays until
 * the server is online.
 */
const LIVE_API = '';

const LOCAL_API = 'http://localhost:8787';
const LOCAL_KEY = 'mnm-assistant.guild-api';

/**
 * On localhost only, opening the app with ?guild=local uses a guild server running on this computer (remembered until
 * ?guild=off). The live site never takes the address from anywhere but LIVE_API.
 */
export function guildApiUrl(): string {
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return LIVE_API;
  try {
    const want = new URLSearchParams(location.search).get('guild');
    if (want === 'local') localStorage.setItem(LOCAL_KEY, 'local');
    else if (want === 'off') localStorage.removeItem(LOCAL_KEY);
    return localStorage.getItem(LOCAL_KEY) === 'local' ? LOCAL_API : LIVE_API;
  } catch {
    return LIVE_API;
  }
}
