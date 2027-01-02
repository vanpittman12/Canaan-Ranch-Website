const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const MAX_NOTIFY_EMAILS = 10;

export function normalizeNotifyEmail(value: string) {
  return value.trim().toLowerCase();
}

export function isValidNotifyEmail(value: string) {
  const email = value.trim();
  if (!email || email.length > 254 || email.includes("..")) {
    return false;
  }
  for (const ch of email) {
    const code = ch.charCodeAt(0);
    if (code < 33 || code > 126) {
      return false;
    }
  }
  return EMAIL_RE.test(email);
}

/** Parse a textarea or comma-separated list. Empty input is rejected by the caller. */
export function parseNotifyEmailList(raw: string) {
  const parts = raw
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const emails: string[] = [];
  const seen = new Set<string>();
  const invalid: string[] = [];
  for (const part of parts) {
    if (!isValidNotifyEmail(part)) {
      invalid.push(part);
      continue;
    }
    const key = normalizeNotifyEmail(part);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    emails.push(part.trim());
  }
  return { emails, invalid, tooMany: emails.length > MAX_NOTIFY_EMAILS };
}
