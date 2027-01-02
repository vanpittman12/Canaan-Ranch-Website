import { cookies } from "next/headers";
import { ADMIN_COOKIE, verifyAdminSession } from "@/lib/auth";
import { loadAdminDocument, type AdminDocument } from "@/lib/admin/documents";
import { adminOversightEnabled } from "@/lib/feature-flags";
import { asArrayBuffer, attachmentDisposition } from "@/lib/http";
import { getEngagement } from "@/lib/store";

export const runtime = "nodejs";

const KINDS = new Set(["word-stored", "word-regenerated", "signed", "letter"]);

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; kind: string }> },
) {
  if (!adminOversightEnabled()) {
    return new Response("Not found.", { status: 404 });
  }
  const jar = await cookies();
  if (!(await verifyAdminSession(jar.get(ADMIN_COOKIE)?.value))) {
    return new Response("Authentication required.", { status: 401 });
  }
  const { id, kind } = await context.params;
  if (!KINDS.has(kind)) {
    return new Response("Not found.", { status: 404 });
  }
  const engagement = await getEngagement(id);
  if (!engagement) {
    return new Response("Engagement not found.", { status: 404 });
  }
  const file = await loadAdminDocument(engagement, kind as AdminDocument["kind"]);
  if (!file) {
    return new Response("Document is not on file.", { status: 404 });
  }
  return new Response(asArrayBuffer(file.bytes), {
    headers: {
      "Content-Type": file.mimeType,
      "Content-Disposition": attachmentDisposition(file.filename),
      "Cache-Control": "no-store",
      "X-Canaan-Document": file.regenerated ? "regenerated" : "stored",
    },
  });
}
