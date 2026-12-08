-- Wishlists: gear each member is after and where it drops, with everyone's comments and reactions.
CREATE TABLE wishes (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  item TEXT NOT NULL,
  -- The item's name as it's compared (see keyOf), so the same thing isn't on one list twice for one character.
  item_key TEXT NOT NULL,
  -- Where it drops, in the member's words.
  location TEXT NOT NULL DEFAULT '',
  -- Which of their characters it's for; empty for their main.
  character TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  got_at INTEGER,
  created_at INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  removed_at INTEGER,
  removed_by TEXT REFERENCES members(id),
  -- The form's own id for this adding, so a double click or a retry adds it once.
  request_id TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);
CREATE INDEX wishes_guild ON wishes (guild_id, removed_at, created_at);
CREATE UNIQUE INDEX wishes_once ON wishes (guild_id, member_id, item_key, lower(character)) WHERE removed_at IS NULL;

CREATE TABLE wish_comments (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  wish_id TEXT NOT NULL REFERENCES wishes(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  text TEXT NOT NULL,
  at INTEGER NOT NULL,
  removed_at INTEGER,
  removed_by TEXT REFERENCES members(id),
  request_id TEXT NOT NULL,
  UNIQUE (guild_id, request_id)
);
CREATE INDEX wish_comments_wish ON wish_comments (wish_id, at);
CREATE INDEX wish_comments_guild ON wish_comments (guild_id, removed_at, at);

-- A reaction on a wish (comment_id '') or on one of its comments.
CREATE TABLE wish_reactions (
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  wish_id TEXT NOT NULL REFERENCES wishes(id),
  comment_id TEXT NOT NULL DEFAULT '',
  member_id TEXT NOT NULL REFERENCES members(id),
  emote TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (wish_id, comment_id, member_id, emote)
);
CREATE INDEX wish_reactions_guild ON wish_reactions (guild_id);

CREATE TRIGGER rev_wishes_i AFTER INSERT ON wishes BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'wishlists') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_wishes_u AFTER UPDATE ON wishes BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'wishlists') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_wish_comments_i AFTER INSERT ON wish_comments BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'wishlists') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_wish_comments_u AFTER UPDATE ON wish_comments BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'wishlists') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_wish_reactions_i AFTER INSERT ON wish_reactions BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'wishlists') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_wish_reactions_d AFTER DELETE ON wish_reactions BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (OLD.guild_id, 'wishlists') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;

-- Every member keeps one (whoever can see the crafters, which is everyone), and officers tidy up (whoever manages notes).
INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission) SELECT guild_id, role_id, 'wishlist.use' FROM guild_permissions WHERE permission = 'crafters.view';
INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission) SELECT guild_id, role_id, 'wishlist.manage' FROM guild_permissions WHERE permission = 'notes.manage';
