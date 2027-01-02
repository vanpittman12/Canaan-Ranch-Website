import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { AdminNav } from "@/components/admin-nav";
import { SiteHeader } from "@/components/site-header";
import { adminOversightEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function AdminExportsPage() {
  await requireAdmin();
  if (!adminOversightEnabled()) {
    notFound();
  }
  return (
    <div className="min-h-screen overflow-x-hidden bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-8">
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">Internal</p>
        <h1 className="type-h1 mt-2 text-forest">Accountant files</h1>
        <p className="mt-2 text-sm text-muted">
          Download a spreadsheet of engagements, deliveries, or invoices. Internal notes are left out.
        </p>
        <AdminNav current="/admin/exports" />
        <ExportForm kind="engagements" title="Engagements" />
        <ExportForm kind="deliveries" title="Deliveries" />
        <ExportForm kind="invoices" title="Invoices and payments" />
        <ExportForm kind="commissions" title="Firm commissions" />
      </main>
    </div>
  );
}

function ExportForm({ kind, title }: { kind: string; title: string }) {
  return (
    <form className="mt-6 rounded-[16px] border border-line bg-white p-4" method="get" action={`/api/admin/exports/${kind}`}>
      <h2 className="font-medium text-forest">{title}</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="type-label">From</span>
          <input className="field-control" type="date" name="from" />
        </label>
        <label className="block">
          <span className="type-label">To</span>
          <input className="field-control" type="date" name="to" />
        </label>
      </div>
      <button className="btn-secondary mt-4" type="submit">
        Download {title.toLowerCase()}
      </button>
    </form>
  );
}
