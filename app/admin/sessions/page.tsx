import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/app/actions/admin";
import {
  signOutAdminSessionAction,
  signOutOtherAdminSessionsAction,
} from "@/app/actions/settings";
import { AdminNav } from "@/components/admin-nav";
import { SiteHeader } from "@/components/site-header";
import { formatEastern } from "@/lib/agent/dates";
import { browserHint, deviceHint, listActiveAdminSessions } from "@/lib/admin/sessions";
import { ADMIN_COOKIE, adminSessionIdFromToken } from "@/lib/auth";
import { adminOversightEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function AdminSessionsPage() {
  await requireAdmin();
  if (!adminOversightEnabled()) {
    notFound();
  }
  const jar = await cookies();
  const currentId = adminSessionIdFromToken(jar.get(ADMIN_COOKIE)?.value);
  const sessions = await listActiveAdminSessions();

  return (
    <div className="min-h-screen overflow-x-hidden bg-paper">
      <SiteHeader variant="admin" />
      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8">
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-brass">Internal</p>
        <h1 className="type-h1 mt-2 text-forest">Signed-in sessions</h1>
        <p className="mt-2 text-sm text-muted">
          Each admin sign-in is listed here. You can sign out one session, or sign out everywhere
          else and stay signed in on this device.
        </p>
        <AdminNav current="/admin/sessions" />

        <form action={signOutOtherAdminSessionsAction} className="mt-6">
          <button className="btn-secondary" type="submit">
            Sign out everywhere else
          </button>
        </form>

        <ul className="mt-6 space-y-4">
          {sessions.length === 0 ? (
            <li className="text-sm text-muted">No active sessions are recorded yet.</li>
          ) : (
            sessions.map((session) => (
              <li key={session.id} className="surface-card">
                <p className="font-medium text-ink">
                  {deviceHint(session.userAgent)} · {browserHint(session.userAgent)}
                  {session.id === currentId ? " · this session" : ""}
                </p>
                <p className="mt-1 text-sm text-muted">
                  Region: {session.ipRegion || "not available"}
                </p>
                <p className="text-sm text-muted">Signed in {formatEastern(session.signedInAt)}</p>
                <p className="text-sm text-muted">Last seen {formatEastern(session.lastSeenAt)}</p>
                <form action={signOutAdminSessionAction.bind(null, session.id)} className="mt-3">
                  <button className="btn-secondary" type="submit">
                    Sign out this session
                  </button>
                </form>
              </li>
            ))
          )}
        </ul>
      </main>
    </div>
  );
}
