import type { Page } from '@playwright/test';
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
    await expect(form.getByLabel('Item')).toHaveValue('Silk');
    await expect(form).toContainText('10 in the bank');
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
    await vet('POST', 'requests', { requestId: server.rid(), item: 'Wool', count: 1 });
    await withServer(page, server);
    await signInAs(page, 'Member');
    await openGuildTool(page, 'Bank Requests');
    await expect(card(page)).toContainText('No open requests');
    await card(page).getByRole('button', { name: '＋ Request' }).click();
    await card(page).getByRole('form').getByLabel('Item').fill('Silk');
    await card(page).getByRole('form').getByRole('button', { name: 'Request' }).click();
    await card(page).locator('.row').getByRole('button', { name: 'Cancel' }).click();
    await expect(card(page)).toContainText('No open requests');
  });

  test('a new request shows up by itself', async ({ page }) => {
    const server = pretendServer();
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
    await expect(card(page).locator('.status')).toContainText("Grabby isn't on either list");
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
    page.on('request', (r) => r.url().endsWith('/players') && asked.push(r.method()));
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

  test('both lists fit side by side when it’s wide, and nothing spills when it’s narrow', async ({ page }) => {
    const server = pretendServer();
    const vet = await someoneElse(server, 'Vet', 'role-veteran');
    await put(server, vet, 'Grabby', 'naughty', 'Took the loot and then trained the whole group on the way out of the crypt');
    await put(server, vet, 'A'.repeat(60), 'nice', 'x'.repeat(200));
    const council = await someoneElse(server, 'Council', 'role-council');
    await put(server, council, 'Goodhealer', 'nice', 'Great heals');
    await withServer(page, server);
    await signInAs(page, 'Captain');
    const state = await savedState(page);
    for (const [w, sideBySide] of [[18, false], [36, true]] as const) {
      await loadState(page, { ...state, guildPanels: { players: { shown: true, w, h: 26, x: 0, y: 0 } } });
      await expect(entry(page, 'Goodhealer')).toBeVisible();
      const [a, b] = await card(page).locator('section').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
      expect(a.top === b.top, String(w)).toBe(sideBySide);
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
