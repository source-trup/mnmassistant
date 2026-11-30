import type { BrowserContext, Page } from '@playwright/test';
import { STORAGE_KEY, addTimer, expect, openGuildTool, savedState, test } from '../support/fixtures';
import { goTo, newServer, pretendServer, signInAs, someoneElse, withServer } from '../support/guild';
import type { TestServer } from '../../server/test/support';

/** A second tab of the same browser, with the same pretend guild server. */
async function newTab(context: BrowserContext, server: TestServer, url: string): Promise<Page> {
  await context.route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ status: 204, body: '' }));
  const page = await context.newPage();
  // Every time this tab saves the board (it never should), across its reloads.
  await page.addInitScript((key) => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === key) set.call(sessionStorage, 'test.saves', String(Number(sessionStorage.getItem('test.saves') ?? 0) + 1));
      return set.call(this, k, v);
    };
  }, STORAGE_KEY);
  await withServer(page, server);
  await page.goto(url);
  return page;
}

const saves = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem('test.saves') ?? 0));
const raw = (page: Page) => page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);

async function withBank(rank: string, page: Page) {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vault = (await council('POST', 'bank/locations', { name: 'Vault' })).body.id;
  const put = (item: string, count = 1) => council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item, count, locationId: vault });
  await put('Silk', 10);
  await withServer(page, server);
  await signInAs(page, rank);
  return { server, council, put };
}

