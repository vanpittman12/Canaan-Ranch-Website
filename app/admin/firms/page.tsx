import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addAdminFirm } from "@/app/actions/firms-admin";
import { requireAdmin } from "@/app/actions/admin";
import { FirmAdminForm } from "@/components/firm-admin-form";
import { SiteHeader } from "@/components/site-header";
import { confirmAdminSuggestedFirm } from "@/app/actions/firms-admin";
import { listEngagementsNeedingFirm, migrateAgentsIntoFirms } from "@/lib/agent/firms";
import { getFirmStore } from "@/lib/agent/firm-store";
import { getAgentStore } from "@/lib/agent/store";
import { firmsEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Agent firms",
};

export default async function AdminFirmsPage() {
  await requireAdmin();
  if (!firmsEnabled()) {
    notFound();
  }
  await migrateAgentsIntoFirms();
  const firms = await (await getFirmStore()).listFirms();
  const users = await (await getAgentStore()).listAgents();
  const needingFirm = await listEngagementsNeedingFirm();

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <Link href="/admin" className="text-sm text-muted hover:text-forest">
          ← Admin
        </Link>
        <h1 className="type-h1 mt-4 text-forest">Agent firms</h1>
        <p className="mt-2 text-sm text-muted">
          These are the authorized firms that send tortoises to Canaan Preserve. Each firm has its
          own logins and can see only the engagements you assign to it. New firms start at a 7%
          commission. You can change that later.
        </p>

        <FirmAdminForm action={addAdminFirm} className="surface-card mt-6 space-y-3">
          <label className="block" htmlFor="firmName">
            <span className="type-label">Firm name</span>
            <input id="firmName" className="field-control" name="name" required />
          </label>
          <label className="block" htmlFor="firmGtas">
            <span className="type-label">GTA numbers (optional)</span>
            <input id="firmGtas" className="field-control" name="gtaNumbers" placeholder="GTA-99-90001A" />
            <span className="mt-1 block text-sm text-muted">
              The firm&apos;s FWC authorized-agent permit numbers (GTA-…). Not donor permits (GTC/GTL).
            </span>
          </label>
          <label className="block" htmlFor="firmCommission">
            <span className="type-label">Commission percent</span>
            <input
              id="firmCommission"
              className="field-control"
              name="commissionPercent"
              defaultValue="7.00"
            />
          </label>
          <button className="btn-secondary" type="submit">
            Add firm
          </button>
        </FirmAdminForm>

        {needingFirm.length > 0 ? (
          <section className="surface-card mt-6">
            <h2 className="type-h2 text-forest">Needs firm</h2>
            <p className="mt-2 text-sm text-muted">
              These engagements are not assigned yet. A suggestion is only a hint until you confirm it.
            </p>
            <ul className="mt-3 space-y-3 text-sm">
              {needingFirm.map(({ engagement, suggestion }) => (
                <li key={engagement.id}>
                  <Link className="text-forest underline" href={`/admin/engagements/${engagement.id}`}>
                    {engagement.reference} · {engagement.intake.buyerLegalName}
                  </Link>
                  {suggestion ? (
                    <>
                      {" "}
                      · suggested {suggestion.firm.name}. {suggestion.reason}{" "}
                      <FirmAdminForm action={confirmAdminSuggestedFirm.bind(null, engagement.id)} className="mt-2">
                        <input type="hidden" name="suggestedFirmId" value={suggestion.firm.id} />
                        <button className="btn-secondary" type="submit">
                          Confirm suggested firm
                        </button>
                      </FirmAdminForm>
                    </>
                  ) : (
                    " · no suggestion yet"
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <ul className="mt-6 space-y-4">
          {firms.map((firm) => (
            <li key={firm.id} className="surface-card">
              <p className="font-medium text-ink">
                {firm.name} · {firm.status}
                {firm.needsReview ? " · Needs review" : ""}
              </p>
              <p className="mt-1 text-sm text-muted">
                Commission {firm.commissionPercent ?? "7.00"}% ·{" "}
                {users.filter((user) => user.firmId === firm.id).length} login
                {users.filter((user) => user.firmId === firm.id).length === 1 ? "" : "s"}
              </p>
              <Link className="btn-secondary mt-3 inline-flex" href={`/admin/firms/${firm.id}`}>
                Open firm
              </Link>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
