/**
 * Exact money, shared by the app and the guild server (server/). Unlike coin() in prices/, which shortens big prices
 * to two units for reading at a glance, these never drop anything.
 */

const UNITS = { p: 1_000_000, g: 10_000, s: 100, c: 1 } as const;

/** Largest amount accepted, in copper (a million platinum). */
export const MAX_COPPER = 1_000_000_000_000;

/** "1p 4g 5s 20c" from copper, with every unit that isn't zero. */
export function exactCoin(copper: number): string {
  let c = Math.round(copper);
  if (!c) return '0c';
  const sign = c < 0 ? '-' : '';
  c = Math.abs(c);
  const parts: string[] = [];
  for (const [unit, size] of Object.entries(UNITS)) {
    if (c >= size) {
      parts.push(`${Math.floor(c / size)}${unit}`);
      c %= size;
    }
  }
  return sign + parts.join(' ');
}

/**
 * Copper from "2g 35s", "1p4g", "1.5g" or "0c". Null when it isn't a price. A number with no unit is refused, because
 * "5" could mean gold or silver; so is an amount that isn't a whole number of copper, or a unit given twice.
 */
export function parseCoin(text: string): number | null {
  const s = text.toLowerCase().replace(/,/g, '').trim();
  if (!/^(\d+(\.\d+)?\s*[pgsc]\s*)+$/.test(s)) return null;
  let total = 0;
  const seen = new Set<string>();
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*([pgsc])/g)) {
    const unit = m[2] as keyof typeof UNITS;
    if (seen.has(unit)) return null;
    seen.add(unit);
    const copper = Number(m[1]) * UNITS[unit];
    const whole = Math.round(copper);
    if (Math.abs(copper - whole) > 1e-6) return null;
    total += whole;
  }
  return total <= MAX_COPPER ? total : null;
}

/** Price each, rounded to a whole copper. */
export function eachCopper(total: number, quantity: number): number {
  return Math.round(total / quantity);
}
