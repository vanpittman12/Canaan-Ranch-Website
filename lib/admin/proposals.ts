import { requireFirmEngagement, requireFirmUser, FirmError } from "../agent/firms";
import { adminOversightEnabled, firmsEnabled } from "../feature-flags";
import { getEngagement } from "../store";
import { recordAdminEvent } from "./events";
import { termsAreLocked, termsLockMessage } from "./lock";
import { applyEngagementRates } from "./rate-snapshots";
import { getAdminSettingsStore } from "./settings-store";
import { parseTortoiseRate } from "./rate-limits";
import type { RateProposal } from "./settings-types";

function requireOversightAndFirms() {
  if (!adminOversightEnabled() || !firmsEnabled()) {
    throw new FirmError("Not found.");
  }
}

function parseOptionalRate(value: unknown, label: string) {
  if (value == null || value === "") {
    return null;
  }
  try {
    return parseTortoiseRate(value, label);
  } catch {
    throw new Error(`Enter a whole-dollar ${label} from 1 to 100,000, or leave it blank.`);
  }
}

export async function proposeFirmRates(input: {
  email: string;
  engagementId: string;
  adultRate?: unknown;
  juvenileRate?: unknown;
  note: string;
}) {
  requireOversightAndFirms();
  const { user, firm, engagement } = await requireFirmEngagement(input.email, input.engagementId);
  if (termsAreLocked(engagement)) {
    throw new Error(termsLockMessage(engagement));
  }
  const adultRate = parseOptionalRate(input.adultRate, "adult rate");
  const juvenileRate = parseOptionalRate(input.juvenileRate, "juvenile rate");
  if (adultRate == null && juvenileRate == null) {
    throw new Error("Propose an adult rate, a juvenile rate, or both.");
  }
  const note = input.note.trim();
  if (!note) {
    throw new Error("Add a short note explaining the proposed rate.");
  }
  const store = await getAdminSettingsStore();
  if (await store.getOpenProposal(engagement.id)) {
    throw new Error("This engagement already has a rate proposal waiting for Van.");
  }
  const proposal: RateProposal = {
    id: crypto.randomUUID(),
    engagementId: engagement.id,
    firmId: firm.id,
    adultRate,
    juvenileRate,
    note,
    status: "open",
    proposedBy: user.email,
    proposedAt: new Date().toISOString(),
    decidedBy: null,
    decidedAt: null,
    decisionReason: null,
  };
  await store.saveProposal(proposal);
  await recordAdminEvent({
    engagementId: engagement.id,
    kind: "rate_proposal",
    summary: "Firm proposed a rate change",
    actor: user.email,
    detail: note,
  });
  return proposal;
}

export async function loadFirmProposalView(email: string, engagementId: string) {
  requireOversightAndFirms();
  const { firm } = await requireFirmEngagement(email, engagementId);
  const store = await getAdminSettingsStore();
  const proposals = (await store.listProposals(engagementId)).filter((row) => row.firmId === firm.id);
  return {
    open: proposals.find((row) => row.status === "open") ?? null,
    history: proposals,
    canPropose: !(await getEngagement(engagementId).then((row) => (row ? termsAreLocked(row) : true))),
  };
}

export async function decideRateProposal(input: {
  proposalId: string;
  decision: "approved" | "rejected";
  reason: string;
  actor?: string;
}) {
  if (!adminOversightEnabled()) {
    throw new Error("Admin oversight is off.");
  }
  const reason = input.reason.trim();
  if (!reason) {
    throw new Error("Enter a reason for this decision.");
  }
  const store = await getAdminSettingsStore();
  const proposal = await store.getProposal(input.proposalId);
  if (!proposal || proposal.status !== "open") {
    throw new Error("That proposal is no longer waiting.");
  }
  const engagement = await getEngagement(proposal.engagementId);
  if (!engagement) {
    throw new Error("Engagement not found.");
  }
  if (input.decision === "approved" && termsAreLocked(engagement)) {
    throw new Error(termsLockMessage(engagement));
  }
  const actor = input.actor ?? "Van";
  if (input.decision === "approved") {
    const fresh = (await getEngagement(proposal.engagementId)) ?? engagement;
    if (termsAreLocked(fresh)) {
      throw new Error(termsLockMessage(fresh));
    }
    const { engagementRates } = await import("../agent/rates");
    const current = engagementRates(fresh);
    await applyEngagementRates(
      fresh.id,
      {
        adultRate: proposal.adultRate ?? current.adultRate,
        juvenileRate: proposal.juvenileRate ?? current.juvenileRate,
      },
      "proposal",
    );
  }
  const decided: RateProposal = {
    ...proposal,
    status: input.decision,
    decidedBy: actor,
    decidedAt: new Date().toISOString(),
    decisionReason: reason,
  };
  await store.saveProposal(decided);
  await recordAdminEvent({
    engagementId: proposal.engagementId,
    kind: "rate_proposal_decision",
    summary: input.decision === "approved" ? "Rate proposal approved" : "Rate proposal rejected",
    actor,
    detail: reason,
  });
  return decided;
}

export async function listOpenRateProposals() {
  if (!adminOversightEnabled()) {
    return [];
  }
  return (await getAdminSettingsStore()).listProposals().then((rows) =>
    rows.filter((row) => row.status === "open"),
  );
}

export async function firmCanSeeProposal(email: string, proposalId: string) {
  requireOversightAndFirms();
  const { firm } = await requireFirmUser(email);
  const proposal = await (await getAdminSettingsStore()).getProposal(proposalId);
  if (!proposal || proposal.firmId !== firm.id) {
    throw new FirmError("Not found.");
  }
  await requireFirmEngagement(email, proposal.engagementId);
  return proposal;
}
