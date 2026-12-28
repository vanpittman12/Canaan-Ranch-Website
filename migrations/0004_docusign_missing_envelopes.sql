-- Envelopes DocuSign reported as gone. Also created lazily at runtime by
-- lib/docusign-missing-envelopes.ts so polling still works if this migration
-- has not been applied remotely.
CREATE TABLE IF NOT EXISTS docusign_missing_envelopes (
  envelope_id TEXT PRIMARY KEY,
  engagement_id TEXT NOT NULL,
  reference TEXT NOT NULL,
  marked_at TEXT NOT NULL
);
