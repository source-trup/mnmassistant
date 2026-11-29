-- The guild database. Every guild-owned row has a guild_id, and every query filters by it.
-- Times are epoch milliseconds. Money is whole copper (100c = 1s, 100s = 1g, 100g = 1p).

CREATE TABLE guilds (
  id TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Which Discord roles may do what. A member may do something if any of their roles has it.
CREATE TABLE guild_permissions (
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  role_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('sales.view', 'sales.add', 'sales.edit', 'bank.view', 'bank.edit')),
  PRIMARY KEY (guild_id, role_id, permission)
);

-- People seen in a guild. roles is a JSON list of role IDs as of roles_at (never trusted for long: see members.ts).
CREATE TABLE members (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  discord_id TEXT NOT NULL,
  name TEXT NOT NULL,
  roles TEXT NOT NULL DEFAULT '[]',
  roles_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (guild_id, discord_id)
);

-- Website sign-ins. Only a hash of the token is kept, so the table can't be used to sign in.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (discord_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- One-time codes that hand a finished Discord sign-in back to the website (valid for a minute).
CREATE TABLE login_codes (
  code_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  discord_id TEXT NOT NULL,
  name TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Item names the guild has used. key is the name in lower case with single spaces, so spellings match up.
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  UNIQUE (guild_id, key)
);

-- Members' personal sales and purchases. last_op is the id of the request that last changed the row.
CREATE TABLE sales (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  kind TEXT NOT NULL CHECK (kind IN ('sold', 'bought')),
  item_id TEXT NOT NULL REFERENCES items(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  total_copper INTEGER NOT NULL CHECK (total_copper >= 0),
  member_id TEXT NOT NULL REFERENCES members(id),
  character TEXT NOT NULL DEFAULT '',
  other_party TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  happened_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES members(id),
  source TEXT NOT NULL CHECK (source IN ('web', 'discord')),
  version INTEGER NOT NULL DEFAULT 1,
  removed_at INTEGER,
  removed_by TEXT REFERENCES members(id),
  removed_how TEXT CHECK (removed_how IN ('undo', 'remove')),
  request_id TEXT NOT NULL,
  last_op TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);
CREATE INDEX sales_recent ON sales (guild_id, happened_at DESC, id DESC);
CREATE INDEX sales_item ON sales (guild_id, item_id);
CREATE INDEX sales_member ON sales (guild_id, member_id);

CREATE TABLE bank_locations (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  archived_at INTEGER,
  UNIQUE (guild_id, key)
);

CREATE TABLE bank_stock (
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  location_id TEXT NOT NULL REFERENCES bank_locations(id),
  count INTEGER NOT NULL CONSTRAINT stock_not_negative CHECK (count >= 0),
  PRIMARY KEY (guild_id, item_id, location_id)
);

-- The bank's permanent history: one row per location changed (a move between locations is two rows with one op_id).
-- expected is the count the person was looking at, for "set to": the change is refused if it's no longer that.
CREATE TABLE bank_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  op_id TEXT NOT NULL,
  part INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('add', 'remove', 'move', 'set')),
  item_id TEXT NOT NULL REFERENCES items(id),
  location_id TEXT NOT NULL REFERENCES bank_locations(id),
  delta INTEGER NOT NULL,
  count_before INTEGER NOT NULL,
  count_after INTEGER NOT NULL,
  expected INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  member_id TEXT NOT NULL REFERENCES members(id),
  source TEXT NOT NULL CHECK (source IN ('web', 'discord')),
  at INTEGER NOT NULL,
  UNIQUE (guild_id, op_id, part),
  CONSTRAINT bank_not_enough CHECK (count_after >= 0),
  CONSTRAINT bank_adds_up CHECK (count_after = count_before + delta),
  CONSTRAINT bank_changed CHECK (expected IS NULL OR expected = count_before)
);
CREATE INDEX bank_moves_recent ON bank_moves (guild_id, id DESC);
CREATE INDEX bank_moves_item ON bank_moves (guild_id, item_id, id DESC);

CREATE TRIGGER bank_moves_no_update BEFORE UPDATE ON bank_moves BEGIN SELECT RAISE(ABORT, 'bank history is permanent'); END;
CREATE TRIGGER bank_moves_no_delete BEFORE DELETE ON bank_moves BEGIN SELECT RAISE(ABORT, 'bank history is permanent'); END;

-- Before and after of every other change (sales edits, undo, restore, locations, permissions).
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  subject TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before TEXT,
  after TEXT,
  member_id TEXT REFERENCES members(id),
  source TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX audit_subject ON audit_log (guild_id, subject, subject_id, id);

CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'the audit log is permanent'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'the audit log is permanent'); END;
