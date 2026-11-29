import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { minutesToWait, parseOptions } from '../src/update-options.ts';

describe('the item update script', () => {
  test('takes only the options it knows', () => {
    assert.deepEqual(parseOptions([]), { remote: false, from: '' });
    assert.deepEqual(parseOptions(['--remote']), { remote: true, from: '' });
    assert.deepEqual(parseOptions(['--from', 'x', '--remote']), { remote: true, from: 'x' });
    for (const bad of [['--help'], ['--from'], ['--from', '--remote'], ['--remote', 'extra'], ['-h'], ['--Remote'], ['']]) assert.throws(() => parseOptions(bad), /Use: node/, bad.join(' '));
  });

  test('downloads at most once an hour', () => {
    const now = Date.UTC(2026, 10, 29, 12);
    assert.equal(minutesToWait(null, now), 0);
    assert.equal(minutesToWait(now, now), 60);
    assert.equal(minutesToWait(now - 42 * 60_000, now), 18);
    assert.equal(minutesToWait(now - 59.5 * 60_000, now), 1);
    assert.equal(minutesToWait(now - 60 * 60_000, now), 0);
  });
});
