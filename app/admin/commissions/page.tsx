import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { AdminNav } from "@/components/admin-nav";
import { SiteHeader } from "@/components/site-header";
import { COMMISSION_STATE_LABELS, commissionTotals, loadCommissionRows } from "@/lib/admin/commission";
import { formatUsdAmount } from "@/lib/admin/payments";
import { getFirmStore } from "@/lib/agent/firm-store";
import { adminOversightEnabled, firmsEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function AdminCommissionsPage() {
  await requireAdmin();
  if (!adminOversightEnabled() || !firmsEnabled()) {
    notFound();
  }
  const firms = await (await getFirmStore()).listFirms();
  const rows = await loadCommissionRows();

  return (
    <div className="min-h-screen overflow-x-hidden bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">Internal</p>
        <h1 className="type-h1 mt-2 text-forest">Firm commissions</h1>
        <p className="mt-2 text-sm text-muted">
          Commission is the firm rate, or the engagement override, times the invoice pre-tax total.
          Pre-tax is TotalAmt minus TotalTax when tax is present. If TotalTax is missing, pre-tax comes from the invoice line amounts. A credit memo reduces the commissionable amount and is not treated as a payment.
        </p>
        <AdminNav current="/admin/commissions" />
        {firms.map((firm) => {
          const firmRows = rows.filter((row) => row.firmId === firm.id);
          const totals = commissionTotals(firmRows);
          return (
            <section key={firm.id} className="mt-8 rounded-[16px] border border-line bg-white p-4">
              <h2 className="type-h2 text-forest">
                <Link href={`/admin/firms/${firm.id}`}>{firm.name}</Link>
              </h2>
              <p className="mt-2 text-sm text-muted">
                Pending {formatUsdAmount(totals.pending / 100)} · Owed {formatUsdAmount(totals.owed / 100)} · Paid{" "}
                {formatUsdAmount(totals.paid / 100)}
              </p>
              <ul className="mt-4 space-y-3 text-sm">
                {firmRows.map((row) => (
                  <li key={row.deliveryId} className="rounded-[12px] border border-line p-3">
                    <p className="font-medium">
                      {row.reference} · Invoice {row.docNumber ?? row.invoiceId}
                    </p>
                    <p className="text-muted">
                      {COMMISSION_STATE_LABELS[row.state]}
                      {row.commissionCents != null ? ` · ${formatUsdAmount(row.commissionCents / 100)}` : ""}
                      {row.ratePercent != null ? ` · ${row.ratePercent}%` : " · rate not set"}
                      {row.pretaxAmt != null ? ` · pre-tax ${formatUsdAmount(row.pretaxAmt)}` : ""}
                      {row.creditedAmt ? ` · credited ${formatUsdAmount(row.creditedAmt)}` : ""}
                      {row.creditedAmt && row.commissionableAmt != null
                        ? ` · commission on ${formatUsdAmount(row.commissionableAmt)}`
                        : ""}
                      {row.pretaxNeedsCheck ? " · needs check" : ""}
                    </p>
                  </li>
                ))}
              </ul>
              {firmRows.length === 0 ? <p className="mt-3 text-sm text-muted">No site invoices for this firm yet.</p> : null}
            </section>
          );
        })}
      </main>
    </div>
  );
}
