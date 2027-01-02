import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import { AdminNav } from "@/components/admin-nav";
import { AdminSettingsForms } from "@/components/admin-settings-forms";
import { SiteHeader } from "@/components/site-header";
import { formatEastern } from "@/lib/agent/dates";
import { listSettingsHistory, loadAdminSettings } from "@/lib/admin/settings";
import { adminOversightEnabled, recipientRecordsEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

const LABELS: Record<string, string> = {
  total_capacity: "Total capacity",
  default_adult_rate: "Default adult rate",
  default_juvenile_rate: "Default juvenile rate",
  notification_emails: "Notification emails",
  endowment_rate: "Habitat endowment rate",
  endowment_overdue_days: "Endowment unpaid alert days",
};

export default async function AdminSettingsPage() {
  await requireAdmin();
  if (!adminOversightEnabled()) {
    notFound();
  }
  const settings = await loadAdminSettings();
  const history = await listSettingsHistory();
  const endowment = recipientRecordsEnabled()
    ? await (await import("@/lib/recipient/store")).getRecipientStore().then((store) => store.getSettings())
    : null;

  return (
    <div className="min-h-screen overflow-x-hidden bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">Internal</p>
        <h1 className="type-h1 mt-2 text-forest">Settings</h1>
        <p className="mt-2 text-sm text-muted">
          Capacity, default rates, and who gets the new-engagement email. Every change is recorded.
        </p>
        <AdminNav current="/admin/settings" />
        <AdminSettingsForms
          settings={settings}
          endowment={
            endowment
              ? {
                  rate: (endowment.endowmentRateCents / 100).toFixed(2),
                  overdueDays: endowment.overdueDays,
                }
              : null
          }
        />

        <section className="surface-card mt-8">
          <h2 className="type-h2 text-forest">Settings history</h2>
          {history.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No settings changes yet.</p>
          ) : (
            <ol className="mt-4 space-y-4">
              {history.map((item) => (
                <li key={item.id} className="text-sm">
                  <p className="font-medium text-ink">{LABELS[item.settingKey] ?? item.settingKey}</p>
                  <p className="text-muted">
                    {item.actor} · {formatEastern(item.at)}
                  </p>
                  <p className="mt-1 text-ink/80">
                    {item.oldValue ?? "—"} → {item.newValue}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>
      </main>
    </div>
  );
}
