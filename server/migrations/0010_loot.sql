-- Loot rolls: giveaways of several items, and quick roll-offs of one, rolled for by the guild (src/loot.ts).

-- A giveaway, or a quick roll-off (kind 'quick', one item). Open until ends_at, or until someone closes it.
-- one_each: nobody may win more than one of its items; someone who comes out on top of several picks which.
CREATE TABLE loot_sets (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  kind TEXT NOT NULL CHECK (kind IN ('set', 'quick')),
  name TEXT NOT NULL,
  one_each INTEGER NOT NULL DEFAULT 0,
  announce INTEGER NOT NULL DEFAULT 0,
  ends_at INTEGER,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed', 'cancelled')),
  created_by TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  -- Who closed or cancelled it; null when its time ran out.
  closed_by TEXT REFERENCES members(id),
  -- Closed, and its ties and winners worked out (src/loot.ts settle).
  settled INTEGER NOT NULL DEFAULT 0,
  request_id TEXT NOT NULL,
  last_op TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);
CREATE INDEX loot_sets_recent ON loot_sets (guild_id, created_at DESC);
CREATE INDEX loot_sets_due ON loot_sets (state, ends_at);

-- What's rolled for. count: how many there are, so as many people win one each. From the bank when location_id is set.
-- classes: JSON list of the classes it's meant for (only a note, for now).
CREATE TABLE loot_items (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  set_id TEXT NOT NULL REFERENCES loot_sets(id),
  pos INTEGER NOT NULL,
  item TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1 CHECK (count BETWEEN 1 AND 100),
  location_id TEXT REFERENCES bank_locations(id),
  classes TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX loot_items_set ON loot_items (set_id, pos);

-- One roll per member per item, 1 to 100, made here. rerolls: JSON list of the tie-breaking rolls, made when it closed.
-- out_at: no longer counts. out_how: 'withdrew' (can be taken back while it's open), 'gave-up' (after winning),
-- 'chose' (picked another item), 'chosen' (a leader picked another item for them).
-- handed_at: the winner has it. bank_op: the bank change that took it out.
CREATE TABLE loot_rolls (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  set_id TEXT NOT NULL REFERENCES loot_sets(id),
  item_id TEXT NOT NULL REFERENCES loot_items(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  roll INTEGER NOT NULL CHECK (roll BETWEEN 1 AND 100),
  rolled_at INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'web',
  rerolls TEXT NOT NULL DEFAULT '[]',
  out_at INTEGER,
  out_how TEXT CHECK (out_how IN ('withdrew', 'gave-up', 'chose', 'chosen')),
  handed_at INTEGER,
  handed_by TEXT REFERENCES members(id),
  bank_op TEXT,
  UNIQUE (item_id, member_id)
);
CREATE INDEX loot_rolls_set ON loot_rolls (set_id);
CREATE INDEX loot_rolls_member ON loot_rolls (guild_id, member_id);

-- Who's winning what once it has closed, worked out from the rolls whenever they change: 'won', or 'choose' while they're
-- on top of more than one item of a one-each giveaway. Kept so a change can tell who's newly a winner.
CREATE TABLE loot_winners (
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  set_id TEXT NOT NULL REFERENCES loot_sets(id),
  item_id TEXT NOT NULL REFERENCES loot_items(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  status TEXT NOT NULL CHECK (status IN ('won', 'choose')),
  PRIMARY KEY (item_id, member_id)
);
CREATE INDEX loot_winners_member ON loot_winners (guild_id, member_id, status);
CREATE INDEX loot_winners_set ON loot_winners (set_id);

-- Everything that happened, for looking into it later: who did what, when, and from where. Permanent.
CREATE TABLE loot_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  set_id TEXT NOT NULL REFERENCES loot_sets(id),
  item_id TEXT,
  -- Who did it; null for the server itself (a time running out).
  member_id TEXT REFERENCES members(id),
  -- Whom it was done for, when that's someone else.
  for_id TEXT REFERENCES members(id),
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX loot_log_set ON loot_log (set_id, id);
CREATE TRIGGER loot_log_no_update BEFORE UPDATE ON loot_log BEGIN SELECT RAISE(ABORT, 'the loot log is permanent'); END;
CREATE TRIGGER loot_log_no_delete BEFORE DELETE ON loot_log BEGIN SELECT RAISE(ABORT, 'the loot log is permanent'); END;

CREATE TRIGGER rev_loot_sets_i AFTER INSERT ON loot_sets BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'loot') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_loot_sets_u AFTER UPDATE ON loot_sets BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'loot') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_loot_rolls_i AFTER INSERT ON loot_rolls BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'loot') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_loot_rolls_u AFTER UPDATE ON loot_rolls BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'loot') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;

-- Everyone with any access rolls; the leaders (whoever has the leaders' notes) run giveaways and start quick roll-offs.
-- Who starts quick roll-offs is its own permission, loot.quick, so it can be given to another rank later on its own.
INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission) SELECT DISTINCT guild_id, role_id, 'loot.roll' FROM guild_permissions;
INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission) SELECT guild_id, role_id, 'loot.manage' FROM guild_permissions WHERE permission = 'notes.leaders';
INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission) SELECT guild_id, role_id, 'loot.quick' FROM guild_permissions WHERE permission = 'notes.leaders';
