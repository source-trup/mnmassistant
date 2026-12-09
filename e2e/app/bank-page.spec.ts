import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { checkIn, pretendServer, someoneElse, withServer } from '../support/guild';

async function bankPage(page: Page, rank: string, panel = 'bank') {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vault = (await council('POST', 'bank/locations', { name: 'Vault' })).body.id;
  const chest = (await council('POST', 'bank/locations', { name: 'Chest' })).body.id;
  const put = (item: string, count = 1, locationId = vault, action = 'add') => council('POST', 'bank/moves', { requestId: server.rid(), action, item, count, locationId });
  await put('Silk', 10);
  await put('Silk', 4, chest);
  await put('Moon Circlet');
  await council('POST', 'bank/items', { item: 'Moon Circlet', version: 0, facts: { slots: ['head'], stats: { wis: 5 } } });
  await withServer(page, server);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.goto(`/?guild=local&panel=${panel}`);
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('app-bank-page')).toBeVisible();
  const counts = async () => Object.fromEntries(((await council('GET', 'bank')).body.stock as any[]).filter((s) => s.item === 'Silk').map((s) => [s.locationId === vault ? 'vault' : 'chest', s.count]));
  return { server, council, put, vault, chest, counts };
}

const row = (page: Page, item: string) => page.locator('app-bank-page tbody').getByRole('button', { name: item, exact: true });
const about = (page: Page) => page.getByRole('complementary', { name: 'About the item' });
const part = (page: Page, name: RegExp | string) => page.getByRole('group', { name: 'Parts of the bank' }).getByRole('button', { name });
const dialog = (page: Page) => page.locator('dialog[open]');

