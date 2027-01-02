import { currentAdminSessionVersion } from "./security-state";
import { adminOversightEnabled } from "./feature-flags";

export const ADMIN_COOKIE = "cr_admin_session";
const MAX_AGE_SECONDS = 60 * 60 * 12;
const DOCUMENT_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
const encoder = new TextEncoder();

export type DocumentKind = "contract" | "signed" | "letter";

function sessionSecret() {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (secret) {
    return secret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("ADMIN_SESSION_SECRET is required in production.");
  }
  return "canaan-preserve-dev-session-secret";
}

export function adminPassword() {
  const password = process.env.ADMIN_PASSWORD;
  if (password) {
    return password;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("ADMIN_PASSWORD is required in production.");
  }
  return "canaan-admin";
}

function bytesToBase64Url(bytes: ArrayBuffer | Uint8Array) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const value of view) {
    binary += String.fromCharCode(value);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** Decode a base64url signature; malformed input yields null (treated as unauthenticated). */
function safeBase64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    return null;
  }
  try {
    return base64UrlToBytes(value);
  } catch {
    return null;
  }
}

function signaturesMatch(provided: string, expected: string) {
  const left = safeBase64UrlToBytes(provided);
  const right = safeBase64UrlToBytes(expected);
  if (!left || !right) {
    return false;
  }
  return timingSafeEqual(left, right);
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

async function hmacKey() {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(sessionSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function sign(value: string) {
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(), encoder.encode(value));
  return bytesToBase64Url(signature);
}

/**
 * Session token with the oversight flag off: `<version>.<issuedAt>.<hmac>`.
 * `version` is the admin session version in D1 (lib/security-state.ts); logout
 * bumps it, which revokes every session issued before. Legacy two-part tokens
 * are rejected (one re-login).
 *
 * With ADMIN_OVERSIGHT_ENABLED, the token is
 * `<version>.<issuedAt>.<sessionId>.<hmac>` so one session can be signed out
 * without ending the others.
 */
export async function createAdminSession(
  version?: number,
  session?: { userAgent?: string | null; ipRegion?: string | null },
) {
  const v = version ?? (await currentAdminSessionVersion());
  const issuedAt = Date.now().toString();
  if (!adminOversightEnabled()) {
    const payload = `${v}.${issuedAt}`;
    return `${payload}.${await sign(payload)}`;
  }
  const sessionId = crypto.randomUUID();
  const payload = `${v}.${issuedAt}.${sessionId}`;
  const { recordAdminSession } = await import("./admin/sessions");
  await recordAdminSession({
    sessionId,
    userAgent: session?.userAgent,
    ipRegion: session?.ipRegion,
  });
  return `${payload}.${await sign(payload)}`;
}

function parseSession(token: string | undefined | null) {
  if (!token || typeof token !== "string" || token.length > 320) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length === 3) {
    const [version, issuedAt, signature] = parts;
    if (!signature || !/^\d{1,12}$/.test(version) || !/^\d{1,16}$/.test(issuedAt)) {
      return null;
    }
    return {
      version: Number(version),
      issuedAt: Number(issuedAt),
      sessionId: null as string | null,
      payload: `${version}.${issuedAt}`,
      signature,
    };
  }
  if (parts.length === 4) {
    const [version, issuedAt, sessionId, signature] = parts;
    if (
      !signature ||
      !/^\d{1,12}$/.test(version) ||
      !/^\d{1,16}$/.test(issuedAt) ||
      !/^[0-9a-f-]{36}$/i.test(sessionId)
    ) {
      return null;
    }
    return {
      version: Number(version),
      issuedAt: Number(issuedAt),
      sessionId,
      payload: `${version}.${issuedAt}.${sessionId}`,
      signature,
    };
  }
  return null;
}

export function adminSessionIdFromToken(token: string | undefined | null) {
  return parseSession(token)?.sessionId ?? null;
}

/**
 * Signature + expiry only (no D1). Used by the edge proxy as a cheap pre-check;
 * pages and actions call `verifyAdminSession`, which also checks revocation.
 */
export async function isSignedAdminCookie(token: string | undefined | null) {
  const parsed = parseSession(token);
  if (!parsed) {
    return false;
  }
  const expected = await sign(parsed.payload);
  if (!signaturesMatch(parsed.signature, expected)) {
    return false;
  }
  const ageMs = Date.now() - parsed.issuedAt;
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < MAX_AGE_SECONDS * 1000;
}

export async function verifyAdminSessionSignature(token: string | undefined | null) {
  const parsed = parseSession(token);
  if (!parsed) {
    return false;
  }
  if (!adminOversightEnabled() && parsed.sessionId) {
    return false;
  }
  if (adminOversightEnabled() && !parsed.sessionId) {
    return false;
  }
  const expected = await sign(parsed.payload);
  if (!signaturesMatch(parsed.signature, expected)) {
    return false;
  }
  const ageMs = Date.now() - parsed.issuedAt;
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < MAX_AGE_SECONDS * 1000;
}

export async function verifyAdminSession(token: string | undefined | null) {
  if (!(await verifyAdminSessionSignature(token))) {
    return false;
  }
  const parsed = parseSession(token)!;
  if (parsed.version !== (await currentAdminSessionVersion())) {
    return false;
  }
  if (!adminOversightEnabled()) {
    return parsed.sessionId == null;
  }
  if (!parsed.sessionId) {
    return false;
  }
  const { touchAdminSession } = await import("./admin/sessions");
  return touchAdminSession(parsed.sessionId);
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  };
}

export async function createDocumentToken(engagementId: string, kind: DocumentKind) {
  const expiresAt = Date.now() + DOCUMENT_TOKEN_TTL_MS;
  const payload = `${kind}:${engagementId}:${expiresAt}`;
  return `${payload}.${await sign(payload)}`;
}

export async function verifyDocumentToken(
  token: string | undefined | null,
  engagementId: string,
  kind: DocumentKind,
) {
  if (!token || typeof token !== "string") {
    return false;
  }
  const lastDot = token.lastIndexOf(".");
  if (lastDot <= 0) {
    return false;
  }
  const payload = token.slice(0, lastDot);
  const signature = token.slice(lastDot + 1);
  if (!signature) {
    return false;
  }
  const expected = await sign(payload);
  if (!signaturesMatch(signature, expected)) {
    return false;
  }
  const [doc, id, expiresAt] = payload.split(":");
  if (doc !== kind || id !== engagementId) {
    return false;
  }
  const exp = Number(expiresAt);
  return Number.isFinite(exp) && exp > Date.now();
}

export async function canAccessEngagementDocument(input: {
  adminToken?: string | null;
  downloadToken?: string | null;
  engagementId: string;
  kind: DocumentKind;
}) {
  if (await verifyAdminSession(input.adminToken)) {
    return true;
  }
  return verifyDocumentToken(input.downloadToken, input.engagementId, input.kind);
}

export async function documentDownloadPath(engagementId: string, kind: DocumentKind) {
  const token = await createDocumentToken(engagementId, kind);
  return `/api/engagements/${engagementId}/${kind}?token=${encodeURIComponent(token)}`;
}

export function passwordsMatch(provided: string) {
  const expected = adminPassword();
  const left = encoder.encode(provided);
  const right = encoder.encode(expected);
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}
