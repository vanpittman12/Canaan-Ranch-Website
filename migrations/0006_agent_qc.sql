-- Additive columns for invoice lock recovery, realm binding, and OAuth session state.
ALTER TABLE deliveries ADD COLUMN invoice_lock_owner TEXT;
ALTER TABLE deliveries ADD COLUMN invoice_lock_until INTEGER;
ALTER TABLE deliveries ADD COLUMN qbo_realm_id TEXT;
ALTER TABLE qbo_oauth_states ADD COLUMN admin_session TEXT NOT NULL DEFAULT '';
