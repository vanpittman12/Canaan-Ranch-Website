import Link from "next/link";
import { requireAdmin } from "@/app/actions/admin";
import { AdminNav } from "@/components/admin-nav";
import { EmptyState } from "@/components/empty-state";
import { SiteHeader } from "@/components/site-header";
import { adminOversightEnabled } from "@/lib/feature-flags";
import {
  DRAFT_ABANDON_AFTER_MS,
  DRAFT_FIELD_LABELS,
  DRAFT_FIELD_NAMES,
  describeStopPoint,
  draftDisplayName,
  formatEastern,
  getDraftStore,
  type DraftRow,
  type DraftStats,
} from "@/lib/intake-drafts";

export const dynamic = "force-dynamic";

function percent(value: number) {
  return `${Math.round(value * 100)}%`;
}

function draftState(row: DraftRow, now: number) {
  if (row.status === "completed") {
    return "Completed";
  }
  return now - row.lastActivityAt >= DRAFT_ABANDON_AFTER_MS ? "Abandoned" : "In progress";
}

async function loadDrafts(): Promise<{
  now: number;
  stats: DraftStats | null;
  rows: DraftRow[];
  loadError: boolean;
}> {
  const now = Date.now();
  try {
    const store = await getDraftStore();
    const [stats, rows] = await Promise.all([
      store.stats(now, DRAFT_ABANDON_AFTER_MS),
      store.listRecent(100),
    ]);
    return { now, stats, rows, loadError: false };
  } catch (error) {
    console.error("[admin-drafts] load failed", error);
    return { now, stats: null, rows: [], loadError: true };
  }
}

export default async function AdminDraftsPage() {
  await requireAdmin();
  const { now, stats, rows, loadError } = await loadDrafts();
  const oversight = adminOversightEnabled();

  return (
    <div className={`min-h-screen bg-paper ${oversight ? "overflow-x-hidden" : ""}`}>
      <SiteHeader variant="admin" />
      <main className={`mx-auto w-full max-w-6xl ${oversight ? "px-4 py-8 sm:px-8" : "px-5 py-10 sm:px-8"}`}>
        {oversight ? <AdminNav current="/admin/drafts" /> : null}
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-forest">
          Internal
        </p>
        <h1 className="type-h1 mt-2 text-forest">Unfinished intakes</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted">
          A draft starts once a visitor types a valid email or phone on the intake form. It is
          abandoned after an hour with no activity, and you get one email about it. Visitors are
          never emailed. Drafts are deleted after 90 days without activity.{" "}
          <Link className="text-forest underline underline-offset-2" href="/admin">
            Back to the review ledger
          </Link>
        </p>

        {loadError ? (
          <div className="mt-8 rounded-[12px] border border-terracotta/30 bg-white px-4 py-3 text-sm text-terracotta">
            Drafts could not be loaded right now.
          </div>
        ) : null}

        {stats ? (
          <dl className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-5" data-draft-stats="true">
            <Stat label="Started" value={String(stats.total)} />
            <Stat label="Completed" value={String(stats.completed)} />
            <Stat label="Abandoned" value={String(stats.abandoned)} />
            <Stat label="In progress" value={String(stats.inProgress)} />
            <Stat
              label="Conversion"
              value={stats.total ? percent(stats.conversionRate) : "—"}
              note={stats.total ? `${percent(stats.dropOffRate)} drop-off` : undefined}
            />
          </dl>
        ) : null}

        <div className="mt-8 overflow-hidden rounded-[16px] border border-line bg-white">
          {rows.length === 0 ? (
            <EmptyState
              title="No drafts yet."
              body="Intakes that a visitor starts but does not submit will appear here."
            />
          ) : (
            <>
            <div className={oversight ? "hidden md:block" : "overflow-x-auto"}>
              <table className={`w-full text-left text-sm ${oversight ? "" : "min-w-[760px]"}`}>
                <thead className="bg-cream text-[12px] uppercase tracking-[0.12em] text-muted">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Visitor</th>
                    <th className="px-4 py-3 font-semibold">Contact</th>
                    <th className="px-4 py-3 font-semibold">Stopped at</th>
                    <th className="px-4 py-3 font-semibold">Last activity</th>
                    <th className="px-4 py-3 font-semibold">State</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id} className="border-t border-line align-top">
                      <td className="px-4 py-3">
                        <div className="font-medium text-forest">
                          {row.status === "completed" ? "Submitted intake" : draftDisplayName(row.fields)}
                        </div>
                        {row.fields.buyerLegalName && row.status !== "completed" ? (
                          <div className="text-muted">{row.fields.buyerLegalName}</div>
                        ) : null}
                        {row.status !== "completed" ? (
                          <details className="mt-1 text-muted">
                            <summary className="cursor-pointer">
                              {Object.keys(row.fields).length} fields filled
                            </summary>
                            <ul className="mt-1 space-y-0.5">
                              {DRAFT_FIELD_NAMES.filter((key) => row.fields[key]).map((key) => (
                                <li key={key}>
                                  <span className="text-ink">{DRAFT_FIELD_LABELS[key]}:</span>{" "}
                                  {row.fields[key]}
                                </li>
                              ))}
                            </ul>
                          </details>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <div>{row.fields.buyerEmail ?? "—"}</div>
                        <div className="text-muted">{row.fields.buyerPhone ?? ""}</div>
                      </td>
                      <td className="px-4 py-3">
                        {row.status === "completed" && row.engagementId ? (
                          <Link
                            className="text-forest underline underline-offset-2"
                            href={`/admin/engagements/${row.engagementId}`}
                          >
                            Open engagement
                          </Link>
                        ) : (
                          describeStopPoint(row)
                        )}
                      </td>
                      <td className="px-4 py-3 text-muted">
                        {formatEastern(row.lastActivityAt)}
                        {row.alertedAt ? <div>Emailed {formatEastern(row.alertedAt)}</div> : null}
                      </td>
                      <td className="px-4 py-3">{draftState(row, now)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {oversight ? (
            <ul className="divide-y divide-line md:hidden">
              {rows.map((row) => (
                <li key={row.id} className="px-4 py-4 text-sm">
                  <p className="font-medium text-forest">
                    {row.status === "completed" ? "Submitted intake" : draftDisplayName(row.fields)}
                  </p>
                  <p className="text-muted">{row.fields.buyerEmail ?? "—"}</p>
                  <p className="text-muted">{describeStopPoint(row)}</p>
                  <p className="text-muted">{formatEastern(row.lastActivityAt)}</p>
                  <p>{draftState(row, now)}</p>
                </li>
              ))}
            </ul>
            ) : null}
            </>
          )}
        </div>
      </main>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-[12px] border border-line bg-white px-4 py-3">
      <dt className="text-[12px] font-semibold uppercase tracking-[0.12em] text-muted">{label}</dt>
      <dd className="mt-1 font-serif text-2xl text-forest">{value}</dd>
      {note ? <dd className="text-sm text-muted">{note}</dd> : null}
    </div>
  );
}
