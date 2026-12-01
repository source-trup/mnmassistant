-- When each member last looked at what's new in the guild.
CREATE TABLE activity_seen (
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, member_id)
);
CREATE INDEX players_recent ON players (guild_id, created_at DESC);
CREATE INDEX player_notes_recent ON player_notes (guild_id, at DESC);
