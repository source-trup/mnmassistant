-- Shared timers, crafters, bank requests and notes.

-- The list of permissions lives in the code (types.ts) from here on, so adding one needs no new table.
CREATE TABLE guild_permissions_new (
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  role_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  PRIMARY KEY (guild_id, role_id, permission)
);
INSERT INTO guild_permissions_new SELECT guild_id, role_id, permission FROM guild_permissions;
DROP TABLE guild_permissions;
ALTER TABLE guild_permissions_new RENAME TO guild_permissions;

-- A countdown someone shares. Times are the server's clock. ends_at: running; paused_ms: paused; neither: stopped.
-- open = 1: anyone in the guild may work it; 0: only its owner. ended_at: no longer shared.
CREATE TABLE shared_timers (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  owner_id TEXT NOT NULL REFERENCES members(id),
  kind TEXT NOT NULL CHECK (kind IN ('timer', 'camp')),
  name TEXT NOT NULL,
  duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
  ends_at INTEGER,
  paused_ms INTEGER,
  repeat INTEGER NOT NULL DEFAULT 0,
  warn_ms INTEGER,
  ph INTEGER NOT NULL DEFAULT 0 CHECK (ph >= 0),
  named INTEGER NOT NULL DEFAULT 0 CHECK (named >= 0),
  ph_since INTEGER NOT NULL DEFAULT 0 CHECK (ph_since >= 0),
  open INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL REFERENCES members(id),
  ended_at INTEGER,
  ended_by TEXT REFERENCES members(id),
  request_id TEXT NOT NULL,
  last_op TEXT NOT NULL DEFAULT '', -- the id of the change that last took effect
  UNIQUE (guild_id, request_id),
  CHECK (ends_at IS NULL OR paused_ms IS NULL)
);
CREATE INDEX shared_timers_live ON shared_timers (guild_id, ended_at);

-- Kills pressed on a shared Named / PH timer by people other than its owner, for the owner's own kill log.
CREATE TABLE shared_timer_kills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  timer_id TEXT NOT NULL REFERENCES shared_timers(id),
  type TEXT NOT NULL CHECK (type IN ('ph', 'named')),
  at INTEGER NOT NULL,
  member_id TEXT NOT NULL REFERENCES members(id),
  request_id TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);
CREATE INDEX shared_timer_kills_timer ON shared_timer_kills (timer_id, id);

-- A character who crafts. member_id is null for someone entered by an officer who isn't (yet) a member here.
-- skills: JSON [{skill, level}]; items: JSON [{item, featured, note, skill, trivial, recipe: [{text, qty}]}].
CREATE TABLE crafters (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  member_id TEXT REFERENCES members(id),
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  skills TEXT NOT NULL DEFAULT '[]',
  items TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES members(id),
  updated_at INTEGER NOT NULL,
  removed_at INTEGER,
  request_id TEXT NOT NULL,
  last_op TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);

CREATE TABLE bank_requests (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  count INTEGER NOT NULL CHECK (count > 0),
  note TEXT NOT NULL DEFAULT '',
  member_id TEXT NOT NULL REFERENCES members(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'declined', 'cancelled')),
  reply TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT REFERENCES members(id),
  request_id TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);
CREATE INDEX bank_requests_status ON bank_requests (guild_id, status, created_at DESC);

-- scope: 'all' for every rank, 'leaders' only for those with notes.leaders.
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  scope TEXT NOT NULL CHECK (scope IN ('all', 'leaders')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES members(id),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL REFERENCES members(id),
  removed_at INTEGER,
  request_id TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);

-- Every saved version of a note.
CREATE TABLE note_versions (
  note_id TEXT NOT NULL REFERENCES notes(id),
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  member_id TEXT NOT NULL REFERENCES members(id),
  at INTEGER NOT NULL,
  PRIMARY KEY (note_id, version)
);

-- How many times each part of a guild's data has changed, so the app can ask "anything new?" with one small request and
-- reload only what did. Kept by the triggers below, so no code can forget.
CREATE TABLE guild_revs (
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  area TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (guild_id, area)
);

CREATE TRIGGER rev_sales_i AFTER INSERT ON sales BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'sales') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_sales_u AFTER UPDATE ON sales BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'sales') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_moves_i AFTER INSERT ON bank_moves BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'bank') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_places_i AFTER INSERT ON bank_locations BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'bank') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_places_u AFTER UPDATE ON bank_locations BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'bank') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_crafters_i AFTER INSERT ON crafters BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'crafters') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_crafters_u AFTER UPDATE ON crafters BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'crafters') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_requests_i AFTER INSERT ON bank_requests BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'requests') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_requests_u AFTER UPDATE ON bank_requests BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'requests') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_notes_i AFTER INSERT ON notes BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'notes') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_notes_u AFTER UPDATE ON notes BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'notes') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
