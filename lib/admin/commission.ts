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
  ratePercent: number | null;
  pretaxAmt: number | null;
  commissionCents: number | null;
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
 * Pre-tax total is QuickBooks TotalAmt minus TotalTax when tax is present.
 * If QuickBooks did not return a tax amount, TotalAmt is treated as the subtotal.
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

function credited(snapshot: PaymentSnapshot | null) {
  return Boolean(snapshot && snapshot.totalAmt === 0 && snapshot.status !== "paid");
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
  const voided = invoiceVoided(input.delivery, input.snapshot) || credited(input.snapshot);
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
  const fullyPaid = input.snapshot?.status === "paid" && (input.snapshot.balance ?? 1) <= 0;
  if (deliveryRecorded && fullyPaid) {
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
    const paidOut =
      paidInvoiceIds.has(delivery.invoiceId) ||
      Boolean(delivery.invoiceDocNumber && paidInvoiceIds.has(delivery.invoiceDocNumber));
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
      ratePercent,
      pretaxAmt,
      commissionCents: ratePercent == null || pretaxAmt == null ? null : commissionCents(pretaxAmt, ratePercent),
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
