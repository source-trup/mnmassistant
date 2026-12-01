import type { Page } from '@playwright/test';
import { collectItems, updateSql } from '../../server/src/item-build';
import { addPanel, addTimer, expect, guildTool, loadState, openGuildTool, openTool, savedState, test } from '../support/fixtures';
import { checkIn, pretendServer, signInAs, signOut, someoneElse, withServer } from '../support/guild';

const MIN = 60_000;
const shareButton = (page: Page, card: string) => page.locator(card).locator('button.share');
const timerCard = (page: Page) => page.locator('app-guild-timer-card');
const menuTimer = (page: Page, name: string) => page.locator('#guild-menu .timer-item', { hasText: name });

async function share(page: Page, card: string): Promise<void> {
  await shareButton(page, card).click();
  await page.getByRole('checkbox', { name: /Share with/ }).check();
  await expect(page.getByLabel('Others can control it')).toBeChecked(); // by default
  await page.locator('dialog[open]').getByRole('button', { name: 'Done' }).click();
}

test.describe('shared timers', () => {
  test('signed out, timers look as they always did', async ({ page }) => {
    await addTimer(page, 5);
    await expect(shareButton(page, 'app-timer-card')).toHaveCount(0);
  });

  test('share one: others see it and work it, and what they do shows on yours', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await signInAs(page, 'Member');
    await addTimer(page, 5);
    await share(page, 'app-timer-card');
    await expect(shareButton(page, 'app-timer-card')).toHaveClass(/\bon\b/);

    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    const seen = () => vet('GET', 'pulse').then((r) => r.body.timers[0]);
    expect((await seen()).owner.name).toBe('Pretend Member');
    // Yours reaches them.
    await page.locator('app-timer-card .clock').click();
    await expect.poll(async () => (await seen()).endsAt).toBeGreaterThan(Date.now() + 4 * MIN);
    // Theirs reaches you.
    const t = await seen();
    expect((await vet('POST', `timers/${t.id}/op`, { op: 'pause' })).status).toBe(200);
    await checkIn(page);
    await expect(page.locator('app-timer-card .card')).toHaveAttribute('data-status', 'paused');
    await page.locator('app-timer-card').getByRole('button', { name: 'Resume', exact: true }).click();
    await expect.poll(async () => (await seen()).pausedMs).toBeNull();
    // In the menu it's yours, already on your board.
    await page.locator('.guild-btn').click();
    await expect(menuTimer(page, '5:00')).toContainText('Shared by you');
    await expect(menuTimer(page, '5:00')).toBeDisabled();
    await page.keyboard.press('Escape');

    // Unticked: others may only watch.
    await shareButton(page, 'app-timer-card').click();
    await page.getByLabel('Others can control it').uncheck();
    await expect.poll(async () => (await seen()).open).toBe(false);
    expect((await vet('POST', `timers/${t.id}/op`, { op: 'start' })).status).toBe(403);
    // And yours still reaches them.
    await page.locator('dialog[open]').getByRole('button', { name: 'Done' }).click();
    await page.locator('app-timer-card').getByRole('button', { name: 'Reset', exact: true }).click();
    await expect.poll(async () => (await seen()).endsAt).toBeNull();

    // Deleting your timer stops sharing it.
    await page.locator('app-timer-card').getByTitle(/^Delete/).click({ modifiers: ['Shift'] });
    await expect.poll(async () => (await vet('GET', 'pulse')).body.timers.length).toBe(0);
  });

  test("someone else's: put it on your board from the guild menu, and work it", async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    const t = (await vet('POST', 'timers', { requestId: server.rid(), kind: 'timer', name: 'Grimfang', durationMs: 6 * MIN })).body;
    await withServer(page, server);
    await signInAs(page, 'Member');
    await page.locator('.guild-btn').click();
    await expect(menuTimer(page, 'Grimfang')).toContainText('Shared by Vet');
    await expect(menuTimer(page, 'Grimfang').locator('.state')).toHaveText('not started');
    await menuTimer(page, 'Grimfang').click();
    await expect(timerCard(page).locator('.name')).toHaveText('Grimfang');
    await expect(timerCard(page).locator('.time')).toHaveText('6:00');
    await timerCard(page).locator('.clock').click();
    await expect(timerCard(page).locator('.card')).toHaveAttribute('data-status', 'running');
    const now = async () => (await vet('GET', 'pulse')).body.timers[0];
    expect((await now()).endsAt).toBeGreaterThan(Date.now() + 5 * MIN);
    await timerCard(page).getByRole('button', { name: '−1m' }).click();
    await expect.poll(async () => (await now()).endsAt).toBeLessThan(Date.now() + 5 * MIN + 2000);
    await timerCard(page).locator('.clock').click({ button: 'right' });
    await timerCard(page).getByLabel('Time left').fill('0:30');
    await page.keyboard.press('Enter');
    await expect(timerCard(page).locator('.time')).toHaveText(/^0:(30|29|28)$/);

    // Only its place is saved here: nothing about the timer.
    const state = await savedState(page);
    expect(state.guildTimers).toHaveLength(1);
    expect(JSON.stringify(state)).not.toContain('Grimfang');
    // Back after a reload, gone when signed out, and back again.
    await page.reload();
    await expect(timerCard(page).locator('.name')).toHaveText('Grimfang');
    await signOut(page);
    await expect(timerCard(page)).toHaveCount(0);
    await signInAs(page, 'Member');
    await expect(timerCard(page)).toBeVisible();

    // Its owner stops sharing it.
    await vet('DELETE', `timers/${t.id}`);
    await checkIn(page);
    await expect(timerCard(page)).toContainText('no longer shared');
    await timerCard(page).getByTitle(/^Take it off/).click();
    await expect(timerCard(page)).toHaveCount(0);
  });

  test('watch only: every control is off, and it says whose it is', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await vet('POST', 'timers', { requestId: server.rid(), kind: 'camp', name: 'Grimfang', durationMs: 6 * MIN, open: false, ph: 3, named: 1 });
    await withServer(page, server);
    await signInAs(page, 'Member');
    await page.locator('.guild-btn').click();
    await expect(menuTimer(page, 'Grimfang')).toContainText('watch only');
    await menuTimer(page, 'Grimfang').click();
    await expect(timerCard(page).locator('.clock')).toBeDisabled();
    await expect(timerCard(page).locator('.actions')).toHaveCount(0);
    await expect(timerCard(page).locator('button.kill')).toHaveCount(0);
    await expect(timerCard(page).locator('.kills')).toContainText('PH 3');
    await expect(timerCard(page).getByRole('button', { name: 'Stop' })).toHaveCount(0);
    await expect(timerCard(page)).toContainText('Shared by Vet');
  });

  test('a Named / PH timer: kills others press count on yours, and go in your log once', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await signInAs(page, 'Member');
    await addPanel(page, 'Named / PH timer');
    await share(page, 'app-camp-card');
    const camp = page.locator('app-camp-card');
    await camp.getByRole('button', { name: /\+ PH/ }).click();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    const now = async () => (await vet('GET', 'pulse')).body.timers[0];
    await expect.poll(async () => (await now()).ph).toBe(1);
    const t = await now();
    await vet('POST', `timers/${t.id}/op`, { op: 'ph', requestId: server.rid() });
    await vet('POST', `timers/${t.id}/op`, { op: 'named', requestId: server.rid() });
    await checkIn(page);
    await expect(camp.locator('.big.ph')).toHaveText('2');
    await expect(camp.locator('.big.named')).toHaveText('1');
    const kills = async () => (await savedState(page)).campLogs.flatMap((l: any) => l.history.map((h: any) => h.type));
    await expect.poll(kills).toEqual(['ph', 'ph', 'named']);
    // Not again after another check-in, or a reload.
    await checkIn(page);
    await page.reload();
    await expect(camp.locator('.big.ph')).toHaveText('2');
    await checkIn(page);
    await page.waitForTimeout(500);
    expect(await kills()).toEqual(['ph', 'ph', 'named']);
  });

  test('changed while your page was closed: the guild’s is right', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await signInAs(page, 'Member');
    await addTimer(page, 5);
    await share(page, 'app-timer-card');
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    const t = (await vet('GET', 'pulse')).body.timers[0];
    await page.goto('about:blank');
    await vet('POST', `timers/${t.id}/op`, { op: 'start' });
    await page.goto('/?guild=local');
    await expect(page.locator('app-timer-card .card')).toHaveAttribute('data-status', 'running');
  });

  test('a computer whose clock is wrong counts down the same', async ({ page }) => {
    const server = pretendServer();
    server.skew = 10 * MIN; // this computer is ten minutes behind the server
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    const t = (await vet('POST', 'timers', { requestId: server.rid(), kind: 'timer', name: 'Grimfang', durationMs: 6 * MIN })).body;
    await vet('POST', `timers/${t.id}/op`, { op: 'start' });
    await withServer(page, server);
    await signInAs(page, 'Member');
    await page.locator('.guild-btn').click();
    await menuTimer(page, 'Grimfang').click();
    await expect(timerCard(page).locator('.time')).toHaveText(/^5:[45]\d$|^6:00$/);
    // Your own, too.
    await addTimer(page, 5);
    await share(page, 'app-timer-card');
    await page.locator('app-timer-card .clock').click();
    await expect.poll(async () => (await vet('GET', 'pulse')).body.timers.find((x: any) => x.owner.name === 'Pretend Member').endsAt).toBeGreaterThan(Date.now() + server.skew + 4 * MIN);
    await checkIn(page);
    await expect(page.locator('app-timer-card .time')).toHaveText(/^4:[45]\d$|^5:00$/);
  });

  test('an officer stops sharing it: your timer stays, just not shared', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await signInAs(page, 'Member');
    await addTimer(page, 5);
    await share(page, 'app-timer-card');
    const cap = await someoneElse(server, 'Cap', 'role-captain');
    const t = (await cap('GET', 'pulse')).body.timers[0];
    expect((await cap('DELETE', `timers/${t.id}`)).status).toBe(200);
    await checkIn(page);
    await expect(shareButton(page, 'app-timer-card')).not.toHaveClass(/\bon\b/);
    await expect(page.locator('app-timer-card')).toHaveCount(1);
  });

  test("a layout file from someone else doesn't take over their shared timer", async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    const t = (await vet('POST', 'timers', { requestId: server.rid(), kind: 'timer', name: 'Grimfang', durationMs: 6 * MIN })).body;
    await withServer(page, server);
    await signInAs(page, 'Member');
    const s = await savedState(page);
    await loadState(page, { ...s, timers: [{ id: 'x', name: 'Copied', durationMs: MIN, endsAt: null, pausedRemainingMs: null, repeat: false, x: 30, y: 0, shared: { id: t.id, lastKill: 0 } }] });
    await expect(shareButton(page, 'app-timer-card')).not.toHaveClass(/\bon\b/);
    expect((await vet('GET', 'pulse')).body.timers[0].name).toBe('Grimfang');
  });
});

