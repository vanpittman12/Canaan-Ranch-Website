import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { RecipientWarnings } from "@/components/recipient-warnings";
import { SiteHeader } from "@/components/site-header";
import { recipientRecordsEnabled } from "@/lib/feature-flags";
import { getFirmStore } from "@/lib/agent/firm-store";
import { collectWarnings, formatUsdCents, listRecipientProjects } from "@/lib/recipient/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Recipient records",
};

export default async function AdminRecipientPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; firmId?: string }>;
}) {
  await requireAdmin();
  if (!recipientRecordsEnabled()) {
    notFound();
  }
  const filters = await searchParams;
  const firms = await (await getFirmStore()).listFirms();
  const projects = await listRecipientProjects({ firmId: filters.firmId || null });
  const warnings = await collectWarnings({ firmId: filters.firmId || null });
  const query = new URLSearchParams();
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.firmId) query.set("firmId", filters.firmId);

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <Link href="/admin" className="text-sm text-muted hover:text-forest">
          ← Admin
        </Link>
        <h1 className="type-h1 mt-4 text-forest">Recipient-site records</h1>
        <p className="mt-2 text-sm text-muted">
          Keep the FWC tortoise log, transfer records, and project summary for each donor permit.
          Download the master workbook when it is time to send the file to FWC.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link className="btn-secondary" href="/admin/recipient/endowment">
            Habitat endowment trust
          </Link>
          <a className="btn-primary" href={`/admin/recipient/export?${query.toString()}`}>
            Download master workbook
          </a>
        </div>
        <form className="surface-card mt-6 grid gap-3 sm:grid-cols-4" method="get">
          <label className="block">
            <span className="type-label">From date</span>
            <input className="field-control" type="date" name="from" defaultValue={filters.from} />
          </label>
          <label className="block">
            <span className="type-label">To date</span>
            <input className="field-control" type="date" name="to" defaultValue={filters.to} />
          </label>
          <label className="block">
            <span className="type-label">Firm</span>
            <select className="field-control" name="firmId" defaultValue={filters.firmId ?? ""}>
              <option value="">All firms</option>
              {firms.map((firm) => (
                <option key={firm.id} value={firm.id}>
                  {firm.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <button className="btn-secondary" type="submit">
              Apply filters
            </button>
          </div>
        </form>
        <RecipientWarnings warnings={warnings} />
        <div className="mt-8 overflow-x-auto rounded-[16px] border border-line bg-white">
          <table className="w-full min-w-[960px] text-left text-sm">
            <thead className="bg-cream text-[12px] uppercase tracking-[0.08em] text-muted">
              <tr>
                <th className="px-3 py-3">Project</th>
                <th className="px-3 py-3">Permit</th>
                <th className="px-3 py-3">Permittee</th>
                <th className="px-3 py-3">Adults relocated</th>
                <th className="px-3 py-3">Capacity released</th>
                <th className="px-3 py-3">Endowment</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project) => (
                <tr key={project.permitId} className="border-t border-line">
                  <td className="px-3 py-3">
                    <Link className="text-forest underline" href={`/admin/recipient/permits/${project.permitId}`}>
                      {project.project}
                    </Link>
                    <div className="text-muted">{project.firmName ?? "Unassigned"}</div>
                  </td>
                  <td className="px-3 py-3">{project.permitNo}</td>
                  <td className="px-3 py-3">{project.permittee}</td>
                  <td className="px-3 py-3">{project.adultsActuallyRelocated}</td>
                  <td className="px-3 py-3">{project.capacityReleased ?? "—"}</td>
                  <td className="px-3 py-3">{formatUsdCents(project.endowmentAmountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  );
}
