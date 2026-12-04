-- Applications to join a guild, sent by anyone (no sign-in), and read by those who review them.
CREATE TABLE applications (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id),
  -- The form's own id for this sending, so a double click or a retry is only one application.
  request_id TEXT NOT NULL,
  character TEXT NOT NULL,
  class_name TEXT NOT NULL,
  level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 100),
  age INTEGER CHECK (age BETWEEN 1 AND 120),
  -- JSON list of when they play (PLAY_TIMES).
  times TEXT NOT NULL,
  experience TEXT NOT NULL CHECK (experience IN ('beginner', 'intermediate', 'expert')),
  why TEXT NOT NULL,
  comments TEXT NOT NULL DEFAULT '',
  discord TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'invite', 'joined', 'declined')),
  created_at INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  -- A hash of where it was sent from, only to limit how many one place sends a day. Forgotten after two days.
  sender_hash TEXT,
  -- The last change's own id, so what goes with it in the same batch happens only if it did.
  last_op TEXT,
  UNIQUE (guild_id, request_id)
);
CREATE INDEX applications_guild ON applications (guild_id, status, created_at);
CREATE INDEX applications_sender ON applications (sender_hash, created_at);

CREATE TRIGGER rev_applications_i AFTER INSERT ON applications BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'applications') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER rev_applications_u AFTER UPDATE ON applications BEGIN INSERT INTO guild_revs (guild_id, area) VALUES (NEW.guild_id, 'applications') ON CONFLICT (guild_id, area) DO UPDATE SET rev = rev + 1; END;

-- Whoever answers bank requests (the officers and leaders) reviews applications too.
INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission) SELECT guild_id, role_id, 'applications.review' FROM guild_permissions WHERE permission = 'requests.manage';
