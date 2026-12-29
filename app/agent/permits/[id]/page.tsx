import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAgent } from "@/app/actions/agent";
import { AgentDeliveryForm } from "@/components/agent-delivery-form";
import { SiteHeader } from "@/components/site-header";
import { AgentError, requireAgentPermit } from "@/lib/agent/service";
import { getAgentStore } from "@/lib/agent/store";
import { getEngagement } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Record a delivery",
};

export default async function AgentPermitPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const session = await requireAgent();
  const { id } = await params;
  const { saved } = await searchParams;
  let permit;
  try {
    permit = await requireAgentPermit(session.email, id);
  } catch (error) {
    if (error instanceof AgentError) {
      notFound();
    }
    throw error;
  }
  const engagement = await getEngagement(permit.engagementId);
  if (!engagement) {
    notFound();
  }
  const store = await getAgentStore();
  const deliveries = await store.listDeliveriesForPermit(permit.id);

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <Link href="/agent/permits" className="text-sm text-muted hover:text-forest">
          ← Your permits
        </Link>
        <h1 className="type-h1 mt-4 text-forest">Permit {permit.permitNumber}</h1>
        <p className="mt-2 text-sm text-muted">
          {engagement.reference}. Record adults and juveniles accepted at the site. You cannot edit
          a delivery after you submit it.
        </p>
        {saved === "1" ? (
          <p className="mt-4 rounded-[12px] border border-line bg-cream px-4 py-3 text-sm">
            Delivery saved. Canaan Preserve will invoice the buyer.
          </p>
        ) : null}
        <div className="mt-8">
          <AgentDeliveryForm
            key={saved === "1" ? `saved-${deliveries.length}` : "new"}
            permitId={permit.id}
            open={engagement.status === "executed" && !engagement.archivedAt}
          />
        </div>
        {deliveries.length > 0 ? (
          <section className="surface-card mt-8">
            <h2 className="type-h2 text-forest">Submitted deliveries</h2>
            <ul className="mt-4 space-y-3 text-sm">
              {deliveries.map((row) => (
                <li key={row.id}>
                  {row.deliveryDate}: {row.adults} adult{row.adults === 1 ? "" : "s"}, {row.juveniles}{" "}
                  juvenile{row.juveniles === 1 ? "" : "s"}
                  {row.status !== "submitted" ? ` · ${row.status}` : ""}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
