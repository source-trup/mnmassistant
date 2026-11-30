import type { Page } from '@playwright/test';
import { expect, guildTool, openGuildTool, savedState, test, toolButton } from '../support/fixtures';
import { TestServer } from '../../server/test/support';

/** The real guild server's code, answering the app in place of the one on the internet. */
const API = 'http://localhost:8787';

/** Playwright can't intercept where a redirect leads, so each one is handed over as a page that goes there itself. */
const goTo = (url: string) => ({ status: 200, contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(url)})</script>` });

async function withServer(page: Page, server: TestServer): Promise<void> {
  server.now = Date.now();
  await page.route(`${API}/**`, async (route) => {
    const r = route.request();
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

const newServer = (more = {}) => new TestServer({ APP_URL: 'http://localhost:4300/', ALLOWED_ORIGINS: 'http://localhost:4300', ...more });

/** A server where the pretend sign-in works, with the demo guild's role names. */
function pretendServer(): TestServer {
  const s = newServer({ DEV_LOGIN: '1' });
  for (const r of ['council', 'captain', 'veteran', 'member']) s.d1.db.exec(`UPDATE guild_permissions SET role_id = 'role-${r}' WHERE role_id = '${r}'`);
  return s;
}

async function signInAs(page: Page, rank: string): Promise<void> {
  await page.goto('/?guild=local');
  await page.getByTitle('Menu', { exact: true }).click();
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('.guild-btn')).toBeVisible();
}

const sales = (page: Page) => page.locator('app-guild-sales-card');
const bank = (page: Page) => page.locator('app-guild-bank-card');

async function enterSale(page: Page, item: string, qty: string, total: string): Promise<void> {
  await sales(page).getByRole('button', { name: '＋ Enter' }).click();
  const form = sales(page).getByRole('form');
  await form.getByLabel('Item').fill(item);
  await form.getByLabel('How many').fill(qty);
  await form.getByLabel('Total price').fill(total);
  await form.getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(form).toHaveCount(0);
}

test.describe('guild: off and signed out', () => {
  test('with no guild server there is no trace of it', async ({ page }) => {
    await page.getByTitle('Menu', { exact: true }).click();
    await expect(page.locator('#main-menu')).not.toContainText('Guild');
    await expect(page.locator('nav.tools')).not.toContainText('Guild');
  });

  test('signed out: only the sign-in button; the rest of the app is unchanged', async ({ page }) => {
    await withServer(page, pretendServer());
    await page.goto('/?guild=local');
    await expect(page.locator('nav.tools')).not.toContainText('Guild');
    await expect(page.locator('.panel')).toHaveCount(0);
    await page.getByTitle('Menu', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Guild sign-in with Discord' })).toBeVisible();
  });
});

test.describe('guild: Discord sign-in', () => {
  /** Discord's own page: agrees straight away. */
  async function discordSays(page: Page, user: string): Promise<void> {
    await page.route('https://discord.com/oauth2/authorize**', (route) => {
      const q = new URL(route.request().url()).searchParams;
      return route.fulfill(goTo(`${q.get('redirect_uri')}?code=good-${user}&state=${encodeURIComponent(q.get('state')!)}`));
    });
  }
  async function signIn(page: Page): Promise<void> {
    await page.goto('/?guild=local');
    await page.getByTitle('Menu', { exact: true }).click();
    await page.getByRole('button', { name: 'Guild sign-in with Discord' }).click();
  }

  test('there and back, remembered after a reload, and signed out', async ({ page }) => {
    const server = newServer();
    server.discord.set('1', { roles: ['member'], nick: 'Alice' });
    await withServer(page, server);
    await discordSays(page, '1');
    await signIn(page);
    await expect(sales(page)).toBeVisible();
    expect(page.url()).not.toContain('guild-code');
    await page.reload();
    await expect(sales(page)).toBeVisible();
    // Your name in the guild's server, not your Discord account's.
    await expect(page.locator('.guild-who')).toHaveText('Demo Guild · Alice');

    await page.getByTitle('Menu', { exact: true }).click();
    await page.getByRole('button', { name: 'Sign out of the guild' }).click();
    await expect(sales(page)).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('mnm-assistant.guild'))).toBeNull();
    expect(server.d1.db.prepare('SELECT COUNT(*) n FROM sessions').get()!['n']).toBe(0);
  });

  test('someone outside the guild is told so', async ({ page }) => {
    await withServer(page, newServer());
    await discordSays(page, '9');
    await signIn(page);
    await expect(page.locator('.guild-note')).toContainText("You're not in the guild's Discord server");
    await expect(page.locator('nav.tools')).not.toContainText('Guild');
  });

  test('losing your rank takes the panels away', async ({ page }) => {
    const server = newServer();
    server.discord.set('1', { roles: ['member'] });
    await withServer(page, server);
    await discordSays(page, '1');
    await signIn(page);
    await expect(sales(page)).toBeVisible();
    server.discord.set('1', null);
    server.now += 10 * 60_000;
    await sales(page).getByTitle('Refresh').click();
    await expect(sales(page)).toHaveCount(0);
    await expect(page.locator('nav.tools')).not.toContainText('Guild');
  });

  test('a code this browser did not ask for is ignored', async ({ page }) => {
    const server = newServer();
    await withServer(page, server);
    await page.goto('/?guild=local#guild-code=someone-elses');
    await expect(page.locator('app-root header')).toBeVisible();
    await expect.poll(() => page.url()).not.toContain('guild-code');
    expect(await page.evaluate(() => localStorage.getItem('mnm-assistant.guild'))).toBeNull();
  });
});

