-- Admin oversight. Additive only. Does not edit 0001–0007.
-- Also created lazily at runtime by lib/admin/schema.ts.

CREATE TABLE IF NOT EXISTS admin_notes (
  id TEXT PRIMARY KEY,
  engagement_id TEXT NOT NULL,
  body TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_notes_engagement ON admin_notes(engagement_id, created_at);

CREATE TABLE IF NOT EXISTS admin_events (
  id TEXT PRIMARY KEY,
  engagement_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS admin_events_engagement ON admin_events(engagement_id, at);

CREATE TABLE IF NOT EXISTS invoice_payment_snapshots (
  delivery_id TEXT PRIMARY KEY,
  engagement_id TEXT NOT NULL,
  qbo_invoice_id TEXT NOT NULL,
  doc_number TEXT,
  status TEXT NOT NULL,
  amount_paid REAL NOT NULL,
  date_last_paid TEXT,
  balance REAL,
  total_amt REAL,
  total_tax REAL,
  pretax_amt REAL,
  credited_amt REAL,
  pretax_needs_check INTEGER NOT NULL DEFAULT 0,
  due_date TEXT,
  email_status TEXT,
  payments_json TEXT,
  last_refreshed TEXT NOT NULL,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS invoice_payment_snapshots_engagement
  ON invoice_payment_snapshots(engagement_id);
CREATE INDEX IF NOT EXISTS invoice_payment_snapshots_refreshed
  ON invoice_payment_snapshots(last_refreshed);

CREATE TABLE IF NOT EXISTS payment_refresh_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT
);

-- Order-safe if 0007 has not run yet. Claims use a primary key on invoice_id
-- so a second payout for the same invoice fails without requiring a unique
-- index on older payout-link rows.
CREATE TABLE IF NOT EXISTS firm_commission_payout_invoices (
  payout_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  PRIMARY KEY (payout_id, invoice_id)
);

CREATE TABLE IF NOT EXISTS firm_commission_invoice_claims (
  invoice_id TEXT PRIMARY KEY,
  payout_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

INSERT OR IGNORE INTO firm_commission_invoice_claims (invoice_id, payout_id, created_at)
SELECT invoice_id, MIN(payout_id), '1970-01-01T00:00:00.000Z'
FROM firm_commission_payout_invoices
GROUP BY invoice_id;
