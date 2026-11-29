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

/**
 * Class or race codes ("SHM CLR", "ALL") without the wiki code some entries carry along: line breaks in the list, and
 * other fields after a "|".
 */
export function codesText(codes: unknown): string | null {
  if (typeof codes !== 'string') return null;
  const list = codes.replace(/<[^>|]*>?/g, ' ').split('|')[0];
  return list.match(/[a-z]{2,}/gi)?.join(' ').toUpperCase() ?? null;
}