test.describe('guild sales', () => {
  test('a member enters a sale, sees totals, and undoes it', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Member');
    await expect(sales(page)).toContainText('No sales yet');
    await enterSale(page, 'Iron Ore', '3', '2g 35s 12c');
    const row = sales(page).locator('.row');
    await expect(row).toContainText('3× Iron Ore');
    await expect(row.locator('.price')).toHaveText('2g 35s 12c');
    await expect(sales(page).locator('.foot')).toContainText('Sold 1 · 2g 35s 12c');
    // Members can't edit or remove, or see what was removed.
    await expect(row.getByTitle('Edit')).toHaveCount(0);
    await expect(sales(page).getByRole('button', { name: 'Removed' })).toHaveCount(0);
    await row.getByRole('button', { name: 'Undo' }).click();
    await expect(sales(page)).toContainText('No sales yet');
  });

  test('the form explains what is wrong and keeps what was typed', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Member');
    await sales(page).getByRole('button', { name: '＋ Enter' }).click();
    const form = sales(page).getByRole('form');
    const enter = form.getByRole('button', { name: 'Enter', exact: true });
    await enter.click();
    await expect(form.getByRole('alert')).toHaveText('Which item?');
    await form.getByLabel('Item').fill('Wool');
    await form.getByLabel('How many').fill('2');
    await form.getByLabel('Total price').fill('50');
    await expect(form.getByText('Write it with units')).toBeVisible();
    await enter.click();
    await expect(form.getByRole('alert')).toContainText('needs units');
    await form.getByLabel('Total price').fill('50s');
    await expect(form.getByText('25s each')).toBeVisible();

    // The answer is lost on the way back: trying again doesn't enter it twice.
    let lost = false;
    await page.route(`${API}/api/guilds/demo/sales`, async (route) => {
      if (route.request().method() !== 'POST' || lost) return route.fallback();
      lost = true;
      const server = route.request();
      await page.evaluate(
        ([url, auth, body]) => {
          (window as any).again = [url, auth, body];
        },
        [server.url(), (await server.allHeaders())['authorization'], server.postData()!],
      );
      return route.abort();
    });
    await enter.click();
    await expect(form.getByRole('alert')).toContainText("can't be reached");
    await expect(form.getByLabel('Item')).toHaveValue('Wool');
    // (What the server did get, the first time.)
    await page.evaluate(() => {
      const [url, auth, body] = (window as any).again;
      return fetch(url, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body }).then((r) => r.status);
    });
    await enter.click();
    await expect(form).toHaveCount(0);
    await expect(sales(page).locator('.row')).toHaveCount(1);
  });

  test('an officer edits, sees what changed, removes and restores', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Captain');
    await enterSale(page, 'Wool', '2', '1g');
    const row = sales(page).locator('.row');
    await row.getByTitle('Edit').click();
    const form = sales(page).getByRole('form');
    await form.getByLabel('Total price').fill('3g');
    await form.getByLabel('Note').fill('typo');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(row.locator('.price')).toHaveText('3g');
    await row.getByLabel('History').click();
    await expect(row.locator('.changes')).toContainText('price: 1g → 3g, note: (none) → typo');

    await row.getByLabel('Remove').click();
    await page.locator('app-confirm-dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(sales(page).locator('.row')).toHaveCount(0);
    await sales(page).getByRole('button', { name: 'Removed' }).click();
    await expect(row).toContainText('removed by Pretend Captain');
    await row.getByRole('button', { name: 'Restore' }).click();
    await expect(sales(page)).toContainText('Nothing has been removed');
    await sales(page).getByRole('button', { name: 'Removed' }).click();
    await expect(row).toContainText('2× Wool');
  });

  test('filters ask the server; one person’s edit under another is caught', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await signInAs(page, 'Council');
    await enterSale(page, 'Wool', '1', '1g');
    await enterSale(page, 'Silk', '1', '2g');
    await sales(page).getByLabel('Find an item').fill('sil');
    await expect(sales(page).locator('.row')).toHaveCount(1);
    await expect(sales(page).locator('.foot')).toContainText('Sold 1 · 2g');
    const row = sales(page).locator('.row');
    await row.getByTitle('Edit').click();
    server.d1.db.exec('UPDATE sales SET version = version + 1'); // someone else saves first
    const form = sales(page).getByRole('form');
    await form.getByLabel('Total price').fill('9g');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(form.getByRole('alert')).toContainText('Someone changed that sale');
    await expect(row.locator('.price')).toHaveText('2g');
  });
});

