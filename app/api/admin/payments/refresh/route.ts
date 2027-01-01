import {
  ADMIN_PAYMENT_REFRESH_LABEL,
  CRON_AUTH_HEADER,
  isValidCronAuth,
} from "@/lib/cron-auth";
import { adminOversightEnabled } from "@/lib/feature-flags";
import { refreshPaymentSnapshots } from "@/lib/admin/payments";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const ok = await isValidCronAuth(
    request.headers.get(CRON_AUTH_HEADER),
    process.env.ADMIN_SESSION_SECRET,
    ADMIN_PAYMENT_REFRESH_LABEL,
  );
  if (!ok || !adminOversightEnabled()) {
    return new Response("Not found.", { status: 404 });
  }
  const summary = await refreshPaymentSnapshots();
  return Response.json(summary, { headers: { "Cache-Control": "no-store" } });
}
