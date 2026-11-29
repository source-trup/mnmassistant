-- Every item name in the game's community databases, for suggestions (scripts/update-items.ts fills it). Not guild data.
CREATE TABLE known_items (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL
) WITHOUT ROWID;

-- Each name from the start of each of its words ("raw silk", "silk"), so typing the start of any word finds it through
-- the index: a suggestion reads a few dozen rows, not thousands.
CREATE TABLE known_item_words (
  word TEXT NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY (word, key)
) WITHOUT ROWID;
