import { getAgentStore } from "../agent/store";
import { listEngagements } from "../store";
import { inDateRange, toCsv } from "./csv";
import { getAdminStore } from "./store";
import { PAYMENT_STATUS_LABELS } from "./types";
import { COMMISSION_STATE_LABELS, loadCommissionRows } from "./commission";

export async function exportEngagementsCsv(from: string | null, to: string | null) {
  const engagements = (await listEngagements()).filter((row) =>
    inDateRange(row.submittedAt ?? row.createdAt, from, to),
  );
  return toCsv(
    [
      "Reference",
      "Buyer",
      "Company",
      "Email",
      "County",
      "Tortoises",
      "Status",
      "Letter",
      "Hidden",
      "Submitted",
    ],
    engagements.map((row) => [
      row.reference,
      row.intake.buyerLegalName,
      row.intake.donorCompanyAffiliation,
      row.intake.buyerEmail,
      row.intake.relocationCounty,
      row.intake.tortoiseCount,
      row.status,
      row.reservationLetter.status,
      row.archivedAt ? "yes" : "no",
      row.submittedAt ?? row.createdAt,
    ]),
  );
}

export async function exportDeliveriesCsv(from: string | null, to: string | null) {
  const agents = await getAgentStore();
  const deliveries = (await agents.listAllDeliveries()).filter((row) =>
    inDateRange(row.deliveryDate, from, to),
  );
  const engagements = await listEngagements();
  const byId = new Map(engagements.map((row) => [row.id, row]));
  return toCsv(
    [
      "Reference",
      "Buyer",
      "Permit",
      "Delivery date",
      "Adults",
      "Juveniles",
      "Status",
      "Invoice",
      "Invoice status",
    ],
    deliveries.map((row) => [
      byId.get(row.engagementId)?.reference ?? row.engagementId,
      byId.get(row.engagementId)?.intake.buyerLegalName ?? "",
      row.permitNumber,
      row.deliveryDate,
      row.adults,
      row.juveniles,
      row.status,
      row.invoiceDocNumber,
      row.invoiceStatus,
    ]),
  );
}

export async function exportInvoicesCsv(from: string | null, to: string | null) {
  const agents = await getAgentStore();
  const admin = await getAdminStore();
  const deliveries = (await agents.listAllDeliveries()).filter((row) =>
    inDateRange(row.deliveryDate, from, to),
  );
  const snapshots = await admin.listSnapshots();
  const byDelivery = new Map(snapshots.map((row) => [row.deliveryId, row]));
  const engagements = await listEngagements();
  const byId = new Map(engagements.map((row) => [row.id, row]));
  return toCsv(
    [
      "Reference",
      "Buyer",
      "Invoice",
      "Payment status",
      "Amount paid",
      "Balance",
      "Due date",
      "Last paid",
      "Last refreshed",
    ],
    deliveries
      .filter((row) => row.invoiceId)
      .map((row) => {
        const snapshot = byDelivery.get(row.id);
        return [
          byId.get(row.engagementId)?.reference ?? row.engagementId,
          byId.get(row.engagementId)?.intake.buyerLegalName ?? "",
          row.invoiceDocNumber ?? row.invoiceId,
          snapshot ? PAYMENT_STATUS_LABELS[snapshot.status] : "Not refreshed",
          snapshot?.amountPaid ?? "",
          snapshot?.balance ?? row.invoiceBalance,
          snapshot?.dueDate ?? "",
          snapshot?.dateLastPaid ?? "",
          snapshot?.lastRefreshed ?? "",
        ];
      }),
  );
}

export async function exportCommissionsCsv(from: string | null, to: string | null) {
  const rows = (await loadCommissionRows()).filter((row) => inDateRange(row.reference, from, to) || true);
  void from;
  void to;
  return toCsv(
    ["Firm", "Reference", "Invoice", "State", "Rate", "Pre-tax", "Commission", "Payment status", "Amount paid"],
    rows.map((row) => [
      row.firmName,
      row.reference,
      row.docNumber ?? row.invoiceId,
      COMMISSION_STATE_LABELS[row.state],
      row.ratePercent ?? "",
      row.pretaxAmt ?? "",
      row.commissionCents == null ? "" : (row.commissionCents / 100).toFixed(2),
      row.paymentStatus ?? "",
      row.amountPaid ?? "",
    ]),
  );
}
