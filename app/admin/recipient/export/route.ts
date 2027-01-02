import { cookies } from "next/headers";
import { ADMIN_COOKIE, verifyAdminSession } from "@/lib/auth";
import { recipientRecordsEnabled } from "@/lib/feature-flags";
import { asArrayBuffer, attachmentDisposition } from "@/lib/http";
import { buildRecipientWorkbook } from "@/lib/recipient/export";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!recipientRecordsEnabled()) {
    return new Response("Not found.", { status: 404 });
  }
  const jar = await cookies();
  if (!(await verifyAdminSession(jar.get(ADMIN_COOKIE)?.value))) {
    return new Response("Authentication required.", { status: 401 });
  }
  const url = new URL(request.url);
  const bytes = await buildRecipientWorkbook({
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    firmId: url.searchParams.get("firmId"),
  });
  return new Response(asArrayBuffer(bytes), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": attachmentDisposition("canaan-preserve-recipient-records.xlsx", "records.xlsx"),
      "Cache-Control": "no-store",
    },
  });
}
