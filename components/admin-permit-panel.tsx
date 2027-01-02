import {
  confirmQboCustomer,
  addEngagementPermit,
  correctAdminDelivery,
  assignEngagementPermit,
  inviteEngagementPermit,
  retryAdminInvoice,
  confirmAdminNoInvoice,
  revokeEngagementPermit,
  saveEngagementOverrides,
  voidAdminDelivery,
} from "@/app/actions/qbo-admin";
import { AdminFwcPermit } from "@/components/admin-fwc-permit";
import { AdminPortalForm } from "@/components/admin-portal-form";
import { formatEastern } from "@/lib/agent/dates";
import { agentPortalEnabled, firmsEnabled, fwcMatchEnabled, qboSetupEnabled } from "@/lib/feature-flags";
import { getAgentStore } from "@/lib/agent/store";
import { loadAdminFwcViews } from "@/lib/fwc/service";
import type { Engagement } from "@/lib/types";

export async function AdminPermitPanel({ engagement }: { engagement: Engagement }) {
  if (!qboSetupEnabled()) {
    return null;
  }
  const store = await getAgentStore();
  const [permits, deliveries, settings, connection] = await Promise.all([
    store.listPermits(engagement.id),
    store.listDeliveries(engagement.id),
    store.getSettings(engagement.id),
    store.getQboConnection(),
  ]);
  const mappedCustomer = connection
    ? await store.getCustomer(engagement.id, connection.realmId)
    : null;
  const agents = (await store.listAgents()).filter((agent) => agent.status === "active");
  const portalOn = agentPortalEnabled();
  const fwcOn = fwcMatchEnabled();
  const firmsOn = firmsEnabled();
  const fwcViews = fwcOn ? await loadAdminFwcViews(engagement.id) : [];

  return (
    <section className="surface-card">
      <h2 className="type-h2 text-forest">FWC permits and deliveries</h2>
      <p className="mt-2 text-sm text-muted">
        {firmsOn
          ? "Add each FWC permit for this engagement. Firm access is set by the agent firm assignment above, not by a single login."
          : "Assign each FWC permit to a Canaan Preserve agent. This is not the buyer’s authorized agent from the intake. Add agents on the Canaan agents page. Invites go out only when the agent portal is on."}
      </p>
      <p className="mt-2 text-sm">
        <a className="text-forest underline" href={firmsOn ? "/admin/firms" : "/admin/agents"}>
          {firmsOn ? "Manage agent firms" : "Manage Canaan agents"}
        </a>
      </p>

      <AdminPortalForm action={addEngagementPermit.bind(null, engagement.id)} className="mt-4 space-y-3">
        <label className="block" htmlFor="permitNumber">
          <span className="type-label">FWC permit number</span>
          <input id="permitNumber" className="field-control" name="permitNumber" required />
        </label>
        {firmsOn ? null : (
        <label className="block" htmlFor="agentId">
          <span className="type-label">Canaan agent</span>
          <select id="agentId" className="field-control" name="agentId" defaultValue="">
            <option value="">Unassigned</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name} · {agent.email}
              </option>
            ))}
          </select>
        </label>
        )}
        <button className="btn-secondary" type="submit">
          Add permit
        </button>
      </AdminPortalForm>

      <ul className="mt-6 space-y-4">
        {permits.map((permit) => (
          <li key={permit.id} className="rounded-[12px] border border-line p-4 text-sm">
            <p className="font-medium text-ink">
              {permit.permitNumber}
              {firmsOn ? "" : ` · ${permit.agentName || "Unassigned"}`}
              {!firmsOn && permit.agentEmail ? ` · ${permit.agentEmail}` : ""}
            </p>
            {firmsOn ? null : (
            <p className="text-muted">
              {permit.agentId ? "Assigned" : "Needs reassigning"}
            </p>
            )}
            {permit.status === "active" && !firmsOn ? (
              <div className="mt-3 space-y-2">
                <AdminPortalForm
                  action={assignEngagementPermit.bind(null, permit.id, engagement.id)}
                  className="flex flex-col gap-2 sm:flex-row"
                >
                  <select className="field-control" name="agentId" defaultValue={permit.agentId ?? ""}>
                    <option value="">Unassigned</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name} · {agent.email}
                      </option>
                    ))}
                  </select>
                  <button className="btn-secondary" type="submit">
                    Save assignment
                  </button>
                </AdminPortalForm>
                <div className="flex flex-col gap-2 sm:flex-row">
                {portalOn && permit.agentId ? (
                  <form action={inviteEngagementPermit.bind(null, permit.id, engagement.id)}>
                    <button className="btn-secondary" type="submit">
                      Invite agent
                    </button>
                  </form>
                ) : (
                  <p className="text-muted">Invites stay off until the agent portal is switched on.</p>
                )}
                <form action={revokeEngagementPermit.bind(null, permit.id, engagement.id)}>
                  <button className="btn-danger" type="submit">
                    Unassign
                  </button>
                </form>
                </div>
              </div>
            ) : null}
            {fwcOn && permit.status === "active" ? (
              <AdminFwcPermit
                permitId={permit.id}
                engagementId={engagement.id}
                permitNumber={permit.permitNumber}
                view={
                  fwcViews.find((row) => row.permitId === permit.id) ?? {
                    permitId: permit.id,
                    checkVersion: 1,
                    recheckRequested: false,
                    lastSuccessAt: null,
                    lastErrorAt: null,
                    lastErrorResult: null,
                    lastGood: null,
                    statusLabel: null,
                    confirmedAt: null,
                    missing: true,
                    stale: false,
                    failedLookup: false,
                    warnings: [],
                    cannotCheck: [],
                    amendmentChoices: [],
                    suggestedAgent: null,
                    suggestionNote: null,
                  }
                }
              />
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

      {agentPortalEnabled() ? (
        <AdminPortalForm action={confirmQboCustomer.bind(null, engagement.id)} className="mt-6 space-y-3 border-t border-line pt-5">
          <p className="text-sm font-medium text-ink">QuickBooks customer</p>
          <p className="text-sm text-muted">
            If a name match is not certain, enter the QuickBooks customer id to look it up, or type new to create one.
          </p>
          {mappedCustomer?.customerId ? (
            <p className="text-sm text-ink">
              Saved customer {mappedCustomer.customerId}: {mappedCustomer.displayName}
            </p>
          ) : mappedCustomer?.displayName === "__create_new__" ? (
            <p className="text-sm text-ink">A new QuickBooks customer will be created for this buyer.</p>
          ) : null}
          <label className="block" htmlFor="customerChoice">
            <span className="type-label">Customer id or new</span>
            <input id="customerChoice" className="field-control" name="customerChoice" />
          </label>
          <button className="btn-secondary" type="submit">
            Look up customer
          </button>
        </AdminPortalForm>
      ) : null}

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
                {permits.find((permit) => permit.id === delivery.permitId)?.permitNumber !==
                delivery.permitNumber ? (
                  <p className="text-muted">
                    Submitted under permit {delivery.permitNumber}. The permit number on this engagement
                    was changed later. This delivery and its invoice keep the number saved with the
                    delivery.
                  </p>
                ) : null}
                <p className="text-muted">
                  {delivery.adults} adult{delivery.adults === 1 ? "" : "s"} at ${delivery.adultRate.toLocaleString("en-US")} ·{" "}
                  {delivery.juveniles} juvenile{delivery.juveniles === 1 ? "" : "s"} at ${delivery.juvenileRate.toLocaleString("en-US")} ·
                  total ${delivery.totalAmount.toLocaleString("en-US")}
                </p>
                <p className="text-muted">
                  Submitted by {delivery.submittedByName} ({delivery.submittedByEmail}) at{" "}
                  {formatEastern(delivery.submittedAt)}
                </p>
                <p className="mt-2">
                  Invoice {delivery.invoiceDocNumber ?? "—"} · {delivery.invoiceStatus}
                  {delivery.invoiceTotal != null
                    ? ` · QuickBooks total $${delivery.invoiceTotal.toLocaleString("en-US")}`
                    : ""}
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
                {delivery.invoiceSuspectDocNumber ? (
                  <p className="mt-1 text-terracotta">
                    Suspect invoice {delivery.invoiceSuspectDocNumber}. This is not stored as the delivery invoice.
                  </p>
                ) : null}
                {delivery.invoiceError ? (
                  <p className="mt-1 text-terracotta">{delivery.invoiceError}</p>
                ) : null}
                {portalOn && !delivery.invoiceId && delivery.status !== "voided" ? (
                  <AdminPortalForm
                    action={confirmAdminNoInvoice.bind(null, delivery.id, engagement.id)}
                    className="mt-3"
                  >
                    <button className="btn-secondary" type="submit">
                      No invoice exists for this delivery, create it
                    </button>
                  </AdminPortalForm>
                ) : null}
                {delivery.invoiceStatus === "failed" ||
                delivery.invoiceStatus === "pending" ||
                delivery.invoiceStatus === "creating" ? (
                  <AdminPortalForm
                    action={retryAdminInvoice.bind(null, delivery.id, engagement.id)}
                    className="mt-3"
                  >
                    <button className="btn-secondary" type="submit">
                      Retry invoice
                    </button>
                  </AdminPortalForm>
                ) : null}
                {delivery.status !== "voided" ? (
                  <div className="mt-4 grid gap-4 lg:grid-cols-2">
                    <AdminPortalForm
                      action={correctAdminDelivery.bind(null, delivery.id, engagement.id)}
                      className="space-y-2"
                    >
                      <p className="font-medium">Correct</p>
                      <p className="text-muted">
                        If this invoice was edited in QuickBooks, the correction is saved here and the invoice is left unchanged. Enter the corrected date, counts, rates, and total in QuickBooks.
                      </p>
                      <label className="block" htmlFor={`correct-date-${delivery.id}`}>
                        <span className="type-label">Delivery date</span>
                        <input
                          id={`correct-date-${delivery.id}`}
                          className="field-control"
                          type="date"
                          name="deliveryDate"
                          defaultValue={delivery.deliveryDate}
                          required
                        />
                      </label>
                      <label className="block" htmlFor={`correct-adults-${delivery.id}`}>
                        <span className="type-label">Adults accepted</span>
                        <input
                          id={`correct-adults-${delivery.id}`}
                          className="field-control"
                          type="number"
                          name="adults"
                          min={0}
                          step={1}
                          defaultValue={delivery.adults}
                          required
                        />
                      </label>
                      <label className="block" htmlFor={`correct-juveniles-${delivery.id}`}>
                        <span className="type-label">Juveniles accepted</span>
                        <input
                          id={`correct-juveniles-${delivery.id}`}
                          className="field-control"
                          type="number"
                          name="juveniles"
                          min={0}
                          step={1}
                          defaultValue={delivery.juveniles}
                          required
                        />
                      </label>
                      <label className="block" htmlFor={`correct-reason-${delivery.id}`}>
                        <span className="type-label">Reason</span>
                        <input
                          id={`correct-reason-${delivery.id}`}
                          className="field-control"
                          name="reason"
                          required
                        />
                      </label>
                      <fieldset className="space-y-1">
                        <legend className="type-label">Has this invoice already been sent to the buyer?</legend>
                        <label className="flex min-h-11 items-center gap-2">
                          <input type="radio" name="invoiceAlreadySent" value="no" required />
                          No, it has not been sent
                        </label>
                        <label className="flex min-h-11 items-center gap-2">
                          <input type="radio" name="invoiceAlreadySent" value="yes" required />
                          Yes, already sent
                        </label>
                      </fieldset>
                      <button className="btn-secondary" type="submit">
                        Save correction
                      </button>
                    </AdminPortalForm>
                    <AdminPortalForm
                      action={voidAdminDelivery.bind(null, delivery.id, engagement.id)}
                      className="space-y-2"
                    >
                      <p className="font-medium">Void</p>
                      <label className="block" htmlFor={`void-reason-${delivery.id}`}>
                        <span className="type-label">Reason</span>
                        <input
                          id={`void-reason-${delivery.id}`}
                          className="field-control"
                          name="reason"
                          required
                        />
                      </label>
                      <fieldset className="space-y-1">
                        <legend className="type-label">Has this invoice already been sent to the buyer?</legend>
                        <label className="flex min-h-11 items-center gap-2">
                          <input type="radio" name="invoiceAlreadySent" value="no" required />
                          No, it has not been sent
                        </label>
                        <label className="flex min-h-11 items-center gap-2">
                          <input type="radio" name="invoiceAlreadySent" value="yes" required />
                          Yes, already sent
                        </label>
                      </fieldset>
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
