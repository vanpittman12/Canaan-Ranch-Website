/**
 * QuickBooks Online endpoints verified against Intuit's discovery document
 * and Accounting API docs (checked 2026-12-29):
 * - authorization: https://appcenter.intuit.com/connect/oauth2
 * - token: https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer
 * - revoke: https://developer.api.intuit.com/v2/oauth2/tokens/revoke
 * - sandbox API: https://sandbox-quickbooks.api.intuit.com
 * - production API: https://quickbooks.api.intuit.com
 * - scope: com.intuit.quickbooks.accounting
 * - access token: 3600s; refresh rolling 100 days; hard expiry 5 years
 * - minorversion 75 (versions 1–74 discontinued 2025-08-01)
 * - requestid query param, max 50 characters
 *
 * Invoice UI deep links are not officially supported by Intuit. We still
 * show the commonly used QBO app URL so Van can open the invoice after
 * signing into the connected company.
 */
export const QBO_AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
export const QBO_TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
export const QBO_REVOKE_URL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
export const QBO_SCOPE = "com.intuit.quickbooks.accounting";
export const QBO_MINOR_VERSION = "75";
export const QBO_SANDBOX_API = "https://sandbox-quickbooks.api.intuit.com";
export const QBO_PRODUCTION_API = "https://quickbooks.api.intuit.com";

export type QboEnvironment = "mock" | "sandbox" | "production";

export function qboEnvironment(): QboEnvironment {
  const value = process.env.QBO_ENVIRONMENT?.trim().toLowerCase();
  if (value === "sandbox" || value === "production" || value === "mock") {
    return value;
  }
  // Preview and local default to the mock. Production Worker sets this explicitly.
  if (process.env.NODE_ENV === "production") {
    return "production";
  }
  return "mock";
}

export function qboApiBase(environment: QboEnvironment = qboEnvironment()) {
  if (environment === "sandbox") {
    return QBO_SANDBOX_API;
  }
  if (environment === "production") {
    return QBO_PRODUCTION_API;
  }
  return "mock://qbo";
}

export function qboRedirectUri() {
  const explicit = process.env.QBO_REDIRECT_URI?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, "");
  }
  const origin = (process.env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  return `${origin}/api/qbo/callback`;
}

export function qboClientCredentials() {
  const clientId = process.env.QBO_CLIENT_ID?.trim();
  const clientSecret = process.env.QBO_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }
  return { clientId, clientSecret };
}

/** Refuse to use a stored connection whose environment does not match config. */
export function assertQboEnvironmentMatch(stored: string, configured: QboEnvironment = qboEnvironment()) {
  if (stored !== configured) {
    throw new Error(
      `QuickBooks connection environment (${stored}) does not match QBO_ENVIRONMENT (${configured}). Disconnect and reconnect.`,
    );
  }
}

export function qboInvoiceAppUrl(invoiceId: string, environment: QboEnvironment = qboEnvironment()) {
  const host =
    environment === "sandbox"
      ? "https://app.sandbox.qbo.intuit.com"
      : "https://app.qbo.intuit.com";
  return `${host}/app/invoice?txnId=${encodeURIComponent(invoiceId)}`;
}

/** Admin payment links. Mock mode has no QuickBooks page to open. */
export function qboInvoiceOpenUrl(invoiceId: string, environment: QboEnvironment = qboEnvironment()) {
  if (environment === "mock") {
    return null;
  }
  return qboInvoiceAppUrl(invoiceId, environment);
}
