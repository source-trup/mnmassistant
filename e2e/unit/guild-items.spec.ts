import { expect, test } from '@playwright/test';
import * as server from '../../server/src/item-build';
import { GEAR_CLASSES, RACES, SLOT_LABEL, STAT_LABEL } from '../../src/app/gear/gear';

test('the guild server names slots, stats, races and classes as the app does', () => {
  expect(server.SLOT_LABEL).toEqual(SLOT_LABEL);
  expect(server.STAT_LABEL).toEqual(STAT_LABEL);
  expect(Object.keys(server.STAT_LABEL)).toEqual(Object.keys(STAT_LABEL)); // same order, too
  expect(server.RACES).toEqual(Object.fromEntries(RACES.map((r) => [r.code.toUpperCase(), r.name])));
  expect([...server.GEAR_CLASSES].sort()).toEqual([...GEAR_CLASSES].sort());
});