test.describe('the bank page', () => {
  test('who drops an item, and where, open on MnM Atlas', async ({ page }) => {
    const { server, put } = await bankPage(page, 'Member');
    server.d1.db
      .prepare("INSERT INTO known_items (key, name, facts) VALUES ('torvald signet', 'Torvald Signet', ?)")
      .run(JSON.stringify({ slots: ['finger'], stats: { int: 3 }, drops: [{ name: 'Lord Torvald', zone: 'Fallen Pass' }, { name: 'a sand wisp', zone: '' }] }));
    await put('Torvald Signet');
    await checkIn(page);
    await row(page, 'Torvald Signet').click();
    const card = about(page).locator('app-item-card');
    await expect(card.getByRole('link', { name: 'Lord Torvald on MnM Atlas (opens a new tab)' })).toHaveAttribute('href', 'https://www.mnmatlas.com/?find=Lord%20Torvald&map=fallen-pass');
    await expect(card.getByRole('link', { name: 'Fallen Pass on MnM Atlas (opens a new tab)' })).toHaveAttribute('href', 'https://www.mnmatlas.com/fallen-pass/');
    await expect(card.getByRole('link', { name: 'a sand wisp on MnM Atlas (opens a new tab)' })).toHaveAttribute('href', 'https://www.mnmatlas.com/?find=a%20sand%20wisp');
  });

  test('a member finds something, sees all about it, and asks for it', async ({ page }) => {
    const { council } = await bankPage(page, 'Member');
    await expect(page.locator('app-bank-page')).toContainText('2 different items, 15 in all');
    await expect(about(page)).toContainText('How to use the bank');
    // Nothing of the officers' is here.
    await expect(page.getByRole('button', { name: /Put items in|Take items out|Storage places/ })).toHaveCount(0);
    await page.getByLabel('Search the bank').fill('wis 5');
    await expect(page.locator('app-bank-page tbody tr')).toHaveCount(1);
    await expect(page.locator('.list-head')).toContainText('Showing 1 of 2');
    await page.getByRole('button', { name: '✕ Show everything' }).click();
    await page.getByLabel('Sort by').selectOption({ label: 'Most of it first' });
    await expect(page.locator('app-bank-page tbody .nm')).toHaveText(['Silk', 'Moon Circlet']);
    await page.getByRole('group', { name: "Where it's kept" }).getByRole('button', { name: /Chest/ }).click();
    await expect(page.locator('app-bank-page tbody .nm')).toHaveText(['Silk']);
    await expect(page.locator('app-bank-page tbody .many')).toHaveText('4');

    await row(page, 'Silk').click();
    await expect(about(page)).toContainText('14 in the bank');
    await expect(about(page).getByRole('listitem')).toHaveText(['Chest4', 'Vault10']);
    await about(page).getByRole('button', { name: 'Ask for this item' }).click();
    // No more than the bank has; Escape and Never mind both put it away.
    await expect(dialog(page)).toContainText('How many would you like?');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(about(page)).toContainText('14 in the bank');
    await page.getByRole('button', { name: 'Ask for Silk' }).click();
    await page.mouse.click(5, 500); // beside it: nothing is lost
    const n = dialog(page).getByLabel('How many');
    await n.fill('20');
    await dialog(page).getByRole('button', { name: 'Send the request' }).click();
    await expect(dialog(page).getByRole('alert')).toContainText('only has 14');
    await n.fill('13');
    await dialog(page).getByRole('button', { name: 'One more' }).click();
    await expect(dialog(page).getByRole('button', { name: 'One more' })).toBeDisabled();
    await dialog(page).getByLabel('What is it for').fill('A bag');
    await dialog(page).getByRole('button', { name: 'Send the request' }).click();
    await expect(page.locator('.toast:popover-open')).toContainText('Your request for 14 × Silk has been sent');
    await expect(about(page)).toContainText("You asked for 14 on");
    expect((await council('GET', 'requests')).body.map((r: any) => [r.item, r.count, r.note])).toEqual([['Silk', 14, 'A bag']]);

    // It's under Requests, with the answer when there is one.
    await checkIn(page);
    await part(page, 'Requests 1').click();
    await expect(page).toHaveURL(/panel=requests$/);
    const mine = page.getByRole('article', { name: '14 Silk for Pretend Member' });
    await expect(mine).toContainText('You asked for this');
    await expect(mine.getByRole('button')).toHaveText(['Cancel this request']);
    const id = (await council('GET', 'requests')).body[0].id;
    await council('POST', `requests/${id}/decide`, { decision: 'declined', reply: 'Saved for the raid' });
    await checkIn(page);
    await expect(page.getByRole('region', { name: 'Already answered' })).toContainText('Declined by Kael');
    await expect(page.getByRole('region', { name: 'Already answered' })).toContainText('“Saved for the raid”');
    await expect(page.getByRole('region', { name: /Waiting/ })).toContainText("You aren't waiting for anything");
    await page.goBack();
    await expect(row(page, 'Silk')).toBeVisible();
  });

  test('cancelling a request asks first', async ({ page }) => {
    const { council } = await bankPage(page, 'Member', 'requests');
    await page.getByRole('button', { name: 'Ask for an item' }).click();
    await dialog(page).getByLabel('Find something in the bank').fill('moon');
    await dialog(page).getByRole('button', { name: /Moon Circlet/ }).click();
    await dialog(page).getByRole('button', { name: 'Send the request' }).click();
    await page.getByRole('button', { name: 'Cancel this request' }).click();
    await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    expect((await council('GET', 'requests')).body[0].status).toBe('open');
    await page.getByRole('button', { name: 'Cancel this request' }).click();
    await dialog(page).getByRole('button', { name: 'Yes, cancel it' }).click();
    await expect(page.getByRole('region', { name: 'Already answered' })).toContainText('Cancelled');
  });

  test('putting in, taking out, moving and fixing: it says what will happen, and then what did', async ({ page }) => {
    const { counts, put, chest } = await bankPage(page, 'Captain');
    // A new item: looked up, or kept under the name typed.
    await page.getByRole('button', { name: '＋ Put items in' }).click();
    await dialog(page).getByLabel('Item', { exact: true }).fill('Odd Thing');
    await expect(dialog(page)).toContainText('No known item is called that');
    await dialog(page).getByRole('button', { name: 'Use “Odd Thing”' }).click();
    await dialog(page).getByLabel('Chest').check();
    await dialog(page).getByRole('button', { name: 'One more' }).click();
    await expect(dialog(page)).toContainText('Chest will go from 0 to 2.');
    await dialog(page).getByRole('button', { name: 'Put in 2 × Odd Thing' }).click();
    await expect(page.locator('.toast:popover-open')).toContainText('Put 2 × Odd Thing in Chest');
    await expect(row(page, 'Odd Thing')).toBeVisible();

    // Taking out: only from where it is, no more than is there, and nothing happens until it's right.
    await page.getByRole('button', { name: '− Take items out' }).click();
    await dialog(page).getByLabel('Item', { exact: true }).fill('sil');
    await expect(dialog(page).locator('.have')).toHaveText('14 in the bank');
    await dialog(page).getByRole('button', { name: /Silk/ }).click();
    await expect(dialog(page).getByLabel('Vault')).toBeChecked(); // most of it is there
    await dialog(page).getByLabel('Chest').check();
    await dialog(page).getByLabel('How many').fill('5');
    await expect(dialog(page)).toContainText('Chest only has 4.');
    await dialog(page).getByRole('button', { name: 'Take out 5 × Silk' }).click();
    await expect(dialog(page).getByRole('alert')).toContainText('Chest only has 4');
    expect(await counts()).toEqual({ vault: 10, chest: 4 });
    await dialog(page).getByLabel('How many').fill('3');
    await expect(dialog(page)).toContainText('Chest will go from 4 to 1.');
    await dialog(page).getByRole('button', { name: 'Take out 3 × Silk' }).click();
    await expect(page.locator('.toast:popover-open')).toContainText('Took 3 × Silk out of Chest');
    expect(await counts()).toEqual({ vault: 10, chest: 1 });

    await row(page, 'Silk').click();
    await about(page).getByRole('button', { name: '⇄ Move' }).click();
    await dialog(page).getByRole('button', { name: 'Move 1 × Silk' }).click();
    await expect(dialog(page).getByRole('alert')).toContainText('Choose where');
    await dialog(page).getByRole('group', { name: 'Where is it going?' }).getByLabel('Chest').check();
    await dialog(page).getByRole('button', { name: 'Move 1 × Silk' }).click();
    await expect(page.locator('.toast:popover-open')).toContainText('from Vault to Chest');
    expect(await counts()).toEqual({ vault: 9, chest: 2 });

    // Fixing a count someone else changes meanwhile is refused, not overwritten.
    await about(page).getByRole('button', { name: '✎ Fix the count' }).click();
    await dialog(page).getByLabel('Chest').check();
    await expect(dialog(page).getByLabel('How many')).toHaveValue('2');
    await expect(dialog(page)).toContainText('already says 2');
    await dialog(page).getByLabel('How many').fill('7');
    await put('Silk', 1, chest);
    await dialog(page).getByRole('button', { name: 'Change the count to 7' }).click();
    await expect(dialog(page).getByRole('alert')).toBeVisible();
    expect(await counts()).toEqual({ vault: 9, chest: 3 });
    await dialog(page).getByRole('button', { name: '✕ Close' }).click();

    // All of it is in the past changes.
    await about(page).getByRole('button', { name: 'See its past changes' }).click();
    await expect(page.locator('.log .state').first()).toHaveText('Put in');
    await expect(page.locator('.log tbody tr:not(.day)')).toHaveCount(6);
    await page.getByRole('button', { name: '✕ Show everything' }).click();
    await expect(page.locator('.log tbody tr:not(.day)')).toHaveCount(8);
  });

  test('approving takes the items out; a bank that hasn’t got them says so', async ({ page }) => {
    const { server, counts, council } = await bankPage(page, 'Captain');
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await vet('POST', 'requests', { requestId: server.rid(), item: 'Silk', count: 12, note: 'Bags' });
    await checkIn(page);
    await expect(page.locator('.bar nav .badge')).toHaveText('1');
    await part(page, /Requests/).click();
    const r = page.getByRole('article', { name: '12 Silk for Vet' });
    await expect(r).toContainText('“Bags”');
    await expect(r).toContainText('The bank has 14');
    await r.getByRole('button', { name: '✓ Approve' }).click();
    await expect(dialog(page)).toContainText('Vault will go from 10 to 0.'); // as many as are there
    await dialog(page).getByLabel('How many').fill('12');
    await expect(dialog(page)).toContainText('Vault only has 10.');
    await dialog(page).getByRole('button', { name: '✓ Approve' }).click();
    await expect(dialog(page).getByRole('alert')).toBeVisible();
    expect(await counts()).toEqual({ vault: 10, chest: 4 });
    await dialog(page).getByLabel('How many').fill('8');
    await dialog(page).getByLabel('Message').fill('In your mailbox');
    await dialog(page).getByRole('button', { name: '✓ Approve' }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await counts()).toEqual({ vault: 2, chest: 4 });
    await expect(page.getByRole('region', { name: 'Already answered' })).toContainText('For Vet. Approved by Pretend Captain');
    expect((await council('GET', 'requests')).body[0].reply).toBe('In your mailbox');
  });

  test('storage places: added, renamed, looked into, and removed once empty', async ({ page }) => {
    await bankPage(page, 'Council');
    await part(page, 'Storage places').click();
    await page.getByLabel("New place's name").fill('Mule');
    await page.getByRole('button', { name: '＋ Add it' }).click();
    const mule = page.getByRole('article', { name: 'Mule' });
    await expect(mule).toContainText('0 different items');
    await page.getByRole('button', { name: 'Rename Mule' }).click();
    await page.getByLabel('New name for Mule').fill('Old Mule');
    await page.getByRole('button', { name: 'Save the name' }).click();
    await expect(page.getByRole('article', { name: 'Old Mule' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove Vault' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Remove Old Mule' }).click();
    await dialog(page).getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByRole('article', { name: 'Old Mule' })).toHaveCount(0);
    await page.getByRole('button', { name: 'See what’s in Chest' }).click();
    await expect(page.locator('app-bank-page tbody .nm')).toHaveText(['Silk']);
  });

  test('on a laptop the item comes in over the list, and is put away again; the keyboard is enough', async ({ page }) => {
    await bankPage(page, 'Member');
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(about(page)).toHaveCount(0);
    await row(page, 'Silk').focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toContainText('14 in the bank');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await row(page, 'Silk').click();
    await dialog(page).getByRole('button', { name: '✕ Close' }).click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test.describe('on a phone', () => {
    test.use({ hasTouch: true });

    test('everything is there, big enough to tap, and nothing is wider than the screen', async ({ page }) => {
      await bankPage(page, 'Captain');
      await page.setViewportSize({ width: 375, height: 700 });
      const fits = async (what: string) => {
        const wide = await page.evaluate(() => [...document.querySelectorAll('app-root, main, .scroller, dialog[open], .list, .log-box')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName));
        expect(wide, what).toEqual([]);
        const small = await page.evaluate(() => {
          const top = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document;
          return [...top.querySelectorAll('button, a[href], select, input:not([type=radio])')]
            .filter((e) => e.checkVisibility() && !e.closest('.skip') && !e.classList.contains('plain'))
            .map((e) => ({ what: e.textContent?.trim() || e.getAttribute('aria-label'), h: e.getBoundingClientRect().height }))
            .filter((x) => x.h && x.h < 40);
        });
        expect(small, what).toEqual([]);
      };
      await fits('the list');
      // Nothing else of the site is lost: the pages, the text size and signing out are behind one button.
      await expect(page.locator('.foot-bar')).toBeHidden();
      await page.getByRole('button', { name: 'Menu' }).tap();
      await expect(dialog(page).getByRole('navigation').getByRole('link')).toHaveCount(9);
      await expect(dialog(page)).toContainText(/Game time/);
      await expect(dialog(page).getByRole('button', { name: 'Sign out' })).toBeVisible();
      await dialog(page).getByRole('button', { name: 'Large text' }).tap();
      await fits('the menu');
      await dialog(page).getByRole('button', { name: 'Normal text' }).tap();
      await dialog(page).getByRole('link', { name: 'Notes' }).tap();
      await expect(dialog(page)).toHaveCount(0);
      await expect(page).toHaveURL(/panel=notes$/);
      await page.getByRole('button', { name: 'Menu' }).tap();
      await dialog(page).getByRole('link', { name: 'Guild Bank' }).tap();

      // The rest of the search is put away until it's wanted.
      await expect(page.getByLabel('Search the bank')).toBeVisible();
      await expect(page.getByLabel('Kind of item')).toBeHidden();
      await page.getByRole('button', { name: /More ways to find it/ }).tap();
      await page.getByLabel('Kind of item').selectOption('head');
      await expect(page.locator('app-bank-page tbody .nm')).toHaveText(['Moon Circlet']);
      await page.getByRole('button', { name: '✕ Show everything' }).tap();

      // An item, then taking some out, over it.
      await row(page, 'Silk').tap();
      await expect(dialog(page)).toContainText('14 in the bank');
      await fits('an item');
      await dialog(page).getByRole('button', { name: '− Take out' }).tap();
      const take = dialog(page).last();
      await expect(take).toContainText('Where are you taking it from?');
      await fits('taking out');
      await take.getByRole('button', { name: 'Take out 1 × Silk' }).tap();
      await expect(page.locator('.toast:popover-open')).toContainText('Took 1 × Silk');
      await expect(dialog(page)).toContainText('13 in the bank');
      await dialog(page).getByRole('button', { name: 'See its past changes' }).tap();
      await expect(dialog(page)).toHaveCount(0);
      await expect(page.locator('.log tbody tr:not(.day)')).toHaveCount(3);
      await fits('past changes');
      await part(page, 'Requests').tap();
      await fits('requests');
      await part(page, 'Storage places').tap();
      await fits('storage places');
    });
  });

  test('signing out asks first', async ({ page }) => {
    await bankPage(page, 'Member');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page, 'Silk')).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await dialog(page).getByRole('button', { name: 'Sign out' }).click();
    await expect(page.locator('.gate')).toContainText('Sign in with Discord');
    await expect(page.locator('body')).not.toContainText('Silk');
  });
});
