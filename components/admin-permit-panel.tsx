import {
  addEngagementPermit,
  correctAdminDelivery,
  inviteEngagementPermit,
  retryAdminInvoice,
  revokeEngagementPermit,
  saveEngagementOverrides,
  voidAdminDelivery,
} from "@/app/actions/qbo-admin";
import { AdminPortalForm } from "@/components/admin-portal-form";
import { agentPortalEnabled, qboSetupEnabled } from "@/lib/feature-flags";
import { getAgentStore } from "@/lib/agent/store";
import type { Engagement } from "@/lib/types";

export async function AdminPermitPanel({ engagement }: { engagement: Engagement }) {
  if (!qboSetupEnabled()) {
    return null;
  }
  const store = await getAgentStore();
  const [permits, deliveries, settings] = await Promise.all([
    store.listPermits(engagement.id),
    store.listDeliveries(engagement.id),
    store.getSettings(engagement.id),
  ]);
  const portalOn = agentPortalEnabled();

  return (
    <section className="surface-card">
      <h2 className="type-h2 text-forest">FWC permits and deliveries</h2>
      <p className="mt-2 text-sm text-muted">
        Add each FWC permit with the assigned agent. Invites go out only when the agent portal is
        on.
      </p>

      <AdminPortalForm action={addEngagementPermit.bind(null, engagement.id)} className="mt-4 space-y-3">
        <label className="block" htmlFor="permitNumber">
          <span className="type-label">FWC permit number</span>
          <input id="permitNumber" className="field-control" name="permitNumber" required />
        </label>
        <label className="block" htmlFor="agentName">
          <span className="type-label">Agent name</span>
          <input id="agentName" className="field-control" name="agentName" required />
        </label>
        <label className="block" htmlFor="agentEmail">
          <span className="type-label">Agent email</span>
          <input id="agentEmail" className="field-control" type="email" name="agentEmail" required />
        </label>
        <button className="btn-secondary" type="submit">
          Add permit
        </button>
      </AdminPortalForm>

      <ul className="mt-6 space-y-4">
        {permits.map((permit) => (
          <li key={permit.id} className="rounded-[12px] border border-line p-4 text-sm">
            <p className="font-medium text-ink">
              {permit.permitNumber} · {permit.agentName} · {permit.agentEmail}
            </p>
            <p className="text-muted">
              {permit.status}
              {permit.invitedAt ? ` · invited ${new Date(permit.invitedAt).toLocaleString("en-US")}` : ""}
            </p>
            {permit.status === "active" ? (
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                {portalOn ? (
                  <form action={inviteEngagementPermit.bind(null, permit.id, engagement.id)}>
                    <button className="btn-secondary" type="submit">
                      {permit.invitedAt ? "Re-invite" : "Invite"}
                    </button>
                  </form>
                ) : (
                  <p className="text-muted">Invites stay off until the agent portal is switched on.</p>
                )}
                <form action={revokeEngagementPermit.bind(null, permit.id, engagement.id)}>
                  <button className="btn-danger" type="submit">
                    Revoke
                  </button>
                </form>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      <AdminPortalForm
        action={saveEngagementOverrides.bind(null, engagement.id)}
        className="mt-6 space-y-3 border-t border-line pt-5"
      >
        <p className="text-sm font-medium text-ink">Delivery overrides</p>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="capacityOverride" defaultChecked={settings.capacityOverride} />
          Allow deliveries above reserved capacity
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="expirationOverride"
            defaultChecked={settings.expirationOverride}
          />
          Allow deliveries dated after agreement expiration
        </label>
        <button className="btn-secondary" type="submit">
          Save overrides
        </button>
      </AdminPortalForm>

      <div className="mt-6 border-t border-line pt-5">
        <h3 className="font-medium text-forest">Deliveries and invoices</h3>
        {deliveries.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No deliveries recorded yet.</p>
        ) : (
          <ul className="mt-4 space-y-6">
            {deliveries.map((delivery) => (
              <li key={delivery.id} className="rounded-[12px] border border-line p-4 text-sm">
                <p className="font-medium">
                  {delivery.deliveryDate} · permit {delivery.permitNumber} · {delivery.status}
                </p>
                <p className="text-muted">
                  {delivery.adults} adults at ${delivery.adultRate.toLocaleString("en-US")} ·{" "}
                  {delivery.juveniles} juveniles at ${delivery.juvenileRate.toLocaleString("en-US")} ·
                  total ${delivery.totalAmount.toLocaleString("en-US")}
                </p>
                <p className="text-muted">
                  Submitted by {delivery.submittedByName} ({delivery.submittedByEmail}) at{" "}
                  {new Date(delivery.submittedAt).toLocaleString("en-US")}
                </p>
                <p className="mt-2">
                  Invoice {delivery.invoiceDocNumber ?? "—"} · {delivery.invoiceStatus}
                  {delivery.invoiceUrl ? (
                    <>
                      {" "}
                      ·{" "}
                      <a className="text-forest underline" href={delivery.invoiceUrl}>
                        Open in QuickBooks
                      </a>
                    </>
                  ) : null}
                </p>
                {delivery.invoiceError ? (
                  <p className="mt-1 text-terracotta">{delivery.invoiceError}</p>
                ) : null}
                {delivery.invoiceStatus === "failed" || delivery.invoiceStatus === "pending" ? (
                  <form action={retryAdminInvoice.bind(null, delivery.id, engagement.id)} className="mt-3">
                    <button className="btn-secondary" type="submit">
                      Retry invoice
                    </button>
                  </form>
                ) : null}
                {delivery.status !== "voided" ? (
                  <div className="mt-4 grid gap-4 lg:grid-cols-2">
                    <AdminPortalForm
                      action={correctAdminDelivery.bind(null, delivery.id, engagement.id)}
                      className="space-y-2"
                    >
                      <p className="font-medium">Correct</p>
                      <input
                        className="field-control"
                        type="date"
                        name="deliveryDate"
                        defaultValue={delivery.deliveryDate}
                        required
                      />
                      <input
                        className="field-control"
                        type="number"
                        name="adults"
                        min={0}
                        step={1}
                        defaultValue={delivery.adults}
                        required
                      />
                      <input
                        className="field-control"
                        type="number"
                        name="juveniles"
                        min={0}
                        step={1}
                        defaultValue={delivery.juveniles}
                        required
                      />
                      <input className="field-control" name="reason" placeholder="Reason" required />
                      <button className="btn-secondary" type="submit">
                        Save correction
                      </button>
                    </AdminPortalForm>
                    <AdminPortalForm
                      action={voidAdminDelivery.bind(null, delivery.id, engagement.id)}
                      className="space-y-2"
                    >
                      <p className="font-medium">Void</p>
                      <input className="field-control" name="reason" placeholder="Reason" required />
                      <button className="btn-danger" type="submit">
                        Void delivery
                      </button>
                    </AdminPortalForm>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
