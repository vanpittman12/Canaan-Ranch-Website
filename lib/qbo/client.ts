import {
  QBO_MINOR_VERSION,
  QBO_REVOKE_URL,
  QBO_TOKEN_URL,
  assertQboEnvironmentMatch,
  qboApiBase,
  qboClientCredentials,
  qboEnvironment,
  qboInvoiceAppUrl,
  type QboEnvironment,
} from "./config";
import { decryptSecret, encryptSecret } from "./crypto";
import { qboMockFetch } from "./mock";
import type { QboConnectionRecord } from "../agent/types";

export type QboHttp = { fetch: typeof fetch };

export type QboInvoiceLine = {
  Amount?: number;
  DetailType?: string;
  Description?: string;
  SalesItemLineDetail?: { Qty?: number; UnitPrice?: number };
  SubTotalLineDetail?: Record<string, unknown>;
};

export type QboLinkedTxn = { TxnId: string; TxnType: string };

export type QboInvoice = {
  Id: string;
  SyncToken: string;
  DocNumber?: string;
  EmailStatus?: string;
  TotalAmt?: number;
  Balance?: number;
  DueDate?: string;
  PrivateNote?: string;
  TxnDate?: string;
  Line?: QboInvoiceLine[];
  LinkedTxn?: QboLinkedTxn[];
  TxnTaxDetail?: { TotalTax?: number };
  CustomerRef?: { value: string; name?: string };
  MetaData?: { CreateTime?: string; LastUpdatedTime?: string };
};

export type QboPayment = {
  Id: string;
  TotalAmt?: number;
  TxnDate?: string;
  Line?: Array<{ Amount?: number; LinkedTxn?: QboLinkedTxn[] }>;
};

export type QboCreditMemo = {
  Id: string;
  TotalAmt?: number;
  TxnDate?: string;
  Line?: Array<{ Amount?: number; LinkedTxn?: QboLinkedTxn[] }>;
};

export class QboRequestError extends Error {
  status: number;
  body: string;
  notFound: boolean;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.status = status;
    this.body = body;
    this.notFound = isQboNotFoundBody(status, body);
  }
}

export function isQboNotFoundBody(status: number, body: string) {
  if (status !== 400 && status !== 404) {
    return false;
  }
  return /object not found|not found|"code"\s*:\s*"?610"?/i.test(body);
}

export function isQboStale(error: unknown) {
  return error instanceof QboRequestError && /5010|stale object/i.test(error.body);
}

export function isQboNotFound(error: unknown) {
  return error instanceof QboRequestError && error.notFound;
}

function qboFailure(kind: string, status: number, body: string) {
  return new QboRequestError(`QuickBooks ${kind} failed (${status}): ${body.slice(0, 200)}`, status, body);
}

export type QboItem = { Id: string; Name: string; Type?: string };

function defaultHttp(): QboHttp {
  if (qboEnvironment() === "mock") {
    return { fetch: qboMockFetch() };
  }
  return { fetch: globalThis.fetch.bind(globalThis) };
}

