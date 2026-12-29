-- FWC permit matching. Additive only. Does not edit 0005.
-- Also created lazily at runtime by lib/fwc/schema.ts.
-- Agent FWC numbers live in their own table so this migration and the
-- runtime CREATE TABLE IF NOT EXISTS can run in either order.

CREATE TABLE IF NOT EXISTS fwc_permit_checks (
  permit_id TEXT PRIMARY KEY,
  check_version INTEGER NOT NULL DEFAULT 1,
  listed_permit_number TEXT,
  listed_version INTEGER,
  last_success_permit_number TEXT,
  last_success_version INTEGER,
  recheck_requested INTEGER NOT NULL DEFAULT 0,
  last_result TEXT,
  last_success_at TEXT,
  last_result_at TEXT,
  last_good_json TEXT,
  last_error_result TEXT,
  last_error_detail TEXT,
  last_error_at TEXT,
  confirmed_at TEXT,
  confirmed_fingerprint TEXT,
  last_mismatch_fingerprint TEXT
);

CREATE TABLE IF NOT EXISTS fwc_lookup_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_success_at TEXT,
  last_attempt_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_fwc_numbers (
  agent_id TEXT PRIMARY KEY,
  fwc_agent_gta TEXT
);
