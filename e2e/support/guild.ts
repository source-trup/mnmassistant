import type { Page } from '@playwright/test';
import { TestServer } from '../../server/test/support';
import { expect } from './fixtures';

/** The real guild server's code, answering the app in place of the one on the internet. */
export const API = 'http://localhost:8787';

/** Playwright can't intercept where a redirect leads, so each one is handed over as a page that goes there itself. */
export const goTo = (url: string) => ({ status: 200, contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(url)})</script>` });

export async function withServer(page: Page, server: TestServer): Promise<void> {
  await page.route(`${API}/**`, async (route) => {
    const r = route.request();
    server.now = Date.now() + server.skew;
    const res = await server.send(r.method(), r.url().slice(API.length), {
      host: API,
      body: r.postData() ?? undefined,
      headers: Object.fromEntries(Object.entries(await r.allHeaders()).filter(([k]) => ['authorization', 'origin', 'content-type'].includes(k))),
    });
    const to = res.headers.get('location');
    if (to) return route.fulfill(goTo(to));
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
}

export const newServer = (more = {}) => new TestServer({ APP_URL: 'http://localhost:4300/', ALLOWED_ORIGINS: 'http://localhost:4300', ...more });

/** A server where the pretend sign-in works, with the demo guild's role names. */
export function pretendServer(): TestServer {
  const s = newServer({ DEV_LOGIN: '1' });
  // On the real clock, as the page is: sign-ins made before it opens would have run out on the server tests' fixed date.
  s.now = Date.now();
  for (const r of ['council', 'captain', 'veteran', 'member']) s.d1.db.exec(`UPDATE guild_permissions SET role_id = 'role-${r}' WHERE role_id = '${r}'`);
  return s;
}

export async function signInAs(page: Page, rank: string): Promise<void> {
  await page.goto('/?guild=local');
  await page.getByTitle('Menu', { exact: true }).click();
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('.guild-btn')).toBeVisible();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByTitle('Menu', { exact: true }).click();
  await page.getByRole('button', { name: 'Sign out of the guild' }).click();
  await expect(page.locator('.guild-btn')).toHaveCount(0);
}

/** Someone else in the guild, at their own computer. */
export async function someoneElse(server: TestServer, name: string, role: string) {
  const res = await server.send('POST', '/auth/dev', { host: API, body: { name, guild: 'demo', roles: [role] } });
  const { token } = (await res.json()) as { token: string };
  return async (method: string, path: string, body?: unknown) => {
    server.now = Date.now() + server.skew;
    const r = await server.send(method, `/api/guilds/demo/${path}`, { host: API, token, body });
    return { status: r.status, body: (await r.json()) as any };
  };
}

/** Has the app check in now, as coming back to the page does. */
export async function checkIn(page: Page): Promise<void> {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}
