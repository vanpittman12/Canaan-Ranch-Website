-- Abandoned-intake drafts. Also created lazily at runtime by lib/intake-drafts.ts.
CREATE TABLE IF NOT EXISTS intake_drafts (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  step TEXT NOT NULL,
  last_field TEXT,
  fields TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  alerted_at INTEGER,
  completed_at INTEGER,
  engagement_id TEXT
);

CREATE INDEX IF NOT EXISTS intake_drafts_status_activity ON intake_drafts(status, alerted_at, last_activity_at);
CREATE INDEX IF NOT EXISTS intake_drafts_last_activity ON intake_drafts(last_activity_at);
