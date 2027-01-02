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
  const pretax = input.pretaxAmt ?? total;
  const coveredByPayments = pretax > 0 && paid + 0.001 >= pretax;
  if (coveredByPayments || (balance <= 0 && total > 0 && coveredByPayments)) {
    return "paid";
  }
  const today = input.today ?? businessDateOnly(new Date().toISOString());
  const overdue = Boolean(input.dueDate && input.dueDate < today && balance > 0);
  if (overdue) {
    return "overdue";
  }
  if (paid > 0 || (balance < total && balance > 0)) {
    return "partial";
  }
  return "unpaid";
}

export function paymentLinesFromInvoice(
  invoice: QboInvoice,
  payments: QboPayment[],
): PaymentLine[] {
  const linkedIds = new Set(
    (invoice.LinkedTxn ?? [])
      .filter((row) => row.TxnType === "Payment")
      .map((row) => row.TxnId),
  );
  const lines: PaymentLine[] = [];
  for (const payment of payments) {
    const linked =
      linkedIds.has(payment.Id) ||
      (payment.Line ?? []).some((line) =>
        (line.LinkedTxn ?? []).some(
          (txn) => txn.TxnType === "Invoice" && txn.TxnId === invoice.Id,
        ),
      );
    if (!linked) {
      continue;
    }
    const amount = (payment.Line ?? [])
      .filter((line) =>
        (line.LinkedTxn ?? []).some(
          (txn) => txn.TxnType === "Invoice" && txn.TxnId === invoice.Id,
        ),
      )
      .reduce((sum, line) => sum + Number(line.Amount ?? 0), 0);
    if (amount > 0 && payment.TxnDate) {
      lines.push({ amount, date: payment.TxnDate });
    }
  }
  return lines.sort((a, b) => a.date.localeCompare(b.date));
}

export function creditLinesFromInvoice(invoice: QboInvoice, credits: QboCreditMemo[]): number {
  const linkedIds = new Set(
    (invoice.LinkedTxn ?? [])
      .filter((row) => row.TxnType === "CreditMemo")
      .map((row) => row.TxnId),
  );
  let credited = 0;
  for (const credit of credits) {
    const linked =
      linkedIds.has(credit.Id) ||
      (credit.Line ?? []).some((line) =>
        (line.LinkedTxn ?? []).some(
          (txn) => txn.TxnType === "Invoice" && txn.TxnId === invoice.Id,
        ),
      );
    if (!linked) {
      continue;
    }
    credited += (credit.Line ?? [])
      .filter((line) =>
        (line.LinkedTxn ?? []).some(
          (txn) => txn.TxnType === "Invoice" && txn.TxnId === invoice.Id,
        ),
      )
      .reduce((sum, line) => sum + Number(line.Amount ?? 0), 0);
  }
  return money(credited);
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
  const payments = paymentLinesFromInvoice(input.invoice, input.payments);
  const amountPaid = money(payments.reduce((sum, row) => sum + row.amount, 0));
  const creditedAmt = creditLinesFromInvoice(input.invoice, input.creditMemos ?? []);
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
    pretaxNeedsCheck: pretax.needsCheck,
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
        ...new Set(
          invoices.flatMap((invoice) =>
            (invoice.LinkedTxn ?? [])
              .filter((row) => row.TxnType === "CreditMemo")
              .map((row) => row.TxnId),
          ),
        ),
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
    if (snapshot.status === "voided" || snapshot.status === "paid") {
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
  return snapshots.filter(
    (row) => row.status === "unpaid" || row.status === "partial" || row.status === "overdue",
  );
}

export function openInvoiceUrl(invoiceId: string) {
  return qboInvoiceOpenUrl(invoiceId);
}

export function formatUsdAmount(value: number) {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD" });
}
