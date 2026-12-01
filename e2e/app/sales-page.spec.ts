import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { pretendServer, someoneElse, withServer } from '../support/guild';

async function salesPage(page: Page, rank: string) {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vet = await someoneElse(server, 'Vet', 'role-veteran');
  const enter = (who: typeof vet, kind: string, item: string, quantity: number, totalCopper: number, more = {}) =>
    who('POST', 'sales', { requestId: server.rid(), kind, item, quantity, totalCopper, ...more }).then((r) => r.body);
  await enter(vet, 'sold', 'Silk', 40, 23500, { otherParty: 'Bob', note: 'In the tunnel' });
  await enter(council, 'bought', 'Moon Circlet', 1, 1_250_000);
  await withServer(page, server);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.goto('/?guild=local&panel=sales');
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('app-sales-page tbody tr')).toHaveCount(2);
  return { server, council, vet, enter };
}

const rows = (page: Page) => page.locator('app-sales-page tbody tr');
const row = (page: Page, name: RegExp) => rows(page).getByRole('button', { name });
const about = (page: Page) => page.getByRole('complementary', { name: 'About the sale' });
const dialog = (page: Page) => page.locator('dialog[open]');
const toast = (page: Page) => page.locator('.toast:popover-open');

test.describe('the sales page', () => {
  test('entering a sale: coins in boxes, a sentence saying what it is, and taking it back', async ({ page }) => {
    const { council } = await salesPage(page, 'Member');
    await page.getByRole('button', { name: '＋ I sold something' }).click();
    const form = dialog(page).getByRole('form', { name: 'Sale' });
    await form.getByRole('button', { name: 'Enter it' }).click();
    await expect(form.getByRole('alert')).toContainText('Which item?');
    await form.getByLabel('Item', { exact: true }).fill('sil');
    await form.getByRole('button', { name: 'Silk', exact: true }).click();
    await expect(form.getByLabel('Item', { exact: true })).toHaveValue('Silk');
    await expect(form.getByRole('group', { name: 'Is it one of these?' })).toHaveCount(0);
    await form.getByRole('button', { name: 'Enter it' }).click();
    await expect(form.getByRole('alert')).toContainText('whole numbers in the boxes');
    await form.getByLabel('Gold').fill('1');
    await form.getByLabel('Silver').fill('x');
    await form.getByRole('button', { name: 'Enter it' }).click();
    await expect(form.getByRole('alert')).toContainText('whole numbers in the boxes');
    await form.getByLabel('Silver').fill('50');
    await form.getByRole('button', { name: 'One more' }).click();
    await expect(form).toContainText('You sold 2 × Silk for 1g 50s, which is 75s each.');
    await form.getByRole('button', { name: /Add who with/ }).click();
    await form.getByLabel('Other party').fill('Alice');
    await form.getByRole('button', { name: 'Enter it' }).click();
    await expect(toast(page)).toContainText('Entered: sold 2 × Silk');
    await expect(rows(page)).toHaveCount(3);
    const saved = (await council('GET', 'sales')).body.sales[0];
    expect([saved.kind, saved.item, saved.quantity, saved.totalCopper, saved.otherParty, saved.member.name]).toEqual(['sold', 'Silk', 2, 15000, 'Alice', 'Pretend Member']);

    // Someone else's can only be read; yours can be taken back, once you've said so twice.
    await row(page, /40 Silk, sold by Vet/).click();
    await expect(about(page)).toContainText('In the tunnel');
    await expect(about(page)).toContainText('5s 88c each');
    await expect(about(page).getByRole('button')).toHaveCount(0);
    await row(page, /2 Silk, sold by Pretend Member/).click();
    await expect(about(page)).toContainText('You');
    await about(page).getByRole('button', { name: /Take it back/ }).click();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(rows(page)).toHaveCount(3);
    await about(page).getByRole('button', { name: /Take it back/ }).click();
    await dialog(page).getByRole('button', { name: 'Yes, take it back' }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(about(page)).toContainText('How to use this page');
  });

  test('finding: by item, sold or bought, whose; and the totals follow', async ({ page }) => {
    await salesPage(page, 'Member');
    await expect(page.locator('.list-head')).toContainText('Sold: 1 for 2g 35s');
    await expect(page.locator('.list-head')).toContainText('Bought: 1 for 1p 25g');
    await page.getByRole('button', { name: 'Only what was bought' }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(page.locator('.list-head')).toContainText('Sold: 0 for 0c');
    await page.getByRole('button', { name: '✕ Show everything' }).click();
    await page.getByLabel('Find an item').fill('moon');
    await expect(rows(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Only mine' }).click();
    await expect(page.getByText('Nothing matches that.')).toBeVisible();
    await page.getByRole('button', { name: 'Show everything' }).last().click();
    await page.getByLabel("Someone's").selectOption({ label: 'Vet' });
    await expect(rows(page)).toHaveCount(1);
    await expect(row(page, /40 Silk/)).toBeVisible();
    await expect(page.getByRole('button', { name: /removed ones/ })).toHaveCount(0); // officers'
  });

  test('officers change, remove and put back anyone’s, and see what was changed', async ({ page }) => {
    await salesPage(page, 'Captain');
    await row(page, /40 Silk/).click();
    await about(page).getByRole('button', { name: /Change it/ }).click();
    const form = dialog(page).getByRole('form', { name: 'Sale' });
    await expect(form.getByLabel('Gold')).toHaveValue('2');
    await expect(form.getByLabel('Silver')).toHaveValue('35');
    await expect(form.getByLabel('Platinum')).toHaveValue('');
    await form.getByLabel('Gold').fill('3');
    await form.getByRole('button', { name: 'Save the change' }).click();
    await expect(about(page).locator('.price')).toContainText('3g 35s');
    await about(page).getByRole('button', { name: 'See what was changed' }).click();
    await expect(about(page).locator('.changes')).toContainText('price: 2g 35s → 3g 35s');
    await about(page).getByRole('button', { name: 'Remove it' }).click();
    await dialog(page).getByRole('button', { name: 'Remove' }).click();
    await expect(rows(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Show the removed ones' }).click();
    await row(page, /40 Silk/).click();
    await expect(about(page)).toContainText('Removed by Pretend Captain');
    await about(page).getByRole('button', { name: 'Put it back' }).click();
    await page.getByRole('button', { name: '✕ Show everything' }).or(page.getByRole('button', { name: 'Show everything' })).first().click();
    await expect(rows(page)).toHaveCount(2);
  });

  test.describe('on a phone', () => {
    test.use({ hasTouch: true });

    test('a sale can be entered, and read', async ({ page }) => {
      const { council } = await salesPage(page, 'Member');
      await page.setViewportSize({ width: 375, height: 700 });
      const fits = async () => expect(await page.evaluate(() => [...document.querySelectorAll('app-root, main, .scroller, dialog[open], .list')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName))).toEqual([]);
      await fits();
      await row(page, /40 Silk/).tap();
      await expect(dialog(page)).toContainText('In the tunnel');
      await fits();
      await dialog(page).getByRole('button', { name: '✕ Close' }).tap();
      await page.getByRole('button', { name: '＋ I bought something' }).tap();
      const form = dialog(page).getByRole('form', { name: 'Sale' });
      await form.getByLabel('Item', { exact: true }).fill('Bone Chips');
      await form.getByLabel('Copper').fill('90');
      await form.getByRole('button', { name: /Add who with/ }).tap();
      await fits();
      await form.getByRole('button', { name: 'Enter it' }).tap();
      await expect(toast(page)).toContainText('Entered: bought 1 × Bone Chips');
      await expect(rows(page)).toHaveCount(3);
      expect((await council('GET', 'sales')).body.sales[0].totalCopper).toBe(90);
    });
  });
});
