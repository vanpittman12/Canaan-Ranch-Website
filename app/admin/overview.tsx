import Link from "next/link";
import { logoutAdmin } from "@/app/actions/admin";
import { AdminNav } from "@/components/admin-nav";
import { RefreshPaymentsForm } from "@/components/refresh-payments-form";
import { SiteHeader } from "@/components/site-header";
import { formatEastern } from "@/lib/agent/dates";
import { formatUsdAmount } from "@/lib/admin/payments";
import { firmsEnabled } from "@/lib/feature-flags";
import { loadAdminOverview } from "@/lib/admin/overview";

export async function AdminOverview() {
  const data = await loadAdminOverview();
  const { capacity, payments, refresh } = data;
  return (
    <div className="min-h-screen overflow-x-hidden bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">Internal</p>
            <h1 className="type-h1 mt-2 text-forest">Overview</h1>
            <p className="mt-2 text-sm text-muted">
              A plain view of reservations, deliveries, payments, and items that need you.
            </p>
          </div>
          <form action={logoutAdmin}>
            <button className="btn-secondary" type="submit">
              Sign out
            </button>
          </form>
        </div>
        <AdminNav current="/admin" />

        <dl className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Open reservations" value={String(capacity.openReservations)} />
          <Stat label="Reserved" value={String(capacity.reserved)} note="Letter issued" />
          <Stat label="Delivered" value={String(capacity.delivered)} note="Voids excluded" />
          <Stat
            label="Remaining"
            value={String(capacity.remaining)}
            note={`Of ${capacity.totalCapacity.toLocaleString("en-US")} permitted`}
          />
        </dl>
        {capacity.overCapacity ? (
          <p className="mt-3 rounded-[12px] border border-terracotta/30 bg-white px-4 py-3 text-sm text-terracotta">
            Over capacity. This is informational only and does not block work.
          </p>
        ) : null}

        <section className="mt-8">
          <h2 className="type-h2 text-forest">Payments</h2>
          {!data.qboConnected ? (
            <p className="mt-3 rounded-[12px] border border-line bg-white px-4 py-3 text-sm text-muted">
              QuickBooks not connected. Deliveries still record normally; invoice creation and
              payment sync stay paused until{" "}
              <Link className="text-forest underline" href="/admin/quickbooks">
                QuickBooks is connected
              </Link>
              .
            </p>
          ) : null}
          <p className="mt-2 text-sm text-muted">
            QuickBooks stays the record of payments. This page only reads them.
            {refresh.lastSuccessAt
              ? ` Last refresh ${formatEastern(refresh.lastSuccessAt)}.`
              : " Payments have not been refreshed yet."}
            {refresh.lastError ? ` Last try did not finish: ${refresh.lastError}` : ""}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Outstanding" value={formatUsdAmount(payments.outstanding)} />
            <Stat label="1–30 days late" value={formatUsdAmount(payments.overdue1to30)} />
            <Stat label="31–60 days late" value={formatUsdAmount(payments.overdue31to60)} />
            <Stat label="61–90 days late" value={formatUsdAmount(payments.overdue61to90)} />
            <Stat label="Over 90 days late" value={formatUsdAmount(payments.overdue90plus)} />
            <Stat label="Collected this month" value={formatUsdAmount(payments.collectedThisMonth)} />
            <Stat label="Collected this year" value={formatUsdAmount(payments.collectedThisYear)} />
          </dl>
          <RefreshPaymentsForm />
          <p className="mt-3 text-sm">
            <Link className="text-forest underline" href="/admin/payments">
              See unpaid invoices
            </Link>
          </p>
        </section>

        {firmsEnabled() ? (
          <section className="mt-8">
            <h2 className="type-h2 text-forest">Firm commissions</h2>
            <p className="mt-2 text-sm text-muted">
              Commission uses the pre-tax invoice total. Pending stays pending until the invoice is fully paid.
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
              <Stat label="Pending" value={formatUsdAmount(data.commissionTotals.pending / 100)} />
              <Stat label="Owed" value={formatUsdAmount(data.commissionTotals.owed / 100)} />
              <Stat label="Paid" value={formatUsdAmount(data.commissionTotals.paid / 100)} />
            </dl>
            <p className="mt-3 text-sm">
              <Link className="text-forest underline" href="/admin/commissions">
                See commissions by firm
              </Link>
            </p>
          </section>
        ) : null}

        <section className="mt-8">
          <h2 className="type-h2 text-forest">Needs attention</h2>
          {data.attention.length === 0 ? (
            <p className="mt-3 text-sm text-muted">Nothing needs attention right now.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {data.attention.map((item) => (
                <li key={item.id} className="rounded-[12px] border border-line bg-white px-4 py-3">
                  <Link href={item.href} className="font-medium text-forest underline-offset-2 hover:underline">
                    {item.title}
                  </Link>
                  <p className="text-sm text-muted">{item.detail}</p>
                </li>
              ))}
            </ul>
          )}
          {!data.featureCounts.qboSetup ? (
            <p className="mt-3 text-sm text-muted">
              Permit and invoice counts: {data.featureCounts.unassignedPermits} unassigned permits,{" "}
              {data.featureCounts.stuckInvoices} stuck or manual invoices. Turn on QuickBooks setup to
              open those pages.
            </p>
          ) : null}
          {!data.featureCounts.fwcMatch ? (
            <p className="mt-2 text-sm text-muted">
              FWC mismatch count: {data.featureCounts.fwcMismatches}. FWC matching is off.
            </p>
          ) : null}
        </section>

        <section className="mt-8 grid gap-6 lg:grid-cols-2">
          <div>
            <h2 className="type-h2 text-forest">Recent intakes</h2>
            <ul className="mt-4 space-y-3">
              {data.recentIntakes.map((item) => (
                <li key={item.id} className="rounded-[12px] border border-line bg-white px-4 py-3">
                  <Link href={`/admin/engagements/${item.id}`} className="font-medium text-forest">
                    {item.reference}
                  </Link>
                  <p className="text-sm text-muted">
                    {item.intake.buyerLegalName}
                    {item.submittedAt ? ` · ${formatEastern(item.submittedAt)}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="type-h2 text-forest">Unfinished forms</h2>
            <ul className="mt-4 space-y-3">
              {data.drafts.map((draft) => (
                <li key={draft.id} className="rounded-[12px] border border-line bg-white px-4 py-3">
                  <Link href="/admin/drafts" className="font-medium text-forest">
                    {draft.label}
                  </Link>
                  <p className="text-sm text-muted">{formatEastern(new Date(draft.lastActivityAt).toISOString())}</p>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm">
              <Link className="text-forest underline" href="/admin/drafts">
                Open unfinished intakes
              </Link>
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-[12px] border border-line bg-white px-4 py-3">
      <dt className="text-[12px] font-semibold uppercase tracking-[0.12em] text-muted">{label}</dt>
      <dd className="mt-1 font-serif text-2xl text-forest">{value}</dd>
      {note ? <dd className="text-sm text-muted">{note}</dd> : null}
    </div>
  );
}
