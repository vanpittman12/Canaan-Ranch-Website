import { INTAKE_DRAFT_SWEEP_LABEL, CRON_AUTH_HEADER, isValidCronAuth } from "@/lib/cron-auth";
import { runIntakeDraftSweep } from "@/lib/intake-draft-api";

export const dynamic = "force-dynamic";

/**
 * Abandoned-intake sweep. Only reachable from the Worker cron
 * (`worker.ts` → scheduled) with an internal HMAC header; 404 otherwise.
 */
export async function POST(request: Request) {
  const ok = await isValidCronAuth(
    request.headers.get(CRON_AUTH_HEADER),
    process.env.ADMIN_SESSION_SECRET,
    INTAKE_DRAFT_SWEEP_LABEL,
  );
  if (!ok) {
    return new Response("Not found.", { status: 404 });
  }
  const summary = await runIntakeDraftSweep();
  console.log("[intake-draft-sweep]", JSON.stringify(summary));
  return Response.json(summary, { headers: { "Cache-Control": "no-store" } });
}
