/**
 * Feature switches. All default off so production stays unchanged after merge.
 * QBO_SETUP_ENABLED opens admin QuickBooks connect and permit setup.
 * AGENT_PORTAL_ENABLED opens the agent portal, invites, deliveries, and
 * invoice creation. FWC_MATCH_ENABLED opens FWC permit matching and also
 * needs QBO_SETUP_ENABLED.
 * FIRMS_ENABLED switches agent access from one person per permit to firms.
 * It also needs QBO_SETUP_ENABLED and AGENT_PORTAL_ENABLED. A separate switch
 * keeps the current per-agent portal unchanged until Van turns firms on.
 * ADMIN_OVERSIGHT_ENABLED opens the admin overview, payment snapshots, notes,
 * history, documents, CSV exports, settings, engagement edits, rate proposals,
 * and per-session admin sign-out.
 * RECIPIENT_RECORDS_ENABLED opens FWC recipient-site logs, transfer records,
 * project summaries, the habitat endowment trust, and the master export.
 * It also needs FIRMS_ENABLED. Each of these two switches can be on without
 * the other.
 */
function flagOn(name: string) {
  return process.env[name]?.trim().toLowerCase() === "true";
}

export function qboSetupEnabled() {
  return flagOn("QBO_SETUP_ENABLED");
}

export function agentPortalEnabled() {
  return flagOn("AGENT_PORTAL_ENABLED");
}

export function fwcMatchEnabled() {
  return qboSetupEnabled() && flagOn("FWC_MATCH_ENABLED");
}

export function firmsEnabled() {
  return qboSetupEnabled() && agentPortalEnabled() && flagOn("FIRMS_ENABLED");
}

export function adminOversightEnabled() {
  return flagOn("ADMIN_OVERSIGHT_ENABLED");
}

export function recipientRecordsEnabled() {
  return firmsEnabled() && flagOn("RECIPIENT_RECORDS_ENABLED");
}
