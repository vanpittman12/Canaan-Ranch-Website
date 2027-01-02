import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAgent } from "@/app/actions/agent";
import { AgentDeliveryForm } from "@/components/agent-delivery-form";
import { ProjectSummaryForm } from "@/components/project-summary-form";
import { RecipientWarnings } from "@/components/recipient-warnings";
import { SiteHeader } from "@/components/site-header";
import { TortoiseLogPanel } from "@/components/tortoise-log-panel";
import { TransferRecordForm } from "@/components/transfer-record-form";
import { AgentError, requireAgentPermit } from "@/lib/agent/service";
import { getAgentStore } from "@/lib/agent/store";
import { getEngagement } from "@/lib/store";
import { firmsEnabled, recipientRecordsEnabled } from "@/lib/feature-flags";
import { formatUsdCents, loadPermitPage, RecipientError } from "@/lib/recipient/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Record a delivery",
};

export default async function AgentPermitPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await requireAgent();
  const { id } = await params;
  let permit;
  try {
    permit = await requireAgentPermit(session.email, id);
  } catch (error) {
    if (error instanceof AgentError) {
      notFound();
    }
    throw error;
  }
  const engagement = await getEngagement(permit.engagementId);
  if (!engagement) {
    notFound();
  }
  const store = await getAgentStore();
  const deliveries = await store.listDeliveriesForPermit(permit.id);
  let records = null;
  if (recipientRecordsEnabled()) {
    try {
      records = await loadPermitPage({ kind: "firm", label: session.name, email: session.email }, permit.id);
    } catch (error) {
      if (error instanceof RecipientError) {
        notFound();
      }
      throw error;
    }
  }

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <Link
          href={firmsEnabled() ? `/agent/engagements/${permit.engagementId}` : "/agent/permits"}
          className="text-sm text-muted hover:text-forest"
        >
          {firmsEnabled() ? "← Engagement" : "← Your permits"}
        </Link>
        <h1 className="type-h1 mt-4 text-forest">Permit {permit.permitNumber}</h1>
        <p className="mt-2 text-sm text-muted">
          {engagement.intake.buyerLegalName} · {engagement.reference}. Record adults and juveniles
          accepted at the site. You cannot edit a delivery after you submit it.
        </p>
        <div className="mt-8">
          <AgentDeliveryForm
            permitId={permit.id}
            open={engagement.status === "executed" && !engagement.archivedAt}
          />
        </div>
        {deliveries.length > 0 ? (
          <section className="surface-card mt-8">
            <h2 className="type-h2 text-forest">Submitted deliveries</h2>
            <ul className="mt-4 space-y-3 text-sm">
              {deliveries.map((row) => (
                <li key={row.id}>
                  {row.deliveryDate}: {row.adults} adult{row.adults === 1 ? "" : "s"}, {row.juveniles}{" "}
                  juvenile{row.juveniles === 1 ? "" : "s"}
                  {row.status !== "submitted" ? ` · ${row.status}` : ""}
                  {row.note ? ` · ${row.note}` : ""}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {records ? (
          <>
            <RecipientWarnings warnings={records.warnings} />
            <TortoiseLogPanel permitId={permit.id} rows={records.logs} mode="firm" />
            <section className="surface-card mt-6">
              <h2 className="type-h2 text-forest">Transfer and acceptance</h2>
              {records.transfers.length === 0 ? (
                <p className="mt-2 text-sm text-muted">A transfer record appears after a delivery is recorded.</p>
              ) : (
                records.transfers.map((record) => (
                  <div key={record.id} className="mt-4 border-t border-line pt-4">
                    <TransferRecordForm record={record} mode="firm" />
                  </div>
                ))
              )}
            </section>
            <ProjectSummaryForm summary={records.summary} editable={false} />
            {records.endowment ? (
              <section className="surface-card mt-6">
                <h2 className="type-h2 text-forest">Habitat endowment for this permit</h2>
                <p className="mt-2 text-sm text-muted">Read only. Canaan Preserve records the trust deposits.</p>
                <p className="mt-2 text-sm">Owed: {formatUsdCents(records.endowment.owedCents)}</p>
                <p className="text-sm">Deposited: {formatUsdCents(records.endowment.depositedCents)}</p>
                <p className="text-sm">Outstanding: {formatUsdCents(records.endowment.outstandingCents)}</p>
              </section>
            ) : null}
          </>
        ) : null}
      </main>
    </div>
  );
}
