import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { ProjectSummaryForm } from "@/components/project-summary-form";
import { RecipientWarnings } from "@/components/recipient-warnings";
import { SiteHeader } from "@/components/site-header";
import { TortoiseLogPanel } from "@/components/tortoise-log-panel";
import { TransferRecordForm } from "@/components/transfer-record-form";
import { recipientRecordsEnabled } from "@/lib/feature-flags";
import { formatUsdCents, loadPermitPage, RecipientError } from "@/lib/recipient/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Permit records",
};

export default async function AdminRecipientPermitPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  if (!recipientRecordsEnabled()) {
    notFound();
  }
  const { id } = await params;
  let page;
  try {
    page = await loadPermitPage({ kind: "admin", label: "Canaan Preserve" }, id);
  } catch (error) {
    if (error instanceof RecipientError) {
      notFound();
    }
    throw error;
  }

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <Link href="/admin/recipient" className="text-sm text-muted hover:text-forest">
          ← Recipient records
        </Link>
        <h1 className="type-h1 mt-4 text-forest">Permit {page.permit.permitNumber}</h1>
        <p className="mt-2 text-sm text-muted">
          {page.engagement?.intake.buyerLegalName} · {page.summary.project}
        </p>
        <RecipientWarnings warnings={page.warnings} />
        <TortoiseLogPanel permitId={page.permit.id} rows={page.logs} mode="admin" />
        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Transfer and acceptance</h2>
          <p className="mt-2 text-sm text-muted">
            A transfer record is created when a delivery is recorded. The firm or Canaan Preserve can
            complete the signature and notes.
          </p>
          {page.transfers.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No deliveries have been recorded for this permit yet.</p>
          ) : (
            page.transfers.map((record) => (
              <div key={record.id} className={`mt-6 border-t border-line pt-4 ${record.voided ? "opacity-50" : ""}`}>
                <h3 className="font-medium text-forest">
                  Delivery {record.transferDate}
                  {record.voided ? " · voided" : ""}
                  {record.resignNeeded ? " · re-sign needed" : ""}
                </h3>
                <TransferRecordForm record={record} mode="admin" />
              </div>
            ))
          )}
        </section>
        <ProjectSummaryForm summary={page.summary} editable />
        {page.endowment ? (
          <section className="surface-card mt-6">
            <h2 className="type-h2 text-forest">Habitat endowment for this permit</h2>
            <p className="mt-2 text-sm">Owed: {formatUsdCents(page.endowment.owedCents)}</p>
            <p className="text-sm">Deposited: {formatUsdCents(page.endowment.depositedCents)}</p>
            <p className="text-sm">Outstanding: {formatUsdCents(page.endowment.outstandingCents)}</p>
            {page.endowment.overpaid ? <p className="text-sm">Deposited more than owed.</p> : null}
          </section>
        ) : null}
        {page.logAudit.length > 0 ? (
          <section className="surface-card mt-6">
            <h2 className="type-h2 text-forest">Log history</h2>
            <ul className="mt-3 space-y-1 text-sm text-muted">
              {page.logAudit.map((row) => (
                <li key={row.id}>
                  {row.at} · {row.actor} · {row.action}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