test.describe('bank requests', () => {
  const card = (page: Page) => page.locator('app-guild-requests-card');
  /** Puts things in the bank. */
  async function stock(server: ReturnType<typeof pretendServer>, items: Record<string, number>) {
    const council = await someoneElse(server, 'Council', 'role-council');
    const vault: string = (await council('POST', 'bank/locations', { name: 'Vault' })).body.id;
    for (const [item, count] of Object.entries(items)) await council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item, count, locationId: vault });
    return { council, vault };
  }

  test('a member asks from the bank panel; an officer approves and it leaves the bank', async ({ page }) => {
    const server = pretendServer();
    const council = await someoneElse(server, 'Council', 'role-council');
    const vault = (await council('POST', 'bank/locations', { name: 'Vault' })).body.id;
    await council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item: 'Silk', count: 10, locationId: vault });
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Guild Bank');
    await page.locator('app-guild-bank-card').getByLabel('Request Silk').click();
    const form = card(page).getByRole('form', { name: 'Request' });
    await expect(form.locator('.picked')).toContainText('Silk');
    await expect(form).toContainText('10 in the bank');
    await form.getByLabel('How many').fill('11');
    await form.getByRole('button', { name: 'Request' }).click();
    await expect(form.getByRole('alert')).toContainText('only has 10');
    await form.getByLabel('How many').fill('4');
    await form.getByLabel('Note').fill('For a robe');
    await form.getByRole('button', { name: 'Request' }).click();
    await expect(card(page).locator('.row')).toContainText('4× Silk');
    await expect(card(page).getByRole('button', { name: 'Approve' })).toHaveCount(0);

    await signOut(page);
    await signInAs(page, 'Captain');
    await page.locator('.guild-btn').click();
    await expect(guildTool(page, 'Bank Requests').locator('.count')).toHaveText('1');
    await page.keyboard.press('Escape');
    await card(page).getByRole('button', { name: 'Approve' }).click();
    const answer = card(page).getByRole('form', { name: 'Approve' });
    await expect(answer.locator('select')).toContainText('From Vault (10 there)');
    await answer.getByLabel('Reply').fill('Enjoy');
    await answer.getByRole('button', { name: 'Approve' }).click();
    await expect(card(page)).toContainText('No open requests');
    expect((await council('GET', 'bank')).body.stock[0].count).toBe(6);
    await card(page).getByRole('button', { name: 'All' }).click();
    await expect(card(page).locator('.row')).toContainText('Approved by Pretend Captain');
    await expect(card(page).locator('.row')).toContainText('“Enjoy”');
  });

  test('members see only their own, and can take one back', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await stock(server, { Wool: 5, Silk: 5 });
    await vet('POST', 'requests', { requestId: server.rid(), item: 'Wool', count: 1 });
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Bank Requests');
    await expect(card(page)).toContainText('No open requests');
    await card(page).getByRole('button', { name: '＋ Request' }).click();
    await card(page).getByRole('form').getByRole('button', { name: 'Silk' }).click();
    await card(page).getByRole('form').getByRole('button', { name: 'Request' }).click();
    await card(page).locator('.row').getByRole('button', { name: 'Cancel' }).click();
    await expect(card(page)).toContainText('No open requests');
  });

  test('only what the bank has can be picked, as it is now', async ({ page }) => {
    const server = pretendServer();
    const { council, vault } = await stock(server, { Silk: 10, 'Silk Thread': 3, Wool: 4 });
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Bank Requests');
    await card(page).getByRole('button', { name: '＋ Request' }).click();
    const form = card(page).getByRole('form', { name: 'Request' });
    const choices = form.locator('.choices button');
    await expect(choices).toHaveText(['Silk10', 'Silk Thread3', 'Wool4']);
    await expect(form.getByRole('button', { name: 'Request' })).toHaveCount(0); // nothing picked yet
    const find = form.getByLabel('Find something in the bank');
    await find.fill('Iron Ore');
    await expect(form).toContainText("The bank doesn't have that");
    await find.press('Enter');
    await expect(form.locator('.picked')).toHaveCount(0);
    await find.fill('silk');
    await expect(choices).toHaveCount(2);
    await find.press('Enter'); // the one typed in full
    await expect(form.locator('.picked')).toContainText('Silk');
    await form.getByRole('button', { name: 'Change' }).click();
    // Someone puts more in, and takes something out: the list follows by itself.
    await council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item: 'Amber', count: 2, locationId: vault });
    await council('POST', 'bank/moves', { requestId: server.rid(), action: 'remove', item: 'Wool', count: 4, locationId: vault });
    await checkIn(page);
    await expect(choices).toHaveText(['Amber2', 'Silk10', 'Silk Thread3']);
    await form.getByRole('button', { name: 'Amber' }).click();
    await form.getByLabel('How many').fill('2');
    // Gone before it's sent, which the app hasn't heard yet: the server says so.
    await council('POST', 'bank/moves', { requestId: server.rid(), action: 'remove', item: 'Amber', count: 1, locationId: vault });
    await form.getByRole('button', { name: 'Request' }).click();
    await expect(form.getByRole('alert')).toContainText('only has 1 Amber');
    await form.getByLabel('How many').fill('1');
    await form.getByRole('button', { name: 'Request' }).click();
    await expect(card(page).locator('.row')).toContainText('1× Amber');
  });

  test('a new request shows up by itself', async ({ page }) => {
    const server = pretendServer();
    await stock(server, { Wool: 5 });
    await withServer(page, server);
    await signInAs(page, 'Council');
    await openGuildTool(page, 'Bank Requests');
    await expect(card(page)).toContainText('No open requests');
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await vet('POST', 'requests', { requestId: server.rid(), item: 'Wool', count: 2 });
    await checkIn(page);
    await expect(card(page).locator('.row')).toContainText('2× Wool');
  });
});