test.describe('guild bank', () => {
  test('officers add locations and items, move, correct and see the history', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Council');
    await openGuildTool(page, 'Guild Bank');
    await bank(page).getByRole('button', { name: 'Locations' }).click();
    for (const n of ['Vault', 'Mule']) {
      await bank(page).getByLabel('New location').fill(n);
      await bank(page).getByLabel('New location').press('Enter');
      await expect(bank(page).locator('.row', { hasText: n })).toBeVisible();
    }
    await bank(page).getByRole('button', { name: 'Inventory' }).click();
    await expect(bank(page)).toContainText('The bank is empty');
    await bank(page).getByRole('button', { name: '＋ Change' }).click();
    const form = bank(page).getByRole('form');
    const fill = async (o: Record<string, string>) => {
      for (const [k, v] of Object.entries(o)) await form.getByLabel(k).fill(v);
    };
    await fill({ Item: 'Silk', 'How many': '10', Reason: 'Raid' });
    await form.getByLabel('Where').selectOption('Vault');
    await form.getByRole('button', { name: 'Save' }).click();
    const row = bank(page).locator('.row');
    await expect(row.locator('.price')).toHaveText('10');

    await row.getByLabel('Move Silk').click();
    await fill({ 'How many': '4' });
    await form.getByLabel(/^To/).selectOption('Mule');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(row).toContainText('Mule · 4');
    await expect(row).toContainText('Vault · 6');

    await row.getByLabel('Take out Silk').last().click();
    await fill({ 'How many': '99' });
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByRole('alert')).toContainText("aren't that many");
    await form.getByRole('button', { name: 'Cancel' }).click();

    await bank(page).getByRole('button', { name: 'History' }).click();
    await expect(bank(page).locator('.row')).toHaveCount(3);
    await expect(bank(page).locator('.row').last()).toContainText('+10 Silk');
    await expect(bank(page).locator('.row').last()).toContainText('Pretend Council · Raid');
  });

  test('members only look', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await signInAs(page, 'Council');
    await openGuildTool(page, 'Guild Bank');
    await bank(page).getByRole('button', { name: 'Locations' }).click();
    await bank(page).getByLabel('New location').fill('Vault');
    await bank(page).getByLabel('New location').press('Enter');
    await expect(bank(page).locator('.row')).toHaveCount(1);
    await page.getByTitle('Menu', { exact: true }).click();
    await page.getByRole('button', { name: 'Sign out of the guild' }).click();
    await signInAs(page, 'Veteran');
    await expect(bank(page)).toContainText('The bank is empty');
    await expect(bank(page).getByRole('button', { name: '＋ Change' })).toHaveCount(0);
    await expect(bank(page).getByRole('button', { name: 'Locations' })).toHaveCount(0);
  });
});

