import type { Metadata } from "next";
import Link from "next/link";
import { logoutAgent, requireAgent } from "@/app/actions/agent";
import { SiteHeader } from "@/components/site-header";
import { getEngagement } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your permits",
};

export default async function AgentPermitsPage() {
  const session = await requireAgent();
  const rows = await Promise.all(
    session.permits.map(async (permit) => {
      const engagement = await getEngagement(permit.engagementId);
      return { permit, engagement };
    }),
  );

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">
              Authorized agent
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
          {rows.map(({ permit, engagement }) => (
            <li key={permit.id} className="surface-card">
              <p className="text-sm text-muted">Permit {permit.permitNumber}</p>
              <h2 className="type-h2 mt-1 text-forest">
                {engagement?.reference ?? "Engagement"}
              </h2>
              <p className="mt-2 text-sm text-muted">
                Reserved capacity {engagement?.intake.tortoiseCount ?? "—"} ·{" "}
                {engagement?.status === "executed" && !engagement.archivedAt
                  ? "Open for deliveries"
                  : "Not open for deliveries"}
              </p>
              <Link className="btn-primary mt-4" href={`/agent/permits/${permit.id}`}>
                Record a delivery
              </Link>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
