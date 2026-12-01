import type { Page } from '@playwright/test';
import { expect, guildTool, openGuildTool, openTool, savedState, test } from '../support/fixtures';
import { checkIn, pretendServer, signInAs, signOut, someoneElse, withServer } from '../support/guild';

async function withBank(page: Page, rank = 'Member') {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vault = (await council('POST', 'bank/locations', { name: 'Vault' })).body.id;
  const put = (item: string, count = 1, action = 'add') => council('POST', 'bank/moves', { requestId: server.rid(), action, item, count, locationId: vault });
  await put('Guard Helm', 2);
  await put('Mystic Hood');
  await put('Moon Circlet');
  await put('Shelved Cap');
  await council('POST', 'bank/items', { item: 'Moon Circlet', version: 0, facts: { slots: ['head'], stats: { wis: 50 }, source: 'Moon vendor' } });
  await council('POST', 'bank/items', { item: 'Shelved Cap', version: 0, facts: { slots: ['head'], stats: { wis: 1 } } });
  await put('Shelved Cap', 1, 'remove');
  await withServer(page, server);
  await signInAs(page, rank);
  return { server, council, put };
}

test.describe('the guild bank in the Gear Planner and the Wishlist', () => {
  test('upgrades say what the bank has, can be just those, and can be requested', async ({ page }) => {
    const { put } = await withBank(page);
    await openTool(page, 'Gear Planner');
    const card = page.locator('app-gear-card');
    await card.getByLabel('Level').fill('18');
    await card.getByRole('tab', { name: 'Upgrades' }).click();
    await card.getByLabel('Slot').selectOption({ label: 'Head' });
    const row = (name: string) => card.locator('.ups li').filter({ has: page.locator('.nm', { hasText: name }) });
    // The guild's own item counts like your own; nothing the bank lacks is said to be there.
    await expect(row('Moon Circlet')).toContainText('The guild’s own item: Moon vendor');
    await expect(row('Moon Circlet').locator('.bank')).toContainText('The guild bank has 1');
    await expect(row('Pirate Bandana').locator('.bank')).toHaveCount(0);
    await expect(row('Guard Helm')).toHaveCount(0); // too high a mob
    await card.getByLabel('In the guild bank').check();
    // Wherever else they come from.
    await expect(card.locator('.ups .nm')).toHaveText(['Moon Circlet', 'Mystic Hood', 'Guard Helm']);
    await expect(row('Guard Helm').locator('.bank')).toContainText('The guild bank has 2');
    await put('Guard Helm', 1, 'remove');
    await put('Mystic Hood', 1, 'remove');
    await checkIn(page);
    await expect(row('Guard Helm').locator('.bank')).toContainText('The guild bank has 1');
    await expect(card.locator('.ups .nm')).toHaveText(['Moon Circlet', 'Guard Helm']);
    await card.getByLabel('Slot').selectOption({ label: 'Feet' });
    await expect(card.locator('.ups .empty')).toContainText('no upgrades for this character in this slot');
    await card.getByLabel('Slot').selectOption({ label: 'Head' });

    await card.getByRole('button', { name: 'Request Guard Helm from the guild bank' }).click();
    const form = page.locator('app-guild-requests-card').getByRole('form', { name: 'Request' });
    await expect(form.locator('.picked')).toContainText('Guard Helm');
    await form.getByRole('button', { name: 'Request' }).click();
    await expect(page.locator('app-guild-requests-card .row')).toContainText('1× Guard Helm');
  });

  test("the guild's own items can be worn, in the bank or not, and stay worn", async ({ page }) => {
    await withBank(page);
    await openTool(page, 'Gear Planner');
    const card = page.locator('app-gear-card');
    const head = card.locator('.doll .slot', { hasText: 'Head' });
    await head.click();
    const search = card.getByLabel('Search items for this slot');
    await search.fill('shelv');
    await expect(card.locator('.sugg .nm')).toHaveText(['Shelved Cap']);
    await expect(card.locator('.sugg .bank')).toHaveCount(0);
    await search.fill('moon');
    await expect(card.locator('.sugg .bank')).toHaveText('🏦 1');
    await search.press('Enter');
    await expect(head).toContainText('Moon Circlet');
    await page.reload();
    await expect(head).toContainText('Moon Circlet');
    await expect(card.locator('.sum')).toContainText('1 / 21 slots');
    await expect(card.locator('.sum')).toContainText(/WIS/); // known again, once signed in
    // Signed out, its name stays but nothing else of the guild's does.
    await signOut(page);
    await expect(head).toContainText('Moon Circlet');
    await expect(card.locator('.sum')).not.toContainText(/WIS/);
    await head.click();
    await card.getByLabel('Search items for this slot').fill('moon');
    await expect(card.locator('.sugg .nm')).toHaveCount(0);
    await card.getByRole('tab', { name: 'Upgrades' }).click();
    await expect(card.getByLabel('In the guild bank')).toHaveCount(0);
    await expect(card.locator('.bank')).toHaveCount(0);
    expect(JSON.stringify(await savedState(page))).not.toContain('Moon vendor');
  });

  test('the Wishlist says so too, until you have got it', async ({ page }) => {
    await withBank(page);
    await openTool(page, 'Wishlist');
    const wish = page.locator('app-wishlist-card');
    for (const name of ['guard helm', 'Moon Circlet', 'Nowhere Boots']) {
      await wish.locator('app-item-search input').fill(name);
      await wish.locator('app-item-search input').press('Enter');
    }
    const row = (name: string) => wish.locator('.wish').filter({ hasText: name });
    await expect(row('guard helm').locator('.bank')).toHaveText('🏦 2');
    await expect(row('Nowhere Boots').locator('.bank')).toHaveCount(0);
    // A card for what only the guild knows.
    await row('Moon Circlet').locator('.title').hover();
    const tip = page.locator('app-item-card');
    await expect(tip.locator('.attrs')).toContainText(/WIS\s*\+50/);
    await page.mouse.move(1650, 950);
    await row('guard helm').getByRole('button', { name: 'Request guard helm from the guild bank' }).click();
    await expect(page.locator('app-guild-requests-card').locator('.picked')).toContainText('Guard Helm');
    await row('guard helm').getByRole('checkbox').check();
    await expect(wish.locator('.wish.got .bank')).toHaveCount(0);
    // It fits a narrow panel.
    expect(await wish.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  });

  test('a rank that may not see the bank is told nothing; nor is it asked for', async ({ page }) => {
    const { server } = await withBank(page, 'Council');
    server.d1.db.exec("DELETE FROM guild_permissions WHERE role_id = 'role-member' AND permission = 'bank.view'");
    await signOut(page);
    const asked: string[] = [];
    page.on('request', (r) => asked.push(new URL(r.url()).pathname));
    await signInAs(page, 'Member');
    await openTool(page, 'Gear Planner');
    await page.locator('app-gear-card').getByRole('tab', { name: 'Upgrades' }).click();
    await expect(page.locator('app-gear-card .ups .nm').first()).toBeVisible();
    await expect(page.locator('app-gear-card').getByLabel('In the guild bank')).toHaveCount(0);
    expect(asked.filter((p) => p.endsWith('/bank'))).toEqual([]);
  });
});

test.describe("what's new in the guild", () => {
  test('marks what others did since you last looked, opens its panel, and is gone once seen', async ({ page }) => {
    const { server, council, put } = await withBank(page);
    const btn = page.locator('.guild-btn');
    const menu = page.locator('#guild-menu');
    const news = menu.locator('.news .item');
    // The first time, nothing is marked.
    await btn.click();
    await expect(news).toHaveCount(1);
    await expect(news.first()).toContainText('Kael took 1× Shelved Cap out of the bank, and 4 more bank changes');
    await expect(menu.locator('.news .fresh')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(btn.locator('.news-dot')).toHaveCount(0);

    await council('POST', 'notes', { requestId: server.rid(), scope: 'all', title: 'Raid night', body: 'x' });
    await council('POST', 'players', { requestId: server.rid(), name: 'Grabby', list: 'naughty', reason: 'Took it' });
    await checkIn(page);
    await expect(btn.locator('.news-dot')).toBeVisible();
    await expect(btn.locator('.tl')).toContainText('2 new');
    await btn.click();
    await expect(menu.locator('.news .fresh')).toHaveCount(2);
    await expect(news.filter({ hasText: 'Raid night' })).toContainText('Kael wrote the note “Raid night”');
    // Still marked while it's open; then not, nor after a reload.
    await page.waitForTimeout(300);
    await expect(menu.locator('.news .fresh')).toHaveCount(2);
    expect(await menu.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await news.filter({ hasText: 'Raid night' }).click();
    await expect(page.locator('app-guild-notes-card')).toContainText('Raid night');
    await expect(menu).not.toBeVisible();
    await expect(btn.locator('.news-dot')).toHaveCount(0);
    await page.reload();
    await btn.click();
    await expect(news.filter({ hasText: 'Raid night' })).toBeVisible();
    await expect(menu.locator('.news .fresh')).toHaveCount(0);
    // Clicking one whose panel is open leaves it open.
    await news.filter({ hasText: 'Raid night' }).click();
    await expect(page.locator('app-guild-notes-card')).toBeVisible();

    // Your own doings aren't news.
    await openGuildTool(page, 'Naughty & Nice');
    const card = page.locator('app-guild-players-card');
    await card.getByRole('button', { name: '＋ Add' }).click();
    await card.getByLabel('Player').fill('Helpy');
    await card.getByLabel('Why?').fill('Kind');
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(card.getByRole('article', { name: 'Helpy' })).toBeVisible();
    await expect(btn.locator('.news-dot')).toHaveCount(0);
    await put('Silk');
    await checkIn(page);
    await expect(btn.locator('.news-dot')).toBeVisible();

    await signOut(page);
    await expect(page.locator('.news')).toHaveCount(0);
  });

  test('many lines scroll within the menu, and nothing else is pushed out of reach', async ({ page }) => {
    const { server, council } = await withBank(page);
    for (let i = 0; i < 25; i++) await council('POST', 'players', { requestId: server.rid(), name: `Player ${i}`, list: 'nice', reason: 'x' });
    await checkIn(page);
    await page.setViewportSize({ width: 700, height: 620 });
    await page.locator('.guild-btn').click();
    const list = page.locator('.news');
    await expect(list.locator('.item')).toHaveCount(26);
    expect((await list.boundingBox())!.height).toBeLessThanOrEqual(212);
    await expect(guildTool(page, 'Guild Bank')).toBeVisible();
    await list.locator('.item').last().scrollIntoViewIfNeeded();
    await expect(list.locator('.item').last()).toBeInViewport();
  });

  test('an older server, or one in trouble: no news, and nothing breaks', async ({ page }) => {
    await withBank(page);
    await page.route('**/activity', (r) => r.fulfill({ status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"error":"not-found","message":"Not found."}' }));
    await page.reload();
    await page.locator('.guild-btn').click();
    await expect(guildTool(page, 'Guild Bank')).toBeVisible();
    await expect(page.locator('.news')).toHaveCount(0);
    await expect(page.locator('.guild-note')).toHaveCount(0);
  });
});
