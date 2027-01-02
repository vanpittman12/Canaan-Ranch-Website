import { effectiveCommissionRate } from "../agent/commission";
import { getFirmStore } from "../agent/firm-store";
import { getAgentStore } from "../agent/store";
import { notifyVanProblem } from "../agent/notify";
import { firmsEnabled } from "../feature-flags";
import { listEngagements } from "../store";
import type { DeliveryRecord } from "../agent/types";
import type { Engagement } from "../types";
import { getAdminStore } from "./store";
import type { PaymentSnapshot } from "./types";

export type CommissionState =
  | "not_set"
  | "pending"
  | "owed"
  | "paid"
  | "cancelled"
  | "reversed";

export type CommissionRow = {
  firmId: string;
  firmName: string;
  engagementId: string;
  reference: string;
  deliveryId: string;
  invoiceId: string;
  docNumber: string | null;
  deliveryDate: string | null;
  ratePercent: number | null;
  pretaxAmt: number | null;
  creditedAmt: number | null;
  commissionableAmt: number | null;
  commissionCents: number | null;
  pretaxNeedsCheck: boolean;
  state: CommissionState;
  paymentStatus: PaymentSnapshot["status"] | null;
  amountPaid: number | null;
};

export const COMMISSION_STATE_LABELS: Record<CommissionState, string> = {
  not_set: "Not set",
  pending: "Pending",
  owed: "Owed",
  paid: "Paid",
  cancelled: "Cancelled",
  reversed: "Reversed",
};

/** Half-up to cents. Rate is a percent such as 7 or 7.25. */
export function commissionCents(pretaxAmt: number, ratePercent: number) {
  const raw = pretaxAmt * (ratePercent / 100) * 100;
  return Math.floor(raw + 0.5);
}

/**
 * Pre-tax total comes from the payment snapshot. If QuickBooks omitted TotalTax,
 * the snapshot already used invoice line amounts when they were present.
 */
export function pretaxFromSnapshot(snapshot: PaymentSnapshot | null, delivery: DeliveryRecord) {
  if (snapshot?.pretaxAmt != null) {
    return snapshot.pretaxAmt;
  }
  if (snapshot?.totalAmt != null && snapshot.totalTax != null) {
    return Math.round((snapshot.totalAmt - snapshot.totalTax) * 100) / 100;
  }
  if (snapshot?.totalAmt != null) {
    return snapshot.totalAmt;
  }
  return delivery.invoiceTotal ?? delivery.totalAmount;
}

function invoiceVoided(delivery: DeliveryRecord, snapshot: PaymentSnapshot | null) {
  return (
    delivery.status === "voided" ||
    delivery.invoiceStatus === "voided" ||
    snapshot?.status === "voided"
  );
}

export function creditedAmount(snapshot: PaymentSnapshot | null) {
  return snapshot?.creditedAmt ?? 0;
}

export function commissionableAmount(snapshot: PaymentSnapshot | null, delivery: DeliveryRecord) {
  const pretax = pretaxFromSnapshot(snapshot, delivery);
  if (pretax == null) {
    return null;
  }
  return Math.max(0, Math.round((pretax - creditedAmount(snapshot)) * 100) / 100);
}

function fullyCredited(snapshot: PaymentSnapshot | null, delivery: DeliveryRecord) {
  const pretax = pretaxFromSnapshot(snapshot, delivery);
  const credited = creditedAmount(snapshot);
  return pretax != null && pretax > 0 && credited + 0.001 >= pretax;
}

function paymentsCoverRemainder(snapshot: PaymentSnapshot | null, delivery: DeliveryRecord) {
  const remaining = commissionableAmount(snapshot, delivery);
  if (remaining == null || remaining <= 0) {
    return false;
  }
  const paid = snapshot?.amountPaid ?? 0;
  return paid + 0.001 >= remaining && (snapshot?.balance ?? 1) <= 0;
}

export function classifyCommission(input: {
  ratePercent: number | null;
  delivery: DeliveryRecord;
  snapshot: PaymentSnapshot | null;
  paidOut: boolean;
}): CommissionState {
  if (input.ratePercent == null) {
    return "not_set";
  }
  const voided = invoiceVoided(input.delivery, input.snapshot) || fullyCredited(input.snapshot, input.delivery);
  if (voided && input.paidOut) {
    return "reversed";
  }
  if (voided) {
    return "cancelled";
  }
  if (input.paidOut) {
    return "paid";
  }
  const deliveryRecorded = input.delivery.status !== "voided";
  if (deliveryRecorded && paymentsCoverRemainder(input.snapshot, input.delivery)) {
    return "owed";
  }
  return "pending";
}

