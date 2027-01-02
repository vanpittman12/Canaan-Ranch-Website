import { getAgentStore, type AgentStore } from "../agent/store";
import { getQboReadAccess } from "../agent/service";
import { adminOversightEnabled } from "../feature-flags";
import { businessDateOnly } from "../money";
import { qboQuery, type QboCreditMemo, type QboHttp, type QboInvoice, type QboPayment } from "../qbo/client";
import { qboInvoiceOpenUrl } from "../qbo/config";
import { getAdminStore, type AdminOversightStore } from "./store";
import {
  PAYMENT_QUERY_BATCH,
  PAYMENT_REFRESH_MIN_MS,
  type PaymentLine,
  type PaymentSnapshot,
  type PaymentStatus,
} from "./types";
import type { DeliveryRecord } from "../agent/types";

export type PaymentTotals = {
  outstanding: number;
  overdue1to30: number;
  overdue31to60: number;
  overdue61to90: number;
  overdue90plus: number;
  collectedThisMonth: number;
  collectedThisYear: number;
};

function daysPastDue(dueDate: string | null, today: string) {
  if (!dueDate) {
    return 0;
  }
  const due = Date.parse(`${dueDate}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(due) || Number.isNaN(now)) {
    return 0;
  }
  return Math.floor((now - due) / 86_400_000);
}

function money(value: number) {
  return Math.round(value * 100) / 100;
}

export function pretaxFromInvoice(invoice: QboInvoice): { pretaxAmt: number | null; needsCheck: boolean } {
  const totalAmt = invoice.TotalAmt ?? null;
  const taxDetail = invoice.TxnTaxDetail;
  if (taxDetail && taxDetail.TotalTax != null) {
    if (totalAmt == null) {
      return { pretaxAmt: null, needsCheck: true };
    }
    return { pretaxAmt: money(totalAmt - Number(taxDetail.TotalTax)), needsCheck: false };
  }
  const lines = invoice.Line ?? [];
  const sales = lines.filter(
    (line) => line.DetailType === "SalesItemLineDetail" || line.SalesItemLineDetail,
  );
  const subtotal = lines.find(
    (line) => line.DetailType === "SubTotalLineDetail" || line.SubTotalLineDetail,
  );
  if (sales.length > 0) {
    return {
      pretaxAmt: money(sales.reduce((sum, line) => sum + Number(line.Amount ?? 0), 0)),
      needsCheck: false,
    };
  }
  if (subtotal?.Amount != null) {
    return { pretaxAmt: money(Number(subtotal.Amount)), needsCheck: false };
  }
  return { pretaxAmt: totalAmt, needsCheck: totalAmt != null };
}

export function classifyPaymentStatus(input: {
  voided: boolean;
  totalAmt: number | null;
  balance: number | null;
  dueDate: string | null;
  today?: string;
  amountPaid?: number;
  pretaxAmt?: number | null;
}): PaymentStatus {
  if (input.voided) {
    return "voided";
  }
  const total = input.totalAmt ?? 0;
  const balance = input.balance ?? total;
  const paid = input.amountPaid ?? 0;
  // Paid only when the balance is cleared and real money was applied. A later
  // refund that reopens the balance is not paid, even if payment lines remain.
  if (balance <= 0 && total > 0 && paid > 0) {
    return "paid";
  }
  const today = input.today ?? businessDateOnly(new Date().toISOString());
  const overdue = Boolean(input.dueDate && input.dueDate < today && balance > 0);
  if (overdue) {
    return "overdue";
  }
  // A lower balance from credits alone is not a partial payment.
  // A refund that restores the full balance is unpaid.
  if (paid > 0 && balance + 0.001 < total) {
    return "partial";
  }
  return "unpaid";
}

function invoiceIdsOnPayment(payment: QboPayment) {
  const ids: string[] = [];
  for (const line of payment.Line ?? []) {
    for (const txn of line.LinkedTxn ?? []) {
      if (txn.TxnType === "Invoice" && !ids.includes(txn.TxnId)) {
        ids.push(txn.TxnId);
      }
    }
  }
  return ids;
}

function appliedToInvoice(payment: QboPayment, invoiceId: string) {
  return (payment.Line ?? [])
    .filter((line) => lineLinksInvoice(line, invoiceId))
    .reduce((sum, line) => sum + Number(line.Amount ?? 0), 0);
}

/**
 * Split one payment's credit across the invoices it applies to, in proportion
 * to each invoice's applied amount. Earlier invoices round to cents; the last
 * invoice takes the remainder so the credits sum exactly to the credit lines.
 */
export function allocatePaymentCredit(payment: QboPayment) {
  const invoiceIds = invoiceIdsOnPayment(payment);
  const creditTotal = money(
    (payment.Line ?? [])
      .filter((line) => lineCreditIds(line).length > 0)
      .reduce((sum, line) => sum + Number(line.Amount ?? 0), 0),
  );
  const applied = invoiceIds.map((invoiceId) => ({
    invoiceId,
    applied: money(appliedToInvoice(payment, invoiceId)),
  }));
  const appliedTotal = money(applied.reduce((sum, row) => sum + row.applied, 0));
  let allocated = 0;
  return applied.map((row, index) => {
    const credited =
      index === applied.length - 1
        ? money(creditTotal - allocated)
        : appliedTotal > 0
          ? money((creditTotal * row.applied) / appliedTotal)
          : 0;
    allocated = money(allocated + credited);
    return {
      invoiceId: row.invoiceId,
      applied: row.applied,
      credited,
      paid: money(row.applied - credited),
      splitAcrossInvoices: invoiceIds.length > 1 && creditTotal > 0,
    };
  });
}

function lineLinksInvoice(
  line: { LinkedTxn?: Array<{ TxnId: string; TxnType: string }> },
  invoiceId: string,
) {
  return (line.LinkedTxn ?? []).some((txn) => txn.TxnType === "Invoice" && txn.TxnId === invoiceId);
}

function lineCreditIds(line: { LinkedTxn?: Array<{ TxnId: string; TxnType: string }> }) {
  return (line.LinkedTxn ?? []).filter((txn) => txn.TxnType === "CreditMemo").map((txn) => txn.TxnId);
}

/**
 * QuickBooks usually applies a credit memo through a Payment whose lines link
 * both the invoice and the credit memo, often with Payment.TotalAmt of 0.
 * Credit is allocated first, up to the credit-memo line amounts. Only the rest
 * is real money paid. Check this against a QuickBooks sandbox once Intuit keys exist.
 */
export function settleInvoiceLinks(
  invoice: QboInvoice,
  payments: QboPayment[],
  credits: QboCreditMemo[],
): { payments: PaymentLine[]; amountPaid: number; creditedAmt: number; creditSplit: boolean } {
  const linkedPaymentIds = new Set(
    (invoice.LinkedTxn ?? []).filter((row) => row.TxnType === "Payment").map((row) => row.TxnId),
  );
  const lines: PaymentLine[] = [];
  let amountPaid = 0;
  let creditedAmt = 0;
  let creditSplit = false;
  const creditsSeen = new Set<string>();

  for (const payment of payments) {
    const linked =
      linkedPaymentIds.has(payment.Id) ||
      (payment.Line ?? []).some((line) => lineLinksInvoice(line, invoice.Id));
    if (!linked) {
      continue;
    }
    const share = allocatePaymentCredit(payment).find((row) => row.invoiceId === invoice.Id);
    const creditLines = (payment.Line ?? []).filter((line) => lineCreditIds(line).length > 0);
    for (const line of creditLines) {
      for (const id of lineCreditIds(line)) {
        creditsSeen.add(id);
      }
    }
    const credited = share?.credited ?? 0;
    const paid = share?.paid ?? 0;
    if (share?.splitAcrossInvoices) {
      creditSplit = true;
    }
    creditedAmt += credited;
    amountPaid += paid;
    if (paid > 0 && payment.TxnDate) {
      lines.push({ amount: paid, date: payment.TxnDate });
    }
  }

  const linkedCreditIds = new Set(
    (invoice.LinkedTxn ?? []).filter((row) => row.TxnType === "CreditMemo").map((row) => row.TxnId),
  );
  for (const credit of credits) {
    if (creditsSeen.has(credit.Id)) {
      continue;
    }
    const linked =
      linkedCreditIds.has(credit.Id) ||
      (credit.Line ?? []).some((line) => lineLinksInvoice(line, invoice.Id));
    if (!linked) {
      continue;
    }
    creditedAmt += (credit.Line ?? [])
      .filter((line) => lineLinksInvoice(line, invoice.Id))
      .reduce((sum, line) => sum + Number(line.Amount ?? 0), 0);
  }

  return {
    payments: lines.sort((a, b) => a.date.localeCompare(b.date)),
    amountPaid: money(amountPaid),
    creditedAmt: money(creditedAmt),
    creditSplit,
  };
}

export function paymentStatusLabel(
  snapshot: Pick<PaymentSnapshot, "status" | "amountPaid" | "creditedAmt" | "balance" | "totalAmt" | "dueDate">,
  today?: string,
) {
  if (snapshot.status === "voided") {
    return "Voided";
  }
  const credited = snapshot.creditedAmt ?? 0;
  const paid = snapshot.amountPaid ?? 0;
  const total = snapshot.totalAmt ?? 0;
  const balance = snapshot.balance ?? total;
  const fullyCredited = credited > 0 && paid <= 0 && (credited + 0.001 >= total || (balance <= 0 && total > 0));
  let label: string;
  if (fullyCredited) {
    label = "Credited";
  } else if (balance <= 0 && total > 0) {
    label = "Paid";
  } else if ((today ?? businessDateOnly(new Date().toISOString())) > (snapshot.dueDate ?? "9999-12-31") && balance > 0) {
    label = "Overdue";
  } else if (paid > 0 && balance + 0.001 < total) {
    label = "Partly paid";
  } else {
    label = "Unpaid";
  }
  if (credited > 0 && !fullyCredited) {
    label += ` · ${formatUsdAmount(credited)} credited`;
  }
  return label;
}

export function paymentLinesFromInvoice(
  invoice: QboInvoice,
  payments: QboPayment[],
): PaymentLine[] {
  return settleInvoiceLinks(invoice, payments, []).payments;
}

export function creditLinesFromInvoice(invoice: QboInvoice, credits: QboCreditMemo[]): number {
  return settleInvoiceLinks(invoice, [], credits).creditedAmt;
}

export function snapshotFromInvoice(input: {
  delivery: DeliveryRecord;
  invoice: QboInvoice;
  payments: QboPayment[];
  creditMemos?: QboCreditMemo[];
  refreshedAt: string;
  today?: string;
}): PaymentSnapshot {
  const voided =
    input.delivery.status === "voided" ||
    input.delivery.invoiceStatus === "voided" ||
    (input.invoice.TotalAmt === 0 && /voided/i.test(input.invoice.PrivateNote ?? ""));
  const totalAmt = input.invoice.TotalAmt ?? null;
  const totalTax = input.invoice.TxnTaxDetail?.TotalTax ?? null;
  const pretax = pretaxFromInvoice(input.invoice);
  const balance = input.invoice.Balance ?? null;
  const settled = settleInvoiceLinks(input.invoice, input.payments, input.creditMemos ?? []);
  const payments = settled.payments;
  const amountPaid = settled.amountPaid;
  const creditedAmt = settled.creditedAmt;
  return {
    deliveryId: input.delivery.id,
    engagementId: input.delivery.engagementId,
    qboInvoiceId: input.invoice.Id,
    docNumber: input.invoice.DocNumber ?? input.delivery.invoiceDocNumber,
    status: classifyPaymentStatus({
      voided,
      totalAmt,
      balance,
      dueDate: input.invoice.DueDate ?? null,
      today: input.today,
      amountPaid,
      pretaxAmt: pretax.pretaxAmt,
    }),
    amountPaid,
    dateLastPaid: payments.at(-1)?.date ?? null,
    balance,
    totalAmt,
    totalTax,
    pretaxAmt: pretax.pretaxAmt,
    creditedAmt,
    pretaxNeedsCheck: pretax.needsCheck || settled.creditSplit,
    dueDate: input.invoice.DueDate ?? null,
    emailStatus: input.invoice.EmailStatus ?? null,
    payments,
    lastRefreshed: input.refreshedAt,
    lastError: null,
  };
}

function chunks<T>(items: T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function idList(ids: string[]) {
  return ids.map((id) => `'${id.replace(/'/g, "")}'`).join(",");
}