test.describe('the guild menu', () => {
  test('one button for the guild: its panels are in its menu, ticked when open, and nowhere else', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Member');
    const button = page.getByRole('button', { name: 'Demo Guild guild panels' });
    const menu = page.locator('#guild-menu');
    await expect(page.locator('nav.tools .tool .tl', { hasText: /^Guild / })).toHaveCount(0);
    await expect(menu).not.toBeVisible();
    await button.click();
    await expect(menu.locator('.menu-title')).toHaveText('Demo Guild');
    await expect(menu.locator('.nm')).toHaveText(['Guild Sales', 'Guild Bank']);
    await expect(guildTool(page, 'Guild Sales')).toHaveAttribute('aria-pressed', 'true');
    await expect(guildTool(page, 'Guild Bank')).toHaveAttribute('aria-pressed', 'false');
    // Under its button, and the tooltip is out of the way.
    const b = (await button.boundingBox())!;
    const m = (await menu.boundingBox())!;
    expect(m.y).toBeGreaterThanOrEqual(b.y + b.height);
    expect(Math.abs(m.x - b.x)).toBeLessThan(4);
    await expect(page.locator('#tool-tip-guild')).not.toBeVisible();

    await guildTool(page, 'Guild Bank').click();
    await expect(menu).not.toBeVisible();
    await expect(bank(page)).toBeVisible();
    await expect(button).toHaveClass(/\bon\b/);
    await openGuildTool(page, 'Guild Sales');
    await openGuildTool(page, 'Guild Bank');
    await expect(sales(page)).toHaveCount(0);
    await expect(button).not.toHaveClass(/\bon\b/);
    await button.click();
    await page.keyboard.press('Escape');
    await expect(menu).not.toBeVisible();
  });

  test('on screen at every size', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Member');
    for (const width of [1920, 1100, 800, 480, 375]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(150);
      await page.locator('.guild-btn').click();
      const m = (await page.locator('#guild-menu').boundingBox())!;
      const b = (await page.locator('.guild-btn').boundingBox())!;
      expect(m.x, `${width}`).toBeGreaterThanOrEqual(0);
      expect(m.x + m.width, `${width}`).toBeLessThanOrEqual(width);
      expect(m.y, `${width}`).toBeGreaterThanOrEqual(b.y + b.height - 1);
      expect(m.y - (b.y + b.height), `${width}`).toBeLessThan(20);
      await page.keyboard.press('Escape');
    }
  });
});

test.describe("the guild's own look", () => {
  test('its colors are on its panels and menu, and nowhere else', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Council');
    await toolButton(page, 'Wiki').click();
    const accent = (sel: string) => page.locator(sel).evaluate((e) => getComputedStyle(e).getPropertyValue('--spirit').trim());
    expect(await accent('app-guild-sales-card')).toBe('#3fd8e4');
    expect(await accent('#guild-menu')).toBe('#3fd8e4');
    for (const other of ['app-wiki-card', 'header', 'body']) expect(await accent(other), other).not.toBe('#3fd8e4');
    // Colors worked out from the base ones follow, too.
    const soft = (sel: string) => page.locator(sel).evaluate((e) => getComputedStyle(e).getPropertyValue('--spirit-soft'));
    expect(await soft('app-guild-sales-card')).not.toBe(await soft('app-wiki-card'));
  });

  test('the mascot is still until you use the panel, then moves; never for people who prefer less motion', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (r) => r.url().includes('/guild/darkness/') && asked.push(r.url().split('/').pop()!));
    await withServer(page, pretendServer());
    await signInAs(page, 'Council');
    const head = sales(page).locator('.head app-guild-mascot');
    await page.mouse.move(1650, 950);
    await expect(head.locator('.still')).toBeVisible();
    await expect(head.locator('.moving')).toHaveCount(0);
    expect(asked.filter((f) => f === 'mug.webp')).toEqual([]); // not even downloaded

    await sales(page).locator('.card').hover();
    await expect(head.locator('.moving')).toBeVisible();
    await expect(head.locator('.still')).not.toBeVisible();
    await page.mouse.move(1650, 950);
    await expect(head.locator('.moving')).toHaveCount(0);
    await expect(head.locator('.still')).toBeVisible();
    // Working in it with the keyboard counts as using it.
    await sales(page).getByLabel('Find an item').focus();
    await expect(head.locator('.moving')).toBeVisible();
    await page.locator('body').evaluate(() => (document.activeElement as HTMLElement).blur());
    await expect(head.locator('.moving')).toHaveCount(0);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await sales(page).locator('.card').hover();
    await page.waitForTimeout(300);
    await expect(head.locator('.moving')).toHaveCount(0);
  });

  test('the mascot never takes a click or hides a row', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Council');
    await enterSale(page, 'Wool', '1', '1g');
    await expect(sales(page).locator('.big img')).toHaveCount(0);
    for (const m of await sales(page).locator('app-guild-mascot').all()) expect(await m.evaluate((e) => getComputedStyle(e).pointerEvents)).toBe('none');
    const corner = sales(page).locator('.corner');
    await expect(corner.locator('.still, .moving').first()).toBeAttached();
    expect(await corner.evaluate((e) => getComputedStyle(e).zIndex)).toBe('-1');
  });
});

