import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  addAdminAgent,
  deactivateAdminAgent,
  inviteAdminAgent,
  reactivateAdminAgent,
  updateAdminAgent,
} from "@/app/actions/qbo-admin";
import { requireAdmin } from "@/app/actions/admin";
import { AdminPortalForm } from "@/components/admin-portal-form";
import { SiteHeader } from "@/components/site-header";
import { formatEastern } from "@/lib/agent/dates";
import { getAgentStore } from "@/lib/agent/store";
import { agentPortalEnabled, firmsEnabled, fwcMatchEnabled, qboSetupEnabled } from "@/lib/feature-flags";
import { redirect } from "next/navigation";
import { getEngagement } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Canaan agents",
};

export default async function AdminAgentsPage() {
  await requireAdmin();
  if (!qboSetupEnabled()) {
    notFound();
  }
  if (firmsEnabled()) {
    redirect("/admin/firms");
  }
  const store = await getAgentStore();
  const [agents, permits] = await Promise.all([store.listAgents(), store.listAllPermits()]);
  const portalOn = agentPortalEnabled();
  const fwcOn = fwcMatchEnabled();
  const needsReassign = [];
  for (const permit of permits) {
    const agent = permit.agentId ? agents.find((row) => row.id === permit.agentId) : null;
    if (!permit.agentId || agent?.status === "inactive") {
      const engagement = await getEngagement(permit.engagementId);
      needsReassign.push({ permit, engagement, agent });
    }
  }

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <Link href="/admin" className="text-sm text-muted hover:text-forest">
          ← Admin
        </Link>
        <h1 className="type-h1 mt-4 text-forest">Canaan agents</h1>
        <p className="mt-2 text-sm text-muted">
          These are Canaan Preserve agents who sign in to record deliveries. They are not the
          buyer’s authorized agent from the intake form.
        </p>

        <AdminPortalForm action={addAdminAgent} className="surface-card mt-6 space-y-3">
          <label className="block" htmlFor="agentName">
            <span className="type-label">Agent name</span>
            <input id="agentName" className="field-control" name="name" required />
          </label>
          <label className="block" htmlFor="agentEmail">
            <span className="type-label">Agent email</span>
            <input id="agentEmail" className="field-control" type="email" name="email" required />
          </label>
          {fwcOn ? (
            <label className="block" htmlFor="agentGta">
              <span className="type-label">FWC agent number (optional)</span>
              <input id="agentGta" className="field-control" name="fwcAgentGta" placeholder="GTA-99-90001A" />
            </label>
          ) : null}
          <button className="btn-secondary" type="submit">
            Add agent
          </button>
        </AdminPortalForm>

        {needsReassign.length > 0 ? (
          <section className="surface-card mt-6">
            <h2 className="type-h2 text-forest">Permits that need reassigning</h2>
            <ul className="mt-3 space-y-2 text-sm">
              {needsReassign.map(({ permit, engagement, agent }) => (
                <li key={permit.id}>
                  {permit.permitNumber} · {engagement?.reference ?? "Engagement"}
                  {agent ? ` · ${agent.name} is deactivated` : " · unassigned"}
                  {engagement ? (
                    <>
                      {" "}
                      <Link className="text-forest underline" href={`/admin/engagements/${engagement.id}`}>
                        Open engagement
                      </Link>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <ul className="mt-6 space-y-4">
          {agents.map((agent) => (
            <li key={agent.id} className="surface-card space-y-3">
              <p className="font-medium text-ink">
                {agent.name} · {agent.email} · {agent.status}
                {agent.invitedAt ? ` · invited ${formatEastern(agent.invitedAt)}` : ""}
                {fwcOn && agent.fwcAgentGta ? ` · ${agent.fwcAgentGta}` : ""}
              </p>
              <AdminPortalForm action={updateAdminAgent.bind(null, agent.id)} className="space-y-2">
                <input className="field-control" name="name" defaultValue={agent.name} required />
                <input className="field-control" type="email" name="email" defaultValue={agent.email} required />
                {fwcOn ? (
                  <input
                    className="field-control"
                    name="fwcAgentGta"
                    defaultValue={agent.fwcAgentGta ?? ""}
                    placeholder="GTA-99-90001A"
                  />
                ) : null}
                <button className="btn-secondary" type="submit">
                  Save agent
                </button>
              </AdminPortalForm>
              <div className="flex flex-col gap-2 sm:flex-row">
                {agent.status === "active" && portalOn ? (
                  <form action={inviteAdminAgent.bind(null, agent.id)}>
                    <button className="btn-secondary" type="submit">
                      {agent.invitedAt ? "Re-invite" : "Invite"}
                    </button>
                  </form>
                ) : null}
                {agent.status === "active" ? (
                  <form action={deactivateAdminAgent.bind(null, agent.id)}>
                    <button className="btn-danger" type="submit">
                      Deactivate
                    </button>
                  </form>
                ) : (
                  <form action={reactivateAdminAgent.bind(null, agent.id)}>
                    <button className="btn-secondary" type="submit">
                      Reactivate
                    </button>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
