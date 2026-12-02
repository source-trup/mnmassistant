import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { API, pretendServer, someoneElse, withServer } from '../support/guild';

/** A guild with a bank, an open giveaway with a couple of rolls in, and you signed in at a rank. */
async function lootPage(page: Page, rank: string, opts: { phone?: boolean } = {}) {
  const server = pretendServer();
  const council = await someoneElse(server, 'Kael', 'role-council');
  const vet = await someoneElse(server, 'Vet', 'role-veteran');
  const mem = await someoneElse(server, 'Mem', 'role-member');
  const chest = (await council('POST', 'bank/locations', { name: 'Chest' })).body.id;
  await council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item: 'Silk', count: 3, locationId: chest });
  const set = (await council('POST', 'loot', { requestId: server.rid(), kind: 'set', name: 'Spring Giveaway', endsAt: Date.now() + 3_600_000, items: [{ item: 'Silk', locationId: chest }, { item: 'Rusty Sword', classes: ['Fighter'] }] })).body;
  await vet('POST', `loot/${set.id}/roll`, { itemId: set.list[0].id });
  await mem('POST', `loot/${set.id}/roll`, { itemId: set.list[0].id });
  await withServer(page, server);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize(opts.phone ? { width: 390, height: 800 } : { width: 1600, height: 1000 });
  await page.goto('/?guild=local&panel=loot');
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('.set-card')).toHaveCount(1);
  const fix = (itemId: string, name: string, roll: number) =>
    server.d1.db.prepare('UPDATE loot_rolls SET roll = ? WHERE item_id = ? AND member_id = (SELECT id FROM members WHERE name = ?)').run(roll, itemId, name);
  return { server, council, vet, mem, chest, set, fix };
}

const ask = (page: Page) => page.locator('app-confirm-dialog');
const toast = (page: Page) => page.locator('.toast:popover-open');
const rolls = (page: Page) => page.locator('.rolls li');

