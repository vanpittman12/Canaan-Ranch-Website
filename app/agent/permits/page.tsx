import type { Metadata } from "next";
import Link from "next/link";
import { logoutAgent, requireAgent } from "@/app/actions/agent";
import { SiteHeader } from "@/components/site-header";
import { getEngagement } from "@/lib/store";
import { firmsEnabled } from "@/lib/feature-flags";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your permits",
};

export default async function AgentPermitsPage() {
  const session = await requireAgent();
  if (firmsEnabled()) {
    redirect("/agent/engagements");
  }
  const store = await (await import("@/lib/agent/store")).getAgentStore();
  const rows = await Promise.all(
    session.permits.map(async (permit) => {
      const engagement = await getEngagement(permit.engagementId);
      const deliveries = (await store.listDeliveriesForPermit(permit.id)).filter((row) => row.status !== "voided");
      const deliveredHere = deliveries.reduce((sum, row) => sum + row.adults + row.juveniles, 0);
      const engagementDelivered = engagement
        ? (await store.listDeliveries(engagement.id))
            .filter((row) => row.status !== "voided")
            .reduce((sum, row) => sum + row.adults + row.juveniles, 0)
        : 0;
      const reserved = engagement?.intake.tortoiseCount ?? 0;
      return {
        permit,
        buyerName: engagement?.intake.buyerLegalName ?? "Buyer",
        reference: engagement?.reference ?? "Engagement",
        reserved,
        deliveredHere,
        remaining: Math.max(0, reserved - engagementDelivered),
        deliveries,
        open: engagement?.status === "executed" && !engagement.archivedAt,
      };
    }),
  );

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">
              Canaan Preserve agent
            </p>
            <h1 className="type-h1 mt-2 text-forest">Your permits</h1>
            <p className="mt-2 text-sm text-muted">
              Signed in as {session.email}. You can record deliveries only for permits assigned to
              you.
            </p>
          </div>
          <form action={logoutAgent}>
            <button className="btn-secondary" type="submit">
              Sign out
            </button>
          </form>
        </div>
        <ul className="mt-8 space-y-4">
          {rows.map((row) => (
            <li key={row.permit.id} className="surface-card">
              <p className="text-sm text-muted">Permit {row.permit.permitNumber}</p>
              <h2 className="type-h2 mt-1 text-forest">{row.buyerName}</h2>
              <p className="mt-1 text-sm text-muted">{row.reference}</p>
              <p className="mt-2 text-sm text-muted">
                Reserved capacity for this reservation: {row.reserved}
              </p>
              <p className="text-sm text-muted">Delivered on this permit: {row.deliveredHere}</p>
              <p className="text-sm text-muted">
                Remaining on the whole reservation: {row.remaining}
              </p>
              <p className="mt-1 text-sm text-muted">
                {row.open ? "Open for deliveries" : "Not open for deliveries"}
              </p>
              {row.deliveries.length > 0 ? (
                <ul className="mt-3 space-y-1 text-sm">
                  {row.deliveries.map((delivery) => (
                    <li key={delivery.id}>
                      {delivery.deliveryDate}: {delivery.adults} adult{delivery.adults === 1 ? "" : "s"},{" "}
                      {delivery.juveniles} juvenile{delivery.juveniles === 1 ? "" : "s"}
                    </li>
                  ))}
                </ul>
              ) : null}
              <Link className="btn-primary mt-4" href={`/agent/permits/${row.permit.id}`}>
                Record a delivery
              </Link>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