test.describe('the bank ledger', () => {
  const card = (page: Page) => page.locator('app-guild-bank-card');
  const row = (page: Page, item: string) => card(page).getByRole('article', { name: item, exact: true });
  const names = (page: Page) => card(page).locator('.it .txt > .what');
  const tip = (page: Page) => page.locator('app-item-tip-layer app-item-card');
  const form = (page: Page) => card(page).getByRole('form', { name: 'Bank entry' });
  const editor = (page: Page) => page.locator('dialog.item-editor');
  const num = (page: Page, label: string) => editor(page).locator('label', { has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) }).locator('input');

  const WTC = [
    { name: 'Robe of Insight', slots: ['chest'], stats: { ac: 6, int: 4, wis: 3 }, classes: ['Wizard'], races: [], flags: ['MAGIC'], weight: 2 },
    { name: 'Oracle Vest', slots: ['chest'], stats: { ac: 9, wis: 7 }, classes: [], races: [], flags: [] },
    { name: 'Deacon Ring', slots: ['finger'], stats: { wis: 5, int: 1 }, classes: [], races: [], flags: ['NO DROP'] },
    { name: 'Steel Maul', slots: ['primary'], stats: { damage: 26, delay: 50 }, skill: 'BLG 2H', classes: ['Fighter'], races: [], flags: [] },
    { name: 'Oracle Cap', slots: ['head'], stats: { wis: 2 }, classes: [], races: [], flags: [] },
    { name: 'Iron Ore', slots: [], stats: {}, drops: [{ npc: 'Iron Vein', zone: 'Glass Flats' }] },
  ];

  async function setup(page: Page, rank: string) {
    const server = pretendServer();
    server.d1.db.exec(updateSql(new Map(), collectItems({ auctions: {}, ea: {}, wtc: { items: WTC } })).sql.join('\n'));
    const council = await someoneElse(server, 'Council', 'role-council');
    const place = async (name: string): Promise<string> => (await council('POST', 'bank/locations', { name })).body.id;
    const vault = await place('Vault');
    const mule = await place('Mule');
    const put = (item: string, count: number, locationId: string) => council('POST', 'bank/moves', { requestId: server.rid(), action: 'add', item, count, locationId });
    for (const [item, count, at] of [['Robe of Insight', 1, vault], ['Oracle Vest', 2, mule], ['Deacon Ring', 1, vault], ['Deacon Ring', 3, mule], ['Steel Maul', 1, vault], ['Iron Ore', 40, mule], ['Mystery Orb', 1, vault]] as const) await put(item, count, at);
    await withServer(page, server);
    await signInAs(page, rank);
    await openGuildTool(page, 'Guild Bank');
    await expect(names(page)).toHaveCount(6);
    return { server, council, put, vault, mule };
  }

  test('find things by what they are: words, filters, and sorted by the stat', async ({ page }) => {
    await setup(page, 'Member');
    await expect(names(page)).toHaveText(['Deacon Ring', 'Iron Ore', 'Mystery Orb', 'Oracle Vest', 'Robe of Insight', 'Steel Maul']);
    await expect(row(page, 'Robe of Insight').locator('.mini')).toHaveText('Chest · AC 6 · INT +4 · WIS +3');
    await expect(row(page, 'Deacon Ring').locator('.spot')).toHaveText(['Mule 3', 'Vault 1']);
    await expect(card(page).locator('.foot')).toContainText('6 items · 49 in all');
    await expect(card(page).locator('.foot .last')).toContainText('Last entry: Council, +1 Mystery Orb');

    // Every item with wisdom, the most first; the other way round; by name.
    const search = card(page).getByLabel('Search the bank');
    await search.fill('all items with wisdom');
    await expect(names(page)).toHaveText(['Oracle Vest', 'Deacon Ring', 'Robe of Insight']);
    await expect(card(page).locator('.meaning')).toHaveText('Showing: has WIS');
    await expect(row(page, 'Oracle Vest').locator('.num.sorted')).toHaveText('+7');
    await card(page).getByRole('button', { name: /^WIS/ }).click();
    await expect(names(page)).toHaveText(['Robe of Insight', 'Deacon Ring', 'Oracle Vest']);
    await card(page).getByRole('button', { name: /^Item/ }).click();
    await expect(names(page)).toHaveText(['Deacon Ring', 'Oracle Vest', 'Robe of Insight']);
    // Chest items with intellect; and nothing.
    await card(page).getByRole('button', { name: 'Clear' }).click();
    await search.fill('chest items with intellect');
    await expect(names(page)).toHaveText(['Robe of Insight']);
    await search.fill('chest charisma');
    await expect(card(page)).toContainText('Nothing matches');
    await card(page).getByRole('button', { name: 'Show everything' }).click();
    await expect(names(page)).toHaveCount(6);

    // The same with the lists, plus a least amount, plus who can use it.
    await card(page).getByLabel('Slot').selectOption('Chest (2)');
    await expect(names(page)).toHaveCount(2);
    await card(page).getByLabel('Has a stat').selectOption('WIS');
    await expect(names(page)).toHaveText(['Oracle Vest', 'Robe of Insight']); // sorted by it
    await card(page).getByLabel('Least WIS').fill('5');
    await expect(names(page)).toHaveText(['Oracle Vest']);
    await card(page).getByLabel('Least WIS').fill('');
    await card(page).getByLabel('Has a stat').selectOption('INT');
    await expect(names(page)).toHaveText(['Robe of Insight']);
    await expect(row(page, 'Robe of Insight').locator('.cells > .num')).toHaveText(['+3', '+4', '1']);
    await card(page).getByLabel('Stop filtering by INT').click();
    await card(page).getByLabel('Usable by').selectOption('Fighter');
    await expect(names(page)).toHaveText(['Oracle Vest']);
    await card(page).getByRole('button', { name: 'Clear' }).click();
    await card(page).getByLabel('Slot').selectOption('Not worn (2)');
    await expect(names(page)).toHaveText(['Iron Ore', 'Mystery Orb']);
    await card(page).getByRole('button', { name: 'Clear' }).click();
    await card(page).getByRole('button', { name: /^Qty/ }).click();
    await expect(names(page).first()).toHaveText('Iron Ore');
  });

  test('where things are: a location at a time, or all of them side by side; cards and details', async ({ page }) => {
    const { put, vault } = await setup(page, 'Member');
    const shelf = (name: string) => card(page).locator('.shelves button', { hasText: name });
    await expect(card(page).locator('.shelves button')).toHaveText(['Everywhere', 'Mule 3', 'Vault 4']);
    await shelf('Mule').click();
    await expect(names(page)).toHaveText(['Deacon Ring', 'Iron Ore', 'Oracle Vest']);
    await expect(row(page, 'Deacon Ring').locator('.price')).toHaveText('3');
    // The counts are of what's being looked for.
    await card(page).getByLabel('Search the bank').fill('wis');
    await expect(card(page).locator('.shelves button')).toHaveText(['Everywhere', 'Mule 2', 'Vault 2']);
    await card(page).getByRole('button', { name: 'Clear' }).click();
    await card(page).getByLabel('Group by').selectOption('By location');
    await expect(card(page).locator('h4')).toHaveText(['Mule 3 items · 45 in all', 'Vault 4 items · 4 in all']);
    await card(page).getByLabel('Group by').selectOption('By slot');
    await expect(card(page).locator('h4').first()).toContainText('Chest');
    await card(page).getByLabel('Group by').selectOption('One list');

    await row(page, 'Robe of Insight').locator('.who').hover();
    await expect(tip(page)).toContainText('Robe of Insight');
    await expect(tip(page).locator('.via')).toHaveText('Details: Worth the Camp');
    await page.mouse.move(5, 990);
    await row(page, 'Mystery Orb').locator('.who').hover();
    await expect(tip(page)).toContainText('No item data available');
    await page.mouse.move(5, 990);
    // Members can't change it, and can ask for it.
    await row(page, 'Robe of Insight').locator('.who').click();
    await expect(row(page, 'Robe of Insight').getByRole('button', { name: /Add|Take|Move|stats/ })).toHaveCount(0);
    await row(page, 'Robe of Insight').getByRole('button', { name: 'History' }).click();
    await expect(card(page).locator('.row')).toHaveCount(1);
    await expect(card(page).locator('.row')).toContainText('+1 Robe of Insight');
    await expect(card(page).locator('.ledger h4')).toHaveCount(1); // the day
    await card(page).getByRole('button', { name: 'Inventory' }).click();
    await expect(names(page)).toHaveCount(6);
    // It follows what others do.
    await put('Robe of Insight', 4, vault);
    await checkIn(page);
    await expect(row(page, 'Robe of Insight').locator('.price')).toHaveText('5');
  });

  test('entering: looked up as you type, with its stats; ones nobody knows can be made', async ({ page }) => {
    const { council, server } = await setup(page, 'Captain');
    await card(page).getByRole('button', { name: '＋ Entry' }).click();
    const item = form(page).getByLabel('Item', { exact: true });
    await item.fill('orac');
    const choices = form(page).locator('.choices button');
    await expect(choices.locator('.what')).toHaveText(['Oracle Vest', 'Oracle Cap']); // what the guild has comes first
    await expect(choices.last().locator('.mini')).toHaveText('Head · WIS +2');
    await choices.last().hover();
    await expect(tip(page)).toContainText('Oracle Cap');
    await choices.last().click();
    await expect(item).toHaveValue('Oracle Cap');
    await expect(choices).toHaveCount(0);
    await expect(form(page).locator('.known')).toContainText('Head · WIS +2');
    await form(page).getByRole('button', { name: 'Save' }).click();
    await expect(row(page, 'Oracle Cap').locator('.mini')).toHaveText('Head · WIS +2');

    // Taking out offers only what's there.
    await card(page).getByRole('button', { name: '＋ Entry' }).click();
    await form(page).getByRole('button', { name: 'Take out' }).click();
    await form(page).getByLabel('From').selectOption('Mule');
    await expect(choices.locator('.what')).toHaveText(['Deacon Ring', 'Iron Ore', 'Oracle Cap', 'Oracle Vest']);
    await item.fill('iron');
    await item.press('Enter'); // picks it, rather than saving half a name
    await expect(item).toHaveValue('Iron Ore');
    await form(page).getByRole('button', { name: 'Cancel' }).click();

    // Nobody knows it: make it, as in the Gear Planner.
    await card(page).getByRole('button', { name: '＋ Entry' }).click();
    await item.fill('Bone Crown');
    await expect(form(page).locator('.known')).toContainText("isn't in the item databases");
    await form(page).getByRole('button', { name: 'Create it' }).click();
    await expect(editor(page).locator('h3')).toHaveText('🛠 Demo Guild item');
    await expect(editor(page).locator('.name-box')).toHaveValue('Bone Crown');
    await editor(page).getByRole('button', { name: 'Choose icon' }).click();
    await editor(page).locator('.grid button').first().click();
    await editor(page).locator('.chip', { hasText: /^Head$/ }).click();
    await num(page, 'WIS').fill('9');
    await editor(page).getByPlaceholder('e.g. Grimfang, Fallen Pass').fill('Grimfang');
    await expect(editor(page).locator('app-item-card .attrs').first()).toContainText(/WIS\s*\+9/);
    await editor(page).getByRole('button', { name: 'Add item' }).click();
    await expect(editor(page)).toBeHidden();
    await expect(form(page).locator('.known')).toContainText('Head · WIS +9');
    await form(page).getByRole('button', { name: 'Save' }).click();
    await expect(row(page, 'Bone Crown').locator('.mini')).toHaveText('Head · WIS +9');
    await card(page).getByLabel('Search the bank').fill('head wis');
    await expect(names(page)).toHaveText(['Bone Crown', 'Oracle Cap']);
    await card(page).getByRole('button', { name: 'Clear' }).click();
    // It's the guild's, not in this browser or your own items.
    const state = await savedState(page);
    expect(state.customItems).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('Bone Crown');
    expect((await council('GET', 'bank')).body.items.find((i: any) => i.item === 'Bone Crown').editedBy).toBe('Pretend Captain');
    void server;
  });

  test('entering and correcting stats, going back, and two officers at once', async ({ page }) => {
    const { council } = await setup(page, 'Council');
    const open = async (item: string, button: RegExp) => {
      // It may still be open from before: the list is drawn first, then this asks.
      const who = row(page, item).locator('.who');
      if ((await who.getAttribute('aria-expanded')) === 'false') await who.click();
      await row(page, item).getByRole('button', { name: button }).click();
      await expect(editor(page)).toBeVisible();
    };
    await row(page, 'Mystery Orb').locator('.who').click();
    await expect(row(page, 'Mystery Orb')).toContainText('No stats on record');
    await open('Mystery Orb', /Enter its stats/);
    await expect(editor(page).locator('.name-box')).toHaveAttribute('readonly', '');
    await num(page, 'WIS').fill('12');
    await editor(page).getByRole('button', { name: 'Save' }).click();
    await expect(row(page, 'Mystery Orb').locator('.mini')).toHaveText('WIS +12');
    await expect(row(page, 'Mystery Orb')).toContainText('Stats entered by Pretend Council');

    // A known one: what's entered replaces its stats, and the rest stays.
    await open('Robe of Insight', /Edit stats/);
    await expect(num(page, 'INT')).toHaveValue('4');
    await num(page, 'INT').fill('6');
    await editor(page).getByRole('button', { name: 'Save' }).click();
    await expect(row(page, 'Robe of Insight').locator('.mini')).toHaveText('Chest · AC 6 · INT +6 · WIS +3');
    await card(page).getByLabel('Usable by').selectOption('Fighter');
    await expect(row(page, 'Robe of Insight')).toHaveCount(0); // still for wizards
    await card(page).getByRole('button', { name: 'Clear' }).click();

    // Someone else changes it while it's open.
    await open('Robe of Insight', /Edit stats/);
    await council('POST', 'bank/items', { item: 'Robe of Insight', version: 1, facts: { slots: ['chest'], stats: { int: 8 } } });
    await num(page, 'INT').fill('1');
    await editor(page).getByRole('button', { name: 'Save' }).click();
    await expect(editor(page).getByRole('alert')).toContainText('changed this item in the meantime');
    await editor(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(row(page, 'Robe of Insight').locator('.mini')).toHaveText('Chest · INT +8');
    await open('Robe of Insight', /Edit stats/);
    await editor(page).getByRole('button', { name: "Use the database's" }).click();
    await expect(editor(page)).toBeHidden();
    await expect(row(page, 'Robe of Insight').locator('.mini')).toHaveText('Chest · AC 6 · INT +4 · WIS +3');
  });

  test('nothing spills out of the panel, narrow or wide', async ({ page }) => {
    const { put, vault, council } = await setup(page, 'Council');
    await put('A'.repeat(80), 123456, vault);
    await council('POST', 'bank/locations', { name: 'L'.repeat(60) });
    const state = await savedState(page);
    for (const w of [18, 24, 34, 48]) {
      await loadState(page, { ...state, guildPanels: { bank: { shown: true, w, h: 32, x: 0, y: 0 } } });
      await expect(names(page)).toHaveCount(7);
      await card(page).getByLabel('Has a stat').selectOption('WIS');
      await card(page).getByLabel('Has a stat').selectOption('INT');
      await card(page).getByLabel('Stop filtering by INT').click();
      await card(page).getByLabel('Stop filtering by WIS').click();
      await row(page, 'Deacon Ring').locator('.who').click();
      const spills = () =>
        card(page).locator('.card').evaluate((el) => {
          const box = el.getBoundingClientRect();
          return [...el.querySelectorAll('button, input, select, .num, .spot, .foot span')].filter((x) => x.checkVisibility() && x.getBoundingClientRect().right > box.right + 0.5).map((x) => `${x.className} ${x.textContent}`);
        });
      expect(await spills(), String(w)).toEqual([]);
      await card(page).getByRole('button', { name: '＋ Entry' }).click();
      await expect(form(page)).toBeVisible();
      expect(await spills(), String(w)).toEqual([]);
    }
  });
});

