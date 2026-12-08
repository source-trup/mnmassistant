import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { checkIn, pretendServer, someoneElse, withServer } from '../support/guild';

async function wishlists(page: Page, rank = 'Member') {
  const server = pretendServer();
  await withServer(page, server);
  const ash = await someoneElse(server, 'Ashwind', 'role-veteran');
  const ring = (await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Moonstone Ring', where: 'Rotting Woods', note: 'Happy to pay for it' })).body;
  await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Wolfhide Cloak', where: 'rotting woods', character: 'Ashlet' });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/?guild=local&panel=wishlists');
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('.wish')).toHaveCount(2);
  return { server, ash, ring };
}

const wish = (page: Page, name: string) => page.getByRole('article', { name });

test.describe('wishlists', () => {
  test('an item nobody knows, typed in by hand with where it drops; then got', async ({ page }) => {
    await wishlists(page);
    await page.getByRole('button', { name: '＋ Add to my wishlist' }).click();
    const save = page.getByRole('button', { name: 'Add to my wishlist', exact: true });
    await save.click();
    await expect(page.locator('dialog .problem')).toHaveText("What's the item? Type its name.");
    await page.getByLabel('Item', { exact: true }).fill('Totally Made-Up Gauntlets');
    await page.getByLabel('Where it drops').fill('The old mine, deep end');
    await page.getByLabel('Which character').fill('Alty');
    await save.click();
    await expect(page.locator('app-wishlists-page app-site-toast')).toContainText('Totally Made-Up Gauntlets is on your wishlist.');
    await page.getByRole('button', { name: /^Mine/ }).click();
    const mine = wish(page, 'Totally Made-Up Gauntlets');
    await expect(mine).toContainText('for Alty');
    await expect(mine).toContainText('📍 The old mine, deep end');
    await mine.getByRole('button', { name: '✓ I got it' }).click();
    await expect(mine.locator('.state')).toContainText('Got it');
    // Got things are hidden from everyone's view, unless asked for.
    await page.getByRole('button', { name: /^Everyone's/ }).click();
    await expect(page.locator('.wish')).toHaveCount(2);
    await page.getByText('Show what people have got already').click();
    await expect(page.locator('.wish')).toHaveCount(3);
  });

  test('comments and reactions, on items and on comments; by where it drops', async ({ page }) => {
    const { ash, ring } = await wishlists(page);
    const card = wish(page, 'Moonstone Ring, for Ashwind');
    await card.getByRole('button', { name: 'Add a reaction' }).click();
    await card.getByRole('button', { name: 'Thumbs up', exact: true }).click();
    await expect(card.getByRole('button', { name: /^Thumbs up: You\./ })).toHaveAttribute('aria-pressed', 'true');
    await card.getByRole('button', { name: '💬 Comment' }).click();
    await card.getByLabel('Your comment on Moonstone Ring').fill('Saw it drop by the bridge.\nTwice!');
    await card.getByRole('button', { name: 'Post the comment' }).click();
    await expect(card.locator('.said')).toContainText('You, ');
    await expect(card.locator('.said .body')).toHaveText('Saw it drop by the bridge.\nTwice!');
    await expect(card.getByRole('button', { name: '💬 1 comment' })).toBeVisible();

    // Someone else reacts to the comment, and it shows after the next check-in.
    const said = (await ash('GET', 'wishlists')).body.find((w: { id: string }) => w.id === ring.id).comments[0];
    await ash('POST', `wishlists/${ring.id}/react`, { emote: 'gg', on: true, commentId: said.id });
    await checkIn(page);
    await expect(card.locator('.said').getByRole('button', { name: /^GG: Ashwind\./ })).toBeVisible();
    // Taking a reaction back.
    await card.getByRole('button', { name: /^Thumbs up: You\./ }).click();
    await expect(card.getByRole('button', { name: /^Thumbs up/ })).toHaveCount(0);

    // Not your item: nothing to change, and no taking it off.
    await expect(card.getByRole('button', { name: '✎ Change' })).toHaveCount(0);
    await expect(card.getByRole('button', { name: /Take .* off/ })).toHaveCount(0);

    // "Rotting Woods" and "rotting woods" are one place.
    await page.getByRole('button', { name: '📍 By where it drops' }).click();
    await expect(page.locator('.group h2')).toHaveText([/Rotting Woods\s*2 items/]);
  });

  test('officers can take anything off', async ({ page }) => {
    await wishlists(page, 'Captain');
    const card = wish(page, 'Wolfhide Cloak, for Ashwind');
    await card.getByRole('button', { name: 'Take Wolfhide Cloak off' }).click();
    await page.getByRole('button', { name: 'Take it off' }).click();
    await expect(page.locator('.wish')).toHaveCount(1);
  });
});
