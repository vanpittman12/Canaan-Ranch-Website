/**
 * Request handling for POST /api/intake-drafts (autosave) and the cron sweep.
 * Kept out of the route files so unit tests can drive them directly.
 */
import {
  DRAFT_MAX_BODY_BYTES,
  INTAKE_DRAFT_SAVE_RULE,
  getDraftStore,
  parseDraftSave,
  sweepIntakeDrafts,
  type DraftAlertEmail,
  type DraftStore,
  type SweepSummary,
} from "./intake-drafts";
import {
  clientKey,
  rateLimitStatus,
  recordRateLimitHit,
} from "./security-state";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

export type DraftSaveDeps = {
  store?: DraftStore;
  now?: number;
  allowedOrigins?: string[];
};

function sameOriginAllowed(request: Request, allowed: string[]) {
  const origin = request.headers.get("origin");
  if (!origin) {
    // sendBeacon and same-origin fetch normally send Origin; tolerate absence.
    return true;
  }
  const self = new URL(request.url).origin;
  return origin === self || allowed.includes(origin);
}

async function readCappedBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > DRAFT_MAX_BODY_BYTES) {
    return null;
  }
  if (!request.body) {
    return "";
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > DRAFT_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function handleDraftSave(request: Request, deps: DraftSaveDeps = {}): Promise<Response> {
  const ip = clientKey(request.headers.get("cf-connecting-ip"));
  if (!sameOriginAllowed(request, deps.allowedOrigins ?? [])) {
    return json({ saved: false, error: "Forbidden." }, 403);
  }
  const text = await readCappedBody(request);
  if (text == null) {
    return json({ saved: false, error: "Too large." }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ saved: false, error: "Invalid JSON." }, 400);
  }

  const parsed = parseDraftSave(body);
  if (!parsed.ok) {
    if (parsed.reason === "honeypot") {
      // Same as intake: pretend success, store nothing.
      console.warn(`[intake-draft] honeypot tripped ip=${ip}; draft dropped`);
      return json({ saved: true, status: "started" });
    }
    if (parsed.reason === "no_contact") {
      return json({ saved: false, error: parsed.message }, 422);
    }
    return json({ saved: false, error: parsed.message }, 400);
  }

  try {
    const limitKey = `intake-draft:${ip}`;
    if ((await rateLimitStatus(limitKey, INTAKE_DRAFT_SAVE_RULE)).blocked) {
      console.warn(`[intake-draft] rate limit reached ip=${ip}`);
      return json({ saved: false, error: "Too many requests." }, 429);
    }
    await recordRateLimitHit(limitKey, INTAKE_DRAFT_SAVE_RULE);
    const store = deps.store ?? (await getDraftStore());
    const result = await store.upsert(parsed.draft, deps.now ?? Date.now());
    return json({ saved: result.status === "started", status: result.status });
  } catch (error) {
    console.error("[intake-draft] save failed", error);
    return json({ saved: false, error: "Unavailable." }, 503);
  }
}

/** Production sweep: Van's existing admin notification path and address. */
export async function runIntakeDraftSweep(now = Date.now()): Promise<SweepSummary & { mode: string }> {
  const notify = await import("./notify");
  const store = await getDraftStore();
  const enabled = notify.isEmailNotifyEnabled();
  const send = async (email: DraftAlertEmail) => {
    if (!enabled) {
      console.info("[intake-draft] stub: abandoned intake email (Gmail OAuth secrets unset)", {
        to: email.to,
        subject: email.subject,
      });
      return;
    }
    await notify.sendNotifyEmail(email, { fetch: globalThis.fetch.bind(globalThis) });
  };
  const summary = await sweepIntakeDrafts({
    store,
    send,
    now,
    config: {
      from: notify.notifyFromAddress(),
      to: await notify.resolveNewEngagementRecipients(),
      adminUrl: `${notify.publicAppOrigin()}/admin/drafts`,
    },
  });
  return { ...summary, mode: enabled ? "gmail" : "stub" };
}
