import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { issueFirmReservationLetter, requireAgent } from "@/app/actions/agent";
import { SiteHeader } from "@/components/site-header";
import { formatEastern } from "@/lib/agent/dates";
import { FirmError, loadFirmEngagementView } from "@/lib/agent/firms";
import { adminOversightEnabled, firmsEnabled } from "@/lib/feature-flags";
import { loadFirmProposalView } from "@/lib/admin/proposals";
import { FirmRateProposalForm } from "@/components/firm-rate-proposal-form";
import { formatUsd } from "@/lib/money";
import { STATUS_LABELS } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Engagement",
};

export default async function FirmEngagementPage({ params }: { params: Promise<{ id: string }> }) {
  if (!firmsEnabled()) {
    notFound();
  }
  const session = await requireAgent();
  const { id } = await params;
  let view;
  try {
    view = await loadFirmEngagementView(session.email, id);
  } catch (error) {
    if (error instanceof FirmError) {
      notFound();
    }
    throw error;
  }
  const proposalView =
    adminOversightEnabled() && firmsEnabled()
      ? await loadFirmProposalView(session.email, id)
      : null;

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <Link href="/agent/engagements" className="text-sm text-muted hover:text-forest">
          ← Your engagements
        </Link>
        <h1 className="type-h1 mt-4 text-forest">{view.buyerName}</h1>
        <p className="mt-2 text-sm text-muted">{view.reference}</p>

        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Pricing</h2>
          <p className="mt-2 text-sm">Adult rate: {formatUsd(view.adultRate)}</p>
          <p className="text-sm">Juvenile rate: {formatUsd(view.juvenileRate)}</p>
          <p className="text-sm">Reserved tortoises: {view.reservedCapacity}</p>
          <p className="text-sm">Estimated total: {formatUsd(view.estimatedTotal)}</p>
          <p className="text-sm">
            Your commission: {view.commissionPercent == null ? "not set" : `${view.commissionPercent}%`}
            {view.payments
              ? ` · pending ${formatUsd(view.payments.totals.pending / 100)} · owed ${formatUsd(view.payments.totals.owed / 100)} · paid ${formatUsd(view.payments.totals.paid / 100)}`
              : ""}
          </p>
        </section>

        {proposalView ? (
          <FirmRateProposalForm
            engagementId={view.engagementId}
            open={proposalView.open}
            history={proposalView.history}
            canPropose={proposalView.canPropose}
          />
        ) : null}

        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Status</h2>
          <ol className="mt-3 space-y-2 text-sm">
            <li>Intake submitted{view.submittedAt ? ` · ${formatEastern(view.submittedAt)}` : ""}</li>
            <li>
              Under review · {STATUS_LABELS[view.status]}
            </li>
            <li>
              Reservation letter issued
              {view.letterIssuedAt
                ? ` · ${formatEastern(view.letterIssuedAt)} by ${view.letterIssuedBy}`
                : " · not yet"}
            </li>
            <li>Agreement sent{view.agreementSent ? "" : " · not yet"}</li>
            <li>Agreement signed{view.agreementSigned ? "" : " · not yet"}</li>
            <li>
              Deliveries: {view.deliveries.filter((row) => row.status !== "voided").length} recorded
            </li>
          </ol>
        </section>

        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Reservation letter</h2>
          {view.letterIssuedAt ? (
            <p className="mt-2 text-sm">
              Issued {formatEastern(view.letterIssuedAt)} by {view.letterIssuedBy}.
            </p>
          ) : view.letterReady ? (
            <form action={issueFirmReservationLetter.bind(null, view.engagementId)} className="mt-4">
              <button className="btn-primary" type="submit">
                Issue reservation letter
              </button>
            </form>
          ) : (
            <p className="mt-2 text-sm text-muted">
              The letter can be issued after Accept or seller signature.
            </p>
          )}
          {view.letterIssuedAt ? (
            <a className="btn-secondary mt-4 inline-flex" href={`/api/engagements/${view.engagementId}/letter`}>
              Download letter
            </a>
          ) : null}
        </section>

        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Permits</h2>
          <ul className="mt-3 space-y-3">
            {view.permits.map((permit) => (
              <li key={permit.id}>
                <Link className="text-forest underline" href={`/agent/permits/${permit.id}`}>
                  Permit {permit.permitNumber}
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Invoices</h2>
          {view.deliveries.length === 0 ? (
            <p className="mt-2 text-sm text-muted">No deliveries yet.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {view.deliveries.map((delivery) => (
                <li key={delivery.id}>
                  {delivery.deliveryDate} · {delivery.adults} adult
                  {delivery.adults === 1 ? "" : "s"}, {delivery.juveniles} juvenile
                  {delivery.juveniles === 1 ? "" : "s"}
                  {delivery.invoiceAmount != null ? ` · ${formatUsd(delivery.invoiceAmount)}` : ""}
                  {` · ${delivery.invoiceState}`}
                  {view.payments?.invoices.find((row) => row.deliveryId === delivery.id)?.paymentStatus
                    ? ` · ${view.payments.invoices.find((row) => row.deliveryId === delivery.id)?.paymentStatus}`
                    : ""}
                  {view.payments?.invoices.find((row) => row.deliveryId === delivery.id)?.amountPaid != null
                    ? ` · paid ${formatUsd(view.payments.invoices.find((row) => row.deliveryId === delivery.id)!.amountPaid!)}`
                    : ""}
                  {view.payments?.invoices.find((row) => row.deliveryId === delivery.id)?.commissionCents != null
                    ? ` · commission ${formatUsd(view.payments.invoices.find((row) => row.deliveryId === delivery.id)!.commissionCents! / 100)} (${view.payments.invoices.find((row) => row.deliveryId === delivery.id)?.commissionState})`
                    : ""}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
