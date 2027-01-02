-- Agent firms. Additive only. Does not edit 0005 or 0006.
-- Also created lazily at runtime by lib/agent/schema.ts when FIRMS_ENABLED is on.
-- Every statement is IF NOT EXISTS so this file is safe before or after the
-- runtime schema, and safe to run again. Firm membership lives in its own
-- table so this migration never ALTERs agents.

CREATE TABLE IF NOT EXISTS firms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  needs_review INTEGER NOT NULL DEFAULT 0,
  commission_percent TEXT NOT NULL DEFAULT '7.00',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deactivated_at TEXT
);

CREATE TABLE IF NOT EXISTS firm_gta_numbers (
  firm_id TEXT NOT NULL,
  gta TEXT NOT NULL,
  PRIMARY KEY (firm_id, gta)
);

CREATE TABLE IF NOT EXISTS agent_firm_memberships (
  agent_id TEXT PRIMARY KEY,
  firm_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_firm_memberships_firm ON agent_firm_memberships(firm_id);

CREATE TABLE IF NOT EXISTS engagement_firm_assignments (
  engagement_id TEXT PRIMARY KEY,
  firm_id TEXT,
  assigned_at TEXT,
  assigned_by TEXT
);

CREATE INDEX IF NOT EXISTS engagement_firm_assignments_firm ON engagement_firm_assignments(firm_id);

CREATE TABLE IF NOT EXISTS engagement_firm_suggestions (
  engagement_id TEXT PRIMARY KEY,
  firm_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS firm_assignment_audit (
  id TEXT PRIMARY KEY,
  engagement_id TEXT NOT NULL,
  action TEXT NOT NULL,
  from_firm_id TEXT,
  to_firm_id TEXT,
  actor TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS firm_assignment_audit_engagement ON firm_assignment_audit(engagement_id);

CREATE TABLE IF NOT EXISTS reservation_letter_issues (
  engagement_id TEXT PRIMARY KEY,
  issued_at TEXT,
  issued_by_kind TEXT,
  issued_by_id TEXT,
  issued_by_label TEXT,
  claim_owner TEXT,
  claim_until INTEGER
);

CREATE TABLE IF NOT EXISTS firm_commission_audit (
  id TEXT PRIMARY KEY,
  firm_id TEXT,
  engagement_id TEXT,
  previous_percent TEXT,
  next_percent TEXT,
  actor TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS firm_commission_audit_firm ON firm_commission_audit(firm_id);
CREATE INDEX IF NOT EXISTS firm_commission_audit_engagement ON firm_commission_audit(engagement_id);

CREATE TABLE IF NOT EXISTS engagement_commission_overrides (
  engagement_id TEXT PRIMARY KEY,
  commission_percent TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS firm_commission_payouts (
  id TEXT PRIMARY KEY,
  firm_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  paid_date TEXT NOT NULL,
  reference TEXT,
  note TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS firm_commission_payouts_firm ON firm_commission_payouts(firm_id);

CREATE TABLE IF NOT EXISTS firm_commission_payout_invoices (
  payout_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  PRIMARY KEY (payout_id, invoice_id)
);

CREATE TABLE IF NOT EXISTS firm_migration_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  agents_migrated_at TEXT
);