function basicAuth(clientId: string, clientSecret: string) {
  return `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
}

export async function exchangeAuthorizationCode(
  code: string,
  redirectUri: string,
  http: QboHttp = defaultHttp(),
) {
  const creds = qboClientCredentials();
  if (!creds && qboEnvironment() !== "mock") {
    throw new Error("QuickBooks client id and secret are not set.");
  }
  const clientId = creds?.clientId ?? "mock-client";
  const clientSecret = creds?.clientSecret ?? "mock-secret";
  const response = await http.fetch(QBO_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: basicAuth(clientId, clientSecret),
      "Content-Type": "application/x-www-form-urlencoded",
      "x-include-refresh-token-hard-expires-in": "true",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    }).toString(),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`QuickBooks token exchange failed (${response.status}).`);
  }
  return JSON.parse(body) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    x_refresh_token_expires_in?: number;
  };
}

export async function refreshAccessToken(refreshToken: string, http: QboHttp = defaultHttp()) {
  const creds = qboClientCredentials();
  if (!creds && qboEnvironment() !== "mock") {
    throw new Error("QuickBooks client id and secret are not set.");
  }
  const clientId = creds?.clientId ?? "mock-client";
  const clientSecret = creds?.clientSecret ?? "mock-secret";
  const response = await http.fetch(QBO_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: basicAuth(clientId, clientSecret),
      "Content-Type": "application/x-www-form-urlencoded",
      "x-include-refresh-token-hard-expires-in": "true",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }).toString(),
  });
  const body = await response.text();
  if (!response.ok) {
    const error = new Error(`QuickBooks token refresh failed (${response.status}).`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  return JSON.parse(body) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    x_refresh_token_expires_in?: number;
  };
}

export async function revokeRefreshToken(refreshToken: string, http: QboHttp = defaultHttp()) {
  const creds = qboClientCredentials();
  const clientId = creds?.clientId ?? "mock-client";
  const clientSecret = creds?.clientSecret ?? "mock-secret";
  const response = await http.fetch(QBO_REVOKE_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: basicAuth(clientId, clientSecret),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ token: refreshToken }),
  });
  if (!response.ok) {
    throw new Error(`QuickBooks revoke failed (${response.status}).`);
  }
}

export async function connectionFromTokenResponse(
  tokens: {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    x_refresh_token_expires_in?: number;
  },
  realmId: string,
  environment: QboEnvironment,
  previous?: QboConnectionRecord | null,
): Promise<QboConnectionRecord> {
  const now = Date.now();
  return {
    environment,
    realmId,
    refreshTokenEnc: await encryptSecret(tokens.refresh_token),
    accessTokenEnc: await encryptSecret(tokens.access_token),
    accessExpiresAt: now + tokens.expires_in * 1000,
    refreshExpiresAt: tokens.x_refresh_token_expires_in
      ? now + tokens.x_refresh_token_expires_in * 1000
      : now + 100 * 24 * 60 * 60 * 1000,
    tokenVersion: (previous?.tokenVersion ?? 0) + 1,
    incomeItemId: previous?.incomeItemId ?? null,
    incomeItemName: previous?.incomeItemName ?? null,
    connectedAt: previous?.connectedAt ?? new Date().toISOString(),
    status: "connected",
    lastError: null,
  };
}

async function apiFetch(
  connection: QboConnectionRecord,
  path: string,
  init: RequestInit,
  accessToken: string,
  http: QboHttp,
) {
  assertQboEnvironmentMatch(connection.environment);
  const env = qboEnvironment();
  const base = qboApiBase(env);
  const url = env === "mock" ? `https://qbo.mock${path}` : `${base}${path}`;
  const response = await http.fetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
      ...(init.headers ?? {}),
    },
  });
  return response;
}

export async function qboQuery<T>(
  connection: QboConnectionRecord,
  accessToken: string,
  query: string,
  http: QboHttp = defaultHttp(),
): Promise<T> {
  const path = `/v3/company/${connection.realmId}/query?query=${encodeURIComponent(query)}&minorversion=${QBO_MINOR_VERSION}`;
  const response = await apiFetch(connection, path, { method: "GET" }, accessToken, http);
  const body = await response.text();
  if (!response.ok) {
    throw qboFailure("query", response.status, body);
  }
  return JSON.parse(body) as T;
}

export async function qboCreateInvoice(
  connection: QboConnectionRecord,
  accessToken: string,
  payload: unknown,
  requestId: string,
  http: QboHttp = defaultHttp(),
): Promise<QboInvoice> {
  const path = `/v3/company/${connection.realmId}/invoice?minorversion=${QBO_MINOR_VERSION}&requestid=${encodeURIComponent(requestId)}`;
  const response = await apiFetch(
    connection,
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    accessToken,
    http,
  );
  const body = await response.text();
  if (!response.ok) {
    throw qboFailure("invoice create", response.status, body);
  }
  const parsed = JSON.parse(body) as { Invoice: QboInvoice };
  return parsed.Invoice;
}

