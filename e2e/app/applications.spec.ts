import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { API, pretendServer, withServer } from '../support/guild';
import type { TestServer } from '../../server/test/support';

const one = (more: object = {}) => ({
  requestId: `apply-${Math.random().toString(36).slice(2)}`,
  character: 'Brightblade',
  className: 'Paladin',
  level: 23,
  age: null,
  times: ['weekend-evenings'],
  experience: 'beginner',
  why: 'Friendly people.\nAnd the knight.',
  comments: '',
  discord: '',
  ...more,
});

/** Someone outside the guild, applying from their own computer. */
const applies = (server: TestServer, more: object = {}) => server.send('POST', '/public/guilds/demo/apply', { host: API, body: one(more) });

async function review(page: Page, rank: string) {
  const server = pretendServer();
  await applies(server, { character: 'Brightblade', age: 41, discord: 'bright', comments: 'See you there!' });
  await applies(server, { character: 'Gloomfist', className: 'Monk', level: 7, experience: 'expert' });
  await withServer(page, server);
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto('/?guild=local&panel=applications');
  await page.getByRole('button', { name: `Pretend to be ${rank}` }).click();
  await expect(page.locator('.foot-bar')).toContainText('Signed in as');
  return server;
}

const app = (page: Page, name: string) => page.getByRole('listitem', { name });

test.describe('applying to join', () => {
  test('signed out: apply from the sign-in page, with what is missing said plainly', async ({ page }) => {
    const server = pretendServer();
    await withServer(page, server);
    await page.setViewportSize({ width: 1300, height: 950 });
    await page.goto('/?guild=local&panel=home');
    await expect(page.locator('.gate')).toContainText('Not in Demo Guild yet?');
    // The guild's own look and icon, before signing in.
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', 'guild/darkness/knight-icon.png');
    await expect(page.locator('.bar nav a')).toHaveText(['Apply to Join']);
    await page.getByRole('button', { name: '💌 Apply to join' }).click();
    await expect(page).toHaveURL(/\?guild=local&panel=apply$/);
    await expect(page.getByRole('heading', { name: 'Apply to join Demo Guild' })).toBeVisible();
    await expect(page.locator('form')).toContainText("We're not looking for the best players.");
    await expect(page.locator('form')).toContainText("We only ask so it's easier to get in touch with you. You don't need Discord to apply.");

    const send = page.getByRole('button', { name: '💌 Send my application' });
    await send.click();
    await expect(page.locator('.problem')).toHaveText("Please type your main character's name.");
    await page.getByLabel("Your main character's name").fill('Brightblade');
    await page.getByLabel('Their class').selectOption('Paladin');
    await page.getByLabel('Their level').fill('23');
    await send.click();
    await expect(page.locator('.problem')).toHaveText('Please pick at least one of when you usually play.');
    await page.getByText('Weekday late nights').click();
    await page.getByText('Weekend evenings').click();
    await page.getByText('Beginner').click();
    await page.getByLabel('Why do you want to join Demo Guild?').fill('Friendly people.\n\nAnd the knight.');
    await page.getByLabel('Your Discord name').fill('bright');
    await send.click();
    await expect(page.getByRole('heading', { name: 'Thank you, Brightblade!' })).toBeVisible();

    const row = server.d1.db.prepare('SELECT character, class_name, level, age, times, experience, why, discord, status FROM applications').all();
    expect(row).toEqual([{ character: 'Brightblade', class_name: 'Paladin', level: 23, age: null, times: '["weekday-nights","weekend-evenings"]', experience: 'beginner', why: 'Friendly people.\n\nAnd the knight.', discord: 'bright', status: 'new' }]);
  });

  test("from the board's menu too", async ({ page }) => {
    await withServer(page, pretendServer());
    await page.goto('/?guild=local');
    await page.getByTitle('Menu', { exact: true }).click();
    const link = page.getByRole('link', { name: '💌 Apply to join the guild ↗' });
    expect(new URL(await link.evaluate((e) => (e as HTMLAnchorElement).href)).search).toBe('?guild=local&panel=apply');
  });
});

