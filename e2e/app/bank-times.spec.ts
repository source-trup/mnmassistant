import type { Page } from '@playwright/test';
import { ageText, ledgerOf, shortAge, sortRows, timesOf } from '../../src/app/guild/bank-ledger';
import { expect, openGuildTool, test } from '../support/fixtures';
import { pretendServer, signInAs, someoneElse, withServer } from '../support/guild';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A bank whose history is made to have happened a while ago. */
async function oldBank(page: Page) {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vault = (await council('POST', 'bank/locations', { name: 'Vault' })).body.id;
  const chest = (await council('POST', 'bank/locations', { name: 'Chest' })).body.id;
  const put = (action: string, item: string, count: number, locationId = vault, more = {}) => council('POST', 'bank/moves', { requestId: server.rid(), action, item, count, locationId, ...more });
  // Sessions don't reach that far back, so the times are changed where they're kept instead.
  const asOf = async (ms: number, work: () => Promise<unknown>) => {
    const last = (server.d1.db.prepare('SELECT MAX(id) AS id FROM bank_moves').get() as { id: number | null }).id ?? 0;
    await work();
    server.d1.db.exec('DROP TRIGGER bank_moves_no_update');
    server.d1.db.exec(`UPDATE bank_moves SET at = ${Date.now() - ms} WHERE id > ${last}`);
    server.d1.db.exec("CREATE TRIGGER bank_moves_no_update BEFORE UPDATE ON bank_moves BEGIN SELECT RAISE(ABORT, 'bank history is permanent'); END");
  };
  await asOf(100 * DAY, () => put('add', 'Ancient Helm', 1));
  await asOf(40 * DAY, () => put('add', 'Silk', 6));
  await asOf(12 * DAY, () => put('move', 'Ancient Helm', 1, vault, { toLocationId: chest }));
  await asOf(5 * HOUR, () => put('add', 'Silk', 4));
  await withServer(page, server);
  return { server, council };
}

