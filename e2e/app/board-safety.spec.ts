import { readFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { STORAGE_KEY, addPanel, addTimer, expect, loadState, savedState, test } from '../support/fixtures';

/** The board again, in another tab of the same browser. */
async function secondBoard(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ status: 204, body: '' }));
  await page.goto('/');
  await page.locator('app-root header').waitFor();
  return page;
}

const asleep = (page: Page) => page.getByRole('dialog', { name: 'Your board is open in another tab' });

test.describe('the board in two tabs', () => {
  test('the one opened last has it; the other stops, says so, and can take it back', async ({ page, context }) => {
    await addTimer(page, 5);
    const second = await secondBoard(context);
    await expect(second.locator('app-timer-card')).toHaveCount(1); // what the first saved
    await expect(asleep(page)).toBeVisible();
    await expect(asleep(second)).toHaveCount(0);
    // Nothing can be changed behind it, nor is it got rid of with Escape.
    await page.bringToFront();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(asleep(page)).toBeVisible();
    expect(await page.locator('.add-btn').click({ timeout: 800 }).then(() => 'clicked', () => 'blocked')).toBe('blocked');

    // What's done in the second is what's kept.
    await second.bringToFront();
    await addTimer(second, 10);
    await expect.poll(async () => (await savedState(second)).timers.length).toBe(2);
    await page.waitForTimeout(700);
    expect((await savedState(second)).timers).toHaveLength(2);

    // Taken back: with everything in it, and now the second one stops.
    await page.bringToFront();
    await page.getByRole('button', { name: 'Use it here' }).click();
    await expect(page.locator('app-timer-card')).toHaveCount(2);
    await expect(asleep(page)).toHaveCount(0);
    await expect(asleep(second)).toBeVisible();
    await addTimer(page, 8);
    await expect.poll(async () => (await savedState(page)).timers.length).toBe(3);
  });

  test('a paused board runs and sounds nothing, and saves nothing even if it never heard', async ({ page, context }) => {
    await page.evaluate(() => {
      // A tab the browser had put to sleep: it isn't told.
      window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true);
    });
    await page.evaluate(() => localStorage.setItem('mnm-assistant.board-tab', 'another-tab'));
    const was = await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);
    await addPanel(page, 'Note'); // the save this makes is where it finds out
    await expect(asleep(page)).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).toBe(was);
    // Its clock has stopped, so nothing can go off.
    const clock = () => page.evaluate(() => document.querySelector('app-header-clock')?.textContent);
    const then = await clock();
    await page.waitForTimeout(1500);
    expect(await clock()).toBe(then);
    void context;
  });

  test('closing the second and reloading the first carries on; reloading alone never asks', async ({ page, context }) => {
    await addTimer(page, 5);
    const second = await secondBoard(context);
    await addTimer(second, 10);
    await expect.poll(async () => (await savedState(second)).timers.length).toBe(2);
    await second.close();
    await page.bringToFront();
    await page.reload();
    await expect(page.locator('app-timer-card')).toHaveCount(2);
    await expect(asleep(page)).toHaveCount(0);
    await page.reload();
    await expect(page.locator('app-timer-card')).toHaveCount(2);
    await expect(asleep(page)).toHaveCount(0);
    await addTimer(page, 8);
    await expect.poll(async () => (await savedState(page)).timers.length).toBe(3);
    // The site's data cleared while it's open: this tab still has the board.
    await page.evaluate(() => localStorage.clear());
    await addTimer(page, 6);
    await expect.poll(async () => (await savedState(page))?.timers.length).toBe(4);
    await expect(asleep(page)).toHaveCount(0);
  });
});

