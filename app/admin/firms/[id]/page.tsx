import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  addAdminFirmUser,
  deactivateAdminFirm,
  deactivateAdminFirmUser,
  inviteAdminFirmUser,
  moveAdminFirmUser,
  reactivateAdminFirm,
  reactivateAdminFirmUser,
  recordAdminCommissionPayout,
  updateAdminFirm,
} from "@/app/actions/firms-admin";
import { requireAdmin } from "@/app/actions/admin";
import { FirmAdminForm } from "@/components/firm-admin-form";
import { SiteHeader } from "@/components/site-header";
import { formatEastern } from "@/lib/agent/dates";
import { getFirmStore } from "@/lib/agent/firm-store";
import { getAgentStore } from "@/lib/agent/store";
import { adminOversightEnabled, firmsEnabled } from "@/lib/feature-flags";
import { loadCommissionRows } from "@/lib/admin/commission";
import { formatUsd } from "@/lib/money";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Agent firm",
};

export default async function AdminFirmPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  if (!firmsEnabled()) {
    notFound();
  }
  const { id } = await params;
  const store = await getFirmStore();
  const firm = await store.getFirm(id);
  if (!firm) {
    notFound();
  }
  const users = (await (await getAgentStore()).listAgents()).filter((user) => user.firmId === firm.id);
  const firms = (await store.listFirms()).filter((row) => row.status === "active");
  const audit = await store.listCommissionAudit({ firmId: firm.id });
  const payouts = await store.listPayouts(firm.id);
  const owed = adminOversightEnabled()
    ? (await loadCommissionRows({ firmId: firm.id })).filter((row) => row.state === "owed")
    : [];

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <Link href="/admin/firms" className="text-sm text-muted hover:text-forest">
          ← Agent firms
        </Link>
        <h1 className="type-h1 mt-4 text-forest">{firm.name}</h1>
        <p className="mt-2 text-sm text-muted">
          {firm.status}
          {firm.needsReview ? " · Needs review" : ""}. Commission changes stay on this page. Firms
          do not see payouts.
        </p>

        <FirmAdminForm action={updateAdminFirm.bind(null, firm.id)} className="surface-card mt-6 space-y-3">
          <label className="block" htmlFor="firmName">
            <span className="type-label">Firm name</span>
            <input id="firmName" className="field-control" name="name" defaultValue={firm.name} required />
          </label>
          <label className="block" htmlFor="firmGtas">
            <span className="type-label">GTA numbers (optional)</span>
            <input
              id="firmGtas"
              className="field-control"
              name="gtaNumbers"
              defaultValue={firm.gtaNumbers.join(", ")}
            />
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
              defaultValue={firm.commissionPercent ?? "7.00"}
            />
          </label>
          <button className="btn-secondary" type="submit">
            Save firm
          </button>
        </FirmAdminForm>

        <div className="mt-4">
          {firm.status === "active" ? (
            <form action={deactivateAdminFirm.bind(null, firm.id)}>
              <button className="btn-danger" type="submit">
                Deactivate firm
              </button>
            </form>
          ) : (
            <form action={reactivateAdminFirm.bind(null, firm.id)}>
              <button className="btn-secondary" type="submit">
                Reactivate firm
              </button>
            </form>
          )}
        </div>

        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Logins</h2>
          <FirmAdminForm action={addAdminFirmUser.bind(null, firm.id)} className="mt-4 space-y-3">
            <input className="field-control" name="name" placeholder="Name" required />
            <input className="field-control" type="email" name="email" placeholder="Email" required />
            <button className="btn-secondary" type="submit">
              Add login
            </button>
          </FirmAdminForm>
          <ul className="mt-4 space-y-4">
            {users.map((user) => (
              <li key={user.id} className="rounded-[12px] border border-line p-4 text-sm">
                <p className="font-medium">
                  {user.name} · {user.email} · {user.status}
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  {user.status === "active" ? (
                    <>
                      <form action={inviteAdminFirmUser.bind(null, user.id, firm.id)}>
                        <button className="btn-secondary" type="submit">
                          Send sign-in link
                        </button>
                      </form>
                      <form action={deactivateAdminFirmUser.bind(null, user.id, firm.id)}>
                        <button className="btn-danger" type="submit">
                          Deactivate
                        </button>
                      </form>
                    </>
                  ) : (
                    <form action={reactivateAdminFirmUser.bind(null, user.id, firm.id)}>
                      <button className="btn-secondary" type="submit">
                        Reactivate
                      </button>
                    </form>
                  )}
                </div>
                <FirmAdminForm action={moveAdminFirmUser.bind(null, user.id, firm.id)} className="mt-3 space-y-2">
                  <select className="field-control" name="firmId" defaultValue={firm.id}>
                    {firms.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </select>
                  <button className="btn-secondary" type="submit">
                    Move to this firm
                  </button>
                </FirmAdminForm>
              </li>
            ))}
          </ul>
        </section>

        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Commission history</h2>
          {audit.length === 0 ? (
            <p className="mt-2 text-sm text-muted">No commission changes yet. This firm started at 7%.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {audit.map((row) => (
                <li key={row.id}>
                  {formatEastern(row.at)} · {row.actor} · {row.previousPercent ?? "not set"} →{" "}
                  {row.nextPercent ?? "not set"}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="surface-card mt-6">
          <h2 className="type-h2 text-forest">Record a paid commission</h2>
          <p className="mt-2 text-sm text-muted">
            {adminOversightEnabled()
              ? "Enter a payout after you have paid it. Select the owed invoices this payout covers."
              : "Enter a payout after you have paid it. This page does not calculate what is owed."}
          </p>
          <FirmAdminForm action={recordAdminCommissionPayout.bind(null, firm.id)} className="mt-4 space-y-3">
            <input className="field-control" name="amount" placeholder="Amount paid" required />
            <input className="field-control" type="date" name="paidDate" required />
            <input className="field-control" name="reference" placeholder="Reference" />
            {adminOversightEnabled() ? (
              owed.length > 0 ? (
                <fieldset className="space-y-2">
                  <legend className="type-label">Owed invoices</legend>
                  {owed.map((row) => (
                    <label key={row.deliveryId} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="invoiceIds" value={row.invoiceId} />
                      {row.reference} · {row.docNumber ?? row.invoiceId}
                    </label>
                  ))}
                </fieldset>
              ) : (
                <p className="text-sm text-muted">No owed invoices for this firm.</p>
              )
            ) : (
              <input className="field-control" name="invoiceIds" placeholder="Invoice ids, separated by commas" required />
            )}
            <input className="field-control" name="note" placeholder="Note" />
            <button className="btn-secondary" type="submit">
              Record payout
            </button>
          </FirmAdminForm>
          <ul className="mt-4 space-y-3 text-sm">
            {payouts.map((payout) => (
              <li key={payout.id}>
                {payout.paidDate} · {formatUsd(payout.amountCents / 100)} · invoices{" "}
                {payout.invoiceIds.join(", ")}
                {payout.reference ? ` · ${payout.reference}` : ""}
                {payout.note ? ` · ${payout.note}` : ""}
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
