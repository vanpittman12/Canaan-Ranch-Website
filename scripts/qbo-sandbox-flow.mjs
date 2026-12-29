#!/usr/bin/env node
/**
 * Opt-in Intuit sandbox flow. Does nothing unless QBO_SANDBOX_TEST=1 and
 * sandbox client credentials are set. Never run against a live company.
 *
 *   QBO_SANDBOX_TEST=1 QBO_ENVIRONMENT=sandbox QBO_CLIENT_ID=... QBO_CLIENT_SECRET=... \
 *     node scripts/qbo-sandbox-flow.mjs
 */
if (process.env.QBO_SANDBOX_TEST !== "1") {
  console.log("Skipped. Set QBO_SANDBOX_TEST=1 and sandbox credentials to run.");
  process.exit(0);
}
if (process.env.QBO_ENVIRONMENT !== "sandbox") {
  console.error("Refusing to run: QBO_ENVIRONMENT must be sandbox.");
  process.exit(1);
}
if (!process.env.QBO_CLIENT_ID || !process.env.QBO_CLIENT_SECRET) {
  console.error("Set QBO_CLIENT_ID and QBO_CLIENT_SECRET for the sandbox app.");
  process.exit(1);
}

console.log(`
Sandbox credentials are present, but this environment has no stored OAuth
refresh token for a sandbox company. Complete the admin Connect flow against
the sandbox app, then re-run with a stored connection.

This script will not contact production QuickBooks.
`);