test.describe('a saved board that can’t be read', () => {
  const broken: [string, string][] = [
    ['not JSON', '{"version":5,"timers":[{"name":"Goblin ki'],
    ['a newer version', JSON.stringify({ version: 99, timers: [], counters: [], precious: 'kept' })],
    ['something in it that makes no sense', JSON.stringify({ version: 5, timers: [null, 7], counters: 'x', precious: 'kept' })],
    ['a panel that makes no sense', JSON.stringify({ version: 5, timers: [null], counters: [], precious: 'kept' })],
  ];
  for (const [what, text] of broken) {
    test(`is kept and can be downloaded: ${what}`, async ({ page }) => {
      const put = async () => {
        // Over what the page saves as it goes.
        await page.evaluate(([k, t]) => {
          localStorage.setItem(k, t);
          Storage.prototype.setItem = () => undefined;
        }, [STORAGE_KEY, text]);
        await page.reload();
        await page.locator('app-root header').waitFor();
      };
      await put();
      const note = page.locator('.save-note');
      await expect(note).toContainText("Your saved board couldn't be read");
      // The app works, and saves the new board (which starts with one timer).
      await addTimer(page, 5);
      await expect.poll(async () => (await savedState(page)).timers.length).toBe(2);
      // Still there after a reload, once.
      await page.reload();
      await expect(note).toHaveCount(1);
      const [file] = await Promise.all([page.waitForEvent('download'), note.getByRole('button', { name: 'Download it' }).click()]);
      expect(readFileSync((await file.path())!, 'utf8')).toBe(text);
      // Deleted only when you say so.
      await note.getByRole('button', { name: 'Delete the kept board' }).click();
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect(note).toHaveCount(1);
      await note.getByRole('button', { name: 'Delete the kept board' }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(note).toHaveCount(0);
      await page.reload();
      await page.locator('app-root header').waitFor();
      await expect(note).toHaveCount(0);
      await expect(page.locator('app-timer-card')).toHaveCount(1);
    });
  }

  test('a readable one never is, nor is a first visit', async ({ page, freshVisit }) => {
    await loadState(page, { notes: [] });
    for (const p of [page, freshVisit]) {
      await expect(p.locator('app-root header')).toBeVisible();
      await expect(p.locator('.save-note')).toHaveCount(0);
      expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('unreadable')))).toEqual([]);
    }
  });

  test('with no room to keep it as well, nothing is saved over it', async ({ page }) => {
    const text = '{"broken';
    await page.evaluate(([k, t]) => {
      localStorage.setItem(k, t);
      Storage.prototype.setItem = () => undefined;
    }, [STORAGE_KEY, text]);
    await page.addInitScript(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k.includes('unreadable')) throw new DOMException('full', 'QuotaExceededError');
        return set.call(this, k, v);
      };
    });
    await page.reload();
    await addTimer(page, 5);
    await expect(page.locator('.save-note')).toContainText("Your changes aren't being saved");
    await page.waitForTimeout(500);
    expect(await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).toBe(text);
  });
});

test.describe('when saving fails', () => {
  test('it says so, offers a file, and stops saying so once it works again', async ({ page }) => {
    await page.evaluate(() => {
      (window as any).realSet = Storage.prototype.setItem;
      Storage.prototype.setItem = () => {
        throw new DOMException('full', 'QuotaExceededError');
      };
      delete (window as any).showSaveFilePicker;
    });
    await addTimer(page, 5);
    const note = page.locator('.save-note');
    await expect(note).toContainText("Your changes aren't being saved");
    await expect(note).toContainText('no room left');
    const [file] = await Promise.all([page.waitForEvent('download'), note.getByRole('button', { name: 'Save to file' }).click()]);
    expect(JSON.parse(readFileSync((await file.path())!, 'utf8')).state.timers).toHaveLength(1);
    await page.evaluate(() => (Storage.prototype.setItem = (window as any).realSet));
    await addTimer(page, 10);
    await expect(note).toHaveCount(0);
    expect((await savedState(page)).timers).toHaveLength(2);
  });

  test('a browser that allows no storage at all: the board works, and it says why', async ({ browser }) => {
    const page = await browser.newPage({ viewport: { width: 1700, height: 1000 } });
    await page.route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ status: 204, body: '' }));
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const no = () => {
        throw new DOMException('denied', 'SecurityError');
      };
      Storage.prototype.setItem = no;
      Storage.prototype.getItem = no;
      Storage.prototype.removeItem = no;
    });
    await page.goto('/');
    await expect(page.locator('.save-note')).toContainText("doesn't let this site save anything");
    await expect(page.getByRole('dialog', { name: 'Your board is open in another tab' })).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
  });
});
