import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { checkIn, pretendServer, someoneElse, withServer } from '../support/guild';

async function site(page: Page, rank: string, panel = 'home') {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vet = await someoneElse(server, 'Vet', 'role-veteran');
  const vault = (await council('POST', 'bank/locations', { name: 'Vault' })).body.id;
  const put = (item: string, count: number) => council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item, count, locationId: vault });
  await put('Silk', 10);
  await withServer(page, server);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.goto(`/?guild=local&panel=${panel}`);
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('.gate')).toHaveCount(0);
  return { server, council, vet, put };
}

const tiles = (page: Page) => page.getByRole('navigation', { name: 'Where to go' }).getByRole('link');
const news = (page: Page) => page.getByRole('region', { name: "What's new" });
const waiting = (page: Page) => page.getByRole('region', { name: 'Waiting' });

test.describe('the site’s front page', () => {
  test('leads everywhere, and says what’s new once', async ({ page }) => {
    const { server, council } = await site(page, 'Member');
    await expect(page.getByRole('heading', { name: 'Welcome, Pretend Member' })).toBeVisible();
    // The guild's mascot on the browser tab.
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', 'guild/darkness/knight-icon.png');
    await expect(tiles(page).locator('.nm')).toHaveText(['Guild Bank', 'Sales', 'Crafters', 'Notes', 'Naughty & Nice', 'Loot Rolls']);
    await expect(news(page)).toContainText('Kael added 10× Silk to the bank');
    await expect(news(page).locator('.new')).toHaveCount(0); // the first time, nothing is
    await expect(waiting(page)).toHaveCount(0);

    await tiles(page).filter({ hasText: 'Crafters' }).click();
    await expect(page.locator('app-crafters-page')).toBeVisible();
    await expect(page).toHaveURL(/\?guild=local&panel=crafters$/);
    await council('POST', 'notes', { requestId: server.rid(), scope: 'all', title: 'Raid night', body: 'x' });
    await checkIn(page);
    const home = page.locator('.bar nav a', { hasText: 'Home' });
    await expect(home.locator('.badge')).toHaveText('1');
    await home.click();
    // Marked while you look, and not the next time.
    await expect(news(page).locator('.new')).toHaveText(/Kael wrote the note “Raid night”.*New.*Today/s);
    await expect(home.locator('.badge')).toHaveCount(0);
    await expect(news(page).locator('.new')).toHaveCount(1);
    await news(page).getByRole('button', { name: /Raid night/ }).click();
    await expect(page.locator('app-notes-page')).toContainText('Raid night');
    await page.goBack();
    await expect(news(page)).toContainText('Raid night');
    await expect(news(page).locator('.new')).toHaveCount(0);
  });

  test('says what’s waiting for you: officers’ to answer, or your own', async ({ page }) => {
    const { server, vet } = await site(page, 'Captain');
    await vet('POST', 'requests', { requestId: server.rid(), item: 'Silk', count: 1, note: '' });
    await vet('POST', 'requests', { requestId: server.rid(), item: 'Silk', count: 2, note: '' });
    await vet('POST', 'players', { requestId: server.rid(), name: 'Grabby', list: 'naughty', reason: 'x' });
    await checkIn(page);
    await expect(waiting(page)).toContainText('2 requests are waiting for an answer.');
    await expect(waiting(page)).toContainText('A Naughty or Nice entry needs approving.');
    await waiting(page).getByRole('button', { name: 'Look at it' }).click();
    await expect(page.getByRole('button', { name: 'Approve Grabby' })).toBeVisible();
    await page.locator('.bar nav a', { hasText: 'Home' }).click();
    await waiting(page).getByRole('button', { name: 'Answer them' }).click();
    await expect(page).toHaveURL(/panel=requests$/);
    await expect(page.getByRole('button', { name: '✓ Approve' })).toHaveCount(2);

    // A member hears of their own.
    await page.evaluate(() => localStorage.clear());
    await page.goto('/?guild=local&panel=bank');
    await page.getByRole('button', { name: 'Pretend to be Member' }).click();
    await page.getByRole('button', { name: 'Ask for Silk' }).click();
    await page.locator('dialog[open]').getByRole('button', { name: 'Send the request' }).click();
    await page.locator('.bar nav a', { hasText: 'Home' }).click();
    await expect(waiting(page)).toContainText("You're waiting for an answer about something you asked for.");
  });

  test('only what your rank may open is offered; the board leads here', async ({ page }) => {
    const { server } = await site(page, 'Council');
    server.d1.db.exec("DELETE FROM guild_permissions WHERE role_id = 'role-council' AND permission LIKE 'sales%'");
    await checkIn(page);
    await expect(tiles(page).locator('.nm')).toHaveText(['Guild Bank', 'Crafters', 'Notes', 'Naughty & Nice', 'Loot Rolls', 'Sign-in Links']);
    await page.goto('/?guild=local');
    await page.locator('.guild-btn').click();
    const link = page.locator('#guild-menu').getByRole('link', { name: "Open the guild's site" });
    expect(new URL(await link.evaluate((e) => (e as HTMLAnchorElement).href)).search).toBe('?guild=local&panel=home');
  });
});

