-- Sign-in links: for members who can't sign in with Discord. A leader makes one for someone, and whoever opens it is
-- signed in as them. Either their own Discord account (their rank follows it), or a name and rank given here, for someone
-- who isn't on Discord at all (members.discord_id is then 'link-…', never a real Discord id, and nothing asks Discord).
CREATE TABLE sign_in_links (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  member_id TEXT NOT NULL REFERENCES members(id),
  kind TEXT NOT NULL CHECK (kind IN ('discord', 'typed')),
  -- Only a hash of the link's key is kept, so the table can't be used to sign in. Null: switched off.
  key_hash TEXT UNIQUE,
  created_by TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL,
  changed_by TEXT NOT NULL REFERENCES members(id),
  changed_at INTEGER NOT NULL,
  -- When someone last signed in with it.
  used_at INTEGER,
  -- One link per person: making another replaces it.
  UNIQUE (guild_id, member_id)
);

-- Which link a sign-in came from, so a link switched off (or replaced) signs out everyone who used it.
ALTER TABLE sessions ADD COLUMN link_id TEXT;
CREATE INDEX sessions_link ON sessions (link_id);

CREATE TRIGGER rev_sign_in_links_i AFTER INSERT ON sign_in_links BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'links') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_sign_in_links_u AFTER UPDATE ON sign_in_links BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'links') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;

-- The leaders (whoever has the leaders' notes) make and switch off sign-in links.
INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission) SELECT guild_id, role_id, 'links.manage' FROM guild_permissions WHERE permission = 'notes.leaders';
