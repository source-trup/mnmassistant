-- The guild's banned (do not recruit) list: an entry is on it while banned_at is set, whatever its list column says. Added
-- beside the two lists, so the table needn't be rebuilt.
ALTER TABLE players ADD COLUMN banned_at INTEGER;
ALTER TABLE players ADD COLUMN banned_by TEXT REFERENCES members(id);