export async function loadCommissionRows(options?: { firmId?: string }) {
  if (!firmsEnabled()) {
    return [] as CommissionRow[];
  }
  const firms = await getFirmStore();
  const agents = await getAgentStore();
  const admin = await getAdminStore();
  const [firmRows, assignments, deliveries, snapshots, payouts, engagements] = await Promise.all([
    firms.listFirms(),
    firms.listAssignments(),
    agents.listAllDeliveries(),
    admin.listSnapshots(),
    firms.listPayouts(),
    listEngagements(),
  ]);
  const firmById = new Map(firmRows.map((row) => [row.id, row]));
  const assignmentByEngagement = new Map(assignments.map((row) => [row.engagementId, row]));
  const snapshotByDelivery = new Map(snapshots.map((row) => [row.deliveryId, row]));
  const engagementById = new Map(engagements.map((row) => [row.id, row]));
  const paidInvoiceIds = new Set(payouts.flatMap((row) => row.invoiceIds));
  const rows: CommissionRow[] = [];

  for (const delivery of deliveries) {
    if (!delivery.invoiceId) {
      continue;
    }
    const assignment = assignmentByEngagement.get(delivery.engagementId);
    if (!assignment?.firmId) {
      continue;
    }
    if (options?.firmId && assignment.firmId !== options.firmId) {
      continue;
    }
    const firm = firmById.get(assignment.firmId);
    const engagement = engagementById.get(delivery.engagementId);
    if (!firm || !engagement) {
      continue;
    }
    const override = await firms.getOverride(engagement.id);
    const ratePercent = effectiveCommissionRate({
      overridePercent: override,
      firmPercent: firm.commissionPercent,
    });
    const snapshot = snapshotByDelivery.get(delivery.id) ?? null;
    const pretaxAmt = pretaxFromSnapshot(snapshot, delivery);
    const creditedAmt = creditedAmount(snapshot);
    const commissionableAmt = commissionableAmount(snapshot, delivery);
    const paidOut = paidInvoiceIds.has(delivery.invoiceId);
    const state = classifyCommission({
      ratePercent,
      delivery,
      snapshot,
      paidOut,
    });
    rows.push({
      firmId: firm.id,
      firmName: firm.name,
      engagementId: engagement.id,
      reference: engagement.reference,
      deliveryId: delivery.id,
      invoiceId: delivery.invoiceId,
      docNumber: delivery.invoiceDocNumber,
      deliveryDate: delivery.deliveryDate,
      ratePercent,
      pretaxAmt,
      creditedAmt,
      commissionableAmt,
      commissionCents:
        ratePercent == null || commissionableAmt == null ? null : commissionCents(commissionableAmt, ratePercent),
      pretaxNeedsCheck: Boolean(snapshot?.pretaxNeedsCheck),
      state,
      paymentStatus: snapshot?.status ?? null,
      amountPaid: snapshot?.amountPaid ?? null,
    });
  }
  return rows;
}

export function commissionTotals(rows: CommissionRow[]) {
  const totals = { pending: 0, owed: 0, paid: 0 };
  for (const row of rows) {
    if (row.commissionCents == null) {
      continue;
    }
    if (row.state === "pending") totals.pending += row.commissionCents;
    if (row.state === "owed") totals.owed += row.commissionCents;
    if (row.state === "paid") totals.paid += row.commissionCents;
  }
  return totals;
}

export async function alertReversedCommissions() {
  if (!firmsEnabled()) {
    return;
  }
  const rows = await loadCommissionRows();
  const agents = await getAgentStore();
  for (const row of rows.filter((item) => item.state === "reversed")) {
    const key = `commission-reversed-${row.invoiceId}`;
    if (await agents.claimAlert(key, new Date().toISOString())) {
      await notifyVanProblem(
        "Commission needs attention",
        `Invoice ${row.docNumber ?? row.invoiceId} for ${row.firmName} was voided or credited after the commission was marked paid.`,
      );
    }
  }
}

export async function engagementCommissionRate(engagement: Engagement) {
  const firms = await getFirmStore();
  const assignment = await firms.getAssignment(engagement.id);
  const firm = assignment?.firmId ? await firms.getFirm(assignment.firmId) : null;
  const override = await firms.getOverride(engagement.id);
  return effectiveCommissionRate({
    overridePercent: override,
    firmPercent: firm?.commissionPercent ?? null,
  });
}
