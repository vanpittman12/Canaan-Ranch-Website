import { hashToken } from "../agent/tokens";
import { adminOversightEnabled } from "../feature-flags";
import { getAdminSettingsStore } from "./settings-store";
import type { AdminSessionRecord } from "./settings-types";

const SESSION_MAX_AGE_MS = 60 * 60 * 12 * 1000;

export function browserHint(userAgent: string | null | undefined) {
  const ua = (userAgent ?? "").trim();
  if (!ua) {
    return "Unknown browser";
  }
  if (/Edg\//i.test(ua)) {
    return "Microsoft Edge";
  }
  if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) {
    return "Chrome";
  }
  if (/Firefox\//i.test(ua)) {
    return "Firefox";
  }
  if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) {
    return "Safari";
  }
  return ua.slice(0, 80);
}

export function deviceHint(userAgent: string | null | undefined) {
  const ua = (userAgent ?? "").trim();
  if (!ua) {
    return "Unknown device";
  }
  if (/iPhone|Android.+Mobile/i.test(ua)) {
    return "Phone";
  }
  if (/iPad|Tablet/i.test(ua)) {
    return "Tablet";
  }
  return "Computer";
}

export async function recordAdminSession(input: {
  sessionId: string;
  userAgent?: string | null;
  ipRegion?: string | null;
}) {
  if (!adminOversightEnabled()) {
    return;
  }
  const now = new Date().toISOString();
  const store = await getAdminSettingsStore();
  await store.saveSession({
    id: input.sessionId,
    tokenHash: await hashToken(input.sessionId),
    userAgent: input.userAgent?.trim() || null,
    ipRegion: input.ipRegion?.trim() || null,
    signedInAt: now,
    lastSeenAt: now,
    revokedAt: null,
  });
}

export async function touchAdminSession(sessionId: string) {
  if (!adminOversightEnabled()) {
    return true;
  }
  const store = await getAdminSettingsStore();
  const row = await store.getSession(sessionId);
  if (!row || row.revokedAt) {
    return false;
  }
  const signedIn = Date.parse(row.signedInAt);
  if (!Number.isFinite(signedIn) || Date.now() - signedIn >= SESSION_MAX_AGE_MS) {
    return false;
  }
  await store.saveSession({ ...row, lastSeenAt: new Date().toISOString() });
  return true;
}

export async function listActiveAdminSessions(): Promise<AdminSessionRecord[]> {
  if (!adminOversightEnabled()) {
    return [];
  }
  const store = await getAdminSettingsStore();
  const now = Date.now();
  return (await store.listSessions()).filter((row) => {
    if (row.revokedAt) {
      return false;
    }
    const signedIn = Date.parse(row.signedInAt);
    return Number.isFinite(signedIn) && now - signedIn < SESSION_MAX_AGE_MS;
  });
}

export async function revokeAdminSession(sessionId: string) {
  const store = await getAdminSettingsStore();
  const row = await store.getSession(sessionId);
  if (!row || row.revokedAt) {
    return false;
  }
  await store.saveSession({ ...row, revokedAt: new Date().toISOString() });
  return true;
}

export async function revokeOtherAdminSessions(currentSessionId: string) {
  const store = await getAdminSettingsStore();
  const now = new Date().toISOString();
  let count = 0;
  for (const row of await store.listSessions()) {
    if (row.id === currentSessionId || row.revokedAt) {
      continue;
    }
    await store.saveSession({ ...row, revokedAt: now });
    count += 1;
  }
  return count;
}

export async function revokeAdminSessionByToken(sessionId: string | null) {
  if (!sessionId) {
    return;
  }
  await revokeAdminSession(sessionId);
}
