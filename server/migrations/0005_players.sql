-- The guild's naughty and nice lists. An entry shows as soon as it's added; reviewed_at says an officer has approved it as
-- it now stands.
CREATE TABLE players (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  list TEXT NOT NULL CHECK (list IN ('naughty', 'nice')),
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT REFERENCES members(id),
  version INTEGER NOT NULL DEFAULT 1,
  removed_at INTEGER,
  request_id TEXT NOT NULL,
  last_op TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);
-- One entry per player: they're on one list or the other.
CREATE UNIQUE INDEX players_one ON players (guild_id, key) WHERE removed_at IS NULL;

-- What other members add to an entry.
CREATE TABLE player_notes (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  note TEXT NOT NULL,
  at INTEGER NOT NULL,
  removed_at INTEGER,
  request_id TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);
CREATE INDEX player_notes_player ON player_notes (player_id, at);

CREATE TRIGGER rev_players_i AFTER INSERT ON players BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'players') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_players_u AFTER UPDATE ON players BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'players') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_player_notes_i AFTER INSERT ON player_notes BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'players') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_player_notes_u AFTER UPDATE ON player_notes BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'players') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