test.describe('guild panels on the board', () => {
  test('the toolbar stays on one row with the guild tools too, and refits as they come and go', async ({ page }) => {
    await withServer(page, pretendServer());
    const header = page.locator('header');
    const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    // Just wide enough for everything but the guild's tools.
    let width = 1600;
    await page.goto('/?guild=local');
    while ((await header.getAttribute('data-fit')) === '0' && width > 800) {
      await page.setViewportSize({ width: (width -= 20), height: 800 });
      await settle();
    }
    await page.setViewportSize({ width: (width += 40), height: 800 });
    await settle();
    await expect(header).toHaveAttribute('data-fit', '0');
    const wide = width;

    await signInAs(page, 'Council');
    await expect(header).not.toHaveAttribute('data-fit', '0');
    for (width of [1920, wide, 1366, 1100, 800, 480, 375]) {
      await page.setViewportSize({ width, height: 800 });
      await settle();
      const tools = await page.locator('nav.tools .tool').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
      expect(tools, `${width}`).toHaveLength(12);
      for (const t of tools) expect(Math.abs(t.y - tools[0].y), `${width}`).toBeLessThan(1);
      expect((await header.boundingBox())!.height, `${width}`).toBeLessThan((await header.getAttribute('data-fit')) === '4' ? 112 : 62);
    }
    await page.setViewportSize({ width: wide, height: 800 });
    await settle();
    await page.getByTitle('Menu', { exact: true }).click();
    await page.getByRole('button', { name: 'Sign out of the guild' }).click();
    await expect(header).toHaveAttribute('data-fit', '0');
  });

  test('guild data never reaches the saved board', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Member');
    await enterSale(page, 'Secret Sword', '1', '5p');
    const state = await savedState(page);
    expect(JSON.stringify(state)).not.toContain('Secret Sword');
    expect(Object.keys(state.guildPanels.sales).sort()).toEqual(['h', 'kind', 'shown', 'w', 'x', 'y']);
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    expect(stored).not.toContain('Secret Sword');
  });

  test('a panel that took its place while signed out is not covered', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Member');
    await expect(sales(page)).toBeVisible();
    await page.getByTitle('Menu', { exact: true }).click();
    await page.getByRole('button', { name: 'Sign out of the guild' }).click();
    await toolButton(page, 'Wiki').click();
    await expect(page.locator('app-wiki-card')).toBeVisible();
    await expect.poll(async () => (await savedState(page)).wikiPanel.shown).toBe(true);
    await signInAs(page, 'Member');
    await expect(page.locator('app-wiki-card')).toBeVisible();
    const a = (await page.locator('.panel', { has: sales(page) }).boundingBox())!;
    const b = (await page.locator('.panel', { has: page.locator('app-wiki-card') }).boundingBox())!;
    expect(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height).toBe(true);
  });

  test('the server being away leaves the rest of the app working', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Member');
    await page.route(`${API}/**`, (route) => route.abort());
    await page.reload();
    await expect(page.locator('.guild-note')).toContainText("can't be reached");
    await toolButton(page, 'Wiki').click();
    await expect(page.locator('app-wiki-card')).toBeVisible();
  });
});
