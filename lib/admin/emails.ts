const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeNotifyEmail(value: string) {
  return value.trim().toLowerCase();
}

export function isValidNotifyEmail(value: string) {
  const email = value.trim();
  return EMAIL_RE.test(email) && email.length <= 254 && !email.includes("..");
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
  return { emails, invalid };
}