export function siteCreatedInvoices(deliveries: DeliveryRecord[]) {
  return deliveries.filter(
    (row) => Boolean(row.invoiceId) && (row.invoiceStatus === "created" || row.invoiceStatus === "voided"),
  );
}

export async function refreshPaymentSnapshots(options?: {
  force?: boolean;
  now?: Date;
  agentStore?: AgentStore;
  adminStore?: AdminOversightStore;
  http?: QboHttp;
}) {
  if (!adminOversightEnabled()) {
    return { skipped: true, reason: "admin oversight off", refreshed: 0 };
  }
  const now = options?.now ?? new Date();
  const refreshedAt = now.toISOString();
  const agents = options?.agentStore ?? (await getAgentStore());
  const admin = options?.adminStore ?? (await getAdminStore());
  const previous = await admin.getRefreshState();
  await admin.saveRefreshState({
    ...previous,
    lastAttemptAt: refreshedAt,
  });

  const deliveries = siteCreatedInvoices(await agents.listAllDeliveries());
  const snapshots = await admin.listSnapshots();
  const byDelivery = new Map(snapshots.map((row) => [row.deliveryId, row]));
  const due = deliveries.filter((row) => {
    if (options?.force) {
      return true;
    }
    const last = byDelivery.get(row.id)?.lastRefreshed;
    return !last || now.getTime() - Date.parse(last) >= PAYMENT_REFRESH_MIN_MS;
  });

  if (due.length === 0) {
    return { skipped: false, refreshed: 0, reason: "nothing due" };
  }

  let access: Awaited<ReturnType<typeof getQboReadAccess>>;
  try {
    access = await getQboReadAccess(agents, options?.http);
  } catch (error) {
    const message = error instanceof Error ? error.message : "QuickBooks is unavailable.";
    await admin.saveRefreshState({
      lastAttemptAt: refreshedAt,
      lastSuccessAt: previous.lastSuccessAt,
      lastError: message,
    });
    return { skipped: false, refreshed: 0, error: message };
  }

  let refreshed = 0;
  try {
    for (const batch of chunks(due, PAYMENT_QUERY_BATCH)) {
      const invoiceIds = batch.map((row) => row.invoiceId!).filter((id) => /^\d+$/.test(id) || id.length > 0);
      const invoiceQuery = await qboQuery<{ QueryResponse?: { Invoice?: QboInvoice[] } }>(
        access.connection,
        access.accessToken,
        `SELECT * FROM Invoice WHERE Id IN (${idList(invoiceIds)})`,
        options?.http,
      );
      const invoices = invoiceQuery.QueryResponse?.Invoice ?? [];
      const invoiceById = new Map(invoices.map((row) => [row.Id, row]));
      const paymentIds = [
        ...new Set(
          invoices.flatMap((invoice) =>
            (invoice.LinkedTxn ?? [])
              .filter((row) => row.TxnType === "Payment")
              .map((row) => row.TxnId),
          ),
        ),
      ];
      let payments: QboPayment[] = [];
      if (paymentIds.length > 0) {
        const paymentQuery = await qboQuery<{ QueryResponse?: { Payment?: QboPayment[] } }>(
          access.connection,
          access.accessToken,
          `SELECT * FROM Payment WHERE Id IN (${idList(paymentIds)})`,
          options?.http,
        );
        payments = paymentQuery.QueryResponse?.Payment ?? [];
      }
      const creditIds = [
        ...new Set([
          ...invoices.flatMap((invoice) =>
            (invoice.LinkedTxn ?? [])
              .filter((row) => row.TxnType === "CreditMemo")
              .map((row) => row.TxnId),
          ),
          ...payments.flatMap((payment) =>
            (payment.Line ?? []).flatMap((line) =>
              (line.LinkedTxn ?? [])
                .filter((txn) => txn.TxnType === "CreditMemo")
                .map((txn) => txn.TxnId),
            ),
          ),
        ]),
      ];
      let creditMemos: QboCreditMemo[] = [];
      if (creditIds.length > 0) {
        const creditQuery = await qboQuery<{ QueryResponse?: { CreditMemo?: QboCreditMemo[] } }>(
          access.connection,
          access.accessToken,
          `SELECT * FROM CreditMemo WHERE Id IN (${idList(creditIds)})`,
          options?.http,
        );
        creditMemos = creditQuery.QueryResponse?.CreditMemo ?? [];
      }
      for (const delivery of batch) {
        const invoice = invoiceById.get(delivery.invoiceId!);
        if (!invoice) {
          const existing = byDelivery.get(delivery.id);
          if (existing) {
            await admin.saveSnapshot({
              ...existing,
              lastError: "Invoice was not found in QuickBooks.",
            });
          }
          continue;
        }
        await admin.saveSnapshot(
          snapshotFromInvoice({
            delivery,
            invoice,
            payments,
            creditMemos,
            refreshedAt,
            today: businessDateOnly(refreshedAt),
          }),
        );
        refreshed += 1;
      }
    }
    await admin.saveRefreshState({
      lastAttemptAt: refreshedAt,
      lastSuccessAt: refreshedAt,
      lastError: null,
    });
    const { alertReversedCommissions } = await import("./commission");
    await alertReversedCommissions();
    return { skipped: false, refreshed };
  } catch (error) {
    const message = error instanceof Error ? error.message : "QuickBooks payment read failed.";
    await admin.saveRefreshState({
      lastAttemptAt: refreshedAt,
      lastSuccessAt: previous.lastSuccessAt,
      lastError: message,
    });
    return { skipped: false, refreshed, error: message };
  }
}

