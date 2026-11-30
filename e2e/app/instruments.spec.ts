import type { Page } from '@playwright/test';
import { collectItems, updateSql } from '../../server/src/item-build';
import { expect, loadState, openGuildTool, settled, test } from '../support/fixtures';
import { pretendServer, signInAs, someoneElse, withServer } from '../support/guild';

const tip = (page: Page) => page.locator('app-item-tip-layer app-item-card');
const planner = (cls: string) => ({
  gearPanel: { shown: true, w: 30, h: 40, x: 0, y: 0, view: 'doll', active: 'c1', characters: [{ id: 'c1', name: 'Tune', cls, race: null, look: 'm', level: 18, gear: {}, weights: {} }] },
});

test.describe("a Bard's instruments", () => {
  test('Gear Planner: bonuses from MnMdb count for a Bard, and nobody else is asked about them', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (r) => r.url().endsWith('/auctions.json') && asked.push(r.url()));
    await loadState(page, planner('Shaman'));
    const card = page.locator('app-gear-card');
    await expect(card.locator('.doll')).toBeVisible();
    await card.locator('.weights summary').click();
    await expect(card.getByLabel('WIS weight')).toBeVisible();
    await expect(card.getByLabel('Percussion weight')).toHaveCount(0);
    expect(asked).toEqual([]); // not downloaded for a Shaman

    await loadState(page, planner('Bard'));
    await card.locator('.doll .slot', { hasText: 'Offhand' }).click();
    await card.getByLabel('Search items for this slot').fill('wyrm');
    const row = card.locator('.sugg li', { hasText: 'Wyrm Drum' });
    await expect(row.locator('.st')).toHaveText('CHA 7 · Percussion 95 · Singing 5');
    await expect(row.locator('.g')).toHaveText('+14.9'); // CHA 7 × 0.7, and 100 points × 0.1
    await expect(card.locator('.doll-wrap')).toHaveClass(/collapsed/);
    await settled(row.locator('.st'));
    await row.locator('.st').hover();
    await expect(tip(page).locator('.instruments')).toContainText(/Percussion\s*\+95\s*Singing\s*\+5/);
    await row.locator('button').click();
    await expect(card.locator('.tot')).toContainText('Percussion 95');
    await card.locator('.weights summary').click();
    await expect(card.getByLabel('Percussion weight')).toHaveValue('0.1');
    await expect(card.getByLabel('Stringed weight')).toBeVisible();
    await card.locator('.tabs').getByRole('tab', { name: 'Upgrades' }).click();
    await expect(card.locator('.ups')).toBeVisible();
  });

  test('Wishlist details and its card list them', async ({ page }) => {
    await loadState(page, {
      wishlistPanel: { shown: true, w: 24, h: 30, x: 0, y: 0, items: [{ id: 'w1', name: 'Wyrm Drum', from: '', wikiUrl: null, got: false, added: 1 }] },
    });
    const item = page.locator('app-wishlist-card', { hasText: 'Wyrm Drum' });
    await item.getByText('Wyrm Drum').first().hover();
    await expect(tip(page).locator('.instruments')).toContainText(/Percussion\s*\+95/);
    await item.getByText('Wyrm Drum').first().click();
    await expect(item).toContainText('Percussion +95');
  });

  test('My items: enter them, with the card as you type', async ({ page }) => {
    await loadState(page, planner('Bard'));
    const card = page.locator('app-gear-card');
    await card.locator('.doll .slot', { hasText: 'Offhand' }).click();
    await card.getByLabel('Search items for this slot').fill('Bone Lute');
    await card.locator('.sugg .create button').click();
    const dlg = page.locator('dialog.item-editor');
    await dlg.locator('label', { hasText: 'Stringed' }).locator('input').fill('60');
    await expect(dlg.locator('app-item-card .instruments')).toContainText(/Stringed\s*\+60/);
    const overflow = await dlg.locator('.nums.instruments label').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
    expect(overflow).toEqual([]);
    await dlg.getByRole('button', { name: 'Add item' }).click();
    await expect(card.locator('.tot')).toContainText('Stringed 60');
  });

  test('Guild Bank: search, filter and sort by them, and enter them', async ({ page }) => {
    const server = pretendServer();
    const files = {
      ea: {},
      wtc: { items: ['Wyrm Drum', 'Old Flute', 'Sky Cloak', 'Rusty Pot'].map((name, i) => ({ name, slots: [['offhand'], ['offhand'], ['back'], []][i], stats: i < 3 ? { cha: i + 1 } : {}, classes: [], races: [], flags: [] })) },
      auctions: { stats: { a: { name: 'Wyrm Drum', instr: { Perc: 95 } }, b: { name: 'Old Flute', instr: { Wind: 80 } }, c: { name: 'Sky Cloak', instr: { Perc: 5, Wind: 5, Sing: 5, Brass: 5, String: 5 } } } },
    };
    server.d1.db.exec(updateSql(new Map(), collectItems(files)).sql.join('\n'));
    const council = await someoneElse(server, 'Council', 'role-council');
    const at = (await council('POST', 'bank/locations', { name: 'Vault' })).body.id;
    for (const item of ['Wyrm Drum', 'Old Flute', 'Sky Cloak', 'Rusty Pot']) await council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item, count: 1, locationId: at });
    await withServer(page, server);
    await signInAs(page, 'Council');
    await openGuildTool(page, 'Guild Bank');
    const card = page.locator('app-guild-bank-card');
    const names = card.locator('.it .txt > .what');
    await expect(names).toHaveCount(4);
    await card.getByLabel('Search the bank').fill('percussion');
    await expect(names).toHaveText(['Wyrm Drum', 'Sky Cloak']); // the best first
    await expect(card.locator('.cols-head')).toContainText('Perc');
    await card.getByLabel('Search the bank').fill('wind instruments');
    await expect(names).toHaveText(['Old Flute', 'Sky Cloak']);
    await card.getByRole('button', { name: 'Clear' }).click();
    await card.getByLabel('Slot').selectOption('Instruments (3)');
    await expect(names).toHaveText(['Old Flute', 'Sky Cloak', 'Wyrm Drum']);
    await card.getByLabel('Has a stat').selectOption('Percussion');
    await card.getByLabel('Least Percussion').fill('50');
    await expect(names).toHaveText(['Wyrm Drum']);
    await card.getByRole('button', { name: 'Clear' }).click();
    await card.locator('.it .who', { hasText: 'Sky Cloak' }).hover();
    await expect(tip(page).locator('.instruments span')).toHaveCount(5);
    await expect(tip(page).locator('.via')).toHaveText('Details: Worth the Camp and MnMdb');

    const pot = card.getByRole('article', { name: 'Rusty Pot' });
    await pot.locator('.who').click();
    await pot.getByRole('button', { name: /stats/ }).click();
    const dlg = page.locator('dialog.item-editor');
    await dlg.locator('label', { hasText: 'Percussion' }).locator('input').fill('10');
    await dlg.getByRole('button', { name: 'Save' }).click();
    await expect(pot.locator('.mini')).toHaveText('Percussion +10');
  });
});
