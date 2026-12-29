/**
 * Two independent switches. Both default off so production stays unchanged
 * after merge. QBO_SETUP_ENABLED opens admin QuickBooks connect and permit
 * setup. AGENT_PORTAL_ENABLED opens the agent portal, invites, deliveries,
 * and invoice creation.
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