test.describe('a guild panel in its own tab', () => {
  test('opens from the panel and the menu, at an address that can be bookmarked', async ({ page, context }) => {
    const { server } = await withBank('Member', page);
    await openGuildTool(page, 'Guild Bank');
    const link = page.locator('app-guild-bank-card').getByRole('link', { name: 'Open Guild Bank in its own tab' });
    await expect(link).toHaveAttribute('target', '_blank');
    await page.locator('.guild-btn').click();
    const links = page.locator('#guild-menu').getByRole('link');
    await expect(links).toHaveCount(6);
    const hrefs = await links.evaluateAll((els) => els.map((e) => new URL((e as HTMLAnchorElement).href).search));
    expect(hrefs.every((h) => h.startsWith('?guild=local&panel='))).toBe(true);
    const href = (await link.evaluate((e) => (e as HTMLAnchorElement).href)) as string;
    expect(new URL(href).search).toBe('?guild=local&panel=bank');

    const tab = await newTab(context, server, href);
    await expect(tab.locator('app-guild-bank-card').getByRole('article', { name: 'Silk' })).toBeVisible();
    await expect(tab).toHaveTitle('Guild Bank · Demo Guild');
    // Just the panel: no board, and nothing on it that only means something there.
    await expect(tab.locator('nav.tools')).toHaveCount(0);
    await expect(tab.locator('app-guild-head-buttons').locator('a, button')).toHaveCount(0);
    await expect(tab.locator('.grip')).toBeHidden();
    // It fills the window, and survives a reload.
    const box = (await tab.locator('app-guild-bank-card').boundingBox())!;
    const size = tab.viewportSize()!;
    expect(box.height).toBeGreaterThan(size.height - 100);
    expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    await tab.reload();
    await expect(tab.locator('app-guild-bank-card').getByRole('article', { name: 'Silk' })).toBeVisible();
    // The other panels, and back to the board.
    await expect(tab.locator('.strip nav a')).toHaveText(['Guild Sales', 'Guild Bank', 'Bank Requests', 'Guild Crafters', 'Guild Notes', 'Naughty & Nice']);
    await tab.locator('.strip nav a', { hasText: 'Guild Notes' }).click();
    await expect(tab.locator('app-guild-notes-card')).toContainText('No notes yet');
    await expect(tab).toHaveURL(/\?guild=local&panel=notes$/);
    await tab.goBack();
    await expect(tab.locator('app-guild-bank-card')).toBeVisible();
    await tab.getByRole('link', { name: 'Open the board' }).click();
    await expect(tab.locator('nav.tools')).toBeVisible();
  });

  test('never touches the board: nothing saved, no timers, no alerts, and it follows what the board saves', async ({ page, context }) => {
    const { server, put } = await withBank('Council', page);
    await addTimer(page, 5);
    await page.locator('app-timer-card .clock').click();
    await openGuildTool(page, 'Guild Bank');
    const tab = await newTab(context, server, '/?guild=local&panel=bank');
    const card = tab.locator('app-guild-bank-card');
    await expect(card.getByRole('article', { name: 'Silk' })).toBeVisible();
    // Used for a while: an entry, a search, another panel.
    await card.getByRole('button', { name: '＋ Entry' }).click();
    const form = card.getByRole('form', { name: 'Bank entry' });
    await form.getByLabel('Item', { exact: true }).fill('Wool');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(card.getByRole('article', { name: 'Wool' })).toBeVisible();
    await tab.goto('/?guild=local&panel=sales');
    await expect(tab.locator('app-guild-sales-card')).toBeVisible();
    await tab.waitForTimeout(600);
    expect(await saves(tab)).toBe(0);
    // The board goes on as it was, and its changes aren't undone by the tab.
    await addTimer(page, 10);
    await tab.waitForTimeout(600);
    const state = await savedState(page);
    expect(state.timers).toHaveLength(2);
    expect(state.timers[0].endsAt).not.toBeNull();
    expect(state.guildPanels.bank.shown).toBe(true);
    // A new theme there shows here.
    const spirit = () => tab.evaluate(() => document.documentElement.style.getPropertyValue('--spirit'));
    const was = await spirit();
    await page.evaluate((k) => {
      const s = JSON.parse(localStorage.getItem(k)!);
      localStorage.setItem(k, JSON.stringify({ ...s, theme: s.theme === 'bard' ? 'wizard' : 'bard' }));
    }, STORAGE_KEY);
    await expect.poll(spirit).not.toBe(was);
    void put;
  });

  test('what changes your own board is done by the board, when it is open', async ({ page, context }) => {
    const { server } = await withBank('Member', page);
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await vet('POST', 'players', { requestId: server.rid(), name: 'Grabby', list: 'naughty', reason: 'Took the loot' });
    await vet('POST', 'crafters', { requestId: server.rid(), name: 'Forge', skills: [], items: [{ item: 'Dagger', featured: true, note: '', skill: '', trivial: null, recipe: [{ text: 'Iron', qty: 2 }] }] });
    const tab = await newTab(context, server, '/?guild=local&panel=players');
    const entry = tab.getByRole('article', { name: 'Grabby' });
    await entry.locator('.who').click();
    await entry.getByRole('button', { name: 'Copy to mine' }).click();
    await expect(entry.getByRole('button', { name: 'On mine' })).toBeDisabled(); // the board did it, and the tab has seen
    expect((await savedState(page)).players.naughty.map((p: any) => [p.name, p.note])).toEqual([['Grabby', 'Took the loot']]);
    await tab.goto('/?guild=local&panel=crafters');
    await tab.getByLabel('Checklist for Dagger').click();
    await expect(tab.locator('.flash')).toContainText('Added a checklist');
    await expect.poll(async () => (await savedState(page)).notes.map((n: any) => n.name)).toEqual(['Dagger']);

    // No board open: it says so, and nothing is lost or half done.
    await page.close();
    const was = await raw(tab);
    await tab.getByLabel('Checklist for Dagger').click();
    await expect(tab.locator('.flash')).toContainText('Open your board in another tab first');
    expect(await raw(tab)).toBe(was);
    expect(await saves(tab)).toBe(0);
  });

  test('Request in the bank goes to the requests with the item', async ({ page, context }) => {
    const { server } = await withBank('Member', page);
    const tab = await newTab(context, server, '/?guild=local&panel=bank');
    await tab.getByLabel('Request Silk').click();
    const form = tab.locator('app-guild-requests-card').getByRole('form', { name: 'Request' });
    await expect(form.locator('.picked')).toContainText('Silk');
    await expect(tab).toHaveURL(/\?guild=local&panel=requests$/); // not left in the address
    await form.getByRole('button', { name: 'Request' }).click();
    await expect(tab.locator('app-guild-requests-card .row')).toContainText('1× Silk');
    await tab.reload();
    await expect(tab.locator('app-guild-requests-card').getByRole('form')).toHaveCount(0);
  });

  test('others’ changes show by themselves; signing out elsewhere empties it; no access is said', async ({ page, context }) => {
    const { server, put } = await withBank('Council', page);
    const tab = await newTab(context, server, '/?guild=local&panel=bank');
    await expect(tab.getByRole('article', { name: 'Silk' })).toBeVisible();
    await put('Wool', 4);
    await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(tab.getByRole('article', { name: 'Wool' })).toBeVisible();
    await page.bringToFront();
    await page.getByTitle('Menu', { exact: true }).click();
    await page.getByRole('button', { name: 'Sign out of the guild' }).click();
    await expect(tab.locator('.gate')).toContainText('Sign in with Discord');
    await expect(tab.locator('app-guild-bank-card')).toHaveCount(0);
    await expect(tab.locator('body')).not.toContainText('Silk');
    // Signed in here by someone with no rank: told so, and shown nothing.
    server.d1.db.exec("DELETE FROM guild_permissions WHERE role_id = 'role-member' AND permission LIKE 'bank%'");
    await tab.getByRole('button', { name: 'Pretend to be Member' }).click();
    await expect(tab.locator('.gate')).toContainText("Your Discord rank doesn't have access");
  });

  test('unsaved writing in Guild Notes: the browser asks before leaving', async ({ page, context }) => {
    const { server } = await withBank('Member', page);
    const tab = await newTab(context, server, '/?guild=local&panel=notes');
    await tab.getByRole('button', { name: '＋ Note' }).click();
    await tab.getByLabel('Title').fill('Half done');
    let asked = '';
    tab.once('dialog', (d) => {
      asked = d.type();
      void d.dismiss();
    });
    await tab.locator('.strip nav a', { hasText: 'Guild Sales' }).click();
    await expect.poll(() => asked).toBe('beforeunload');
    await expect(tab.getByLabel('Title')).toHaveValue('Half done');
  });

  test('an unknown panel is just the board; narrow windows fit', async ({ page, context }) => {
    const { server } = await withBank('Council', page);
    await page.goto('/?guild=local&panel=__proto__');
    await expect(page.locator('nav.tools')).toBeVisible();
    const tab = await newTab(context, server, '/?guild=local&panel=bank');
    for (const [width, height] of [[400, 700], [900, 600], [1900, 1000]]) {
      await tab.setViewportSize({ width, height });
      await expect(tab.getByRole('article', { name: 'Silk' })).toBeVisible();
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width)).toBe(true);
    }
    // A row as wide as the window: its card is beside or under it, never over it.
    await tab.setViewportSize({ width: 1000, height: 800 });
    const row = tab.getByRole('article', { name: 'Silk' }).locator('.who');
    await row.hover();
    const tip = tab.locator('app-item-tip-layer app-item-card');
    await expect(tip).toBeVisible();
    const a = (await row.boundingBox())!;
    const b = (await tip.boundingBox())!;
    expect(b.x >= a.x + a.width || b.x + b.width <= a.x || b.y >= a.y + a.height || b.y + b.height <= a.y).toBe(true);
  });

  test('signing in with Discord from a tab comes back to it', async ({ page }) => {
    const server = newServer();
    server.discord.set('1', { roles: ['member'], nick: 'Alice' });
    await withServer(page, server);
    await page.goto('/?guild=local&panel=bank');
    await expect(page.locator('.gate h1')).toHaveText('Guild Bank');
    // Discord's page, answering yes.
    await page.route('https://discord.com/oauth2/authorize**', (route) => {
      const q = new URL(route.request().url()).searchParams;
      return route.fulfill(goTo(`${q.get('redirect_uri')}?code=good-1&state=${encodeURIComponent(q.get('state')!)}`));
    });
    await page.getByRole('button', { name: 'Guild sign-in with Discord' }).click();
    await expect(page.locator('app-guild-bank-card')).toBeVisible();
    await expect(page).toHaveURL(/\?guild=local&panel=bank$/);
    // Only for that sign-in: the board's own sign-in stays on the board.
    expect(await page.evaluate(() => sessionStorage.getItem('mnm-assistant.guild-return'))).toBeNull();
  });
});
