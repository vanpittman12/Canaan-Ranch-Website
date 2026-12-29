import { CRON_AUTH_HEADER, isValidCronAuth } from "@/lib/cron-auth";
import { agentPortalEnabled } from "@/lib/feature-flags";
import { retryDueInvoices } from "@/lib/agent/service";

export const dynamic = "force-dynamic";

export const AGENT_INVOICE_RETRY_LABEL = "canaan-preserve:agent-invoice-retry:v1";
export const AGENT_INVOICE_RETRY_PATH = "/api/agent/invoices/retry";

export async function POST(request: Request) {
  const ok = await isValidCronAuth(
    request.headers.get(CRON_AUTH_HEADER),
    process.env.ADMIN_SESSION_SECRET,
    AGENT_INVOICE_RETRY_LABEL,
  );
  if (!ok) {
    return new Response("Not found.", { status: 404 });
  }
  if (!agentPortalEnabled()) {
    const { fwcMatchEnabled } = await import("@/lib/feature-flags");
    if (fwcMatchEnabled()) {
      const { maybeAlertLookupHealth } = await import("@/lib/fwc/service");
      await maybeAlertLookupHealth();
    }
    return Response.json({ skipped: true, reason: "agent portal off" });
  }
  const summary = await retryDueInvoices();
  const { fwcMatchEnabled } = await import("@/lib/feature-flags");
  if (fwcMatchEnabled()) {
    const { maybeAlertLookupHealth } = await import("@/lib/fwc/service");
    await maybeAlertLookupHealth();
  }
  return Response.json(summary, { headers: { "Cache-Control": "no-store" } });
}
