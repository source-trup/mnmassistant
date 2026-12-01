import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { checkIn, pretendServer, someoneElse, withServer } from '../support/guild';

async function craftersPage(page: Page, rank: string) {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vet = await someoneElse(server, 'Vet', 'role-veteran');
  const add = (who: typeof vet, name: string, skills: unknown[], items: unknown[] = [], note = '') => who('POST', 'crafters', { requestId: server.rid(), name, note, skills, items }).then((r) => r.body);
  await add(vet, 'Forge', [{ skill: 'Smithing', level: 180 }], [{ item: 'Odd Dagger', featured: true, note: '5g each', skill: 'Smithing', trivial: 120, recipe: [{ text: 'Steel Bar', qty: 2 }] }], 'Most evenings');
  await add(council, 'Anvil', [{ skill: 'Smithing', level: 200 }, { skill: 'Cooking', level: 5 }], [{ item: 'Odd Dagger', featured: false, note: '', skill: 'Smithing', trivial: null, recipe: [] }]);
  // What the item databases know.
  server.d1.db
    .prepare('INSERT INTO known_items (key, name, label, card) VALUES (?, ?, ?, ?)')
    .run('steel dagger', 'Steel Dagger', '', JSON.stringify({ from: 'wtc', recipes: [{ skill: 'Smithing', trivial: 50, station: '', makes: 1, items: [{ name: 'Steel Bar', qty: 3 }] }] }));
  await withServer(page, server);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.goto('/?guild=local&panel=crafters');
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('app-crafters-page tbody tr')).toHaveCount(2);
  return { server, council, vet, add };
}

const names = (page: Page) => page.locator('app-crafters-page tbody .nm');
const about = (page: Page) => page.getByRole('complementary', { name: 'About the crafter' });
const dialog = (page: Page) => page.locator('dialog[open]');
const toast = (page: Page) => page.locator('.toast:popover-open');

