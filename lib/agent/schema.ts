/** Runtime CREATE TABLE IF NOT EXISTS matching migrations/0005_agent_portal.sql
 * and the additive firm tables in migrations/0007_agent_firms.sql. */
export const AGENT_PORTAL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    email_normalized TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    invited_at TEXT,
    deactivated_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS engagement_permits (
    id TEXT PRIMARY KEY,
    engagement_id TEXT NOT NULL,
    permit_number TEXT NOT NULL,
    agent_id TEXT,
    agent_name TEXT NOT NULL DEFAULT '',
    agent_email TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    invited_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (engagement_id, permit_number)
  )`,
  `CREATE INDEX IF NOT EXISTS engagement_permits_agent ON engagement_permits(agent_id)`,
  `CREATE INDEX IF NOT EXISTS engagement_permits_engagement ON engagement_permits(engagement_id)`,
  `CREATE TABLE IF NOT EXISTS agent_login_tokens (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agent_sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS agent_sessions_email ON agent_sessions(email)`,
  `CREATE TABLE IF NOT EXISTS engagement_delivery_settings (
    engagement_id TEXT PRIMARY KEY,
    capacity_override INTEGER NOT NULL DEFAULT 0,
    expiration_override INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS engagement_capacity (
    engagement_id TEXT PRIMARY KEY,
    reserved INTEGER NOT NULL,
    accepted_total INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY,
    engagement_id TEXT NOT NULL,
    permit_id TEXT NOT NULL,
    permit_number TEXT NOT NULL,
    delivery_date TEXT NOT NULL,
    adults INTEGER NOT NULL,
    juveniles INTEGER NOT NULL,
    note TEXT,
    submitted_by_email TEXT NOT NULL,
    submitted_by_name TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    status TEXT NOT NULL,
    adult_rate INTEGER NOT NULL,
    juvenile_rate INTEGER NOT NULL,
    adult_amount INTEGER NOT NULL,
    juvenile_amount INTEGER NOT NULL,
    total_amount INTEGER NOT NULL,
    submit_nonce TEXT NOT NULL UNIQUE,
    invoice_request_id TEXT NOT NULL UNIQUE,
    invoice_status TEXT NOT NULL,
    invoice_id TEXT,
    invoice_doc_number TEXT,
    invoice_sync_token TEXT,
    invoice_email_status TEXT,
    invoice_balance REAL,
    invoice_total REAL,
    invoice_url TEXT,
    invoice_error TEXT,
    invoice_attempts INTEGER NOT NULL DEFAULT 0,
    invoice_next_retry_at INTEGER,
    invoice_alerted INTEGER NOT NULL DEFAULT 0,
    qbo_customer_id TEXT,
    invoice_lock_owner TEXT,
    invoice_lock_until INTEGER,
    qbo_realm_id TEXT,
    invoice_desired TEXT NOT NULL DEFAULT 'create',
    row_version INTEGER NOT NULL DEFAULT 1,
    invoice_pending_request_id TEXT,
    invoice_pending_body TEXT,
    invoice_pending_sync_token TEXT,
    invoice_pending_kind TEXT,
    invoice_pending_realm_id TEXT,
    invoice_create_sent_at INTEGER,
    invoice_create_unknown INTEGER NOT NULL DEFAULT 0,
    invoice_suspect_id TEXT,
    invoice_suspect_doc_number TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS deliveries_engagement ON deliveries(engagement_id)`,
  `CREATE INDEX IF NOT EXISTS deliveries_permit ON deliveries(permit_id)`,
  `CREATE INDEX IF NOT EXISTS deliveries_invoice_retry ON deliveries(invoice_status, invoice_next_retry_at)`,
  `CREATE TABLE IF NOT EXISTS delivery_audit (
    id TEXT PRIMARY KEY,
    delivery_id TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT NOT NULL,
    actor TEXT NOT NULL,
    at TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS delivery_audit_delivery ON delivery_audit(delivery_id)`,
  `CREATE TABLE IF NOT EXISTS qbo_connection (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    environment TEXT NOT NULL,
    realm_id TEXT NOT NULL,
    refresh_token_enc TEXT NOT NULL,
    access_token_enc TEXT,
    access_expires_at INTEGER,
    refresh_expires_at INTEGER,
    token_version INTEGER NOT NULL,
    income_item_id TEXT,
    income_item_name TEXT,
    connected_at TEXT NOT NULL,
    status TEXT NOT NULL,
    last_error TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS qbo_oauth_states (
    state TEXT PRIMARY KEY,
    environment TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    admin_session TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS qbo_customers (
    engagement_id TEXT PRIMARY KEY,
    realm_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    display_name TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ops_alerts (
    problem_key TEXT PRIMARY KEY,
    sent_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS qbo_refresh_lock (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    locked_until INTEGER NOT NULL,
    owner TEXT NOT NULL
  )`,
];

/** Runtime schema matching migrations/0007_agent_firms.sql. Additive only. */
export const AGENT_FIRMS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS firms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    needs_review INTEGER NOT NULL DEFAULT 0,
    commission_percent TEXT NOT NULL DEFAULT '7.00',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deactivated_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS firm_gta_numbers (
    firm_id TEXT NOT NULL,
    gta TEXT NOT NULL,
    PRIMARY KEY (firm_id, gta)
  )`,
  `CREATE TABLE IF NOT EXISTS agent_firm_memberships (
    agent_id TEXT PRIMARY KEY,
    firm_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS agent_firm_memberships_firm ON agent_firm_memberships(firm_id)`,
  `CREATE TABLE IF NOT EXISTS engagement_firm_assignments (
    engagement_id TEXT PRIMARY KEY,
    firm_id TEXT,
    assigned_at TEXT,
    assigned_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS engagement_firm_assignments_firm ON engagement_firm_assignments(firm_id)`,
  `CREATE TABLE IF NOT EXISTS engagement_firm_suggestions (
    engagement_id TEXT PRIMARY KEY,
    firm_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS firm_assignment_audit (
    id TEXT PRIMARY KEY,
    engagement_id TEXT NOT NULL,
    action TEXT NOT NULL,
    from_firm_id TEXT,
    to_firm_id TEXT,
    actor TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS firm_assignment_audit_engagement ON firm_assignment_audit(engagement_id)`,
  `CREATE TABLE IF NOT EXISTS reservation_letter_issues (
    engagement_id TEXT PRIMARY KEY,
    issued_at TEXT,
    issued_by_kind TEXT,
    issued_by_id TEXT,
    issued_by_label TEXT,
    claim_owner TEXT,
    claim_until INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS firm_commission_audit (
    id TEXT PRIMARY KEY,
    firm_id TEXT,
    engagement_id TEXT,
    previous_percent TEXT,
    next_percent TEXT,
    actor TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS firm_commission_audit_firm ON firm_commission_audit(firm_id)`,
  `CREATE INDEX IF NOT EXISTS firm_commission_audit_engagement ON firm_commission_audit(engagement_id)`,
  `CREATE TABLE IF NOT EXISTS engagement_commission_overrides (
    engagement_id TEXT PRIMARY KEY,
    commission_percent TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS firm_commission_payouts (
    id TEXT PRIMARY KEY,
    firm_id TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    paid_date TEXT NOT NULL,
    reference TEXT,
    note TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS firm_commission_payouts_firm ON firm_commission_payouts(firm_id)`,
  `CREATE TABLE IF NOT EXISTS firm_commission_payout_invoices (
    payout_id TEXT NOT NULL,
    invoice_id TEXT NOT NULL,
    PRIMARY KEY (payout_id, invoice_id)
  )`,
  `CREATE TABLE IF NOT EXISTS firm_migration_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    agents_migrated_at TEXT
  )`,
];
