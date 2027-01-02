import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { AdminNav } from "@/components/admin-nav";
import { AdminNotes } from "@/components/admin-notes";
import { DocumentDesk } from "@/components/document-desk";
import { AdminFirmAssignment } from "@/components/admin-firm-assignment";
import { AdminPermitPanel } from "@/components/admin-permit-panel";
import { HideFromLedgerForm } from "@/components/hide-from-ledger-form";
import { MarkDeclinedForm } from "@/components/mark-declined-form";
import { RateOverrideForm } from "@/components/rate-override-form";
import { AdminEngagementEditForm } from "@/components/admin-engagement-edit-form";
import { AdminLifecycleForms } from "@/components/admin-lifecycle-forms";
import { AdminRateProposalPanel } from "@/components/admin-rate-proposal";
import { ReservationLetterForm } from "@/components/reservation-letter-form";
import { ReviewForm } from "@/components/review-form";
import { SiteHeader } from "@/components/site-header";
import { StatusBadge } from "@/components/status-badge";
import { brand } from "@/lib/brand";
import { formatEastern } from "@/lib/agent/dates";
import { listAdminDocuments } from "@/lib/admin/documents";
import { loadEngagementHistory } from "@/lib/admin/history";
import { formatUsdAmount, openInvoiceUrl, paymentStatusLabel } from "@/lib/admin/payments";
import { getAdminStore } from "@/lib/admin/store";
import { getAgentStore } from "@/lib/agent/store";
import { describeDocuSignSeam } from "@/lib/docusign";
import { adminOversightEnabled, qboSetupEnabled } from "@/lib/feature-flags";
import { formatGopherTortoiseCount } from "@/lib/intake-steps";
import { engagementRates } from "@/lib/agent/rates";
import { termsAreLocked } from "@/lib/admin/lock";
import { loadLifecycle, listCancelledEngagementIds } from "@/lib/admin/lifecycle";
import { backfillEngagementRateSnapshots } from "@/lib/admin/rate-snapshots";
import { loadSiteCapacityTotal } from "@/lib/admin/settings";
import { getAdminSettingsStore } from "@/lib/admin/settings-store";
import { capacityTotals } from "@/lib/admin/capacity";
import { getFirmStore } from "@/lib/agent/firm-store";
import { addOneYear, dealEconomics, formatLongDate, formatUsd } from "@/lib/money";
import { getEngagement, listEngagements } from "@/lib/store";
import {
  buyerNoticeAddress,
  dealTitle,
  displayValue,
  formatAuthorizedAgent,
  formatBuyerWitness,
} from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function AdminEngagementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  let engagement = await getEngagement(id);
  if (!engagement) {
    notFound();
  }
  const seam = describeDocuSignSeam();
  const oversight = adminOversightEnabled();
  if (oversight) {
    await backfillEngagementRateSnapshots();
    engagement = (await getEngagement(id)) ?? engagement;
  }
  const rates = oversight ? engagementRates(engagement) : null;
  const economics = rates
    ? {
        rateFormatted: formatUsd(rates.adultRate),
        totalFormatted: formatUsd(engagement.intake.tortoiseCount * rates.adultRate),
      }
    : dealEconomics(engagement.intake);
  const notes = oversight ? await (await getAdminStore()).listNotes(engagement.id) : [];
  const history = oversight ? await loadEngagementHistory(engagement) : [];
  const documents = oversight ? await listAdminDocuments(engagement) : [];
  const snapshots = oversight ? await (await getAdminStore()).listSnapshots() : [];
  const engagementSnapshots = snapshots.filter((row) => row.engagementId === engagement.id);
  const deliveries = oversight && qboSetupEnabled() ? await (await getAgentStore()).listDeliveries(engagement.id) : [];
  const locked = oversight ? termsAreLocked(engagement) : false;
  const lifecycle = oversight ? await loadLifecycle(engagement.id) : null;
  const proposals = oversight ? await (await getAdminSettingsStore()).listProposals(engagement.id) : [];
  const permits = oversight && qboSetupEnabled() ? await (await getAgentStore()).listPermits(engagement.id) : [];
  let overCapacity = false;
  if (oversight) {
    const all = await listEngagements();
    const allDeliveries = qboSetupEnabled() ? await (await getAgentStore()).listAllDeliveries() : [];
    let issuedIds: string[] = [];
    try {
      issuedIds = await (await getFirmStore()).listIssuedEngagementIds();
    } catch {
      issuedIds = [];
    }
    overCapacity = capacityTotals({
      engagements: all,
      deliveries: allDeliveries,
      issuedIds,
      totalCapacity: await loadSiteCapacityTotal(),
      cancelledIds: await listCancelledEngagementIds(),
    }).overCapacity;
  }

  return (
    <div className={oversight ? "min-h-screen overflow-x-hidden bg-paper" : "min-h-screen bg-paper"}>
      <SiteHeader variant="admin" />
      <main className={oversight ? "mx-auto w-full max-w-6xl px-4 py-8 sm:px-8" : "mx-auto w-full max-w-6xl px-5 py-10 sm:px-8"}>
        {oversight ? <AdminNav /> : null}
        <Link href="/admin" className="text-sm text-muted hover:text-forest">
          ← Back to {oversight ? "overview" : "queue"}
        </Link>
        <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">
              {engagement.reference}
            </p>
            <h1 className="type-h1 mt-2 text-forest">
              {dealTitle(engagement.intake)}
            </h1>
            <p className="mt-2 text-muted">
              {engagement.intake.buyerLegalName} · {engagement.intake.buyerAttention}
            </p>
            {engagement.archivedAt ? (
              <p className="mt-2 text-sm text-terracotta">
                Hidden from the review ledger ·{" "}
                {oversight
                  ? formatEastern(engagement.archivedAt)
                  : new Date(engagement.archivedAt).toLocaleString("en-US")}
              </p>
            ) : null}
            {oversight && overCapacity ? (
              <p className="mt-2 text-sm text-terracotta">
                Over capacity. This is informational only and does not block review, DocuSign, or
                deliveries.
              </p>
            ) : null}
            {engagement.adminSendFlag ? (
              <p className="mt-2 text-sm text-terracotta">{engagement.adminSendFlag}</p>
            ) : null}
            {lifecycle ? (
              <p className="mt-2 text-sm text-terracotta">
                {lifecycle.kind === "cancelled" ? "Cancelled" : "Closed"} · {lifecycle.reason}
              </p>
            ) : null}
          </div>
          <StatusBadge status={engagement.status} />
        </div>

        <div className="mt-8 grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
          <div className="space-y-6">
            <section className="surface-card">
              <h2 className="type-h2 text-forest">Intake</h2>
              <dl className="mt-4 grid gap-3 text-sm">
                <Row stacked={oversight}
                  label="Effective"
                  value={
                    engagement.effectiveDate
                      ? formatLongDate(engagement.effectiveDate)
                      : "Set on intake submission"
                  }
                />
                <Row stacked={oversight}
                  label="Expiration"
                  value={
                    engagement.effectiveDate
                      ? formatLongDate(addOneYear(engagement.effectiveDate))
                      : "Set on intake submission"
                  }
                />
                <Row stacked={oversight} label="Buyer" value={engagement.intake.buyerLegalName} />
                <Row stacked={oversight} label="Attention" value={engagement.intake.buyerAttention} />
                <Row stacked={oversight} label="Title" value={displayValue(engagement.intake.buyerTitle)} />
                <Row stacked={oversight} label="Email" value={engagement.intake.buyerEmail} />
                <Row stacked={oversight} label="Phone" value={engagement.intake.buyerPhone} />
                <Row stacked={oversight}
                  label="Notice"
                  value={displayValue(buyerNoticeAddress(engagement.intake))}
                />
                <Row stacked={oversight}
                  label="Reserved capacity"
                  value={formatGopherTortoiseCount(engagement.intake.tortoiseCount)}
                />
                <Row stacked={oversight} label="Adult rate" value={`${economics.rateFormatted} per adult`} />
                <Row stacked={oversight} label="Est. adult total" value={economics.totalFormatted} />
                <Row stacked={oversight} label="County of relocation" value={engagement.intake.relocationCounty} />
                <Row stacked={oversight}
                  label="Buyer’s authorized agent"
                  value={displayValue(formatAuthorizedAgent(engagement.intake))}
                />
                <Row stacked={oversight}
                  label="Donor company affiliation"
                  value={engagement.intake.donorCompanyAffiliation}
                />
                <Row stacked={oversight}
                  label="Project name"
                  value={engagement.intake.donorSiteName || "—"}
                />
                <Row stacked={oversight}
                  label="Project description"
                  value={engagement.intake.donorSiteDescription || "—"}
                />
                <Row stacked={oversight}
                  label="Buyer witness"
                  value={displayValue(
                    formatBuyerWitness(
                      engagement.intake.buyerWitnessName,
                      engagement.intake.buyerWitnessEmail,
                    ),
                  )}
                />
                <Row stacked={oversight}
                  label="Canaan witness (fixed)"
                  value={`${engagement.intake.sellerWitnessName} · ${engagement.intake.sellerWitnessEmail}`}
                />
              </dl>
              <RateOverrideForm engagement={engagement} locked={locked} showJuvenile={oversight} />
            </section>

            {oversight ? (
              <AdminEngagementEditForm engagement={engagement} permits={permits} locked={locked} />
            ) : null}

            {oversight ? <AdminRateProposalPanel proposals={proposals} /> : null}

            {oversight ? (
              <AdminLifecycleForms
                engagementId={engagement.id}
                archivedAt={engagement.archivedAt}
                lifecycle={lifecycle}
              />
            ) : null}

            <section className="surface-card">
              <h2 className="type-h2 text-forest">Seller (static)</h2>
              <dl className="mt-4 grid gap-3 text-sm">
                <Row stacked={oversight} label="Entity" value={brand.legalName} />
                <Row stacked={oversight} label="Brand" value={brand.name} />
                <Row stacked={oversight} label="Attention" value={brand.attention} />
                <Row stacked={oversight} label="Address" value={brand.addressLine} />
                <Row stacked={oversight} label="Signatory" value={`${brand.signatoryName}, ${brand.signatoryTitle}`} />
                <Row stacked={oversight} label="Agent" value={`${brand.agentName} / ${brand.agentContact}`} />
                <Row stacked={oversight} label="Venue" value={brand.venue} />
                <Row stacked={oversight}
                  label="Juvenile rate"
                  value={`${formatUsd(rates?.juvenileRate ?? brand.juvenileRate)} per juvenile (all-in, not added to the adult rate)`}
                />
                <Row stacked={oversight} label="Deposits" value="None required" />
                <Row stacked={oversight} label="FWC status" value={brand.fwcStatus} />
              </dl>
            </section>

            <section className="surface-card">
              <h2 className="type-h2 text-forest">Signature</h2>
              <dl className="mt-4 grid gap-3 text-sm">
                <Row stacked={oversight} label="Method" value={engagement.signingMethod ?? "Not selected"} />
                <Row stacked={oversight}
                  label="Artifact"
                  value={
                    engagement.signedArtifact
                      ? `${engagement.signedArtifact.filename} (${engagement.signedArtifact.source})`
                      : "None on file"
                  }
                />
                <Row stacked={oversight} label="DocuSign mode" value={seam.mode} />
                <Row stacked={oversight} label="Envelope" value={engagement.docusign.envelopeId ?? "—"} />
                <Row stacked={oversight} label="Envelope status" value={engagement.docusign.status} />
                {engagement.docusign.recipients.length > 0 ? (
                  <Row stacked={oversight}
                    label="Routing"
                    value={engagement.docusign.recipients
                      .map((recipient) => `${recipient.role}: ${recipient.email}`)
                      .join(" · ")}
                  />
                ) : null}
              </dl>
              {engagement.docusign.lastMessage ? (
                <p className="mt-3 text-sm leading-6 text-muted">{engagement.docusign.lastMessage}</p>
              ) : null}
              <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                <a className="btn-secondary" href={`/api/engagements/${engagement.id}/contract`}>
                  Download agreement
                </a>
                {engagement.signedArtifact ? (
                  <a className="btn-secondary" href={`/api/engagements/${engagement.id}/signed`}>
                    Download signed copy
                  </a>
                ) : null}
                <Link className="btn-secondary" href={`/engagements/${engagement.id}`}>
                  Client view
                </Link>
              </div>
            </section>

            <AdminFirmAssignment engagement={engagement} />

            {oversight ? (
              <section className="surface-card">
                <h2 className="type-h2 text-forest">Payments</h2>
                <p className="mt-2 text-sm text-muted">
                  Copied from QuickBooks. This page does not record payments.
                </p>
                {engagementSnapshots.length === 0 ? (
                  <p className="mt-3 text-sm text-muted">No payment snapshot yet. Use Refresh payments on the overview.</p>
                ) : (
                  <ul className="mt-4 space-y-3 text-sm">
                    {engagementSnapshots.map((row) => {
                      const href = openInvoiceUrl(row.qboInvoiceId);
                      return (
                        <li key={row.deliveryId} className="rounded-[12px] border border-line p-3">
                          <p className="font-medium">
                            Invoice {row.docNumber ?? row.qboInvoiceId} · {paymentStatusLabel(row)}
                          </p>
                          <p className="text-muted">
                            Paid {formatUsdAmount(row.amountPaid)} · balance {formatUsdAmount(row.balance ?? 0)}
                            {row.dueDate ? ` · due ${row.dueDate}` : ""}
                          </p>
                          <p className="text-muted">Last refreshed {formatEastern(row.lastRefreshed)}</p>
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
                )}
                {deliveries.length > 0 && engagementSnapshots.length === 0 ? (
                  <p className="mt-2 text-sm text-muted">{deliveries.length} deliveries on this engagement.</p>
                ) : null}
              </section>
            ) : null}

            {oversight ? (
              <section className="surface-card">
                <h2 className="type-h2 text-forest">Documents</h2>
                <ul className="mt-4 space-y-2 text-sm">
                  {documents.map((doc) => (
                    <li key={doc.kind}>
                      {doc.available ? (
                        <a
                          className="text-forest underline"
                          href={`/api/admin/engagements/${engagement.id}/documents/${doc.kind}`}
                        >
                          {doc.label}
                        </a>
                      ) : (
                        <span className="text-muted">{doc.label}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {oversight ? <AdminNotes engagementId={engagement.id} notes={notes} /> : null}

            {oversight ? (
              <section className="surface-card">
                <h2 className="type-h2 text-forest">History</h2>
                {history.length === 0 ? (
                  <p className="mt-3 text-sm text-muted">No recorded history yet.</p>
                ) : (
                  <ol className="mt-4 space-y-4">
                    {history.map((item) => (
                      <li key={item.id} className="text-sm">
                        <p className="font-medium text-ink">{item.summary}</p>
                        <p className="text-muted">
                          {item.actor} · {formatEastern(item.at)}
                        </p>
                        {item.detail ? <p className="mt-1 text-ink/80">{item.detail}</p> : null}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            ) : null}

            <AdminPermitPanel engagement={engagement} />

            <ReservationLetterForm engagement={engagement} />

            <ReviewForm engagement={engagement} />

            <MarkDeclinedForm
              engagementId={engagement.id}
              status={engagement.status}
            />

            <HideFromLedgerForm
              engagementId={engagement.id}
              archivedAt={engagement.archivedAt}
            />

            {engagement.reviews.length > 0 ? (
              <section className="surface-card">
                <h2 className="type-h2 text-forest">Decision history</h2>
                <ol className="mt-4 space-y-4">
                  {engagement.reviews.map((review) => (
                    <li key={review.reviewedAt} className="text-sm">
                      <p className="font-medium capitalize text-ink">
                        {review.decision.replace("_", " ")} · {review.reviewer}
                      </p>
                      <p className="text-muted">
                        {oversight
                          ? formatEastern(review.reviewedAt)
                          : new Date(review.reviewedAt).toLocaleString("en-US")}
                      </p>
                      {review.note ? <p className="mt-1 text-ink/80">{review.note}</p> : null}
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
          </div>
          <DocumentDesk
            reference={engagement.reference}
            contractUrl={`/api/engagements/${engagement.id}/contract`}
            signedUrl={
              engagement.signedArtifact
                ? `/api/engagements/${engagement.id}/signed`
                : null
            }
          />
        </div>
      </main>
    </div>
  );
}

function Row({
  label,
  value,
  stacked = false,
}: {
  label: string;
  value: string;
  stacked?: boolean;
}) {
  return (
    <div className={stacked ? "grid gap-1 sm:grid-cols-[8.25rem_1fr] sm:gap-3" : "grid grid-cols-[8.25rem_1fr] gap-3"}>
      <dt className="text-muted">{label}</dt>
      <dd className={stacked ? "break-words text-ink" : "text-ink"}>{value}</dd>
    </div>
  );
}