test.describe('the crafters page', () => {
  test('finding who makes something: the best first, with what it needs; or who has the skill', async ({ page }) => {
    await craftersPage(page, 'Member');
    const ask = page.getByLabel('What do you want made?');
    await ask.fill('dagger');
    await expect(page.locator('.maker')).toHaveText([/Odd Dagger.*Made by Anvil.*Smithing 200/s, /Odd Dagger.*Made by Forge.*\(Vet\).*Smithing 180.*Needs 2 × Steel Bar/s]);
    await page.locator('.maker').nth(1).click();
    await expect(about(page)).toContainText('Played by Vet');
    await expect(about(page)).toContainText('Most evenings');
    await expect(about(page).locator('.found')).toContainText('“5g each”');
    await expect(about(page).getByRole('button')).toHaveCount(0); // someone else's

    // Nobody lists it, but it's known how it's made.
    await ask.fill('Steel Dagger');
    await expect(page.locator('.answer')).toContainText('Nobody lists Steel Dagger');
    await expect(page.locator('.answer')).toContainText("It's made with Smithing, trivial at 50. It needs 3 × Steel Bar.");
    await expect(page.locator('.maker')).toHaveText([/Anvil.*200/s, /Forge.*180/s]);
    await page.getByRole('button', { name: 'Show everyone' }).first().click();
    await page.getByRole('group', { name: 'Skill' }).getByRole('button', { name: /Smithing/ }).click();
    await expect(names(page)).toHaveText(['Anvil', 'Forge']);
    await page.getByRole('group', { name: 'Skill' }).getByRole('button', { name: /Cooking/ }).click();
    await expect(names(page)).toHaveText(['Anvil']);
    await page.getByRole('button', { name: 'Only mine' }).click();
    await expect(page.getByText('Nobody matches that.')).toBeVisible();
  });

  test('adding a character, changing it, and not losing what was written', async ({ page }) => {
    const { council } = await craftersPage(page, 'Member');
    await page.getByRole('button', { name: /Add one of my characters/ }).click();
    const form = dialog(page).first().getByRole('form', { name: 'Crafter' });
    await expect(form.getByLabel('Member')).toHaveCount(0); // officers'
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByRole('alert')).toContainText("character's name");
    await form.getByLabel('Character').fill('Needle');
    await form.getByLabel('Skill', { exact: true }).selectOption('Tailoring');
    await form.getByLabel('Tailoring level').fill('lots');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByRole('alert')).toContainText('whole number');
    await form.getByLabel('Tailoring level').fill('110');
    await form.getByRole('button', { name: '＋ Add an item' }).click();
    await form.getByLabel('Item', { exact: true }).fill('Steel Dagg');
    await form.getByLabel('Item', { exact: true }).fill('Steel Dagger');
    await form.getByLabel('Item', { exact: true }).blur();
    await expect(form.getByLabel('Materials for Steel Dagger')).toHaveValue('3x Steel Bar'); // filled in
    await form.getByLabel('Materials for Steel Dagger').fill('3 Odd Bits\n1 Thread');

    // Closing it asks, however it's closed.
    await page.keyboard.press('Escape');
    const ask = page.locator('app-confirm-dialog');
    await expect(ask).toContainText('Stop without saving?');
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(form.getByLabel('Character')).toHaveValue('Needle');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(toast(page)).toContainText('Needle is saved');
    const saved = (await council('GET', 'crafters')).body.find((c: any) => c.name === 'Needle');
    expect([saved.member.name, saved.skills, saved.items[0].recipe]).toEqual(['Pretend Member', [{ skill: 'Tailoring', level: 110 }], [{ text: 'Odd Bits', qty: 3 }, { text: 'Thread', qty: 1 }]]);

    await page.getByRole('button', { name: 'Only mine' }).click();
    await expect(names(page)).toHaveText(['Needle']);
    await page.getByRole('button', { name: 'Needle', exact: true }).click();
    await expect(about(page)).toContainText('Your character');
    await about(page).getByRole('button', { name: /Change my character/ }).click();
    // Nothing changed: nothing to ask.
    await dialog(page).getByRole('button', { name: 'Never mind' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await about(page).getByRole('button', { name: /Change my character/ }).click();
    await dialog(page).getByRole('button', { name: 'Remove this character' }).click();
    await ask.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('You haven’t added a character yet.')).toBeVisible();
  });

  test('officers change anyone’s, and add those who aren’t signed up; changes show by themselves', async ({ page }) => {
    const { add, vet } = await craftersPage(page, 'Captain');
    await page.getByRole('button', { name: 'Forge', exact: true }).click();
    await about(page).getByRole('button', { name: /Change this character/ }).click();
    await dialog(page).getByLabel('Smithing level').fill('190');
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await expect(about(page)).toContainText('Smithing 190');
    await page.getByRole('button', { name: /Add one of my characters/ }).click();
    await dialog(page).getByLabel('Character').fill('Stranger');
    await dialog(page).getByLabel('Member').selectOption({ label: "Someone who isn't signed up" });
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Stranger', exact: true }).click();
    await expect(about(page)).toContainText('Not signed up here');
    await add(vet, 'Second', [{ skill: 'Alchemy', level: 1 }]);
    await checkIn(page);
    await expect(names(page)).toHaveCount(4);
  });

  test.describe('on a phone', () => {
    test.use({ hasTouch: true });

    test('finding someone, and adding a character', async ({ page }) => {
      await craftersPage(page, 'Member');
      await page.setViewportSize({ width: 375, height: 700 });
      const fits = async () => expect(await page.evaluate(() => [...document.querySelectorAll('app-root, main, .scroller, dialog[open], .list')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName))).toEqual([]);
      await fits();
      await page.getByLabel('What do you want made?').fill('dagger');
      await page.locator('.maker').first().tap();
      await expect(dialog(page)).toContainText('Smithing 200');
      await fits();
      await dialog(page).getByRole('button', { name: '✕ Close' }).tap();
      await page.getByRole('button', { name: 'Show everyone' }).tap();
      await page.getByRole('button', { name: /Add one of my characters/ }).tap();
      await dialog(page).getByLabel('Character').fill('Needle');
      await dialog(page).getByLabel('Skill', { exact: true }).selectOption('Tailoring');
      await dialog(page).getByRole('button', { name: '＋ Add an item' }).tap();
      await fits();
      await dialog(page).getByRole('button', { name: 'Save' }).tap();
      await expect(toast(page)).toContainText('Needle is saved');
      await expect(names(page)).toHaveText(['Anvil', 'Forge', 'Needle']);
    });
  });
});
