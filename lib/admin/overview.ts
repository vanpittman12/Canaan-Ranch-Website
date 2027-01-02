import { getAgentStore } from "../agent/store";
import { formatEastern } from "../agent/dates";
import { isAwaitingSellerSignature } from "../engagement";
import { adminOversightEnabled, agentPortalEnabled, fwcMatchEnabled, qboSetupEnabled } from "../feature-flags";
import { getFwcStore } from "../fwc/store";
import { buildPermitView, deliveredOnPermit } from "../fwc/warnings";
import { getDraftStore } from "../intake-drafts";
import { businessDateOnly } from "../money";
import { listEngagements } from "../store";
import { capacityTotals, engagementExpirationDate } from "./capacity";
import { loadSiteCapacityTotal } from "./settings";
import { listCancelledEngagementIds } from "./lifecycle";
import { backfillEngagementRateSnapshots } from "./rate-snapshots";
import { commissionTotals, loadCommissionRows } from "./commission";
import { paymentTotals } from "./payments";
import { getAdminStore } from "./store";
import { getFirmStore } from "../agent/firm-store";
import { firmsEnabled } from "../feature-flags";
import { NEAR_EXPIRATION_DAYS, type AttentionItem } from "./types";

function daysUntil(date: string, today: string) {
  const end = Date.parse(`${date}T00:00:00Z`);
  const start = Date.parse(`${today}T00:00:00Z`);
  return Math.floor((end - start) / 86_400_000);
}