test.describe('reviewing applications', () => {
  test('members never see them', async ({ page }) => {
    await review(page, 'Member');
    await expect(page.locator('.gate')).toHaveCount(1);
    await expect(page.locator('.bar nav a')).not.toContainText(['Admin']);
  });

  test('a Captain accepts one, who then joins; declines the other; and can open it again', async ({ page }) => {
    await review(page, 'Captain');
    await expect(page.locator('.bar nav a', { hasText: 'Admin' }).locator('.badge')).toHaveText('2');
    const bright = app(page, 'Brightblade');
    await expect(bright).toContainText('Level 23 Paladin');
    await expect(bright).toContainText('Weekend evenings');
    await expect(bright).toContainText('Beginner');
    await expect(bright).toContainText('41');
    await expect(bright.locator('.words').first()).toHaveText('Friendly people.\nAnd the knight.');
    await expect(bright).toContainText('See you there!');
    await expect(app(page, 'Gloomfist')).toContainText('(not given)');

    await bright.getByRole('button', { name: '✓ Accept: invite them' }).click();
    await expect(page.locator('.toast:popover-open')).toContainText('Brightblade: Accepted.');
    await expect(app(page, 'Brightblade')).toHaveCount(0);
    // Still waiting, until they're in.
    await expect(page.locator('.bar nav a', { hasText: 'Admin' }).locator('.badge')).toHaveText('2');
    await page.getByRole('button', { name: /To invite/ }).click();
    await expect(bright.locator('.state')).toHaveText('Accepted · to invite');
    await bright.getByRole('button', { name: '✓ They’ve joined' }).click();
    await expect(page.locator('.nothing')).toContainText('Nobody is waiting for an invite.');

    await page.getByRole('button', { name: /^New/ }).click();
    await app(page, 'Gloomfist').getByRole('button', { name: '✕ Decline' }).click();
    await expect(page.locator('.nothing')).toContainText('No new applications.');
    await expect(page.locator('.bar nav a', { hasText: 'Admin' }).locator('.badge')).toHaveCount(0);

    await page.getByRole('button', { name: 'Done' }).click();
    await expect(app(page, 'Brightblade').locator('.state')).toHaveText('Joined');
    await expect(app(page, 'Brightblade')).toContainText('Accepted by Pretend Captain');
    await expect(app(page, 'Gloomfist').locator('.state')).toHaveText('Declined');
    await app(page, 'Gloomfist').getByRole('button', { name: 'Open it again' }).click();
    await page.getByRole('button', { name: /^New/ }).click();
    await expect(app(page, 'Gloomfist')).toBeVisible();
  });

  test('accepted but never joined: closed as declined, and says so', async ({ page }) => {
    await review(page, 'Council');
    await app(page, 'Gloomfist').getByRole('button', { name: '✓ Accept: invite them' }).click();
    await page.getByRole('button', { name: /To invite/ }).click();
    await app(page, 'Gloomfist').getByRole('button', { name: '✕ They never joined' }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(app(page, 'Gloomfist').locator('.state')).toHaveText('Never joined');
  });

  test('the front page says when some are waiting', async ({ page }) => {
    const server = await review(page, 'Captain');
    void server;
    await page.locator('.bar .who').click();
    await expect(page.getByRole('region', { name: 'Waiting' })).toContainText('2 applications to join are waiting for you');
  });

  test('on the board: the panel opens one and answers it', async ({ page }) => {
    const server = pretendServer();
    await applies(server, { character: 'Brightblade' });
    await withServer(page, server);
    const res = await server.send('POST', '/auth/dev', { host: API, body: { name: 'Cap', guild: 'demo', roles: ['role-captain'] } });
    const { token } = (await res.json()) as { token: string };
    await page.addInitScript((t) => localStorage.setItem('mnm-assistant.guild', t), token);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/?guild=local');
    await page.locator('.guild-btn').click();
    await page.getByRole('button', { name: /Applications/ }).first().click();
    const card = page.locator('app-guild-applications-card');
    await card.getByText('Brightblade').click();
    await expect(card.locator('.words')).toHaveText('Friendly people.\nAnd the knight.');
    await card.getByRole('button', { name: '✓ Accept: invite them' }).click();
    await expect(card.locator('.empty')).toContainText('No new applications.');
    await card.getByRole('button', { name: /To invite/ }).click();
    await expect(card.locator('.tag')).toHaveText('Accepted · to invite');
  });
});

test.describe('the Admin page', () => {
  test('the Council switches between applications and sign-in links; each has its own address', async ({ page }) => {
    await review(page, 'Council');
    await expect(page.getByRole('heading', { name: 'Applications', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: /📝 Applications/ }).locator('.count')).toHaveText('2');
    await page.getByRole('button', { name: '🔗 Sign-in Links' }).click();
    await expect(page.getByRole('heading', { name: 'Sign-in Links', level: 1 })).toBeVisible();
    await expect(page).toHaveURL(/panel=links$/);
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Applications', level: 1 })).toBeVisible();
    // Home is the guild's name along the top.
    await expect(page.locator('.bar nav a')).not.toContainText(['Home']);
    await page.locator('.bar .who').click();
    await expect(page).toHaveURL(/panel=home$/);
    await expect(page.locator('.bar .who')).toHaveAttribute('aria-current', 'page');
  });
});
