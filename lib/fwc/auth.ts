import { fwcMatchEnabled } from "../feature-flags";

const encoder = new TextEncoder();

async function sha256(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array) {
  if (left.length !== right.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left[i] ^ right[i];
  }
  return diff === 0;
}

function bearerToken(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? "";
}

/**
 * Lookup-job auth. Closed when the flag is off or FWC_SYNC_TOKEN is missing.
 * Admin cookies and cron headers are ignored.
 */
export async function fwcLookupAuthorized(request: Request) {
  if (!fwcMatchEnabled()) {
    return false;
  }
  const expected = process.env.FWC_SYNC_TOKEN?.trim() ?? "";
  if (!expected) {
    return false;
  }
  const provided = bearerToken(request);
  if (!provided) {
    return false;
  }
  const [left, right] = await Promise.all([sha256(provided), sha256(expected)]);
  return timingSafeEqual(left, right);
}

export function fwcClosedResponse() {
  return new Response("Not found.", {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });
}
