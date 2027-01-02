import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { logoutAgent, requireAgent } from "@/app/actions/agent";
import { SiteHeader } from "@/components/site-header";
import { firmCommissionTotalsForUser, listFirmEngagementViews } from "@/lib/agent/firms";
import { adminOversightEnabled, firmsEnabled, recipientRecordsEnabled } from "@/lib/feature-flags";
import { formatUsd } from "@/lib/money";
import { STATUS_LABELS } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your engagements",
};

export default async function FirmEngagementsPage() {
  if (!firmsEnabled()) {
    notFound();
  }
  const session = await requireAgent();
  const rows = await listFirmEngagementViews(session.email);
  const commissionTotals = adminOversightEnabled() ? await firmCommissionTotalsForUser(session.email) : null;

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">
              Canaan Preserve firm
            </p>
            <h1 className="type-h1 mt-2 text-forest">Your engagements</h1>
            <p className="mt-2 text-sm text-muted">
              Signed in as {session.email}. You can see only the engagements assigned to your firm.
            </p>
          </div>
          <form action={logoutAgent}>
            <button className="btn-secondary" type="submit">
              Sign out
            </button>
          </form>
        </div>
        {recipientRecordsEnabled() ? (
          <p className="mt-6">
            <Link className="text-forest underline" href="/agent/recipient">
              Recipient-site records
            </Link>
          </p>
        ) : null}
        <ul className="mt-8 space-y-4">
          {rows.map((row) => (
            <li key={row.engagementId} className="surface-card">
              <p className="text-sm text-muted">{row.reference}</p>
              <h2 className="type-h2 mt-1 text-forest">{row.buyerName}</h2>
              <p className="mt-2 text-sm text-muted">Status: {STATUS_LABELS[row.status]}</p>
              <p className="text-sm text-muted">Reserved tortoises: {row.reservedCapacity}</p>
              <p className="text-sm text-muted">Adult rate: {formatUsd(row.adultRate)}</p>
              <p className="text-sm text-muted">Juvenile rate: {formatUsd(row.juvenileRate)}</p>
              <p className="text-sm text-muted">Estimated total: {formatUsd(row.estimatedTotal)}</p>
              <p className="text-sm text-muted">
                Your commission: {row.commissionPercent == null ? "not set" : `${row.commissionPercent}%`}
                {row.payments
                  ? ` · pending ${formatUsd(row.payments.totals.pending / 100)} · owed ${formatUsd(row.payments.totals.owed / 100)} · paid ${formatUsd(row.payments.totals.paid / 100)}`
                  : ""}
              </p>
              <Link className="btn-primary mt-4" href={`/agent/engagements/${row.engagementId}`}>
                Open engagement
              </Link>
            </li>
          ))}
        </ul>
        {commissionTotals ? (
          <p className="mt-6 text-sm text-muted">
            Across your engagements: pending {formatUsd(commissionTotals.pending / 100)} · owed{" "}
            {formatUsd(commissionTotals.owed / 100)} · paid {formatUsd(commissionTotals.paid / 100)}
          </p>
        ) : null}
      </main>
    </div>
  );
}