test.describe('how long things have been in the bank', () => {
  test('the Council sees it on the bank’s page: in the list, sorted by, and all about an item', async ({ page }) => {
    await oldBank(page);
    await page.setViewportSize({ width: 1900, height: 1000 });
    await page.goto('/?guild=local&panel=bank');
    await page.getByRole('button', { name: 'Pretend to be Council' }).click();
    const bank = page.locator('app-bank-page');
    const row = (name: string) => bank.locator('tbody tr').filter({ hasText: name });
    await expect(bank.locator('thead th')).toHaveText(['Item', 'How many', 'In the bank', 'Where']);
    await expect(row('Ancient Helm')).toContainText('3 months');
    await expect(row('Ancient Helm')).toContainText('Chest, for 12 days');
    await expect(row('Silk')).toContainText('40 days'); // the longest of them
    await page.getByLabel('Sort by').selectOption({ label: 'Longest in the bank first' });
    await expect(bank.locator('tbody .nm')).toHaveText(['Ancient Helm', 'Silk']);
    await page.getByLabel('Sort by').selectOption({ label: 'Newest in the bank first' });
    await expect(bank.locator('tbody .nm')).toHaveText(['Silk', 'Ancient Helm']);
    await page.getByLabel('Sort by').selectOption({ label: 'Longest in its place first' });
    await expect(bank.locator('tbody .nm')).toHaveText(['Silk', 'Ancient Helm']); // 40 days in the Vault, 12 in the Chest
    const about = page.getByRole('complementary', { name: 'About the item' });
    await bank.getByRole('button', { name: 'Ancient Helm', exact: true }).click();
    await expect(about.locator('.lots')).toContainText(/in the bank 3 months, here 12 days/);
    await bank.getByRole('button', { name: 'Silk', exact: true }).click();
    await expect(about.locator('.lots p')).toHaveText([/6 of them:.*in the bank 40 days, here 40 days/s, /4 of them:.*in the bank 5 hours, here 5 hours/s]);
    await expect(about).toContainText('the ones that have been in the bank longest count as going first');
    // On a phone.
    await page.setViewportSize({ width: 375, height: 700 });
    await expect(row('Silk')).toContainText('40 days');
    expect(await page.evaluate(() => [...document.querySelectorAll('app-root, main, .scroller, .list')].every((e) => e.scrollWidth <= e.clientWidth + 1))).toBe(true);
  });

  test('and on the board’s panel', async ({ page }) => {
    await oldBank(page);
    await signInAs(page, 'Council');
    await openGuildTool(page, 'Guild Bank');
    const card = page.locator('app-guild-bank-card');
    const row = (name: string) => card.getByRole('article', { name });
    await expect(row('Ancient Helm').locator('.where')).toContainText(/Chest 1 · 12d\s*In bank 3mo/);
    await expect(row('Silk').locator('.where')).toContainText(/Vault 10 · 40d\s*In bank 40d/);
    await card.getByLabel('Sort by time').selectOption('age');
    await expect(card.locator('.it .what')).toHaveText(['Ancient Helm', 'Silk']);
    await card.getByLabel('Sort by time').selectOption('here');
    await expect(card.locator('.it .what')).toHaveText(['Silk', 'Ancient Helm']);
    await row('Silk').locator('.who').click();
    await expect(row('Silk').locator('.details')).toContainText('Vault: 6 in the bank 40 days, there 40 days');
    await expect(row('Silk').locator('.details')).toContainText('Vault: 4 in the bank 5 hours, there 5 hours');
  });

  for (const rank of ['Captain', 'Member']) {
    test(`a ${rank} sees none of it, and isn’t sent it`, async ({ page }) => {
      await oldBank(page);
      const sent: string[] = [];
      page.on('response', async (r) => new URL(r.url()).pathname.endsWith('/bank') && sent.push(await r.text().catch(() => '')));
      await page.setViewportSize({ width: 1900, height: 1000 });
      await page.goto('/?guild=local&panel=bank');
      await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
      const bank = page.locator('app-bank-page');
      await bank.getByRole('button', { name: 'Ancient Helm', exact: true }).click();
      await expect(bank).not.toContainText(/In the bank$|months|12 days/m);
      await expect(page.getByLabel('Sort by').locator('option', { hasText: 'Longest' })).toHaveCount(0);
      await page.goto('/?guild=local');
      await openGuildTool(page, 'Guild Bank');
      const card = page.locator('app-guild-bank-card');
      await expect(card.getByRole('article', { name: 'Silk' })).toBeVisible();
      await expect(card.locator('.age')).toHaveCount(0);
      await expect(card.getByLabel('Sort by time')).toHaveCount(0);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.join()).not.toMatch(/"lots"|"since"/);
    });
  }

  test('in words, and sorted', () => {
    expect([0, 59 * 60_000, HOUR, 47 * HOUR, 48 * HOUR, 59 * DAY, 61 * DAY, 364 * DAY, 366 * DAY, 400 * DAY, 800 * DAY].map(ageText)).toEqual(['under an hour', 'under an hour', '1 hour', '47 hours', '2 days', '59 days', '2 months', '11 months', '1 year', '1 year 1 month', '2 years 2 months']);
    expect([0, 5 * HOUR, 12 * DAY, 100 * DAY, 400 * DAY].map(shortAge)).toEqual(['<1h', '5h', '12d', '3mo', '1y 1mo']);
    const lot = (since: number, here = since) => ({ count: 1, since, here });
    const rows = ledgerOf({ locations: [{ id: 'v', name: 'Vault' }], stock: [{ item: 'New', locationId: 'v', count: 1, lots: [lot(50)] }, { item: 'Old', locationId: 'v', count: 2, lots: [lot(10, 60), lot(40)] }, { item: 'Unknown', locationId: 'v', count: 1 }] });
    const lines = rows.map((row) => ({ row, count: row.total, times: timesOf(row.places.flatMap((p) => p.lots)) }));
    const order = (by: 'age' | 'here', dir: 1 | -1) => sortRows(lines, { by, dir }).map((l) => l.row.item);
    expect(order('age', -1)).toEqual(['Old', 'New', 'Unknown']);
    expect(order('age', 1)).toEqual(['New', 'Old', 'Unknown']);
    expect(order('here', -1)).toEqual(['Old', 'New', 'Unknown']);
  });
});
