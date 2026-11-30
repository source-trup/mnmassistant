import { existsSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { guildPicture, guildStyleOf, guildVars, type GuildArt } from '../../src/app/guild/guild-style';

const ARTS: GuildArt[] = ['crest', 'sales', 'bank', 'timers', 'crafting', 'requests', 'notes', 'players'];

test('a guild without its own look uses your theme', () => {
  for (const id of ['', 'someone-else', 'toString', '__proto__']) {
    expect(guildStyleOf(id), id).toBeNull();
    expect(guildVars(guildStyleOf(id)), id).toBeNull();
    expect(guildPicture(guildStyleOf(id), 'crest'), id).toBeNull();
  }
});

test('every picture a look names is there; a panel without its own uses the crest', () => {
  const s = guildStyleOf('darkness')!;
  for (const art of ARTS) {
    const p = guildPicture(s, art)!;
    for (const file of [p.still, p.moving!]) expect(existsSync(`public/${file}`), file).toBe(true);
  }
  expect(guildPicture(s, 'timers')).toEqual(guildPicture(s, 'crest'));
});

test('text stays readable on the panel', () => {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const c = guildStyleOf('darkness')!.colors;
  for (const k of ['text', 'bone', 'muted', 'accent', 'gold'] as const) expect((lum(c[k]) + 0.05) / (lum(c.surface) + 0.05), k).toBeGreaterThan(4.5);
});