export async function qboUpdateInvoice(
  connection: QboConnectionRecord,
  accessToken: string,
  payload: unknown,
  requestId: string,
  http: QboHttp = defaultHttp(),
): Promise<QboInvoice> {
  return qboCreateInvoice(connection, accessToken, payload, requestId, http);
}

export async function qboReadInvoice(
  connection: QboConnectionRecord,
  accessToken: string,
  invoiceId: string,
  http: QboHttp = defaultHttp(),
): Promise<QboInvoice> {
  const path = `/v3/company/${connection.realmId}/invoice/${invoiceId}?minorversion=${QBO_MINOR_VERSION}`;
  const response = await apiFetch(connection, path, { method: "GET" }, accessToken, http);
  const body = await response.text();
  if (!response.ok) {
    throw qboFailure("invoice read", response.status, body);
  }
  return (JSON.parse(body) as { Invoice: QboInvoice }).Invoice;
}

export async function qboVoidInvoice(
  connection: QboConnectionRecord,
  accessToken: string,
  invoice: { Id: string; SyncToken: string },
  requestId: string,
  http: QboHttp = defaultHttp(),
): Promise<QboInvoice> {
  const path = `/v3/company/${connection.realmId}/invoice?operation=void&minorversion=${QBO_MINOR_VERSION}&requestid=${encodeURIComponent(requestId)}`;
  const response = await apiFetch(
    connection,
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ Id: invoice.Id, SyncToken: invoice.SyncToken }),
    },
    accessToken,
    http,
  );
  const body = await response.text();
  if (!response.ok) {
    throw qboFailure("invoice void", response.status, body);
  }
  return (JSON.parse(body) as { Invoice: QboInvoice }).Invoice;
}

export async function qboCreateCustomer(
  connection: QboConnectionRecord,
  accessToken: string,
  displayName: string,
  email: string | null,
  requestId: string,
  http: QboHttp = defaultHttp(),
) {
  const path = `/v3/company/${connection.realmId}/customer?minorversion=${QBO_MINOR_VERSION}&requestid=${encodeURIComponent(requestId)}`;
  const payload: Record<string, unknown> = { DisplayName: displayName };
  if (email) {
    payload.PrimaryEmailAddr = { Address: email };
  }
  const response = await apiFetch(
    connection,
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    accessToken,
    http,
  );
  const body = await response.text();
  if (!response.ok) {
    throw qboFailure("customer create", response.status, body);
  }
  return (JSON.parse(body) as { Customer: { Id: string; DisplayName: string } }).Customer;
}

export async function qboReadCustomer(
  connection: QboConnectionRecord,
  accessToken: string,
  customerId: string,
  http: QboHttp = defaultHttp(),
) {
  if (!/^\d+$/.test(customerId)) {
    throw new Error("QuickBooks customer id must be digits.");
  }
  const path = `/v3/company/${connection.realmId}/customer/${encodeURIComponent(customerId)}?minorversion=${QBO_MINOR_VERSION}`;
  const response = await apiFetch(connection, path, { method: "GET" }, accessToken, http);
  const body = await response.text();
  if (!response.ok) {
    throw qboFailure("customer read", response.status, body);
  }
  return (JSON.parse(body) as { Customer: { Id: string; DisplayName: string; PrimaryEmailAddr?: { Address?: string } } })
    .Customer;
}

export async function decryptAccessToken(connection: QboConnectionRecord) {
  if (!connection.accessTokenEnc) {
    return null;
  }
  return decryptSecret(connection.accessTokenEnc);
}

export async function decryptRefreshToken(connection: QboConnectionRecord) {
  return decryptSecret(connection.refreshTokenEnc);
}

export function invoiceUrlFor(invoiceId: string) {
  return qboInvoiceAppUrl(invoiceId);
}

export { defaultHttp as defaultQboHttp };
