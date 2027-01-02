import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAgent } from "@/app/actions/agent";
import { RecipientWarnings } from "@/components/recipient-warnings";
import { SiteHeader } from "@/components/site-header";
import { requireFirmUser } from "@/lib/agent/firms";
import { recipientRecordsEnabled } from "@/lib/feature-flags";
import { collectWarnings, formatUsdCents, listRecipientProjects, loadEndowmentOverview } from "@/lib/recipient/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Recipient records",
};

export default async function FirmRecipientPage() {
  if (!recipientRecordsEnabled()) {
    notFound();
  }
  const session = await requireAgent();
  const { firm } = await requireFirmUser(session.email);
  const projects = await listRecipientProjects({ firmId: firm.id });
  const warnings = await collectWarnings({ firmId: firm.id });
  const endowment = await loadEndowmentOverview({ firmId: firm.id });

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <Link href="/agent/engagements" className="text-sm text-muted hover:text-forest">
          ← Your engagements
        </Link>
        <h1 className="type-h1 mt-4 text-forest">Recipient-site records</h1>
        <p className="mt-2 text-sm text-muted">
          Enter the tortoise log and transfer records for your firm’s permits. You can download the
          same FWC workbook for your permits only. Endowment deposits are shown for your permits.
          Canaan Preserve records those deposits.
        </p>
        <a className="btn-primary mt-4 inline-flex" href="/agent/recipient/export">
          Download your workbook
        </a>
        <RecipientWarnings warnings={warnings} />
        <ul className="mt-6 space-y-4">
          {projects.map((project) => (
            <li key={project.permitId} className="surface-card">
              <h2 className="type-h2 text-forest">{project.project}</h2>
              <p className="mt-1 text-sm text-muted">Permit {project.permitNo}</p>
              <p className="text-sm">Adults relocated: {project.adultsActuallyRelocated}</p>
              <Link className="btn-secondary mt-3 inline-flex" href={`/agent/permits/${project.permitId}`}>
                Open permit records
              </Link>
            </li>
          ))}
        </ul>
        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Habitat endowment for your permits</h2>
          <p className="mt-2 text-sm text-muted">Read only. Canaan Preserve records the trust deposits.</p>
          <ul className="mt-3 space-y-2 text-sm">
            {endowment.permits.map((row) => (
              <li key={row.permitId}>
                Permit {row.permitNumber}: owed {formatUsdCents(row.owedCents)}, deposited{" "}
                {formatUsdCents(row.depositedCents)}, outstanding {formatUsdCents(row.outstandingCents)}
                {row.overdue ? " · unpaid longer than the alert window" : ""}
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
