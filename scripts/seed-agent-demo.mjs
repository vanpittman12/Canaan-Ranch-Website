#!/usr/bin/env node
/** Local-only seed: one executed engagement plus a permit for browser walkthroughs. */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";

const dir = path.join(process.cwd(), "data");
mkdirSync(dir, { recursive: true });
const file = path.join(dir, "engagements.json");
const now = new Date().toISOString();
const engagement = {
  id: "11111111-1111-4111-8111-111111111111",
  reference: "CP-2026-DEMO",
  status: "executed",
  effectiveDate: "2026-06-01",
  intake: {
    buyerLegalName: "Demo Buyer LLC",
    buyerAttention: "Alex Demo",
    buyerTitle: "Manager",
    buyerEmail: "buyer@demo.example",
    buyerStreet: "100 Demo Street",
    buyerCity: "Tampa",
    buyerState: "FL",
    buyerPostalCode: "33602",
    buyerPhone: "813-555-0100",
    tortoiseCount: 8,
    perGtRate: 6000,
    relocationCounty: "Hillsborough",
    authorizedAgentName: "Casey Nguyen",
    authorizedAgentCompany: "Demo Permitting",
    donorCompanyAffiliation: "Demo Donor",
    donorSiteName: "Demo donor site",
    donorSiteDescription: "Walkthrough only",
    buyerWitnessName: "Witness Demo",
    buyerWitnessEmail: "witness@demo.example",
    sellerWitnessName: "Canaan Witness",
    sellerWitnessEmail: "vpittman@bourne-partners.com",
  },
  signingMethod: "manual",
  signedArtifact: null,
  docusign: {
    mode: "stub",
    envelopeId: null,
    status: "not_sent",
    sentAt: null,
    completedAt: null,
    lastMessage: null,
    recipients: [],
  },
  reservationLetter: {
    status: "none",
    generatedAt: null,
    refreshedAt: null,
    sendApprovedAt: null,
    sentAt: null,
    storedName: null,
    filename: null,
    letterDate: null,
    source: null,
    notifyMode: null,
    lastError: null,
  },
  reviews: [],
  changeRequestNote: null,
  createdAt: now,
  updatedAt: now,
  submittedAt: now,
  acceptedAt: now,
  executedAt: now,
  archivedAt: null,
};

const existing = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
const next = Array.isArray(existing)
  ? [...existing.filter((row) => row.id !== engagement.id), engagement]
  : [engagement];
writeFileSync(file, JSON.stringify(next, null, 2));

const portal = {
  permits: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      engagementId: engagement.id,
      permitNumber: "GT-DEMO-1",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      status: "active",
      invitedAt: null,
      revokedAt: null,
      createdAt: now,
    },
  ],
  tokens: [],
  sessions: [],
  settings: [],
  capacity: [],
  deliveries: [],
  audit: [],
  connection: null,
  oauth: [],
  customers: [],
  alerts: [],
  lock: null,
};
writeFileSync(path.join(dir, "agent-portal.json"), JSON.stringify(portal, null, 2));
console.log("Seeded CP-2026-DEMO and permit GT-DEMO-1 for casey@agent.example");
