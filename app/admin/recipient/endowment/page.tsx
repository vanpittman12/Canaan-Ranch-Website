import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { EndowmentDepositForm, EndowmentSettingsForm } from "@/components/endowment-admin-forms";
import { SiteHeader } from "@/components/site-header";
import { recipientRecordsEnabled } from "@/lib/feature-flags";
import { formatUsdCents, loadEndowmentOverview } from "@/lib/recipient/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Habitat endowment trust",
};

export default async function AdminEndowmentPage() {
  await requireAdmin();
  if (!recipientRecordsEnabled()) {
    notFound();
  }
  const overview = await loadEndowmentOverview();
  const rate = (overview.settings.endowmentRateCents / 100).toFixed(2);

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <Link href="/admin/recipient" className="text-sm text-muted hover:text-forest">
          ← Recipient records
        </Link>
        <h1 className="type-h1 mt-4 text-forest">Habitat management endowment trust</h1>
        <p className="mt-2 text-sm text-muted">
          Canaan Preserve sets aside {formatUsdCents(overview.settings.endowmentRateCents)} for each
          tortoise received. This is the site’s own trust obligation. It is not billed to the donor.
          The amount owed covers the larger of the tortoise-log count and the accepted delivery
          count. A log row that replaces a delivered tortoise keeps the delivery date’s rate. Only
          extra log rows use their own date received. The same tortoise is not counted twice.
        </p>
        {overview.totals.overdueCount > 0 ? (
          <p className="mt-4 rounded-[12px] border border-terracotta bg-white px-4 py-3 text-sm text-terracotta">
            {overview.totals.overdueCount} received tortoise
            {overview.totals.overdueCount === 1 ? " is" : "s are"} still unpaid after{" "}
            {overview.settings.overdueDays} days.
          </p>
        ) : null}
        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Totals</h2>
          <p className="mt-2 text-sm">Owed: {formatUsdCents(overview.totals.owedCents)}</p>
          <p className="text-sm">Deposited: {formatUsdCents(overview.totals.depositedCents)}</p>
          <p className="text-sm">Outstanding: {formatUsdCents(overview.totals.outstandingCents)}</p>
          {overview.permits.some((row) => row.overpaid) ? (
            <p className="text-sm">Deposited more than owed.</p>
          ) : null}
          <a className="btn-secondary mt-4 inline-flex" href="/admin/recipient/endowment/csv">
            Download CSV
          </a>
        </section>
        <div className="mt-6 overflow-x-auto rounded-[16px] border border-line bg-white">
          <table className="w-full min-w-[800px] text-left text-sm">
            <thead className="bg-cream text-[12px] uppercase tracking-[0.08em] text-muted">
              <tr>
                <th className="px-3 py-3">Permit</th>
                <th className="px-3 py-3">Project</th>
                <th className="px-3 py-3">Received</th>
                <th className="px-3 py-3">Owed</th>
                <th className="px-3 py-3">Deposited</th>
                <th className="px-3 py-3">Outstanding</th>
                <th className="px-3 py-3">Alert</th>
              </tr>
            </thead>
            <tbody>
              {overview.permits.map((row) => (
                <tr key={row.permitId} className="border-t border-line">
                  <td className="px-3 py-3">{row.permitNumber}</td>
                  <td className="px-3 py-3">{row.project}</td>
                  <td className="px-3 py-3">{row.tortoiseCount}</td>
                  <td className="px-3 py-3">{formatUsdCents(row.owedCents)}</td>
                  <td className="px-3 py-3">{formatUsdCents(row.depositedCents)}</td>
                  <td className="px-3 py-3">{formatUsdCents(row.outstandingCents)}</td>
                  <td className="px-3 py-3">
                    {row.overdue ? `${row.overdueCount} unpaid too long` : "—"}
                    {row.overpaid ? " · deposited more than owed" : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <EndowmentSettingsForm rate={rate} overdueDays={overview.settings.overdueDays} />
        <EndowmentDepositForm permits={overview.permits} />
      </main>
    </div>
  );
}
