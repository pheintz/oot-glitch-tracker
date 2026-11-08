-- Working state for the edge Workers (docs/design.md, "D1 tables" and "Feed API").
-- Published content lives in git; this is everything still in motion.
-- All timestamps are ISO 8601 UTC strings with a trailing Z.

-- Every captured item, from every source. external_id dedupes repeats.
CREATE TABLE raw_items (
  id            TEXT PRIMARY KEY,                -- ri_<ulid>
  source        TEXT NOT NULL,                   -- youtube | twitch | discord | bluesky | reddit | src | submit
  external_id   TEXT NOT NULL UNIQUE,            -- yt:<videoId>, dc:<messageId>, sub:<...>
  url           TEXT NOT NULL,
  title         TEXT,
  author_name   TEXT NOT NULL,
  author_handle TEXT,                            -- stable source account ID (channel UC..., Discord user ID)
  published_at  TEXT NOT NULL,
  payload_json  TEXT NOT NULL,                   -- the normalized item (schema/raw-item.schema.json)
  tracked       INTEGER NOT NULL DEFAULT 0,      -- author is in content/sources.yml
  submitted_by  TEXT,                            -- who sent it in (Discord /submit), if anyone
  submit_note   TEXT,                            -- their note (version, setup, who found it)
  review_state  TEXT NOT NULL DEFAULT 'inbox',   -- inbox | later | approved | denied | filtered
  filter_reason TEXT,                            -- why the pre-filter dropped it
  score         REAL,                            -- feed ranking (Phase 3); NULL sorts by recency
  snooze_until  TEXT,                            -- "Later" items return to the inbox after this
  evidence_id   TEXT,                            -- ev_<ulid>, assigned on approval
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX raw_items_review ON raw_items (review_state, published_at DESC);
CREATE INDEX raw_items_author ON raw_items (source, author_handle);

-- Queue for the always-on worker (Phase 3).
CREATE TABLE jobs (
  id            TEXT PRIMARY KEY,
  raw_item_id   TEXT NOT NULL REFERENCES raw_items (id),
  kind          TEXT NOT NULL,                   -- transcribe | extract | archive
  state         TEXT NOT NULL DEFAULT 'queued',  -- queued | running | done | failed | needs_human
  attempts      INTEGER NOT NULL DEFAULT 0,
  locked_until  TEXT,
  error         TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (raw_item_id, kind)
);

-- Glitch changes on their way to a pull request (new glitch, attach evidence, status change).
CREATE TABLE drafts (
  id                 TEXT PRIMARY KEY,           -- dr_<ulid>
  raw_item_id        TEXT REFERENCES raw_items (id),
  kind               TEXT NOT NULL,              -- new_glitch | attach | edit
  glitch_slug        TEXT,                       -- target glitch (attach / edit)
  proposed_glitch_id TEXT,
  match_score        REAL,
  draft_json         TEXT NOT NULL,              -- glitch fields + evidence to publish
  state              TEXT NOT NULL DEFAULT 'pending', -- pending | open | merged | closed | failed
  actor              TEXT NOT NULL,
  review_msg_id      TEXT,
  branch             TEXT,
  pr_number          INTEGER,
  pr_url             TEXT,
  error              TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX drafts_state ON drafts (state);

-- Mirror of content/sources.yml plus runtime state (WebSub leases).
CREATE TABLE sources (
  kind              TEXT NOT NULL,               -- youtube | twitch | bluesky | subreddit
  handle            TEXT NOT NULL,
  channel_id        TEXT,                        -- YouTube UC...
  name              TEXT,
  active            INTEGER NOT NULL DEFAULT 1,
  in_repo           INTEGER NOT NULL DEFAULT 0,  -- 1 once it's in content/sources.yml on main
  websub_expires_at TEXT,
  last_polled_at    TEXT,
  added_at          TEXT NOT NULL,
  PRIMARY KEY (kind, handle)
);
CREATE UNIQUE INDEX sources_channel ON sources (channel_id) WHERE channel_id IS NOT NULL;

-- Trust and mute state per author, for every author seen (not just tracked ones).
CREATE TABLE authors (
  source     TEXT NOT NULL,
  handle     TEXT NOT NULL,
  name       TEXT,
  url        TEXT,
  trust      REAL NOT NULL DEFAULT 0.2,
  muted      INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source, handle)
);

-- Every review decision. Approvals wait here until the publisher commits them.
CREATE TABLE feed_decisions (
  id               TEXT PRIMARY KEY,             -- fd_<ulid>
  raw_item_id      TEXT NOT NULL REFERENCES raw_items (id),
  actor            TEXT NOT NULL,
  action           TEXT NOT NULL,                -- approve | deny | later | inbox
  reason           TEXT,                         -- deny reason
  glitch_id        TEXT,                         -- attach target (gl_...)
  draft_id         TEXT REFERENCES drafts (id),  -- attach / new glitch: feed entry waits for this PR
  blurb            TEXT,
  evidence_id      TEXT,
  decided_at       TEXT NOT NULL,
  published_commit TEXT                          -- commit that put it on the site
);
CREATE INDEX feed_decisions_unpublished ON feed_decisions (action, published_commit);

CREATE TABLE audit_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT,
  at     TEXT NOT NULL
);

-- YouTube Data API usage per Pacific-time day (the quota resets at midnight PT).
CREATE TABLE quota (
  day            TEXT PRIMARY KEY,
  youtube_units  INTEGER NOT NULL DEFAULT 0,
  youtube_search INTEGER NOT NULL DEFAULT 0
);

-- Small runtime state: cron cursors, cached GitHub installation ID, ...
CREATE TABLE kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
