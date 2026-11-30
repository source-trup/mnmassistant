-- What's known about an item, to search and sort by (JSON, see src/app/guild/shared/item-facts.ts). Filled by
-- scripts/update-items.ts. Empty when only the name is known.
ALTER TABLE known_items ADD COLUMN facts TEXT NOT NULL DEFAULT '';

-- Items the guild made itself, and its corrections to known ones. Empty facts: back to what's known.
CREATE TABLE item_details (
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  facts TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL REFERENCES members(id),
  updated_at INTEGER NOT NULL,
  last_op TEXT NOT NULL,
  PRIMARY KEY (guild_id, item_id)
);

CREATE TRIGGER rev_item_details_i AFTER INSERT ON item_details BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'bank') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_item_details_u AFTER UPDATE ON item_details BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'bank') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
