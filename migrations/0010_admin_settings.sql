-- Admin settings and changes. Additive only. Does not edit 0001–0009.
-- Also created lazily at runtime by lib/admin/settings-schema.ts.
-- Every statement is IF NOT EXISTS so this file is safe before or after the
-- runtime schema, and safe to run again. Rate snapshots live in their own
-- table so this migration never ALTERs engagements.

CREATE TABLE IF NOT EXISTS admin_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_settings_audit (
  id TEXT PRIMARY KEY,
  setting_key TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_settings_audit_at ON admin_settings_audit(at);

CREATE TABLE IF NOT EXISTS engagement_rate_snapshots (
  engagement_id TEXT PRIMARY KEY,
  adult_rate INTEGER NOT NULL,
  juvenile_rate INTEGER NOT NULL,
  snapshotted_at TEXT NOT NULL,
  source TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS engagement_rate_proposals (
  id TEXT PRIMARY KEY,
  engagement_id TEXT NOT NULL,
  firm_id TEXT NOT NULL,
  adult_rate INTEGER,
  juvenile_rate INTEGER,
  note TEXT NOT NULL,
  status TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  proposed_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  decision_reason TEXT
);

CREATE INDEX IF NOT EXISTS engagement_rate_proposals_engagement
  ON engagement_rate_proposals(engagement_id, proposed_at);

CREATE UNIQUE INDEX IF NOT EXISTS engagement_rate_proposals_one_open
  ON engagement_rate_proposals(engagement_id)
  WHERE status = 'open';

CREATE TABLE IF NOT EXISTS engagement_lifecycle (
  engagement_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  ip_region TEXT,
  signed_in_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS admin_sessions_active ON admin_sessions(revoked_at, last_seen_at);
