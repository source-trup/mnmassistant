/** Tidying text in MnMdb's item details. No dependencies, so it can be used (and tested) anywhere. */

/**
 * An item's effect as text, from either way MnMdb has written it: plain text, or its parts. "Blaze (On Click. Must
 * Equip. Level: 40)". The details are used when there are any, otherwise just how it's triggered.
 */
export function effectText(effect: unknown): string | null {
  const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  if (!effect || typeof effect !== 'object') return clean(effect) || null;
  const { name, detail, trigger } = effect as Record<string, unknown>;
  const how = clean(detail) || clean(trigger);
  if (!clean(name)) return how || null;
  return how ? `${clean(name)} (${how})` : clean(name);
}

/** MnMdb's words for instruments ("Perc", "String"), as the app's stat keys. */
const INSTRUMENT_WORDS: readonly [RegExp, string][] = [
  [/^perc/i, 'inst_percussion'],
  [/^string/i, 'inst_stringed'],
  [/^brass/i, 'inst_brass'],
  [/^wind/i, 'inst_wind'],
  [/^sing/i, 'inst_singing'],
];

/** An item's instrument bonuses: {"Perc": 95} → {inst_percussion: 95}. Anything else is left out. */
export function instrumentsOf(instr: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!instr || typeof instr !== 'object') return out;
  for (const [word, v] of Object.entries(instr)) {
    const key = INSTRUMENT_WORDS.find(([re]) => re.test(word.trim()))?.[1];
    if (key && typeof v === 'number' && Number.isFinite(v) && v) out[key] = v;
  }
  return out;
}

/**
 * Class or race codes ("SHM CLR", "ALL") without the wiki code some entries carry along: line breaks in the list, and
 * other fields after a "|".
 */
export function codesText(codes: unknown): string | null {
  if (typeof codes !== 'string') return null;
  const list = codes.replace(/<[^>|]*>?/g, ' ').split('|')[0];
  return list.match(/[a-z]{2,}/gi)?.join(' ').toUpperCase() ?? null;
}