test.describe('the loot rolls page', () => {
  test('a member rolls once, sees it, changes their mind and back again', async ({ page }) => {
    const { set, council } = await lootPage(page, 'Member');
    await expect(page.locator('.set-card')).toContainText('You haven’t rolled yet');
    await page.locator('.set-card').click();
    await expect(page).toHaveURL(new RegExp(`loot=${set.id}`));
    // With room, the first item shows beside the list.
    await expect(page.getByRole('article', { name: 'Silk' })).toBeVisible();
    await expect(rolls(page)).toHaveCount(2);
    await page.getByRole('button', { name: '🎲 Roll for it' }).click();
    await expect(page.locator('app-loot-dice .sr')).toHaveText(/You rolled \d+/);
    // It moves on by itself (or with a click).
    await page.locator('app-loot-dice').click();
    await expect(page.locator('.mine .n')).toHaveText(/^\d+$/);
    const mine = Number(await page.locator('.mine .n').textContent());
    expect(mine).toBeGreaterThanOrEqual(1);
    expect(mine).toBeLessThanOrEqual(100);
    await expect(rolls(page)).toHaveCount(3);
    await expect(rolls(page).filter({ hasText: 'You' })).toContainText(String(mine));
    await expect(page.getByRole('button', { name: '🎲 Roll for it' })).toHaveCount(0);

    await page.getByRole('button', { name: "I don't want it any more" }).click();
    await expect(toast(page)).toContainText('no longer counts');
    await expect(rolls(page).last()).toContainText('Withdrew');
    await expect(rolls(page).last()).toHaveClass(/out/);
    await page.getByRole('button', { name: 'I want it after all' }).click();
    await expect(rolls(page).filter({ hasText: 'You' })).not.toHaveClass(/out/);

    // The other item, and who it's meant for.
    await page.getByRole('button', { name: /Rusty Sword/ }).click();
    await expect(page.getByRole('article', { name: 'Rusty Sword' })).toContainText('Meant for: Fighter');
    const log = (await council('GET', `loot/${set.id}/log`)).body;
    expect(log.map((l: { action: string }) => l.action).slice(0, 3)).toEqual(['took-back', 'withdrew', 'roll']);
  });

  test('looking at another item while it rolls ends the roll there: it is never played again, and never rolled twice', async ({ page }) => {
    const { set, council } = await lootPage(page, 'Member');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('.set-card').click();
    await page.getByRole('button', { name: '🎲 Roll for it' }).click();
    await expect(page.locator('app-loot-dice .reels')).toBeVisible(); // still spinning
    await page.locator('.item-btn', { hasText: 'Rusty Sword' }).click();
    await expect(toast(page)).toHaveText(/You rolled \d+ for Silk/);
    const n = (await toast(page).textContent())!.match(/\d+/)![0];
    // Nothing held up: the other item can be rolled for straight away.
    await expect(page.getByRole('button', { name: '🎲 Roll for it' })).toBeVisible();
    await page.locator('.item-btn', { hasText: 'Silk' }).click();
    await expect(page.locator('app-loot-dice')).toHaveCount(0);
    await expect(page.locator('.mine .n')).toHaveText(n);
    await expect(page.locator('.item-btn', { hasText: 'Silk' })).toContainText(`you: ${n}`);
    const log = (await council('GET', `loot/${set.id}/log`)).body.filter((l: { action: string; by: string }) => l.action === 'roll' && l.by === 'Pretend Member');
    expect(log.map((l: { detail: { roll: number } }) => l.detail.roll)).toEqual([Number(n)]);
  });

  test('once it closes: the winner, the fun facts, and a pick when you came out on top twice', async ({ page }) => {
    const { set, council, vet, fix } = await lootPage(page, 'Member');
    const oneEach = (await council('POST', 'loot', { requestId: 'one-each-1', kind: 'set', name: 'Raid Spoils', endsAt: null, oneEach: true, items: [{ item: 'Axe' }, { item: 'Bow' }] })).body;
    // You roll on both, from the page; then the rolls are made to come out so you're on top of both.
    await page.goto(`/?guild=local&panel=loot&loot=${oneEach.id}`);
    for (const name of ['Axe', 'Bow']) {
      await page.locator('.item-btn', { hasText: name }).click();
      await page.getByRole('button', { name: '🎲 Roll for it' }).click();
      await page.locator('app-loot-dice').click();
      await expect(page.locator('.mine .n')).toBeVisible();
    }
    for (const it of oneEach.list) await vet('POST', `loot/${oneEach.id}/roll`, { itemId: it.id });
    fix(oneEach.list[0].id, 'Pretend Member', 90);
    fix(oneEach.list[1].id, 'Pretend Member', 80);
    fix(oneEach.list[0].id, 'Vet', 89);
    fix(oneEach.list[1].id, 'Vet', 10);
    await council('POST', `loot/${oneEach.id}/close`);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Pick your item' })).toContainText('You came out on top for 2 items');
    await expect(page.getByRole('button', { name: /Who won/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.facts')).toContainText('So close! Vet lost Axe to Pretend Member by just 1 (89 to 90)');
    await page.getByRole('button', { name: 'Keep Bow' }).click();
    await expect(ask(page)).toContainText('Axe will go to the next in line');
    await ask(page).getByRole('button', { name: 'Keep Bow' }).click();
    await expect(toast(page)).toContainText('You picked Bow');
    await expect(page.getByRole('region', { name: 'Pick your item' })).toHaveCount(0);
    await expect(page.locator('.winners')).toContainText('You');
    await expect(page.locator('.winners')).toContainText('Vet');
    void set;
  });

  test('the Council starts a giveaway from the bank, closes it and hands it out', async ({ page, }) => {
    const { server, council } = await lootPage(page, 'Council');
    await page.getByRole('button', { name: '＋ Start a giveaway' }).click();
    const form = page.getByRole('form', { name: 'New giveaway' });
    await form.getByRole('button', { name: /Start the giveaway/ }).click();
    await expect(form.getByRole('alert')).toContainText('Give it a name');
    await form.getByLabel('Name').fill('Weekend Giveaway');
    await form.locator('.pick-list button', { hasText: 'Silk' }).click();
    await form.getByLabel('How many Silk').fill('2');
    await form.getByLabel('Add an item').fill('Cloak of the Bat');
    await form.getByLabel('Add an item').press('Enter');
    // In that item's own box, once it's there.
    const cloak = form.locator('.added', { hasText: 'Cloak of the Bat' });
    await cloak.locator('summary').click();
    await cloak.getByRole('checkbox', { name: 'Wizard' }).check();
    await form.getByRole('radio', { name: 'When I close it' }).check();
    // On to start with.
    await expect(form.getByRole('checkbox', { name: /Nobody wins more than one/ })).toBeChecked();
    await form.getByRole('button', { name: /Start the giveaway/ }).click();
    await expect(toast(page)).toContainText('Weekend Giveaway started, and Discord was told');
    const made = (await council('GET', 'loot')).body.find((s: { name: string }) => s.name === 'Weekend Giveaway');
    const full = (await council('GET', `loot/${made.id}`)).body;
    expect(full.list.map((i: { item: string; count: number; classes: string[] }) => [i.item, i.count, i.classes])).toEqual([
      ['Silk', 2, []],
      ['Cloak of the Bat', 1, ['Wizard']],
    ]);
    expect([full.oneEach, full.endsAt, full.list[0].location.name]).toEqual([true, null, 'Chest']);

    await page.getByRole('button', { name: '🎲 Roll for it' }).click();
    await page.locator('app-loot-dice').click();
    await page.getByRole('button', { name: 'Close it now' }).click();
    await ask(page).getByRole('button', { name: 'Close it now' }).click();
    await expect(page.locator('.results')).toContainText('Weekend Giveaway is over!');
    await page.getByRole('button', { name: /Hand out/ }).click();
    await page.getByRole('button', { name: 'Hand out, and take it from the bank' }).click();
    await ask(page).getByRole('button', { name: 'Hand it out and take it from the bank' }).click();
    await expect(page.locator('.hand-list li').first()).toContainText('Handed out by Pretend Council');
    expect((await council('GET', 'bank')).body.stock[0].count).toBe(2);
    await page.getByRole('button', { name: /What happened/ }).click();
    await expect(page.locator('.log')).toContainText('Pretend Council handed Silk out to Pretend Council, taking it from the bank (Chest)');
    void server;
  });

  test('a quick roll-off, and members can neither start nor close one', async ({ page }) => {
    const { council } = await lootPage(page, 'Council');
    await page.getByRole('button', { name: '⚡ Quick roll-off' }).click();
    const form = page.getByRole('form', { name: 'Quick roll-off' });
    await form.getByLabel('Add an item').fill('Glowing Orb');
    await form.getByLabel('Add an item').press('Enter');
    await form.getByRole('radio', { name: 'In 5 minutes' }).check();
    await form.getByRole('button', { name: /Start the roll-off/ }).click();
    await expect(page.locator('.set-title h2')).toHaveText('⚡ Quick roll-off: Glowing Orb');
    await expect(page.locator('.set-title')).toContainText(/Closes in [45] min/);
    // One item: it's right there to roll for.
    await expect(page.getByRole('button', { name: '🎲 Roll for it' })).toBeVisible();
    const quick = (await council('GET', 'loot')).body.find((s: { kind: string }) => s.kind === 'quick');
    expect(quick.endsAt - Date.now()).toBeGreaterThan(4 * 60_000);
  });

  test('members see no buttons for running them', async ({ page }) => {
    await lootPage(page, 'Captain');
    await expect(page.getByRole('button', { name: /Start a giveaway|Quick roll-off/ })).toHaveCount(0);
    await page.locator('.set-card').click();
    await expect(page.getByRole('button', { name: /Close it now|Call it off/ })).toHaveCount(0);
  });

  test('on a phone: one thing at a time, and nothing off the side', async ({ page }) => {
    await lootPage(page, 'Member', { phone: true });
    await page.locator('.set-card').click();
    await expect(page.locator('.item-btn')).toHaveCount(2);
    await expect(page.locator('article.item')).toHaveCount(0);
    await page.locator('.item-btn', { hasText: 'Silk' }).click();
    await expect(page.locator('.item-list')).toBeHidden();
    const roll = page.getByRole('button', { name: '🎲 Roll for it' });
    await expect(roll).toBeInViewport();
    const box = (await roll.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(48);
    await roll.click();
    await page.locator('app-loot-dice').click();
    await expect(page.locator('.mine .n')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: '‹ All the items' }).click();
    await expect(page.locator('.item-btn')).toHaveCount(2);
  });
});

test.describe('the loot rolls panel', () => {
  test('on the board: open, roll, and see the record', async ({ page }) => {
    const server = pretendServer();
    const council = await someoneElse(server, 'Kael', 'role-council');
    const set = (await council('POST', 'loot', { requestId: server.rid(), kind: 'quick', endsAt: Date.now() + 120_000, items: [{ item: 'Glowing Orb' }] })).body;
    await withServer(page, server);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const res = await server.send('POST', '/auth/dev', { host: API, body: { name: 'You', guild: 'demo', roles: ['role-member'] } });
    const { token } = (await res.json()) as { token: string };
    await page.addInitScript((t) => localStorage.setItem('mnm-assistant.guild', t), token);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/?guild=local');
    await page.locator('.guild-btn').click();
    await expect(page.getByRole('button', { name: /Loot Rolls/ }).first()).toBeVisible();
    await page.getByRole('button', { name: /Loot Rolls/ }).first().click();
    const card = page.locator('app-guild-loot-card');
    await card.getByRole('button', { name: /Glowing Orb/ }).click();
    await card.getByRole('button', { name: '🎲 Roll for it' }).click();
    await card.locator('app-loot-dice').click();
    await expect(card.locator('.mine')).toContainText(/You rolled \d+/);
    await card.getByRole('button', { name: 'Record' }).click();
    await expect(card.locator('.log')).toContainText(/You rolled \d+ for Glowing Orb/);
    void set;
  });
});