export async function loadAdminOverview(now: Date = new Date()) {
  if (!adminOversightEnabled()) {
    throw new Error("Admin oversight is off.");
  }
  const engagements = await listEngagements();
  const agents = qboSetupEnabled() ? await getAgentStore() : null;
  const qboConnection = agents ? await agents.getQboConnection() : null;
  const deliveries = agents ? await agents.listAllDeliveries() : [];
  const permits = agents ? await agents.listAllPermits() : [];
  let issuedIds: string[] = [];
  try {
    issuedIds = await (await getFirmStore()).listIssuedEngagementIds();
  } catch (error) {
    console.error("[admin-oversight] letter issues load failed", error);
  }
  await backfillEngagementRateSnapshots();
  const capacity = capacityTotals({
    engagements,
    deliveries,
    issuedIds,
    totalCapacity: await loadSiteCapacityTotal(),
    cancelledIds: await listCancelledEngagementIds(),
  });
  const commissions = firmsEnabled() ? await loadCommissionRows() : [];
  const admin = await getAdminStore();
  const snapshots = await admin.listSnapshots();
  const refresh = await admin.getRefreshState();
  const payments = paymentTotals(snapshots, now);

  let drafts: Array<{ id: string; label: string; lastActivityAt: number }> = [];
  try {
    const store = await getDraftStore();
    const rows = await store.listRecent(8);
    drafts = rows
      .filter((row) => row.status !== "completed")
      .map((row) => ({
        id: row.id,
        label: row.fields.buyerLegalName || row.fields.buyerEmail || "Unfinished intake",
        lastActivityAt: row.lastActivityAt,
      }));
  } catch (error) {
    console.error("[admin-oversight] drafts load failed", error);
  }

  const recentIntakes = [...engagements]
    .filter((row) => row.submittedAt)
    .sort((a, b) => (b.submittedAt ?? "").localeCompare(a.submittedAt ?? ""))
    .slice(0, 8);

  const attention: AttentionItem[] = [];
  for (const engagement of engagements) {
    if (engagement.status === "pending_review" || engagement.status === "changes_requested") {
      attention.push({
        id: `review-${engagement.id}`,
        kind: "review",
        title: `${engagement.reference} is waiting for review`,
        detail: engagement.intake.buyerLegalName,
        href: `/admin/engagements/${engagement.id}`,
      });
    }
    if (isAwaitingSellerSignature(engagement.status)) {
      attention.push({
        id: `sign-${engagement.id}`,
        kind: "signature",
        title: `${engagement.reference} is waiting for seller signature`,
        detail: engagement.intake.buyerLegalName,
        href: `/admin/engagements/${engagement.id}`,
      });
    }
    if (
      engagement.reservationLetter.status === "awaiting_send" ||
      engagement.reservationLetter.status === "draft"
    ) {
      attention.push({
        id: `letter-${engagement.id}`,
        kind: "letter",
        title: `${engagement.reference} reservation letter is waiting for approval`,
        detail: engagement.intake.buyerLegalName,
        href: `/admin/engagements/${engagement.id}`,
      });
    }
    const expiration = engagementExpirationDate(engagement);
    const today = businessDateOnly(now.toISOString());
    if (issuedIds.includes(engagement.id) && expiration) {
      const left = daysUntil(expiration, today);
      if (left <= NEAR_EXPIRATION_DAYS) {
        attention.push({
          id: `expire-${engagement.id}`,
          kind: "expiration",
          title:
            left < 0
              ? `${engagement.reference} reservation has expired`
              : `${engagement.reference} reservation expires in ${left} day${left === 1 ? "" : "s"}`,
          detail: engagement.intake.buyerLegalName,
          href: `/admin/engagements/${engagement.id}`,
        });
      }
    }
  }

  for (const delivery of deliveries) {
    if (
      delivery.invoiceStatus === "failed" ||
      delivery.invoiceStatus === "manual" ||
      delivery.invoiceCreateUnknown ||
      delivery.invoiceStatus === "pending"
    ) {
      const engagement = engagements.find((row) => row.id === delivery.engagementId);
      attention.push({
        id: `invoice-${delivery.id}`,
        kind: "invoice",
        title:
          delivery.invoiceStatus === "manual"
            ? `${engagement?.reference ?? "A delivery"} needs a manual invoice`
            : `${engagement?.reference ?? "A delivery"} invoice is stuck`,
        detail: delivery.invoiceError ?? delivery.permitNumber,
        href: `/admin/engagements/${delivery.engagementId}`,
      });
    }
  }

  if (qboSetupEnabled()) {
    for (const permit of permits) {
      if (permit.status === "active" && !permit.agentId) {
        const engagement = engagements.find((row) => row.id === permit.engagementId);
        attention.push({
          id: `permit-${permit.id}`,
          kind: "permit",
          title: `Permit ${permit.permitNumber} is not assigned`,
          detail: engagement?.reference ?? "Open the engagement to assign it",
          href: `/admin/engagements/${permit.engagementId}`,
        });
      }
    }
  }

  let fwcMismatchCount = 0;
  if (fwcMatchEnabled() && agents) {
    const fwc = await getFwcStore();
    const allAgents = await agents.listAgents();
    for (const permit of permits.filter((row) => row.status === "active")) {
      const check = await fwc.getCheck(permit.id);
      const assigned = permit.agentId ? await agents.getAgent(permit.agentId) : null;
      const permitDeliveries = deliveries.filter((row) => row.permitId === permit.id);
      const view = buildPermitView({
        permit,
        check,
        agents: allAgents,
        assignedAgent: assigned,
        delivered: deliveredOnPermit(permitDeliveries),
        now,
      });
      if (view.warnings.length > 0) {
        fwcMismatchCount += 1;
        const engagement = engagements.find((row) => row.id === permit.engagementId);
        attention.push({
          id: `fwc-${permit.id}`,
          kind: "fwc",
          title: `FWC mismatch on permit ${permit.permitNumber}`,
          detail: view.warnings[0]?.message ?? engagement?.reference ?? "",
          href: `/admin/engagements/${permit.engagementId}`,
        });
      }
    }
  }

  return {
    capacity,
    recentIntakes,
    drafts,
    attention,
    payments,
    commissions,
    commissionTotals: commissionTotals(commissions),
    qboConnected: qboConnection?.status === "connected",
    refresh,
    snapshots,
    featureCounts: {
      qboSetup: qboSetupEnabled(),
      agentPortal: agentPortalEnabled(),
      fwcMatch: fwcMatchEnabled(),
      unassignedPermits: permits.filter((row) => row.status === "active" && !row.agentId).length,
      stuckInvoices: deliveries.filter(
        (row) =>
          row.invoiceStatus === "failed" ||
          row.invoiceStatus === "manual" ||
          row.invoiceCreateUnknown ||
          row.invoiceStatus === "pending",
      ).length,
      fwcMismatches: fwcMismatchCount,
    },
    formatEastern,
  };
}
