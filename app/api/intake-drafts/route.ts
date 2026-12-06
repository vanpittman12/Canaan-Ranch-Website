import { handleDraftSave } from "@/lib/intake-draft-api";

export const dynamic = "force-dynamic";

/**
 * Autosave for a partially filled public intake. Only accepts drafts that
 * already carry a valid email or phone; per-IP rate limited, size capped,
 * honeypot-aware. Never emails the visitor.
 */
export async function POST(request: Request) {
  return handleDraftSave(request);
}