export function paymentTotals(
  snapshots: PaymentSnapshot[],
  now: Date = new Date(),
): PaymentTotals {
  const today = businessDateOnly(now.toISOString());
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);
  const totals: PaymentTotals = {
    outstanding: 0,
    overdue1to30: 0,
    overdue31to60: 0,
    overdue61to90: 0,
    overdue90plus: 0,
    collectedThisMonth: 0,
    collectedThisYear: 0,
  };
  for (const snapshot of snapshots) {
    const cleared = snapshot.status === "voided" || ((snapshot.balance ?? 0) <= 0 && (snapshot.totalAmt ?? 0) > 0);
    if (cleared) {
      // still count collections below
    } else if ((snapshot.balance ?? 0) > 0) {
      totals.outstanding += snapshot.balance ?? 0;
      const days = daysPastDue(snapshot.dueDate, today);
      if (days >= 1 && days <= 30) totals.overdue1to30 += snapshot.balance ?? 0;
      else if (days >= 31 && days <= 60) totals.overdue31to60 += snapshot.balance ?? 0;
      else if (days >= 61 && days <= 90) totals.overdue61to90 += snapshot.balance ?? 0;
      else if (days > 90) totals.overdue90plus += snapshot.balance ?? 0;
    }
    for (const payment of snapshot.payments) {
      if (payment.date.startsWith(year)) {
        totals.collectedThisYear += payment.amount;
      }
      if (payment.date.startsWith(month)) {
        totals.collectedThisMonth += payment.amount;
      }
    }
  }
  return totals;
}

export function unpaidInvoices(snapshots: PaymentSnapshot[]) {
  return snapshots.filter((row) => {
    if (row.status === "voided") {
      return false;
    }
    const balance = row.balance ?? row.totalAmt ?? 0;
    const total = row.totalAmt ?? 0;
    return !(balance <= 0 && total > 0);
  });
}

export function openInvoiceUrl(invoiceId: string) {
  return qboInvoiceOpenUrl(invoiceId);
}

export function formatUsdAmount(value: number) {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD" });
}
