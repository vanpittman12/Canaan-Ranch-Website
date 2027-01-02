import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { AdminNav } from "@/components/admin-nav";
import { RefreshPaymentsForm } from "@/components/refresh-payments-form";
import { SiteHeader } from "@/components/site-header";
import { formatEastern } from "@/lib/agent/dates";
import { getAgentStore } from "@/lib/agent/store";
import { formatUsdAmount, openInvoiceUrl, paymentStatusLabel, paymentTotals, unpaidInvoices } from "@/lib/admin/payments";
import { getAdminStore } from "@/lib/admin/store";
import { PAYMENT_STATUS_LABELS, type PaymentStatus } from "@/lib/admin/types";
import { adminOversightEnabled, qboSetupEnabled } from "@/lib/feature-flags";
import { listEngagements } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function AdminPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string }>;
}) {
  await requireAdmin();
  if (!adminOversightEnabled()) {
    notFound();
  }
  const { status, q } = await searchParams;
  const admin = await getAdminStore();
  const snapshots = await admin.listSnapshots();
  const refresh = await admin.getRefreshState();
  const totals = paymentTotals(snapshots);
  const engagements = await listEngagements();
  const byId = new Map(engagements.map((row) => [row.id, row]));
  const agentStore = qboSetupEnabled() ? await getAgentStore() : null;
  const qboConnection = agentStore ? await agentStore.getQboConnection() : null;
  const qboConnected = qboConnection?.status === "connected";
  const deliveries = agentStore ? await agentStore.listAllDeliveries() : [];
  const deliveryById = new Map(deliveries.map((row) => [row.id, row]));
  const filter = (status ?? "open") as PaymentStatus | "all" | "open";
  const query = (q ?? "").trim().toLowerCase();
  const rows = unpaidInvoices(snapshots)
    .concat(filter === "all" ? snapshots.filter((row) => row.status === "paid" || row.status === "voided") : [])
    .filter((row) => {
      if (filter === "open") {
        return row.status === "unpaid" || row.status === "partial" || row.status === "overdue";
      }
      if (filter !== "all" && row.status !== filter) {
        return false;
      }
      if (!query) {
        return true;
      }
      const engagement = byId.get(row.engagementId);
      const hay = `${engagement?.reference ?? ""} ${engagement?.intake.buyerLegalName ?? ""} ${row.docNumber ?? ""}`.toLowerCase();
      return hay.includes(query);
    });

  return (
    <div className="min-h-screen overflow-x-hidden bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">Internal</p>
        <h1 className="type-h1 mt-2 text-forest">Payments</h1>
        <p className="mt-2 text-sm text-muted">
          These figures are copied from QuickBooks. Nothing here records a payment.
          {refresh.lastSuccessAt ? ` Last refresh ${formatEastern(refresh.lastSuccessAt)}.` : " Not refreshed yet."}
          {refresh.lastError ? ` Last try did not finish: ${refresh.lastError}` : ""}
        </p>
        <AdminNav current="/admin/payments" />
        {!qboConnected ? (
          <p className="mt-4 rounded-[12px] border border-line bg-white px-4 py-3 text-sm text-muted">
            QuickBooks not connected. Deliveries still record normally; invoice creation and payment
            sync stay paused until{" "}
            <Link className="text-forest underline" href="/admin/quickbooks">
              QuickBooks is connected
            </Link>
            .
          </p>
        ) : null}
        <dl className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Outstanding" value={formatUsdAmount(totals.outstanding)} />
          <Stat label="1–30 days late" value={formatUsdAmount(totals.overdue1to30)} />
          <Stat label="31–60 days late" value={formatUsdAmount(totals.overdue31to60)} />
          <Stat label="61–90 days late" value={formatUsdAmount(totals.overdue61to90)} />
          <Stat label="Over 90 days late" value={formatUsdAmount(totals.overdue90plus)} />
          <Stat label="Collected this month" value={formatUsdAmount(totals.collectedThisMonth)} />
          <Stat label="Collected this year" value={formatUsdAmount(totals.collectedThisYear)} />
        </dl>
        <RefreshPaymentsForm />

        <form className="mt-6 grid gap-3 sm:grid-cols-3" method="get">
          <label className="block">
            <span className="type-label">Search</span>
            <input className="field-control" name="q" defaultValue={q ?? ""} />
          </label>
          <label className="block">
            <span className="type-label">Status</span>
            <select className="field-control" name="status" defaultValue={filter}>
              <option value="open">Unpaid, partial, or overdue</option>
              <option value="all">All</option>
              {Object.entries(PAYMENT_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <button className="btn-secondary" type="submit">
              Apply filters
            </button>
          </div>
        </form>

        <ul className="mt-6 space-y-3">
          {rows.map((row) => {
            const engagement = byId.get(row.engagementId);
            const delivery = deliveryById.get(row.deliveryId);
            const href = openInvoiceUrl(row.qboInvoiceId);
            return (
              <li key={row.deliveryId} className="rounded-[16px] border border-line bg-white px-4 py-4 text-sm">
                <p className="font-medium text-forest">
                  {engagement ? (
                    <Link href={`/admin/engagements/${engagement.id}`}>{engagement.reference}</Link>
                  ) : (
                    "Engagement"
                  )}{" "}
                  · Invoice {row.docNumber ?? row.qboInvoiceId}
                </p>
                <p className="text-muted">
                  {engagement?.intake.buyerLegalName} · {paymentStatusLabel(row)} · balance{" "}
                  {formatUsdAmount(row.balance ?? 0)}
                  {row.dueDate ? ` · due ${row.dueDate}` : ""}
                </p>
                <p className="text-muted">
                  Paid {formatUsdAmount(row.amountPaid)}
                  {row.dateLastPaid ? ` · last paid ${row.dateLastPaid}` : ""}
                  {delivery ? ` · delivery ${delivery.deliveryDate}` : ""}
                </p>
                {href ? (
                  <a className="text-forest underline" href={href} target="_blank" rel="noreferrer">
                    Open in QuickBooks
                  </a>
                ) : (
                  <p className="text-muted">QuickBooks is in mock mode, so there is no invoice page to open.</p>
                )}
              </li>
            );
          })}
        </ul>
        {rows.length === 0 ? <p className="mt-6 text-sm text-muted">No invoices match those filters.</p> : null}
      </main>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[12px] border border-line bg-white px-4 py-3">
      <dt className="text-[12px] font-semibold uppercase tracking-[0.12em] text-muted">{label}</dt>
      <dd className="mt-1 font-serif text-2xl text-forest">{value}</dd>
    </div>
  );
}
