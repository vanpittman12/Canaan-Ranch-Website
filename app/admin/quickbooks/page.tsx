import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import {
  chooseIncomeItem,
  connectMockQuickBooks,
  connectQuickBooks,
  disconnectQuickBooks,
} from "@/app/actions/qbo-admin";
import { AdminPortalForm } from "@/components/admin-portal-form";
import { SiteHeader } from "@/components/site-header";
import { qboSetupEnabled } from "@/lib/feature-flags";
import { getAgentStore } from "@/lib/agent/store";
import { listQboItems } from "@/lib/agent/service";
import { qboClientCredentials, qboEnvironment, qboRedirectUri } from "@/lib/qbo/config";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "QuickBooks",
};

export default async function AdminQuickBooksPage() {
  if (!qboSetupEnabled()) {
    notFound();
  }
  await requireAdmin();
  const store = await getAgentStore();
  const connection = await store.getQboConnection();
  const connected = connection?.status === "connected";
  const hasCredentials = Boolean(qboClientCredentials());
  let items: Array<{ Id: string; Name: string }> = [];
  let itemsError: string | null = null;
  if (connection?.status === "connected") {
    try {
      items = await listQboItems(store);
    } catch (error) {
      itemsError = error instanceof Error ? error.message : "Unable to load items.";
    }
  }

  return (
    <div className="min-h-screen bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8">
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">Internal</p>
        <h1 className="type-h1 mt-2 text-forest">QuickBooks Online</h1>
        <p className="mt-2 text-sm text-muted">
          Connect the company file used for delivery invoices. Environment: {qboEnvironment()}.
          Redirect URI: {qboRedirectUri()}
        </p>

        <section className="surface-card mt-8">
          <h2 className="type-h2 text-forest">Connection</h2>
          <dl className="mt-4 grid gap-2 text-sm">
            <div>
              <dt className="text-muted">Status</dt>
              <dd>{connected ? "Connected" : "QuickBooks not connected"}</dd>
            </div>
            <div>
              <dt className="text-muted">Company</dt>
              <dd>{connection?.realmId ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted">Stored environment</dt>
              <dd>{connection?.environment ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted">Income item</dt>
              <dd>
                {connection?.incomeItemName
                  ? `${connection.incomeItemName} (${connection.incomeItemId})`
                  : "Not chosen"}
              </dd>
            </div>
            {connection?.lastError ? (
              <div>
                <dt className="text-muted">Last error</dt>
                <dd className="text-terracotta">{connection.lastError}</dd>
              </div>
            ) : null}
          </dl>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row">
            {connected ? (
              <form action={disconnectQuickBooks}>
                <button className="btn-danger" type="submit">
                  Disconnect
                </button>
              </form>
            ) : qboEnvironment() === "mock" ? (
              <form action={connectMockQuickBooks}>
                <button className="btn-primary" type="submit">
                  Connect mock company
                </button>
              </form>
            ) : hasCredentials ? (
              <form action={connectQuickBooks}>
                <button className="btn-primary" type="submit">
                  Connect QuickBooks
                </button>
              </form>
            ) : (
              <p className="rounded-[12px] border border-line bg-paper px-4 py-3 text-sm text-muted">
                QuickBooks not connected. Intuit API keys are not configured yet. Deliveries still
                record normally; invoice creation and payment sync stay paused until QuickBooks is
                connected.
              </p>
            )}
          </div>
        </section>

        {connection?.status === "connected" ? (
          <section className="surface-card mt-6">
            <h2 className="type-h2 text-forest">Income item</h2>
            <p className="mt-2 text-sm text-muted">
              Invoice lines use this QuickBooks item. Choose the income item Van wants on delivery
              invoices.
            </p>
            {itemsError ? <p className="mt-2 text-sm text-terracotta">{itemsError}</p> : null}
            <AdminPortalForm action={chooseIncomeItem} className="mt-4 space-y-3">
              <label className="block" htmlFor="item">
                <span className="type-label">Item</span>
                <select
                  id="item"
                  className="field-control"
                  name="item"
                  required
                  defaultValue={
                    connection.incomeItemId
                      ? `${connection.incomeItemId}|${connection.incomeItemName ?? connection.incomeItemId}`
                      : ""
                  }
                >
                  <option value="" disabled>
                    Choose an item
                  </option>
                  {items.map((item) => (
                    <option key={item.Id} value={`${item.Id}|${item.Name}`}>
                      {item.Name}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn-secondary" type="submit">
                Save item
              </button>
            </AdminPortalForm>
          </section>
        ) : null}
      </main>
    </div>
  );
}
