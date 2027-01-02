import { cookies } from "next/headers";
import { ADMIN_COOKIE, verifyAdminSession } from "@/lib/auth";
import { recipientRecordsEnabled } from "@/lib/feature-flags";
import { endowmentCsv } from "@/lib/recipient/export";
import { loadEndowmentOverview } from "@/lib/recipient/service";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!recipientRecordsEnabled()) {
    return new Response("Not found.", { status: 404 });
  }
  const jar = await cookies();
  if (!(await verifyAdminSession(jar.get(ADMIN_COOKIE)?.value))) {
    return new Response("Authentication required.", { status: 401 });
  }
  const overview = await loadEndowmentOverview();
  const csv = endowmentCsv(overview.permits);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="habitat-endowment.csv"',
      "Cache-Control": "no-store",
    },
  });
}