test.describe('crafters', () => {
  const card = (page: Page) => page.locator('app-guild-crafters-card');

  test('add your character, its skills and something it makes; find it; make a checklist', async ({ page }) => {
    const server = pretendServer();
    server.d1.db
      .prepare('INSERT INTO known_items (key, name, label, card) VALUES (?, ?, ?, ?)')
      .run('tarnished dagger', 'Tarnished Dagger', '', JSON.stringify({ from: 'wtc', recipes: [{ skill: 'Smithing', trivial: 20, station: 'Anvil', makes: 1, items: [{ name: 'Rusty Dagger', qty: 1 }, { name: 'Sharpening Stone', qty: 2 }] }] }));
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Guild Crafters');
    await expect(card(page)).toContainText('No crafters yet');
    await card(page).getByRole('button', { name: '＋ Crafter' }).click();
    const form = card(page).getByRole('form', { name: 'Crafter' });
    await expect(form.getByLabel('Member')).toHaveCount(0); // only for officers
    await form.getByLabel('Character').fill('Forgehand');
    await form.getByLabel('Skill', { exact: true }).fill('Smithing');
    await form.getByLabel('Smithing level').fill('120');
    await form.getByRole('button', { name: '＋ Item' }).click();
    await form.getByLabel('Item', { exact: true }).fill('Tarnished Dagger');
    await form.getByLabel('Item', { exact: true }).blur();
    // Its recipe comes from the item databases.
    await expect(form.getByLabel('Materials for Tarnished Dagger')).toHaveValue('1x Rusty Dagger\n2x Sharpening Stone');
    await form.getByRole('button', { name: 'Save' }).click();

    const row = card(page).locator('.row');
    await expect(row).toContainText('Forgehand · Pretend Member');
    await expect(row.locator('.chip')).toHaveText('Smithing 120');
    await expect(row.locator('.made')).toContainText('Smithing 20');
    await expect(row.locator('.recipe')).toHaveText('1× Rusty Dagger, 2× Sharpening Stone');
    await card(page).getByLabel('Find an item, skill or name').fill('tarnished');
    await expect(row).toHaveCount(1);
    await card(page).getByLabel('Find an item, skill or name').fill('tailoring');
    await expect(card(page)).toContainText('Nobody matches');
    await card(page).getByLabel('Find an item, skill or name').fill('');
    await row.getByLabel('Checklist for Tarnished Dagger').click();
    await expect(page.locator('app-note-card .items li')).toHaveCount(2);
    await expect(page.locator('app-note-card .items li').last()).toContainText('Sharpening Stone');
  });

  test('members change only their own; officers anyone’s, and can enter someone not here yet', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await vet('POST', 'crafters', { requestId: server.rid(), name: 'Needle', skills: [{ skill: 'Tailoring', level: 90 }] });
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Guild Crafters');
    await expect(card(page).locator('.row')).toContainText('Needle');
    await expect(card(page).getByLabel('Edit Needle')).toHaveCount(0);
    await signOut(page);
    await signInAs(page, 'Captain');
    await card(page).getByLabel('Edit Needle').click();
    await card(page).getByLabel('Tailoring level').fill('95');
    await card(page).getByRole('button', { name: 'Save' }).click();
    await expect(card(page).locator('.chip')).toHaveText('Tailoring 95');
    await card(page).getByRole('button', { name: '＋ Crafter' }).click();
    await card(page).getByLabel('Character').fill('Absent');
    await card(page).getByLabel('Member').selectOption({ label: 'Nobody here yet' });
    await card(page).getByRole('button', { name: 'Save' }).click();
    await expect(card(page).locator('.row', { hasText: 'Absent' })).toBeVisible();
    // Best first when a skill is picked.
    await vet('POST', 'crafters', { requestId: server.rid(), name: 'Better', skills: [{ skill: 'Tailoring', level: 200 }] });
    await checkIn(page);
    await card(page).getByLabel('Skill', { exact: true }).selectOption('Tailoring');
    await expect(card(page).locator('.row .what').filter({ hasText: /Better|Needle/ })).toHaveText([/Better/, /Needle/]);
  });
});

