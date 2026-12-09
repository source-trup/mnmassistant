import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { checkIn, pretendServer, someoneElse, withServer } from '../support/guild';

async function wishlists(page: Page, rank = 'Member') {
  const server = pretendServer();
  await withServer(page, server);
  const ash = await someoneElse(server, 'Ashwind', 'role-veteran');
  const ring = (await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Moonstone Ring', where: 'Sungreet Strand', note: 'Happy to pay for it' })).body;
  await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Wolfhide Cloak', where: 'Shark cove, sungreet strand', character: 'Ashlet' });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/?guild=local&panel=wishlists');
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('.wish')).toHaveCount(2);
  return { server, ash, ring };
}

const wish = (page: Page, name: string) => page.getByRole('article', { name });
/** Opens an item, to see all about it and talk about it. */
const open = (page: Page, name: string) => wish(page, name).getByRole('button', { name: /^Open / }).click();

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
    await open(page, 'Totally Made-Up Gauntlets');
    await mine.getByRole('button', { name: '✓ I got it' }).click();
    await expect(mine.locator('.state')).toContainText('Got it');
    // Got things are hidden from everyone's view, unless asked for.
    await page.getByRole('button', { name: /^Everyone's/ }).click();
    await expect(page.locator('.wish')).toHaveCount(2);
    await page.getByText('Show what people have got already').click();
    await expect(page.locator('.wish')).toHaveCount(3);
  });

  test('comments and reactions, on items and on comments', async ({ page }) => {
    const { ash, ring } = await wishlists(page);
    const card = wish(page, 'Moonstone Ring, for Ashwind');
    await card.getByRole('button', { name: 'Open Moonstone Ring' }).click();
    await card.getByRole('button', { name: 'Add a reaction' }).click();
    await card.getByRole('button', { name: 'Thumbs up', exact: true }).click();
    await expect(card.getByRole('button', { name: /^Thumbs up: You\./ })).toHaveAttribute('aria-pressed', 'true');
    await card.getByLabel('Your comment on Moonstone Ring').fill('Saw it drop by the bridge.\nTwice!');
    await card.getByRole('button', { name: 'Post the comment' }).click();
    await expect(card.locator('.said .who')).toContainText('You');
    await expect(card.locator('.said .body')).toHaveText('Saw it drop by the bridge.\nTwice!');
    await expect(card.getByRole('button', { name: 'Close Moonstone Ring, 1 comment' })).toBeVisible();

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
  });

  test("an item's card: on pointing at it, and with its stats when it's open", async ({ page }) => {
    const { server, ash } = await wishlists(page);
    await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Wyrm Drum', where: 'Sungreet Strand' });
    await checkIn(page);
    const drum = wish(page, 'Wyrm Drum, for Ashwind');
    const tip = page.locator('app-item-tip-layer app-item-card');
    await drum.locator('.what').hover();
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('Wyrm Drum');
    await page.mouse.move(2, 2);
    await expect(tip).toBeHidden();
    await open(page, 'Wyrm Drum, for Ashwind');
    await expect(drum.locator('.detail app-item-card')).toContainText('CHA');
    // Open, pointing at it shows nothing more: the card's right there.
    await drum.locator('.what').hover();
    await page.waitForTimeout(600);
    await expect(tip).toBeHidden();
    // Nothing known about it: said so.
    await open(page, 'Moonstone Ring, for Ashwind');
    await expect(wish(page, 'Moonstone Ring, for Ashwind').locator('.detail')).toContainText('No stats are known for Moonstone Ring.');
  });

  test('where it drops, and who drops it, open on MnM Atlas', async ({ page }) => {
    const { server, ash } = await wishlists(page);
    await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Bat Wing', where: 'Bat cave in Sungreet Strand' });
    await checkIn(page);
    const bat = wish(page, 'Bat Wing, for Ashwind');
    await expect(bat.getByRole('link', { name: 'Bat cave in Sungreet Strand on MnM Atlas (opens a new tab)' })).toHaveAttribute('href', 'https://www.mnmatlas.com/sungreet-strand/');
    await expect(bat.getByRole('link', { name: 'a cave bat on MnM Atlas (opens a new tab)' }).first()).toHaveAttribute('href', 'https://www.mnmatlas.com/?find=a%20cave%20bat&map=sungreet-strand');
    // Following one leaves the item as it was.
    await bat.getByRole('link', { name: /^Bat cave/ }).evaluate((a) => a.setAttribute('href', '#'));
    await bat.getByRole('link', { name: /^Bat cave/ }).click();
    await expect(bat.locator('.detail')).toHaveCount(0);
    await open(page, 'Bat Wing, for Ashwind');
    await expect(bat.locator('.detail').getByRole('link', { name: 'On the map ↗' })).toHaveAttribute('href', 'https://www.mnmatlas.com/sungreet-strand/');
    // The card says who drops it: each opens on MnM Atlas.
    await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Silver Comb of House Torvald', where: 'Fallen Pass' });
    await checkIn(page);
    await open(page, 'Silver Comb of House Torvald, for Ashwind');
    const card = wish(page, 'Silver Comb of House Torvald, for Ashwind').locator('.detail app-item-card');
    await expect(card.getByRole('link', { name: 'Handmaiden Mira on MnM Atlas (opens a new tab)' })).toHaveAttribute('href', 'https://www.mnmatlas.com/?find=Handmaiden%20Mira');
    // Another wish, the same zone.
    await expect(wish(page, 'Moonstone Ring, for Ashwind').locator('.zone')).toHaveAttribute('href', 'https://www.mnmatlas.com/sungreet-strand/');
  });

  test("a closed item shows the guild's emotes still, moving while pointed at", async ({ page }) => {
    const { ash, ring } = await wishlists(page);
    await ash('POST', `wishlists/${ring.id}/react`, { emote: 'gg', on: true });
    await checkIn(page);
    const card = wish(page, 'Moonstone Ring, for Ashwind');
    const knight = card.locator('app-guild-react img');
    await expect(knight).toHaveAttribute('src', /-still\./);
    await card.hover();
    await expect(knight).toHaveAttribute('src', /\.gif$/);
    await page.mouse.move(2, 2);
    await expect(knight).toHaveAttribute('src', /-still\./);
  });

  test('where to farm: the zone most drops in first, with the zones next door; what names no zone, apart', async ({ page }) => {
    const { server, ash } = await wishlists(page);
    await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Glowing Thing', where: 'Rotting Woods' });
    await ash('POST', 'wishlists', { requestId: server.rid(), item: 'Sandy Boots', where: "Tel'Ekir" });
    await checkIn(page);
    await page.getByRole('button', { name: '🔥 Where to farm' }).click();
    // "Sungreet Strand" and "Shark cove, sungreet strand" are both Sungreet Strand.
    const best = page.locator('.spot').first();
    await expect(best.locator('h3')).toHaveText(/Sungreet Strand\s*Best bet/);
    await expect(best.locator('.tally')).toHaveText(/2 items drop here, for 1 member/);
    await expect(best.locator('.drops li')).toHaveText([/Moonstone Ring\s*for Ashwind/, /Wolfhide Cloak\s*for Ashwind/]);
    await expect(best.locator('.tally')).toHaveText(/· 1 more next door/);
    // Second: Tel Ekir, with one of its own and Sungreet Strand next door. Zones with nothing of their own aren't listed.
    const tel = page.locator('.spot').nth(1);
    await expect(tel.locator('h3')).toHaveText('Tel Ekir');
    await expect(tel.locator('.tally')).toHaveText(/1 item drops here, for 1 member\s*· 2 more next door/);
    await expect(tel.locator('.door.lit')).toHaveText([/Sungreet Strand\s*2/]);
    await expect(page.locator('.spot')).toHaveCount(2);
    await expect(page.getByRole('region', { name: 'Not matched to a zone' })).toContainText('Glowing Thing');
  });

  test('officers can take anything off', async ({ page }) => {
    await wishlists(page, 'Captain');
    const card = wish(page, 'Wolfhide Cloak, for Ashwind');
    await open(page, 'Wolfhide Cloak, for Ashwind');
    await card.getByRole('button', { name: 'Take Wolfhide Cloak off' }).click();
    await page.getByRole('button', { name: 'Take it off' }).click();
    await expect(page.locator('.wish')).toHaveCount(1);
  });
});
