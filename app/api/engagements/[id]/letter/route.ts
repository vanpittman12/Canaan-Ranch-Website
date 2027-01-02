import { cookies } from "next/headers";
import { ADMIN_COOKIE, canAccessEngagementDocument } from "@/lib/auth";
import { AGENT_COOKIE, readAgentSession } from "@/lib/agent/service";
import { firmCanDownloadLetter } from "@/lib/agent/firms";
import { firmsEnabled } from "@/lib/feature-flags";
import { asArrayBuffer, attachmentDisposition } from "@/lib/http";
import { getEngagement, getUpload } from "@/lib/store";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const token = new URL(request.url).searchParams.get("token");
  const jar = await cookies();
  const adminOrToken = await canAccessEngagementDocument({
    adminToken: jar.get(ADMIN_COOKIE)?.value,
    downloadToken: token,
    engagementId: id,
    kind: "letter",
  });
  const session = firmsEnabled() ? await readAgentSession(jar.get(AGENT_COOKIE)?.value) : null;
  const firmAllowed = session ? await firmCanDownloadLetter(session.email, id) : false;
  if (!adminOrToken && session && !firmAllowed) {
    return new Response("Reservation letter is not available.", { status: 404 });
  }
  if (!adminOrToken && !firmAllowed) {
    return new Response("Authentication required.", { status: 401 });
  }

  const engagement = await getEngagement(id);
  if (!engagement?.reservationLetter.storedName) {
    return new Response("No reservation letter is on file.", { status: 404 });
  }

  const bytes = await getUpload(engagement.reservationLetter.storedName);
  if (!bytes) {
    return new Response("Reservation letter is missing from storage.", { status: 404 });
  }

  const filename =
    engagement.reservationLetter.filename ??
    `${engagement.reference}-gopher-tortoise-acceptance-letter.pdf`;
  return new Response(asArrayBuffer(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": attachmentDisposition(filename, "reservation-letter.pdf"),
      "Cache-Control": "no-store",
    },
  });
}