test.describe('naughty and nice', () => {
  const card = (page: Page) => page.locator('app-guild-players-card');
  const entry = (page: Page, name: string) => card(page).getByRole('article', { name, exact: true });
  const form = (page: Page) => card(page).getByRole('form', { name: 'Entry' });
  const put = (server: ReturnType<typeof pretendServer>, who: Awaited<ReturnType<typeof someoneElse>>, name: string, list: string, reason: string) =>
    who('POST', 'players', { requestId: server.rid(), name, list, reason }).then((r) => r.body);

  test('anyone adds: it shows at once as not reviewed, until a Captain approves it', async ({ page }) => {
    const server = pretendServer();
    const council = await someoneElse(server, 'Council', 'role-council');
    await put(server, council, 'Goodhealer', 'nice', 'Great heals');
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Naughty & Nice');
    await expect(entry(page, 'Goodhealer').locator('.pill')).toHaveCount(0); // the Council's own
    const box = card(page).getByLabel('Check or add a name');
    await box.fill('Grabby');
    await expect(card(page).locator('.status')).toContainText("Grabby isn't on any list");
    await card(page).locator('.status').getByRole('button', { name: 'Naughty' }).click();
    await expect(form(page).getByLabel('Player')).toHaveValue('Grabby');
    await form(page).getByRole('button', { name: 'Add' }).click();
    await expect(form(page).getByRole('alert')).toContainText('Say why');
    await form(page).getByLabel('Why?').fill('Took the loot and left');
    await form(page).getByRole('button', { name: 'Add' }).click();
    await expect(entry(page, 'Grabby')).toContainText('Took the loot and left');
    await expect(card(page).locator('section', { hasText: '😈' }).getByRole('article')).toHaveCount(1);
    const pill = entry(page, 'Grabby').locator('.pill');
    await expect(pill).toHaveText('Not reviewed');
    await expect(pill).toHaveAttribute('title', /a Captain or Council member needs to review and approve/);
    await expect(entry(page, 'Grabby').getByRole('button', { name: /Approve/ })).toHaveCount(0);
    await expect(card(page).getByRole('button', { name: /To review/ })).toHaveCount(0);
    // Checking a name, however it's typed.
    await box.fill('  grabBY ');
    await expect(card(page).locator('.status')).toContainText('Grabby is on the Naughty list (not reviewed)');

    await signOut(page);
    await signInAs(page, 'Captain');
    await page.locator('.guild-btn').click();
    await expect(guildTool(page, 'Naughty & Nice').locator('.count')).toHaveText('1');
    await expect(guildTool(page, 'Naughty & Nice').locator('.count')).toHaveAttribute('title', '1 to review');
    await page.keyboard.press('Escape');
    await card(page).getByRole('button', { name: 'To review 1' }).click();
    await expect(card(page).getByRole('article')).toHaveCount(1);
    await card(page).getByRole('button', { name: 'Approve Grabby' }).click();
    await expect(card(page)).toContainText('Nothing left to review');
    await card(page).getByRole('button', { name: 'All', exact: true }).click();
    await expect(entry(page, 'Grabby').locator('.pill')).toHaveCount(0);
    await entry(page, 'Grabby').locator('.who').click();
    await expect(entry(page, 'Grabby')).toContainText('Approved by Pretend Captain');
    await page.locator('.guild-btn').click();
    await expect(guildTool(page, 'Naughty & Nice').locator('.count')).toHaveCount(0);
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('Grabby');
  });

  test('notes, changing your own, and what an officer sees of it', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    const council = await someoneElse(server, 'Council', 'role-council');
    await put(server, vet, 'Grabby', 'naughty', 'Took the loot');
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Naughty & Nice');
    const g = entry(page, 'Grabby');
    await g.locator('.who').click();
    await expect(g.getByRole('button', { name: /Edit|Remove|History/ })).toHaveCount(0); // someone else's
    await g.getByLabel('Add a note about Grabby').fill('Same here');
    await g.getByRole('button', { name: 'Add note' }).click();
    await expect(g.locator('.said')).toContainText('Pretend Member Same here');
    await expect(g.getByLabel('Add a note about Grabby')).toHaveValue('');
    await g.getByLabel('Remove the note by Pretend Member').click();
    await expect(g.locator('.said')).toHaveCount(0);

    // Your own, approved, then changed: reviewed again.
    await card(page).getByRole('button', { name: '＋ Add' }).click();
    await form(page).getByLabel('Player').fill('Helpful');
    await form(page).getByRole('button', { name: '😇 Nice' }).click();
    await form(page).getByLabel('Why?').fill('Gave me a ride');
    await form(page).getByRole('button', { name: 'Add' }).click();
    await expect(entry(page, 'Helpful')).toBeVisible();
    const id = (await council('GET', 'players')).body.find((p: any) => p.name === 'Helpful').id;
    await council('POST', `players/${id}/approve`, { version: 1 });
    await checkIn(page);
    const h = entry(page, 'Helpful');
    await expect(h.locator('.pill')).toHaveCount(0);
    await h.locator('.who').click();
    await h.getByRole('button', { name: 'Edit' }).click();
    await expect(form(page)).toContainText('has to be reviewed again');
    // The Council changes it first: you see theirs, and choose.
    await council('PATCH', `players/${id}`, { version: 1, reason: 'Gave everyone a ride' });
    await form(page).getByLabel('Why?').fill('Gave me two rides');
    await form(page).getByRole('button', { name: 'Save' }).click();
    await expect(form(page).getByRole('alert')).toContainText('in the meantime');
    await expect(form(page)).toContainText('It now says: 😇 Helpful: Gave everyone a ride');
    await form(page).getByRole('button', { name: 'Save mine instead' }).click();
    await expect(h).toContainText('Gave me two rides');
    await expect(h.locator('.pill')).toBeVisible();

    await signOut(page);
    await signInAs(page, 'Council');
    await entry(page, 'Helpful').locator('.who').click();
    await entry(page, 'Helpful').getByRole('button', { name: 'History' }).click();
    await expect(entry(page, 'Helpful').locator('.changes li')).toHaveText([/^Changed by Pretend Member, .*It was 😇 Helpful: Gave everyone a ride$/, /^Changed by Council, /, /^Approved by Council, /, /^Added by Pretend Member, /]);
    await entry(page, 'Grabby').locator('.who').click();
    await entry(page, 'Grabby').getByRole('button', { name: 'Remove' }).click();
    await page.locator('app-confirm-dialog').first().getByRole('button', { name: 'Remove' }).click();
    await expect(entry(page, 'Grabby')).toHaveCount(0);
  });

  test('your own lists stay yours: copy to them, and they tell you what the guild says', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await put(server, vet, 'Grabby', 'naughty', 'Took the loot');
    const asked: string[] = [];
    page.on('request', (r) => new URL(r.url()).pathname.endsWith('/players') && asked.push(r.method()));
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openTool(page, 'Nice list');
    const own = page.locator('app-player-list-card');
    await page.waitForTimeout(400);
    expect(asked).toEqual([]); // only once a name is checked
    await own.getByPlaceholder('Check or add a name…').fill('grabby');
    await expect(own.locator('.status.guild')).toContainText("On Demo Guild's Naughty list: Took the loot");
    await expect(own.locator('.status.guild .pill')).toHaveText('Not reviewed');
    await own.getByPlaceholder('Check or add a name…').fill('someone else');
    await expect(own.locator('.status.guild')).toHaveCount(0);
    // You have them down as nice: it asks before moving them.
    await own.getByPlaceholder('Check or add a name…').fill('Grabby');
    await page.keyboard.press('Enter');
    await openGuildTool(page, 'Naughty & Nice');
    await entry(page, 'Grabby').locator('.who').click();
    await entry(page, 'Grabby').getByRole('button', { name: 'Copy to mine' }).click();
    const ask = page.locator('app-confirm-dialog').first();
    await expect(ask).toContainText('on your own Nice list');
    await ask.getByRole('button', { name: 'Move' }).click();
    await expect(entry(page, 'Grabby').getByRole('button', { name: 'On mine' })).toBeDisabled();
    await expect.poll(async () => (await savedState(page)).players.naughty.map((p: any) => [p.name, p.note])).toEqual([['Grabby', 'Took the loot']]);
    // Signed out, the guild's lists are gone; yours aren't.
    await signOut(page);
    await expect(card(page)).toHaveCount(0);
    await own.getByPlaceholder('Check or add a name…').fill('Grabby');
    await expect(own.locator('.status')).toContainText('Naughty list');
    await expect(own.locator('.status.guild')).toHaveCount(0);
  });

  test('the banned list: everyone sees it, Captains and Council change it', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await put(server, vet, 'Grabby', 'naughty', 'Took the loot');
    await withServer(page, server);
    await signInAs(page, 'Captain');
    await openGuildTool(page, 'Naughty & Nice');
    const banned = card(page).locator('section[data-list=banned]');
    await expect(banned.locator('h4')).toContainText('⛔ Banned / Do not recruit');
    await card(page).getByRole('button', { name: '⛔ Banned 0' }).click();
    await card(page).getByRole('button', { name: '＋ Add' }).click();
    await expect(form(page).getByRole('button', { name: '⛔ Banned' })).toHaveAttribute('aria-pressed', 'true');
    await expect(form(page)).toContainText('Only a Captain or Council member can change it.');
    await form(page).getByLabel('Player').fill('Robber');
    await form(page).getByLabel('Why?').fill('Emptied the old bank');
    await form(page).getByRole('button', { name: 'Add' }).click();
    await expect(entry(page, 'Robber')).toContainText('Banned by Pretend Captain');
    // Someone's entry can be moved there.
    await card(page).getByRole('button', { name: 'All', exact: true }).click();
    await entry(page, 'Grabby').locator('.who').click();
    await entry(page, 'Grabby').getByRole('button', { name: 'Edit' }).click();
    await form(page).getByRole('button', { name: '⛔ Banned' }).click();
    await form(page).getByRole('button', { name: 'Save' }).click();
    await expect(banned.getByRole('article')).toHaveCount(2);
    await expect(entry(page, 'Grabby').locator('.pill')).toHaveCount(0);

    await signOut(page);
    await signInAs(page, 'Veteran');
    await card(page).getByRole('button', { name: '⛔ Banned 2' }).click();
    const r = entry(page, 'Robber');
    await expect(r).toContainText('Emptied the old bank');
    await r.locator('.who').click();
    await expect(r).toContainText('Only a Captain or Council member can change the Banned list.');
    await expect(r.getByRole('button', { name: /Edit|Remove|History|Add note|Approve/ })).toHaveCount(0);
    const box = card(page).getByLabel('Check or add a name');
    await box.fill('robber');
    await expect(card(page).locator('.status')).toContainText('⛔ Robber is on the Banned / Do not recruit list');
    await box.fill('Newcomer');
    await expect(card(page).locator('.status').getByRole('button')).toHaveText([/Naughty/, /Nice/]);
    await box.fill('');
    await card(page).getByRole('button', { name: '＋ Add' }).click();
    await expect(form(page).getByRole('group', { name: 'List' }).getByRole('button')).toHaveText([/Naughty/, /Nice/]);
    await form(page).getByRole('button', { name: 'Cancel' }).click();
    // Your own lists: they go on the Naughty one, which also says what the guild's does.
    await r.getByRole('button', { name: 'Copy to mine' }).click();
    await expect.poll(async () => (await savedState(page)).players.naughty.map((p: any) => [p.name, p.note])).toEqual([['Robber', 'Emptied the old bank']]);
    await openTool(page, 'Naughty list');
    const own = page.locator('app-player-list-card');
    await own.getByPlaceholder('Check or add a name…').fill('robber');
    await expect(own.locator('.status.guild')).toContainText("⛔ On Demo Guild's Banned / Do not recruit list: Emptied the old bank");
    // A Captain's change shows up.
    const captain = await someoneElse(server, 'Cap2', 'role-captain');
    const id = (await captain('GET', 'players?banned=1')).body.find((p: any) => p.name === 'Robber').id;
    await captain('DELETE', `players/${id}`);
    await checkIn(page);
    await expect(r).toHaveCount(0);
  });

  test('both lists fit side by side when it’s wide, and nothing spills when it’s narrow', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await put(server, vet, 'Grabby', 'naughty', 'Took the loot and then trained the whole group on the way out of the crypt');
    await put(server, vet, 'A'.repeat(60), 'nice', 'x'.repeat(200));
    const council = await someoneElse(server, 'Council', 'role-council');
    await put(server, council, 'Goodhealer', 'nice', 'Great heals');
    await put(server, council, 'Robber', 'banned', 'Emptied the old bank and left the guild the same evening');
    await withServer(page, server);
    await signInAs(page, 'Captain');
    const state = await savedState(page);
    for (const [w, sideBySide, all] of [[18, false, false], [36, true, false], [56, true, true]] as const) {
      await loadState(page, { ...state, guildPanels: { players: { shown: true, w, h: 26, x: 0, y: 0 } } });
      await expect(entry(page, 'Goodhealer')).toBeVisible();
      const [a, b, c] = await card(page).locator('section').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
      expect(a.top === b.top, String(w)).toBe(sideBySide);
      expect(b.top === c.top, String(w)).toBe(all);
      const spills = await card(page).locator('.card').evaluate((el) => {
        const box = el.getBoundingClientRect();
        return [...el.querySelectorAll('button, .pill, .why, input')].filter((x) => x.getBoundingClientRect().right > box.right + 0.5 && x.checkVisibility()).map((x) => x.className || x.textContent);
      });
      expect(spills).toEqual([]);
      await card(page).screenshot({ path: test.info().outputPath(`players-${w}.png`) });
    }
  });
});

