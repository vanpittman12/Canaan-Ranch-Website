-- FWC recipient-site record keeping. Additive only. Does not edit 0005–0007.
-- Migration 0008 is reserved for admin oversight (PR #83).
-- Also created lazily at runtime by lib/recipient/schema.ts so this migration
-- and CREATE TABLE IF NOT EXISTS can run in either order.

CREATE TABLE IF NOT EXISTS recipient_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  endowment_rate_cents INTEGER NOT NULL,
  overdue_days INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recipient_rate_history (
  id TEXT PRIMARY KEY,
  rate_cents INTEGER NOT NULL,
  effective_from TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS recipient_rate_history_from ON recipient_rate_history(effective_from);

CREATE TABLE IF NOT EXISTS tortoise_log (
  id TEXT PRIMARY KEY,
  permit_id TEXT NOT NULL,
  engagement_id TEXT NOT NULL,
  row_no INTEGER NOT NULL,
  date_received TEXT NOT NULL,
  tortoise_id TEXT NOT NULL,
  sex TEXT NOT NULL,
  size_mm INTEGER,
  weight_g INTEGER,
  health TEXT,
  release_date TEXT,
  marking_type TEXT,
  marked_by TEXT,
  released_by TEXT,
  on_map TEXT,
  on_table TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS tortoise_log_permit ON tortoise_log(permit_id);
CREATE INDEX IF NOT EXISTS tortoise_log_engagement ON tortoise_log(engagement_id);
CREATE INDEX IF NOT EXISTS tortoise_log_tortoise_id ON tortoise_log(tortoise_id);

CREATE TABLE IF NOT EXISTS tortoise_log_audit (
  id TEXT PRIMARY KEY,
  log_id TEXT NOT NULL,
  permit_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT
);

CREATE INDEX IF NOT EXISTS tortoise_log_audit_permit ON tortoise_log_audit(permit_id);

CREATE TABLE IF NOT EXISTS transfer_records (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL UNIQUE,
  permit_id TEXT NOT NULL,
  engagement_id TEXT NOT NULL,
  project_name TEXT NOT NULL,
  permit_no TEXT NOT NULL,
  number_permitted INTEGER NOT NULL,
  consultant TEXT NOT NULL,
  transfer_date TEXT NOT NULL,
  permittee_name TEXT NOT NULL,
  signature_name TEXT,
  signature_date TEXT,
  signature_stamped_by TEXT,
  signature_stamped_at TEXT,
  no_transferred INTEGER NOT NULL,
  no_accepted INTEGER NOT NULL,
  health_notes TEXT,
  voided INTEGER NOT NULL DEFAULT 0,
  resign_needed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE INDEX IF NOT EXISTS transfer_records_permit ON transfer_records(permit_id);
CREATE INDEX IF NOT EXISTS transfer_records_engagement ON transfer_records(engagement_id);

CREATE TABLE IF NOT EXISTS transfer_record_audit (
  id TEXT PRIMARY KEY,
  transfer_id TEXT NOT NULL,
  permit_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT
);

CREATE INDEX IF NOT EXISTS transfer_record_audit_permit ON transfer_record_audit(permit_id);

CREATE TABLE IF NOT EXISTS project_summaries (
  permit_id TEXT PRIMARY KEY,
  engagement_id TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0,
  adults_count INTEGER,
  juveniles_count INTEGER,
  hatchlings_count INTEGER,
  nests_count INTEGER,
  final_invoice_sent INTEGER NOT NULL DEFAULT 0,
  consultant_override TEXT,
  project_override TEXT,
  permittee_override TEXT,
  county_override TEXT,
  permitted_override INTEGER,
  expiration_override TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS project_summaries_engagement ON project_summaries(engagement_id);

CREATE TABLE IF NOT EXISTS endowment_accruals (
  id TEXT PRIMARY KEY,
  permit_id TEXT NOT NULL,
  engagement_id TEXT NOT NULL,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  received_date TEXT NOT NULL,
  tortoise_count INTEGER NOT NULL,
  rate_cents INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source, source_id)
);

CREATE INDEX IF NOT EXISTS endowment_accruals_permit ON endowment_accruals(permit_id);

CREATE TABLE IF NOT EXISTS endowment_deposits (
  id TEXT PRIMARY KEY,
  deposit_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  reference TEXT NOT NULL,
  note TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS endowment_deposit_allocations (
  deposit_id TEXT NOT NULL,
  permit_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  PRIMARY KEY (deposit_id, permit_id)
);

CREATE INDEX IF NOT EXISTS endowment_deposit_allocations_permit ON endowment_deposit_allocations(permit_id);
