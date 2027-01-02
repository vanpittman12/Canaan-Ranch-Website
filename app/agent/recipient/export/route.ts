import { cookies } from "next/headers";
import { AGENT_COOKIE, readAgentSession } from "@/lib/agent/service";
import { requireFirmUser } from "@/lib/agent/firms";
import { recipientRecordsEnabled } from "@/lib/feature-flags";
import { asArrayBuffer, attachmentDisposition } from "@/lib/http";
import { buildRecipientWorkbook } from "@/lib/recipient/export";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!recipientRecordsEnabled()) {
    return new Response("Not found.", { status: 404 });
  }
  const jar = await cookies();
  const session = await readAgentSession(jar.get(AGENT_COOKIE)?.value);
  if (!session) {
    return new Response("Authentication required.", { status: 401 });
  }
  let firmId: string;
  try {
    firmId = (await requireFirmUser(session.email)).firm.id;
  } catch {
    return new Response("Not found.", { status: 404 });
  }
  const url = new URL(request.url);
  const bytes = await buildRecipientWorkbook({
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    firmId,
  });
  return new Response(asArrayBuffer(bytes), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": attachmentDisposition("canaan-preserve-recipient-records.xlsx", "records.xlsx"),
      "Cache-Control": "no-store",
    },
  });
}
