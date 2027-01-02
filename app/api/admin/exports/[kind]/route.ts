import { cookies } from "next/headers";
import { ADMIN_COOKIE, verifyAdminSession } from "@/lib/auth";
import { csvResponse } from "@/lib/admin/csv";
import { exportCommissionsCsv, exportDeliveriesCsv, exportEngagementsCsv, exportInvoicesCsv } from "@/lib/admin/exports";
import { adminOversightEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ kind: string }> },
) {
  if (!adminOversightEnabled()) {
    return new Response("Not found.", { status: 404 });
  }
  const jar = await cookies();
  if (!(await verifyAdminSession(jar.get(ADMIN_COOKIE)?.value))) {
    return new Response("Authentication required.", { status: 401 });
  }
  const { kind } = await context.params;
  const url = new URL(request.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (kind === "engagements") {
    return csvResponse("canaan-engagements.csv", await exportEngagementsCsv(from, to));
  }
  if (kind === "deliveries") {
    return csvResponse("canaan-deliveries.csv", await exportDeliveriesCsv(from, to));
  }
  if (kind === "invoices") {
    return csvResponse("canaan-invoices.csv", await exportInvoicesCsv(from, to));
  }
  if (kind === "commissions") {
    return csvResponse("canaan-commissions.csv", await exportCommissionsCsv(from, to));
  }
  return new Response("Not found.", { status: 404 });
}
