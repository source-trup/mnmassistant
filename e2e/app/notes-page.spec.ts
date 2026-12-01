import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { checkIn, pretendServer, someoneElse, withServer } from '../support/guild';

async function notesPage(page: Page, rank: string) {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const note = (title: string, body: string, scope = 'all') => council('POST', 'notes', { requestId: server.rid(), scope, title, body }).then((r) => r.body);
  const rules = await note('Guild rules', 'Be kind.');
  await note('Promotions', 'Secret', 'leaders');
  await withServer(page, server);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.goto('/?guild=local&panel=notes');
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(title(page, 'Guild rules')).toBeVisible();
  return { server, council, note, rules };
}

const title = (page: Page, name: string) => page.getByRole('region', { name: 'All notes' }).getByRole('button', { name });
const paper = (page: Page) => page.getByRole('region', { name: 'The note' });
const ask = (page: Page) => page.locator('app-confirm-dialog');
const toast = (page: Page) => page.locator('.toast:popover-open');

test.describe('the notes page', () => {
  test('reading, writing and changing a note; the Council’s own', async ({ page }) => {
    const { council } = await notesPage(page, 'Member');
    await expect(page.locator('body')).not.toContainText('Promotions');
    await title(page, 'Guild rules').click();
    await expect(paper(page)).toContainText('Be kind.');
    await expect(paper(page)).toContainText('Last changed by Kael');
    await expect(paper(page).getByRole('button', { name: 'Remove this note' })).toHaveCount(0); // someone else's
    await paper(page).getByRole('button', { name: /Change it/ }).click();
    await paper(page).getByLabel('Note', { exact: true }).fill('Be kind.\nAlways.');
    await paper(page).getByRole('button', { name: 'Save' }).click();
    await expect(toast(page)).toContainText('Saved');
    await expect(paper(page)).toContainText('Always.');
    await paper(page).getByRole('button', { name: 'Older versions' }).click();
    await expect(paper(page).getByRole('article')).toHaveCount(2);
    await paper(page).getByRole('button', { name: 'Bring this one back' }).click();
    await expect(paper(page).getByLabel('Note', { exact: true })).toHaveValue('Be kind.');
    await expect(toast(page)).toContainText('Press Save');
    await paper(page).getByRole('button', { name: 'Save' }).click();
    await expect(paper(page).locator('pre')).toHaveText('Be kind.');

    await page.getByRole('button', { name: /Write a new note/ }).click();
    await expect(paper(page).getByText('Who can see it?')).toHaveCount(0); // the Council's to choose
    await paper(page).getByRole('button', { name: 'Save' }).click();
    await expect(paper(page).getByRole('alert')).toContainText('Give it a title');
    await paper(page).getByLabel('Title').fill('Raid night');
    await paper(page).getByLabel('Note', { exact: true }).fill('Tuesday');
    // Going to another note asks first.
    await title(page, 'Guild rules').click();
    await ask(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(paper(page).getByLabel('Title')).toHaveValue('Raid night');
    await paper(page).getByRole('button', { name: 'Save' }).click();
    await expect(title(page, 'Raid night')).toHaveAttribute('aria-pressed', 'true');
    await page.getByLabel('Find a note').fill('raid');
    await expect(page.locator('.title-btn')).toHaveCount(1);
    await paper(page).getByRole('button', { name: 'Remove this note' }).click();
    await ask(page).getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('button', { name: 'Show them all' }).click();
    await expect(page.locator('.title-btn')).toHaveCount(1);
    expect((await council('GET', 'notes')).body.map((n: any) => n.title).sort()).toEqual(['Guild rules', 'Promotions']);
  });

  test('the Council chooses who sees a new note; two people writing at once lose nothing', async ({ page }) => {
    const { council, rules } = await notesPage(page, 'Council');
    await expect(page.getByRole('region', { name: 'All notes' })).toContainText('Only the Council can see these');
    await page.getByRole('button', { name: /Write a new note/ }).click();
    await paper(page).getByLabel('Title').fill('Officers');
    await paper(page).getByLabel(/Only the Council/).check();
    await paper(page).getByRole('button', { name: 'Save' }).click();
    await expect(paper(page)).toContainText('Only the Council can see it');
    expect((await council('GET', 'notes')).body.find((n: any) => n.title === 'Officers').scope).toBe('leaders');

    await title(page, 'Guild rules').click();
    await paper(page).getByRole('button', { name: /Change it/ }).click();
    await paper(page).getByLabel('Note', { exact: true }).fill('Mine');
    await council('PATCH', `notes/${rules.id}`, { version: 1, title: 'Guild rules', body: 'Theirs' });
    await paper(page).getByRole('button', { name: 'Save' }).click();
    await expect(paper(page)).toContainText('Kael changed it while you were writing');
    await expect(paper(page).locator('pre')).toHaveText('Theirs');
    await paper(page).getByRole('button', { name: 'Save mine instead' }).click();
    await expect(paper(page).locator('pre')).toHaveText('Mine');
    // Someone else's change shows by itself.
    await council('PATCH', `notes/${rules.id}`, { version: 3, title: 'Guild rules', body: 'Newer' });
    await checkIn(page);
    await expect(paper(page).locator('pre')).toHaveText('Newer');
  });

  test.describe('on a phone', () => {
    test.use({ hasTouch: true });

    test('the list or the note, with a way back from each, the phone’s own too', async ({ page }) => {
      await notesPage(page, 'Member');
      await page.setViewportSize({ width: 375, height: 700 });
      const fits = async () => expect(await page.evaluate(() => [...document.querySelectorAll('app-root, main, .scroller')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName))).toEqual([]);
      await expect(paper(page)).toBeHidden();
      await title(page, 'Guild rules').tap();
      await expect(paper(page)).toContainText('Be kind.');
      await expect(page.getByLabel('Find a note')).toBeHidden();
      await fits();
      await page.getByRole('button', { name: '‹ All notes' }).tap();
      await expect(title(page, 'Guild rules')).toBeVisible();
      await expect(paper(page)).toBeHidden();
      await title(page, 'Guild rules').tap();
      await expect(paper(page)).toBeVisible();
      await page.goBack();
      await expect(title(page, 'Guild rules')).toBeVisible();
      await expect(page).toHaveURL(/panel=notes$/);

      // Writing: Back asks, and staying keeps what was written.
      await page.getByRole('button', { name: /Write a new note/ }).tap();
      await paper(page).getByLabel('Title').fill('Raid night');
      await fits();
      await page.evaluate(() => history.back());
      await ask(page).getByRole('button', { name: 'Cancel' }).tap();
      await expect(paper(page).getByLabel('Title')).toHaveValue('Raid night');
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      await paper(page).getByRole('button', { name: 'Save' }).tap();
      await expect(paper(page).getByRole('heading', { name: 'Raid night' })).toBeVisible();
      await page.evaluate(() => history.back());
      await expect(title(page, 'Raid night')).toBeVisible();
      // The next Back leaves: there's nothing of the notes left to go back through.
      await page.getByRole('button', { name: 'Menu' }).tap();
      await page.locator('dialog[open]').getByRole('link', { name: 'Sales' }).tap();
      await expect(page.locator('app-sales-page')).toBeVisible();
    });
  });
});
