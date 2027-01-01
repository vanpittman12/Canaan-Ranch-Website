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
import { ReservationLetterForm } from "@/components/reservation-letter-form";
import { ReviewForm } from "@/components/review-form";
import { SiteHeader } from "@/components/site-header";
import { StatusBadge } from "@/components/status-badge";
import { brand } from "@/lib/brand";
import { formatEastern } from "@/lib/agent/dates";
import { listAdminDocuments } from "@/lib/admin/documents";
import { loadEngagementHistory } from "@/lib/admin/history";
import { formatUsdAmount, openInvoiceUrl } from "@/lib/admin/payments";
import { getAdminStore } from "@/lib/admin/store";
import { PAYMENT_STATUS_LABELS } from "@/lib/admin/types";
import { getAgentStore } from "@/lib/agent/store";
import { describeDocuSignSeam } from "@/lib/docusign";
import { adminOversightEnabled, qboSetupEnabled } from "@/lib/feature-flags";
import { formatGopherTortoiseCount } from "@/lib/intake-steps";
import { engagementRates } from "@/lib/agent/rates";
import { addOneYear, formatLongDate, formatUsd } from "@/lib/money";
import { getEngagement } from "@/lib/store";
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
  const engagement = await getEngagement(id);
  if (!engagement) {
    notFound();
  }
  const seam = describeDocuSignSeam();
  const rates = engagementRates(engagement);
  const economics = {
    rateFormatted: formatUsd(rates.adultRate),
    totalFormatted: formatUsd(engagement.intake.tortoiseCount * rates.adultRate),
  };
  const oversight = adminOversightEnabled();
  const notes = oversight ? await (await getAdminStore()).listNotes(engagement.id) : [];
  const history = oversight ? await loadEngagementHistory(engagement) : [];
  const documents = oversight ? await listAdminDocuments(engagement) : [];
  const snapshots = oversight ? await (await getAdminStore()).listSnapshots() : [];
  const engagementSnapshots = snapshots.filter((row) => row.engagementId === engagement.id);
  const deliveries = oversight && qboSetupEnabled() ? await (await getAgentStore()).listDeliveries(engagement.id) : [];

  return (
    <div className="min-h-screen overflow-x-hidden bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
        {oversight ? <AdminNav /> : null}
        <Link href={oversight ? "/admin" : "/admin"} className="text-sm text-muted hover:text-forest">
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
                Hidden from the review ledger · {formatEastern(engagement.archivedAt)}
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
                <Row
                  label="Effective"
                  value={
                    engagement.effectiveDate
                      ? formatLongDate(engagement.effectiveDate)
                      : "Set on intake submission"
                  }
                />
                <Row
                  label="Expiration"
                  value={
                    engagement.effectiveDate
                      ? formatLongDate(addOneYear(engagement.effectiveDate))
                      : "Set on intake submission"
                  }
                />
                <Row label="Buyer" value={engagement.intake.buyerLegalName} />
                <Row label="Attention" value={engagement.intake.buyerAttention} />
                <Row label="Title" value={displayValue(engagement.intake.buyerTitle)} />
                <Row label="Email" value={engagement.intake.buyerEmail} />
                <Row label="Phone" value={engagement.intake.buyerPhone} />
                <Row
                  label="Notice"
                  value={displayValue(buyerNoticeAddress(engagement.intake))}
                />
                <Row
                  label="Reserved capacity"
                  value={formatGopherTortoiseCount(engagement.intake.tortoiseCount)}
                />
                <Row label="Adult rate" value={`${economics.rateFormatted} per adult`} />
                <Row label="Est. adult total" value={economics.totalFormatted} />
                <Row label="County of relocation" value={engagement.intake.relocationCounty} />
                <Row
                  label="Buyer’s authorized agent"
                  value={displayValue(formatAuthorizedAgent(engagement.intake))}
                />
                <Row
                  label="Donor company affiliation"
                  value={engagement.intake.donorCompanyAffiliation}
                />
                <Row
                  label="Project name"
                  value={engagement.intake.donorSiteName || "—"}
                />
                <Row
                  label="Project description"
                  value={engagement.intake.donorSiteDescription || "—"}
                />
                <Row
                  label="Buyer witness"
                  value={displayValue(
                    formatBuyerWitness(
                      engagement.intake.buyerWitnessName,
                      engagement.intake.buyerWitnessEmail,
                    ),
                  )}
                />
                <Row
                  label="Canaan witness (fixed)"
                  value={`${engagement.intake.sellerWitnessName} · ${engagement.intake.sellerWitnessEmail}`}
                />
              </dl>
              <RateOverrideForm engagement={engagement} />
            </section>

            <section className="surface-card">
              <h2 className="type-h2 text-forest">Seller (static)</h2>
              <dl className="mt-4 grid gap-3 text-sm">
                <Row label="Entity" value={brand.legalName} />
                <Row label="Brand" value={brand.name} />
                <Row label="Attention" value={brand.attention} />
                <Row label="Address" value={brand.addressLine} />
                <Row label="Signatory" value={`${brand.signatoryName}, ${brand.signatoryTitle}`} />
                <Row label="Agent" value={`${brand.agentName} / ${brand.agentContact}`} />
                <Row label="Venue" value={brand.venue} />
                <Row
                  label="Juvenile rate"
                  value={`${formatUsd(brand.juvenileRate)} per juvenile (all-in, not added to the adult rate)`}
                />
                <Row label="Deposits" value="None required" />
                <Row label="FWC status" value={brand.fwcStatus} />
              </dl>
            </section>

            <section className="surface-card">
              <h2 className="type-h2 text-forest">Signature</h2>
              <dl className="mt-4 grid gap-3 text-sm">
                <Row label="Method" value={engagement.signingMethod ?? "Not selected"} />
                <Row
                  label="Artifact"
                  value={
                    engagement.signedArtifact
                      ? `${engagement.signedArtifact.filename} (${engagement.signedArtifact.source})`
                      : "None on file"
                  }
                />
                <Row label="DocuSign mode" value={seam.mode} />
                <Row label="Envelope" value={engagement.docusign.envelopeId ?? "—"} />
                <Row label="Envelope status" value={engagement.docusign.status} />
                {engagement.docusign.recipients.length > 0 ? (
                  <Row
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
                            Invoice {row.docNumber ?? row.qboInvoiceId} · {PAYMENT_STATUS_LABELS[row.status]}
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
                        {formatEastern(review.reviewedAt)}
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

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[8.25rem_1fr] sm:gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="break-words text-ink">{value}</dd>
    </div>
  );
}
