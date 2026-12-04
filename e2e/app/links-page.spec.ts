import type { Browser, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { API, pretendServer, someoneElse, withServer } from '../support/guild';
import type { TestServer } from '../../server/test/support';

/** The guild's site, with you signed in at a rank, on a page. */
async function site(page: Page, rank: string, panel = 'links') {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  await someoneElse(server, 'Vet', 'role-veteran');
  await withServer(page, server);
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/?guild=local&panel=${panel}`);
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('.gate')).toHaveCount(0);
  return { server, council };
}

/** Someone else, at their own computer, opening a link. */
async function opens(browser: Browser, server: TestServer, url: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  await withServer(page, server);
  await page.goto(url.replace(/^https?:\/\/[^/]+/, ''));
  return page;
}

const dialog = (page: Page) => page.getByRole('dialog');

test.describe('sign-in links', () => {
  test('only the leaders have the page', async ({ page }) => {
    await site(page, 'Captain', 'links');
    // A Captain's Admin is applications only.
    await expect(page.getByRole('heading', { name: 'Applications', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: '🔗 Sign-in Links' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Sign-in Links' })).toHaveCount(0);
  });

  test("for someone in Discord: found by name, and opening the link signs them in, where they stay", async ({ page, browser }) => {
    const { server } = await site(page, 'Council');
    await expect(page.locator('.nothing')).toContainText('Nobody has a sign-in link yet');
    await page.getByRole('button', { name: '＋ Make a sign-in link' }).click();
    await dialog(page).getByRole('button', { name: '🔗 Make the link' }).click();
    await expect(dialog(page).locator('.problem')).toHaveText('Type their name, then pick them from the list.');
    await dialog(page).getByLabel('Their name in Discord').fill('ve');
    await dialog(page).getByRole('button', { name: /^Vet/ }).click();
    await expect(dialog(page).getByRole('button', { name: /^Vet/ })).toHaveAttribute('aria-pressed', 'true');
    await dialog(page).getByRole('button', { name: '🔗 Make the link' }).click();

    await expect(dialog(page).getByRole('heading')).toHaveText('🔗 Vet’s link');
    const url = await dialog(page).getByLabel('The link').inputValue();
    expect(url).toMatch(/\?guild=local&panel=home#guild-link=[\w-]{43}$/);
    await expect(dialog(page).locator('.msg pre')).toContainText(url);
    await dialog(page).getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.link')).toContainText(['Vet']);
    await expect(page.locator('.link')).toContainText('Their Discord account');
    await expect(page.locator('.link')).toContainText('Not used yet');

    const theirs = await opens(browser, server, url);
    await expect(theirs.getByRole('heading', { name: 'Welcome, Vet' })).toBeVisible();
    await expect(theirs.locator('.toast:popover-open')).toContainText("You're signed in as Vet, and will stay signed in here");
    // The key is off the address straight away.
    expect(theirs.url()).not.toContain('guild-link');
    await expect(theirs.locator('.bar nav a')).not.toContainText(['Admin']);
    await theirs.reload();
    await expect(theirs.getByRole('heading', { name: 'Welcome, Vet' })).toBeVisible();

    await page.reload();
    await expect(page.locator('.link')).toContainText('signed in on 1 device');

    // Switched off: they're signed out, and the link no longer works.
    await page.getByRole('button', { name: 'Switch off Vet’s link' }).click();
    await page.locator('app-confirm-dialog').getByRole('button', { name: 'Switch off' }).click();
    await expect(page.getByRole('heading', { name: 'Switched off' })).toBeVisible();
    await theirs.reload();
    await expect(theirs.locator('.gate')).toContainText('Sign in with Discord');
    await theirs.goto(url.replace(/^https?:\/\/[^/]+/, ''));
    await expect(theirs.locator('.gate .problem')).toHaveText("That sign-in link doesn't work any more. Ask whoever sent it for a new one.");
    await expect(theirs.locator('.gate')).toContainText("Can't sign in with Discord? Ask one of the guild's leaders for a sign-in link of your own.");
  });

  test('for someone not on Discord: a name and a rank, which can be changed', async ({ page, browser }) => {
    const { server } = await site(page, 'Council');
    await page.getByRole('button', { name: '＋ Make a sign-in link' }).click();
    await dialog(page).getByText("Someone who isn't on Discord").click();
    // Never the leaders' rank.
    await expect(dialog(page).locator('.options').last().locator('label')).toHaveText(['Captain', 'Member', 'Veteran']);
    await dialog(page).getByLabel('Their name').fill('Old Tom');
    await dialog(page).getByText('Veteran').click();
    await dialog(page).getByRole('button', { name: '🔗 Make the link' }).click();
    const url = await dialog(page).getByLabel('The link').inputValue();
    await dialog(page).getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.link')).toContainText('Veteran · not on Discord');

    const theirs = await opens(browser, server, url);
    await expect(theirs.getByRole('heading', { name: 'Welcome, Old Tom' })).toBeVisible();
    await expect(theirs.locator('.foot-bar')).toContainText('Signed in as Old Tom');
    await theirs.locator('.foot-bar').getByRole('button', { name: 'Sign out' }).click();
    await expect(theirs.locator('app-confirm-dialog')).toContainText("You'll need your sign-in link to come back.");
    await theirs.locator('app-confirm-dialog').getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: 'Change Old Tom’s name or rank' }).click();
    await dialog(page).getByLabel('Their name').fill('Tom the Elder');
    await dialog(page).getByText('Captain').click();
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.link')).toContainText('Tom the Elder');
    await expect(page.locator('.link')).toContainText('Captain · not on Discord');

    // A new link: the old one stops working.
    await page.getByRole('button', { name: 'New link for Tom the Elder' }).click();
    await page.locator('app-confirm-dialog').getByRole('button', { name: 'Make a new link' }).click();
    await expect(dialog(page)).toContainText("Their old link doesn't work any more.");
    expect(await dialog(page).getByLabel('The link').inputValue()).not.toBe(url);
    await theirs.reload();
    await expect(theirs.locator('.gate')).toContainText('Sign in with Discord');
  });

  test('on the board: the panel makes one too', async ({ page }) => {
    const server = pretendServer();
    await someoneElse(server, 'Vet', 'role-veteran');
    await withServer(page, server);
    const res = await server.send('POST', '/auth/dev', { host: API, body: { name: 'Kael', guild: 'demo', roles: ['role-council'] } });
    const { token } = (await res.json()) as { token: string };
    await page.addInitScript((t) => localStorage.setItem('mnm-assistant.guild', t), token);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/?guild=local');
    await page.locator('.guild-btn').click();
    await page.getByRole('button', { name: /Sign-in Links/ }).first().click();
    const card = page.locator('app-guild-links-card');
    await card.getByRole('button', { name: '＋ Link' }).click();
    await card.getByLabel('Their name in Discord').fill('Vet');
    await card.getByRole('button', { name: /^Vet/ }).click();
    await card.getByRole('button', { name: 'Make the link' }).click();
    expect(await card.getByLabel('The link').inputValue()).toMatch(/\?guild=local&panel=home#guild-link=[\w-]{43}$/);
    await card.getByRole('button', { name: 'Done' }).click();
    await expect(card.locator('.row')).toContainText(['Vet']);
  });
});
