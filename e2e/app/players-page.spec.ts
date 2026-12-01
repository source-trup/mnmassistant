import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { checkIn, pretendServer, someoneElse, withServer } from '../support/guild';

async function playersPage(page: Page, rank: string) {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vet = await someoneElse(server, 'Vet', 'role-veteran');
  const put = (who: typeof vet, name: string, list: string, reason: string) => who('POST', 'players', { requestId: server.rid(), name, list, reason }).then((r) => r.body);
  const grabby = await put(vet, 'Grabby', 'naughty', 'Took the loot');
  await put(council, 'Goodhealer', 'nice', 'Great heals');
  await put(council, 'Robber', 'banned', 'Emptied the old bank');
  await withServer(page, server);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.goto('/?guild=local&panel=players');
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('app-players-page').getByRole('article')).toHaveCount(3);
  return { server, council, vet, put, grabby };
}

const entry = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
const box = (page: Page) => page.getByLabel("Check a player's name");
const verdict = (page: Page) => page.getByRole('region', { name: 'Check a name' }).locator('.verdict');
const dialog = (page: Page) => page.locator('dialog[open]');
const form = (page: Page) => dialog(page).getByRole('form', { name: 'Entry' });
const ask = (page: Page) => page.locator('app-confirm-dialog');
const toast = (page: Page) => page.locator('.toast:popover-open');

test.describe('the naughty and nice page', () => {
  test('checking a name says at once; someone unknown can be added', async ({ page }) => {
    const { council } = await playersPage(page, 'Member');
    await box(page).fill(' ROBBER ');
    await expect(verdict(page)).toContainText('Robber is on the Banned / Do not recruit list');
    await expect(verdict(page)).toContainText('Emptied the old bank');
    await box(page).fill('grabby');
    await expect(verdict(page)).toContainText('Not checked yet by a Captain or Council member');
    await box(page).fill('Goodheal');
    await expect(verdict(page)).toContainText("Goodheal isn't on any list");
    await expect(verdict(page)).toContainText('Someone with a name like it is below');
    await box(page).fill('Stranger');
    // Not the Banned list: that isn't a member's to add to.
    await expect(verdict(page).getByRole('button')).toHaveText([/Add to Naughty/, /Add to Nice/]);
    await verdict(page).getByRole('button', { name: /Add to Nice/ }).click();
    await expect(form(page).getByLabel('Player')).toHaveValue('Stranger');
    await expect(form(page).getByRole('radio')).toHaveCount(2);
    await form(page).getByRole('button', { name: 'Add to the list' }).click();
    await expect(form(page).getByRole('alert')).toContainText('Say why');
    await form(page).getByLabel('Why?').fill('Gave me a ride');
    await expect(form(page)).toContainText('It shows right away');
    await form(page).getByRole('button', { name: 'Add to the list' }).click();
    await expect(toast(page)).toContainText('Stranger is on the Nice list');
    await expect(entry(page, 'Stranger')).toContainText('Not approved yet');
    expect((await council('GET', 'players?banned=1')).body.find((p: any) => p.name === 'Stranger').list).toBe('nice');
    // Adding someone who's on one already is refused, and says so.
    await page.getByRole('button', { name: '＋ Add a player' }).click();
    await form(page).getByLabel('Player').fill('robber');
    await form(page).getByLabel('Why?').fill('x');
    await form(page).getByRole('button', { name: 'Add to the list' }).click();
    await expect(form(page).getByRole('alert')).toContainText('already on the banned list');
  });

  test('members add notes, and change only their own; the banned list is only to read', async ({ page }) => {
    await playersPage(page, 'Member');
    await page.getByRole('button', { name: 'More about Grabby' }).click();
    await expect(dialog(page)).toContainText('Added by Vet');
    await expect(dialog(page).getByRole('button', { name: /Change it|Remove from|Approve|See what/ })).toHaveCount(0);
    await dialog(page).getByLabel('Add a note about Grabby').fill('Same here');
    await dialog(page).getByRole('button', { name: 'Add the note' }).click();
    await expect(dialog(page).locator('.said')).toContainText('Same here');
    await dialog(page).getByRole('button', { name: 'Remove the note by Pretend Member' }).click();
    await expect(dialog(page).locator('.said')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'More about Robber' }).click();
    await expect(dialog(page)).toContainText('Only a Captain or Council member can change this list');
    await expect(dialog(page).getByRole('button')).toHaveText(['✕ Close']);
  });

  test('officers approve, change, ban, and take off the list', async ({ page }) => {
    const { vet, put } = await playersPage(page, 'Captain');
    await page.getByRole('button', { name: /^To approve/ }).click();
    await expect(page.locator('app-players-page').getByRole('article')).toHaveCount(1);
    await page.getByRole('button', { name: 'Approve Grabby' }).click();
    await expect(page.getByText('Nothing is waiting to be approved.')).toBeVisible();
    await page.getByRole('button', { name: 'Show all of them' }).click();
    await page.getByRole('button', { name: 'More about Grabby' }).click();
    await expect(dialog(page)).toContainText('Approved by Pretend Captain');
    await dialog(page).getByRole('button', { name: /Change it/ }).click();
    await form(page).getByRole('radio', { name: /Banned/ }).check();
    await expect(form(page)).toContainText('Only a Captain or Council member can change it');
    await form(page).getByRole('button', { name: 'Save the change' }).click();
    await expect(page.getByRole('region', { name: 'Banned list' }).getByRole('article')).toHaveCount(2);
    await page.getByRole('button', { name: 'More about Grabby' }).click();
    await dialog(page).getByRole('button', { name: 'See what was changed' }).click();
    await expect(dialog(page).locator('.changes')).toContainText('It was 😈 Grabby: Took the loot');
    await dialog(page).getByRole('button', { name: 'Remove from the list' }).click();
    await ask(page).getByRole('button', { name: 'Remove' }).click();
    await expect(entry(page, 'Grabby')).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
    await put(vet, 'Newcomer', 'naughty', 'x');
    await checkIn(page);
    await expect(entry(page, 'Newcomer')).toBeVisible();
    await page.getByRole('button', { name: /Nice \(1\)/ }).click();
    await expect(page.locator('app-players-page').getByRole('article')).toHaveCount(1);
  });

  test.describe('on a phone', () => {
    test.use({ hasTouch: true });

    test('checking, reading and adding', async ({ page }) => {
      await playersPage(page, 'Captain');
      await page.setViewportSize({ width: 375, height: 700 });
      const fits = async () => expect(await page.evaluate(() => [...document.querySelectorAll('app-root, main, .scroller, dialog[open]')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName))).toEqual([]);
      await fits();
      await box(page).fill('robber');
      await expect(verdict(page)).toContainText('Banned / Do not recruit');
      await fits();
      await verdict(page).getByRole('button', { name: 'See more' }).tap();
      await expect(dialog(page)).toContainText('Emptied the old bank');
      await fits();
      await dialog(page).getByRole('button', { name: '✕ Close' }).tap();
      await box(page).fill('');
      await page.getByRole('button', { name: '＋ Add a player' }).tap();
      await form(page).getByLabel('Player').fill('Helpy');
      await form(page).getByRole('radio', { name: /Nice/ }).tap();
      await form(page).getByLabel('Why?').fill('Kind');
      await fits();
      await form(page).getByRole('button', { name: 'Add to the list' }).tap();
      await expect(entry(page, 'Helpy')).toBeVisible();
    });
  });
});