test('every page fits every window, whatever the text size, and its buttons can be reached', async ({ page }) => {
  test.setTimeout(90_000);
  const { server, council, vet } = await site(page, 'Council');
  // Something long on each.
  const long = 'Aveverylongnamewithoutanyspaces'.repeat(2).slice(0, 55);
  await council('POST', 'players', { requestId: server.rid(), name: long, list: 'naughty', reason: 'x'.repeat(280) });
  await council('POST', 'crafters', { requestId: server.rid(), name: long, note: 'x'.repeat(200), skills: [{ skill: 'Blacksmithing', level: 999 }, { skill: 'Jewelcrafting', level: 999 }], items: [{ item: long, featured: true, note: '', skill: 'Smithing', trivial: 100, recipe: [{ text: long, qty: 20 }] }] });
  await council('POST', 'notes', { requestId: server.rid(), scope: 'all', title: long, body: `${long}\n`.repeat(60) });
  await vet('POST', 'sales', { requestId: server.rid(), kind: 'sold', item: long, quantity: 1000, totalCopper: 123_456_789, otherParty: long, character: long, note: 'x' });
  await council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item: long, count: 999_999, locationId: (await council('GET', 'bank')).body.locations[0].id, reason: 'x'.repeat(200) });
  await vet('POST', 'requests', { requestId: server.rid(), item: long, count: 500, note: 'x'.repeat(200) });
  const problems: string[] = [];
  for (const size of ['normal', 'largest']) {
    await page.evaluate((s) => localStorage.setItem('mnm-assistant.guild-text-size', s), size);
    for (const kind of ['home', 'bank', 'requests', 'sales', 'crafters', 'notes', 'players']) {
      await page.setViewportSize({ width: 1900, height: 1000 });
      await page.goto(`/?guild=local&panel=${kind}`);
      await expect(page.locator('main')).toContainText(kind === 'home' ? 'Welcome' : long.slice(0, 20));
      for (const [width, height] of [[360, 640], [768, 1024], [1280, 720], [1366, 600], [2560, 1300]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(60);
        const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('app-root, main, .scroller')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `${e.tagName}.${e.className} ${e.scrollWidth}>${e.clientWidth}`));
        if (wide.length) problems.push(`${kind} ${size} ${width}: ${wide.join(', ')}`);
        // Whatever can be pressed can be scrolled to.
        const lost = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('main button, main a[href]')]
            .filter((e) => e.checkVisibility())
            .filter((e) => {
              e.scrollIntoView({ block: 'center', inline: 'nearest' });
              const r = e.getBoundingClientRect();
              // What's taller than the window (a long reason, in big text) can be scrolled through; it only has to be there.
              const tall = r.height > innerHeight;
              return r.width < 1 || r.left < -1 || r.right > innerWidth + 1 || (!tall && (r.top < -1 || r.bottom > innerHeight + 1)) || r.bottom < 0 || r.top > innerHeight;
            })
            .map((e) => `${e.textContent?.trim().slice(0, 30)} ${JSON.stringify(e.getBoundingClientRect())}`),
        );
        if (lost.length) problems.push(`${kind} ${size} ${width}x${height}: out of reach: ${lost.slice(0, 4).join(' | ')}`);
      }
    }
  }
  expect(problems).toEqual([]);
});
