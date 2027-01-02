import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { AdminNav } from "@/components/admin-nav";
import { SiteHeader } from "@/components/site-header";
import { StatusBadge } from "@/components/status-badge";
import { getAgentStore } from "@/lib/agent/store";
import { getAdminStore } from "@/lib/admin/store";
import { filterEngagements, parseEngagementFilters } from "@/lib/admin/search";
import { PAYMENT_STATUS_LABELS } from "@/lib/admin/types";
import { adminOversightEnabled, qboSetupEnabled } from "@/lib/feature-flags";
import { listEngagements } from "@/lib/store";
import { STATUS_PILL_LABELS, type EngagementStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function AdminEngagementListPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin();
  if (!adminOversightEnabled()) {
    notFound();
  }
  const filters = parseEngagementFilters(await searchParams);
  const engagements = await listEngagements();
  const permits = qboSetupEnabled() ? await (await getAgentStore()).listAllPermits() : [];
  const agents = qboSetupEnabled() ? await (await getAgentStore()).listAgents() : [];
  const snapshots = await (await getAdminStore()).listSnapshots();
  const visible = filterEngagements({ engagements, permits, snapshots, filters });

  return (
    <div className="min-h-screen overflow-x-hidden bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">Internal</p>
        <h1 className="type-h1 mt-2 text-forest">Engagements</h1>
        <p className="mt-2 text-sm text-muted">Search and filter every deal. Filters stay in the address bar.</p>
        <AdminNav current="/admin/engagements" />

        <form className="mt-6 grid gap-3 rounded-[16px] border border-line bg-white p-4 sm:grid-cols-2 lg:grid-cols-3" method="get">
          <label className="block sm:col-span-2 lg:col-span-3">
            <span className="type-label">Search</span>
            <input className="field-control" name="q" defaultValue={filters.q} placeholder="Reference, buyer, company, email, permit, county" />
          </label>
          <label className="block">
            <span className="type-label">Status</span>
            <select className="field-control" name="status" defaultValue={filters.status}>
              <option value="all">All</option>
              {(Object.keys(STATUS_PILL_LABELS) as EngagementStatus[]).map((status) => (
                <option key={status} value={status}>
                  {STATUS_PILL_LABELS[status]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="type-label">Canaan agent</span>
            <select className="field-control" name="agent" defaultValue={filters.agent}>
              <option value="">All</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="type-label">Payment</span>
            <select className="field-control" name="payment" defaultValue={filters.payment}>
              <option value="all">All</option>
              {Object.entries(PAYMENT_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="type-label">From</span>
            <input className="field-control" type="date" name="from" defaultValue={filters.from} />
          </label>
          <label className="block">
            <span className="type-label">To</span>
            <input className="field-control" type="date" name="to" defaultValue={filters.to} />
          </label>
          <label className="block">
            <span className="type-label">Hidden</span>
            <select className="field-control" name="hidden" defaultValue={filters.hidden}>
              <option value="active">Shown on ledger</option>
              <option value="hidden">Hidden</option>
              <option value="all">All</option>
            </select>
          </label>
          <div className="flex items-end">
            <button className="btn-secondary" type="submit">
              Apply filters
            </button>
          </div>
        </form>

        <ul className="mt-6 space-y-3">
          {visible.map((item) => (
            <li key={item.id} className="rounded-[16px] border border-line bg-white px-4 py-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <Link href={`/admin/engagements/${item.id}`} className="font-medium text-forest">
                    {item.reference}
                  </Link>
                  <p className="text-sm text-ink">{item.intake.buyerLegalName}</p>
                  <p className="text-sm text-muted">
                    {item.intake.relocationCounty} · {item.intake.tortoiseCount} GT
                    {item.archivedAt ? " · Hidden" : ""}
                  </p>
                </div>
                <StatusBadge status={item.status} />
              </div>
            </li>
          ))}
        </ul>
        {visible.length === 0 ? <p className="mt-6 text-sm text-muted">No engagements match those filters.</p> : null}
      </main>
    </div>
  );
}