test.describe('guild notes', () => {
  const card = (page: Page) => page.locator('app-guild-notes-card');
  const write = async (page: Page, title: string, body: string) => {
    await card(page).getByLabel('Title').fill(title);
    await card(page).getByLabel('Note', { exact: true }).last().fill(body);
    await card(page).getByRole('button', { name: 'Save' }).click();
  };

  test('everyone writes the guild’s notes; only Council sees the Council’s', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await signInAs(page, 'Council');
    await openGuildTool(page, 'Guild Notes');
    await card(page).getByRole('button', { name: '＋ Note' }).click();
    await card(page).getByLabel('Who can see it').selectOption('leaders');
    await write(page, 'Promotions', 'Secret');
    await expect(card(page).locator('.note-body')).toHaveText('Secret');
    await card(page).getByRole('button', { name: '‹ Notes' }).click();
    await card(page).getByRole('button', { name: '＋ Note' }).click();
    await write(page, 'Raid plan', 'Line one\nLine two');
    await card(page).getByRole('button', { name: '‹ Notes' }).click();
    await expect(card(page).locator('.note-row')).toHaveCount(2);

    for (const rank of ['Captain', 'Member']) {
      await signOut(page);
      await signInAs(page, rank);
      await expect(card(page).locator('.note-row')).toHaveCount(1);
      await expect(card(page)).not.toContainText('Promotions');
      await card(page).getByRole('button', { name: '＋ Note' }).click();
      await expect(card(page).getByLabel('Who can see it')).toHaveCount(0);
      await card(page).getByRole('button', { name: 'Cancel' }).click();
    }
    await card(page).locator('.note-row').click();
    await card(page).getByRole('button', { name: '✎ Edit' }).click();
    await write(page, 'Raid plan', 'Changed by a member');
    await expect(card(page).locator('.note-body')).toHaveText('Changed by a member');
    await card(page).getByRole('button', { name: 'History' }).click();
    await expect(card(page).locator('.row')).toHaveCount(2);
    await card(page).getByRole('button', { name: 'Restore' }).click();
    await expect(card(page).getByLabel('Note', { exact: true }).last()).toHaveValue('Line one\nLine two');
    // Nothing of it is kept in this browser.
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('Raid plan');
  });

  test('two people writing: you see theirs, choose, and nothing is lost', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    const n = (await vet('POST', 'notes', { requestId: server.rid(), scope: 'all', title: 'Plan', body: 'First' })).body;
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Guild Notes');
    await card(page).locator('.note-row').click();
    await card(page).getByRole('button', { name: '✎ Edit' }).click();
    await card(page).getByLabel('Note', { exact: true }).last().fill('Mine');
    await vet('PATCH', `notes/${n.id}`, { version: 1, body: 'Theirs' });
    await checkIn(page); // what you're writing isn't touched
    await expect(card(page).getByLabel('Note', { exact: true }).last()).toHaveValue('Mine');
    await card(page).getByRole('button', { name: 'Save' }).click();
    await expect(card(page).getByRole('alert')).toContainText('Vet changed this note');
    await expect(card(page).locator('.note-body')).toHaveText('Theirs');
    await card(page).getByRole('button', { name: 'Save mine instead' }).click();
    await expect(card(page).locator('.note-body')).toHaveText('Mine');
    expect((await vet('GET', `notes/${n.id}/history`)).body.map((v: any) => v.body)).toEqual(['Mine', 'Theirs', 'First']);
  });

  test('leaving with unsaved writing asks first', async ({ page }) => {
    await withServer(page, pretendServer());
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Guild Notes');
    await card(page).getByRole('button', { name: '＋ Note' }).click();
    await card(page).getByLabel('Title').fill('Half done');
    await card(page).getByRole('button', { name: 'Cancel' }).click();
    const ask = page.locator('app-confirm-dialog').first();
    await expect(ask).toContainText('Discard your changes?');
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(card(page).getByLabel('Title')).toHaveValue('Half done');
  });
});

test.describe('checking in', () => {
  test('only what changed is asked for again', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Guild Bank');
    await expect(page.locator('app-guild-bank-card')).toContainText('The bank is empty');
    await page.waitForTimeout(800);
    const asked: string[] = [];
    page.on('request', (r) => r.url().includes('/api/guilds/') && asked.push(new URL(r.url()).pathname.split('/').slice(4).join('/')));
    for (let i = 0; i < 3; i++) {
      await checkIn(page);
      await page.waitForTimeout(150);
    }
    expect([...new Set(asked)]).toEqual(['pulse']);
    const council = await someoneElse(server, 'Council', 'role-council');
    await council('POST', 'bank/locations', { name: 'Vault' });
    asked.length = 0;
    await checkIn(page);
    await expect.poll(() => asked.includes('bank')).toBe(true);
    expect(asked).not.toContain('sales');
  });
});
