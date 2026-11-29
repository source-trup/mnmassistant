-- What Discord shows about a known item: its key stats for the suggestion list, and its card (JSON, see item-cards.ts).
-- Filled by scripts/update-items.ts. Empty when only the name is known.
ALTER TABLE known_items ADD COLUMN label TEXT NOT NULL DEFAULT '';
ALTER TABLE known_items ADD COLUMN card TEXT NOT NULL DEFAULT '';
