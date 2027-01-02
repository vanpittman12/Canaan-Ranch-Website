import { brand } from "../brand";
import { assertDeliveryDate, engagementExpiration } from "./dates";
import { distinctCustomerDisplayName, escapeQboQueryValue, sanitizeCustomerDisplayName } from "../qbo/customer-name";
import { getEngagement } from "../store";
import type { Engagement } from "../types";
import { agentPortalEnabled, firmsEnabled, fwcMatchEnabled, qboSetupEnabled } from "../feature-flags";
import {
  AGENT_LINK_GENERIC_MESSAGE,
  notifyAgentSignInLink,
  notifyVanInvoiceReady,
  notifyVanProblem,
} from "./notify";
import { getAgentStore, type AgentStore } from "./store";
import { hashToken, isPlausibleEmail, normalizeEmail, randomToken } from "./tokens";
import type { DeliveryRecord, PermitRecord } from "./types";
import {
  connectionFromTokenResponse,
  decryptAccessToken,
  decryptRefreshToken,
  defaultQboHttp,
  exchangeAuthorizationCode,
  invoiceUrlFor,
  isQboNotFound,
  isQboStale,
  QboRequestError,
  qboCreateCustomer,
  qboCreateInvoice,
  qboQuery,
  qboReadCustomer,
  qboReadInvoice,
  qboUpdateInvoice,
  qboVoidInvoice,
  refreshAccessToken,
  revokeRefreshToken,
  type QboHttp,
} from "../qbo/client";
import {
  QBO_AUTHORIZE_URL,
  QBO_SCOPE,
  assertQboEnvironmentMatch,
  qboEnvironment,
  qboRedirectUri,
} from "../qbo/config";
import { qboClientCredentials } from "../qbo/config";

export const AGENT_COOKIE = "cr_agent_session";
export const AGENT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const AGENT_LINK_TTL_MS = 15 * 60 * 1000;
export const AGENT_LINK_RULE = { limit: 5, windowMs: 15 * 60 * 1000 };

export class AgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentError";
  }
}

function adultRate(engagement: Engagement) {
  return engagement.intake.perGtRate || brand.defaultPerGtRate;
}

function juvenileRate(engagement: Engagement) {
  return engagement.intake.juvenileRate || brand.juvenileRate;
}

export function snapshotAmounts(
  adults: number,
  juveniles: number,
  rate: number,
  juvenileRate: number = brand.juvenileRate,
) {
  const adultAmount = adults * rate;
  const juvenileAmount = juveniles * juvenileRate;
  return {
    adultRate: rate,
    juvenileRate,
    adultAmount,
    juvenileAmount,
    totalAmount: adultAmount + juvenileAmount,
  };
}

function parseCount(value: unknown, label: string) {
  if (typeof value === "string" && value.trim() === "") {
    throw new AgentError(`Enter the number of ${label}.`);
  }
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw new AgentError(`${label} must be a whole number of zero or more.`);
  }
  return n;
}

export async function requestAgentSignInLink(
  emailRaw: string,
  store?: AgentStore,
  options?: { send?: boolean },
) {
  const db = store ?? (await getAgentStore());
  const email = normalizeEmail(emailRaw);
  if (!isPlausibleEmail(email) || !agentPortalEnabled()) {
    return { message: AGENT_LINK_GENERIC_MESSAGE, token: null as string | null };
  }
  if (firmsEnabled()) {
    const { ensureAgentsMigratedIntoFirms } = await import("./firms");
    await ensureAgentsMigratedIntoFirms({ agentStore: db });
  }
  const agent = await db.getAgentByEmail(email);
  if (!agent || agent.status !== "active") {
    return { message: AGENT_LINK_GENERIC_MESSAGE, token: null };
  }
  if (firmsEnabled()) {
    const { getFirmStore } = await import("./firm-store");
    const firm = agent.firmId ? await (await getFirmStore()).getFirm(agent.firmId) : null;
    if (!firm || firm.status !== "active") {
      return { message: AGENT_LINK_GENERIC_MESSAGE, token: null };
    }
  }
  const token = randomToken();
  const now = Date.now();
  await db.saveLoginToken({
    id: crypto.randomUUID(),
    tokenHash: await hashToken(token),
    email,
    expiresAt: now + AGENT_LINK_TTL_MS,
    usedAt: null,
    createdAt: now,
  });
  if (options?.send !== false) {
    await notifyAgentSignInLink(email, token);
  }
  return { message: AGENT_LINK_GENERIC_MESSAGE, token };
}

export async function peekLoginToken(token: string, store?: AgentStore) {
  const db = store ?? (await getAgentStore());
  const row = await db.getLoginTokenByHash(await hashToken(token));
  if (!row || row.usedAt || row.expiresAt < Date.now()) {
    return null;
  }
  return row;
}

export async function consumeLoginToken(token: string, store?: AgentStore) {
  const db = store ?? (await getAgentStore());
  const row = await db.getLoginTokenByHash(await hashToken(token));
  if (!row || row.expiresAt < Date.now()) {
    throw new AgentError("This sign-in link is invalid or has expired.");
  }
  if (firmsEnabled()) {
    const { ensureAgentsMigratedIntoFirms } = await import("./firms");
    await ensureAgentsMigratedIntoFirms({ agentStore: db });
  }
  const used = await db.markLoginTokenUsed(row.id, Date.now());
  if (!used) {
    throw new AgentError("This sign-in link has already been used.");
  }
  const agent = await db.getAgentByEmail(row.email);
  if (!agent || agent.status !== "active") {
    throw new AgentError("This sign-in link is invalid or has expired.");
  }
  if (firmsEnabled()) {
    const { getFirmStore } = await import("./firm-store");
    const firm = agent.firmId ? await (await getFirmStore()).getFirm(agent.firmId) : null;
    if (!firm || firm.status !== "active") {
      throw new AgentError("This sign-in link is invalid or has expired.");
    }
  }
  const sessionToken = randomToken();
  const now = Date.now();
  await db.saveSession({
    id: crypto.randomUUID(),
    tokenHash: await hashToken(sessionToken),
    email: row.email,
    expiresAt: now + AGENT_SESSION_TTL_MS,
    createdAt: now,
    revokedAt: null,
  });
  return { sessionToken, email: row.email };
}

export async function readAgentSession(cookie: string | undefined | null, store?: AgentStore) {
  if (!cookie || !agentPortalEnabled()) {
    return null;
  }
  const db = store ?? (await getAgentStore());
  const session = await db.getSessionByHash(await hashToken(cookie));
  if (!session || session.revokedAt || session.expiresAt < Date.now()) {
    return null;
  }
  if (firmsEnabled()) {
    const { ensureAgentsMigratedIntoFirms } = await import("./firms");
    await ensureAgentsMigratedIntoFirms({ agentStore: db });
  }
  const agent = await db.getAgentByEmail(session.email);
  if (!agent || agent.status !== "active") {
    return null;
  }
  if (firmsEnabled()) {
    const { getFirmStore } = await import("./firm-store");
    const firm = agent.firmId ? await (await getFirmStore()).getFirm(agent.firmId) : null;
    if (!firm || firm.status !== "active") {
      return null;
    }
  }
  const permits = (await db.listPermitsByEmail(session.email)).filter((row) => row.status === "active");
  return { email: session.email, name: agent.name, permits, firmId: agent.firmId ?? null };
}

export async function logoutAgentSession(cookie: string | undefined | null, store?: AgentStore) {
  if (!cookie) {
    return;
  }
  const db = store ?? (await getAgentStore());
  const session = await db.getSessionByHash(await hashToken(cookie));
  if (session) {
    await db.revokeSessionsForEmail(session.email, Date.now());
  }
}

export async function requireAgentPermit(email: string, permitId: string, store?: AgentStore) {
  const db = store ?? (await getAgentStore());
  const permit = await db.getPermit(permitId);
  if (firmsEnabled()) {
    const { requireFirmPermit } = await import("./firms");
    try {
      await requireFirmPermit(email, permitId, db);
    } catch {
      throw new AgentError("Permit not found.");
    }
    if (!permit || permit.status !== "active") {
      throw new AgentError("Permit not found.");
    }
    return permit;
  }
  const agent = permit?.agentId ? await db.getAgent(permit.agentId) : null;
  if (!permit || permit.status !== "active" || !agent || agent.status !== "active" || agent.email !== email) {
    throw new AgentError("Permit not found.");
  }
  return permit;
}

export function engagementAcceptsDeliveries(engagement: Engagement) {
  return engagement.status === "executed" && !engagement.archivedAt;
}

export async function addAgent(input: {
  name: string;
  email: string;
  fwcAgentGta?: string | null;
  store?: AgentStore;
}) {
  if (!qboSetupEnabled()) {
    throw new AgentError("Permit setup is switched off.");
  }
  const name = input.name.trim();
  const email = normalizeEmail(input.email);
  if (!name || !isPlausibleEmail(email)) {
    throw new AgentError("Enter the agent name and email.");
  }
  const db = input.store ?? (await getAgentStore());
  if (await db.getAgentByEmail(email)) {
    throw new AgentError("That email is already used by another agent.");
  }
  let firmId: string | null = null;
  if (firmsEnabled()) {
    const { getFirmStore } = await import("./firm-store");
    const { DEFAULT_FIRM_COMMISSION_PERCENT } = await import("./commission");
    const firms = await getFirmStore();
    const now = new Date().toISOString();
    firmId = crypto.randomUUID();
    await firms.saveFirm({
      id: firmId,
      name,
      status: "active",
      needsReview: true,
      commissionPercent: DEFAULT_FIRM_COMMISSION_PERCENT,
      gtaNumbers: fwcMatchEnabled() && input.fwcAgentGta?.trim() ? [input.fwcAgentGta.trim()] : [],
      createdAt: now,
      updatedAt: now,
      deactivatedAt: null,
    });
  }
  const agent = {
    id: crypto.randomUUID(),
    name,
    email,
    status: "active" as const,
    invitedAt: null,
    deactivatedAt: null,
    createdAt: new Date().toISOString(),
    fwcAgentGta: fwcMatchEnabled() ? input.fwcAgentGta?.trim() || null : null,
    firmId,
  };
  await db.saveAgent(agent);
  return agent;
}

export async function updateAgent(input: {
  agentId: string;
  name: string;
  email: string;
  fwcAgentGta?: string | null;
  store?: AgentStore;
}) {
  if (!qboSetupEnabled()) {
    throw new AgentError("Permit setup is switched off.");
  }
  const db = input.store ?? (await getAgentStore());
  const agent = await db.getAgent(input.agentId);
  if (!agent) {
    throw new AgentError("Agent not found.");
  }
  const name = input.name.trim();
  const email = normalizeEmail(input.email);
  if (!name || !isPlausibleEmail(email)) {
    throw new AgentError("Enter the agent name and email.");
  }
  const clash = await db.getAgentByEmail(email);
  if (clash && clash.id !== agent.id) {
    throw new AgentError("That email is already used by another agent.");
  }
  if (email !== agent.email) {
    const now = Date.now();
    await db.revokeSessionsForEmail(agent.email, now);
    await db.expireLoginTokensForEmail(agent.email, now);
  }
  const next = {
    ...agent,
    firmId: agent.firmId ?? null,
    name,
    email,
    fwcAgentGta: !fwcMatchEnabled()
      ? (agent.fwcAgentGta ?? null)
      : input.fwcAgentGta === undefined
        ? (agent.fwcAgentGta ?? null)
        : input.fwcAgentGta?.trim() || null,
  };
  await db.saveAgent(next);
  if (fwcMatchEnabled()) {
    const { refreshFwcAlertsForPermit } = await import("../fwc/service");
    for (const permit of await db.listAllPermits()) {
      if (permit.agentId === next.id) {
        await refreshFwcAlertsForPermit(permit.id, { agentStore: db });
      }
    }
  }
  return next;
}

export async function inviteAgent(agentId: string, store?: AgentStore) {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
  const db = store ?? (await getAgentStore());
  const agent = await db.getAgent(agentId);
  if (!agent || agent.status !== "active") {
    throw new AgentError("Agent not found.");
  }
  await requestAgentSignInLink(agent.email, db);
  await db.saveAgent({ ...agent, invitedAt: new Date().toISOString() });
}

export async function deactivateAgent(agentId: string, store?: AgentStore) {
  if (!qboSetupEnabled()) {
    throw new AgentError("Permit setup is switched off.");
  }
  const db = store ?? (await getAgentStore());
  const agent = await db.getAgent(agentId);
  if (!agent) {
    throw new AgentError("Agent not found.");
  }
  const now = Date.now();
  await db.saveAgent({
    ...agent,
    status: "inactive",
    deactivatedAt: new Date().toISOString(),
  });
  await db.revokeSessionsForEmail(agent.email, now);
  await db.expireLoginTokensForEmail(agent.email, now);
}

export async function reactivateAgent(agentId: string, store?: AgentStore) {
  if (!qboSetupEnabled()) {
    throw new AgentError("Permit setup is switched off.");
  }
  const db = store ?? (await getAgentStore());
  const agent = await db.getAgent(agentId);
  if (!agent) {
    throw new AgentError("Agent not found.");
  }
  await db.saveAgent({ ...agent, status: "active", deactivatedAt: null });
}

export async function addPermit(input: {
  engagementId: string;
  permitNumber: string;
  agentId?: string | null;
  agentName?: string;
  agentEmail?: string;
  store?: AgentStore;
}) {
  if (!qboSetupEnabled()) {
    throw new AgentError("Permit setup is switched off.");
  }
  const engagement = await getEngagement(input.engagementId);
  if (!engagement) {
    throw new AgentError("Engagement not found.");
  }
  const permitNumber = input.permitNumber.trim();
  if (!permitNumber) {
    throw new AgentError("Enter a permit number.");
  }
  const db = input.store ?? (await getAgentStore());
  const existing = (await db.listPermits(input.engagementId)).find(
    (row) => row.permitNumber.toLowerCase() === permitNumber.toLowerCase() && row.status === "active",
  );
  if (existing) {
    throw new AgentError("That permit number is already on this engagement.");
  }
  let agent = input.agentId ? await db.getAgent(input.agentId) : null;
  if (!agent && input.agentEmail) {
    const email = normalizeEmail(input.agentEmail);
    agent = await db.getAgentByEmail(email);
    if (!agent) {
      agent = await addAgent({ name: input.agentName ?? "", email, store: db });
    }
  }
  if ((input.agentId || input.agentEmail) && (!agent || agent.status !== "active")) {
    throw new AgentError("Choose an active Canaan agent.");
  }
  const permit: PermitRecord = {
    id: crypto.randomUUID(),
    engagementId: input.engagementId,
    permitNumber,
    agentId: agent?.id ?? null,
    agentName: agent?.name ?? "",
    agentEmail: agent?.email ?? "",
    status: "active",
    invitedAt: null,
    revokedAt: null,
    createdAt: new Date().toISOString(),
  };
  await db.upsertPermit(permit);
  if (fwcMatchEnabled()) {
    const { notePermitAdded } = await import("../fwc/service");
    await notePermitAdded(permit.id);
  }
  return permit;
}

export async function assignPermit(permitId: string, agentId: string | null, store?: AgentStore) {
  if (!qboSetupEnabled()) {
    throw new AgentError("Permit setup is switched off.");
  }
  const db = store ?? (await getAgentStore());
  const permit = await db.getPermit(permitId);
  if (!permit || permit.status !== "active") {
    throw new AgentError("Permit not found.");
  }
  const agent = agentId ? await db.getAgent(agentId) : null;
  if (agentId && (!agent || agent.status !== "active")) {
    throw new AgentError("Choose an active Canaan agent.");
  }
  await db.upsertPermit({
    ...permit,
    agentId: agent?.id ?? null,
    agentName: agent?.name ?? "",
    agentEmail: agent?.email ?? "",
  });
  if (fwcMatchEnabled()) {
    const { refreshFwcAlertsForPermit } = await import("../fwc/service");
    await refreshFwcAlertsForPermit(permitId, { agentStore: db });
  }
}

export async function invitePermit(permitId: string, store?: AgentStore) {
  const db = store ?? (await getAgentStore());
  const permit = await db.getPermit(permitId);
  if (!permit?.agentId) {
    throw new AgentError("Assign this permit to an agent before inviting.");
  }
  await inviteAgent(permit.agentId, db);
}

export async function revokePermit(permitId: string, store?: AgentStore) {
  await assignPermit(permitId, null, store);
}

export async function saveDeliveryOverrides(
  engagementId: string,
  capacityOverride: boolean,
  expirationOverride: boolean,
  store?: AgentStore,
) {
  const db = store ?? (await getAgentStore());
  await db.saveSettings({
    engagementId,
    capacityOverride,
    expirationOverride,
    updatedAt: new Date().toISOString(),
  });
}

export async function submitDelivery(input: {
  email: string;
  permitId: string;
  deliveryDate: string;
  adults: unknown;
  juveniles: unknown;
  note?: string;
  submitNonce: string;
  now?: Date;
  store?: AgentStore;
  http?: QboHttp;
}) {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
  const db = input.store ?? (await getAgentStore());
  const nonce = input.submitNonce.trim();
  if (!nonce) {
    throw new AgentError("Missing delivery nonce.");
  }
  const permit = await requireAgentPermit(input.email, input.permitId, db);
  const existing = await db.getDeliveryByNonce(nonce);
  if (existing) {
    await requireAgentPermit(input.email, input.permitId, db);
    const same =
      existing.permitId === permit.id &&
      existing.deliveryDate === input.deliveryDate &&
      existing.adults === Number(input.adults) &&
      existing.juveniles === Number(input.juveniles);
    if (!same) {
      throw new AgentError("This nonce was already used for a different delivery.");
    }
    return existing;
  }
  const engagement = await getEngagement(permit.engagementId);
  if (!engagement) {
    throw new AgentError("Engagement not found.");
  }
  if (!engagementAcceptsDeliveries(engagement)) {
    throw new AgentError("Deliveries can be recorded only on an executed engagement that is not archived.");
  }
  const adults = parseCount(input.adults, "adults accepted");
  const juveniles = parseCount(input.juveniles, "juveniles accepted");
  if (adults + juveniles === 0) {
    throw new AgentError("Enter at least one adult or juvenile.");
  }
  const settings = await db.getSettings(engagement.id);
  try {
    assertDeliveryDate(input.deliveryDate, {
      now: input.now,
      expiration: engagementExpiration(engagement.effectiveDate),
      expirationOverride: settings.expirationOverride,
    });
  } catch (error) {
    throw new AgentError(error instanceof Error ? error.message : "Enter a valid delivery date.");
  }
  const amounts = snapshotAmounts(adults, juveniles, adultRate(engagement), juvenileRate(engagement));
  const delivery: DeliveryRecord = {
    id: crypto.randomUUID(),
    engagementId: engagement.id,
    permitId: permit.id,
    permitNumber: permit.permitNumber,
    deliveryDate: input.deliveryDate,
    adults,
    juveniles,
    note: input.note?.trim() || null,
    submittedByEmail: input.email,
    submittedByName: (await db.getAgentByEmail(input.email))?.name ?? permit.agentName,
    submittedAt: (input.now ?? new Date()).toISOString(),
    status: "submitted",
    ...amounts,
    submitNonce: nonce,
    invoiceLockOwner: null,
    invoiceLockUntil: null,
    qboRealmId: null,
    invoiceDesired: "create",
    rowVersion: 1,
    invoicePendingRequestId: null,
    invoicePendingBody: null,
    invoicePendingSyncToken: null,
    invoicePendingKind: null,
    invoicePendingRealmId: null,
    invoiceCreateSentAt: null,
    invoiceCreateUnknown: false,
    invoiceSuspectId: null,
    invoiceSuspectDocNumber: null,
    invoiceRequestId: crypto.randomUUID().replace(/-/g, "").slice(0, 50),
    invoiceStatus: "pending",
    invoiceId: null,
    invoiceDocNumber: null,
    invoiceSyncToken: null,
    invoiceEmailStatus: null,
    invoiceBalance: null,
    invoiceTotal: null,
    invoiceUrl: null,
    invoiceError: null,
    invoiceAttempts: 0,
    invoiceNextRetryAt: Date.now(),
    invoiceAlerted: false,
    qboCustomerId: null,
  };
  const inserted = await db.recordDelivery(
    delivery,
    engagement.intake.tortoiseCount,
    settings.capacityOverride,
    input.email,
  );
  if (inserted === "forbidden") {
    throw new AgentError("Permit not found.");
  }
  if (inserted === "capacity") {
    throw new AgentError("This delivery would exceed reserved capacity across all permits on the engagement.");
  }
  if (inserted === "duplicate") {
    const again = await db.getDeliveryByNonce(nonce);
    if (again) {
      return again;
    }
    throw new AgentError("This delivery was already submitted.");
  }
  await db.addAudit({
    id: crypto.randomUUID(),
    deliveryId: delivery.id,
    action: "submitted",
    reason: "Agent recorded delivery",
    actor: permit.agentEmail,
    at: delivery.submittedAt,
    beforeJson: null,
    afterJson: JSON.stringify({ adults, juveniles, deliveryDate: input.deliveryDate }),
  });
  await createInvoiceForDelivery(delivery.id, { store: db, http: input.http, notify: true });
  if (fwcMatchEnabled()) {
    try {
      const { refreshFwcAlertsForPermit } = await import("../fwc/service");
      await refreshFwcAlertsForPermit(permit.id, { agentStore: db });
    } catch (error) {
      console.error("[fwc] alert refresh after delivery failed", error);
    }
  }
  try {
    const { recipientRecordsEnabled } = await import("../feature-flags");
    if (recipientRecordsEnabled()) {
      const { createTransferForDelivery } = await import("../recipient/service");
      await createTransferForDelivery(delivery);
    }
  } catch (error) {
    console.error("[recipient] transfer record after delivery failed", error);
  }
  return (await db.getDelivery(delivery.id)) ?? delivery;
}

function backoffMs(attempts: number) {
  const steps = [15, 30, 60, 120, 240, 480, 1440].map((minutes) => minutes * 60 * 1000);
  return steps[Math.min(Math.max(attempts - 1, 0), steps.length - 1)];
}

const INVOICE_LOCK_TTL_MS = 60_000;

function invoiceIsLiveLocked(invoice: { EmailStatus?: string; Balance?: number; TotalAmt?: number }) {
  const sent = invoice.EmailStatus === "EmailSent";
  const paid =
    typeof invoice.TotalAmt === "number" &&
    typeof invoice.Balance === "number" &&
    invoice.TotalAmt > 0 &&
    invoice.Balance < invoice.TotalAmt;
  return sent || paid;
}

async function ensureAccessToken(store: AgentStore, http: QboHttp) {
  const connection = await store.getQboConnection();
  if (!connection || connection.status !== "connected") {
    throw new Error("QuickBooks is not connected.");
  }
  assertQboEnvironmentMatch(connection.environment);
  const now = Date.now();
  if (connection.accessTokenEnc && connection.accessExpiresAt && connection.accessExpiresAt - 60_000 > now) {
    const token = await decryptAccessToken(connection);
    if (token) {
      return { connection, accessToken: token };
    }
  }
  const owner = crypto.randomUUID();
  const locked = await store.acquireRefreshLock(owner, now, 20_000);
  if (!locked) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const latest = await store.getQboConnection();
    if (latest?.accessTokenEnc && latest.accessExpiresAt && latest.accessExpiresAt > Date.now()) {
      const token = await decryptAccessToken(latest);
      if (token) {
        return { connection: latest, accessToken: token };
      }
    }
    throw new Error("QuickBooks token refresh is busy.");
  }
  try {
    const latest = (await store.getQboConnection()) ?? connection;
    if (latest.accessTokenEnc && latest.accessExpiresAt && latest.accessExpiresAt - 60_000 > Date.now()) {
      const token = await decryptAccessToken(latest);
      if (token) {
        return { connection: latest, accessToken: token };
      }
    }
    const refresh = await decryptRefreshToken(latest);
    const tokens = await refreshAccessToken(refresh, http);
    const next = await connectionFromTokenResponse(tokens, latest.realmId, qboEnvironment(), latest);
    await store.saveQboConnection(next);
    return { connection: next, accessToken: tokens.access_token };
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 400 || status === 401) {
      await store.saveQboConnection({
        ...connection,
        status: "expired",
        lastError: "QuickBooks refresh token expired or was revoked.",
      });
      if (await store.claimAlert("qbo-connection", new Date().toISOString())) {
        await notifyVanProblem(
          "QuickBooks connection needs attention",
          "The QuickBooks connection expired or was revoked. Reconnect it on the admin QuickBooks page.",
        );
      }
    }
    throw error;
  } finally {
    await store.releaseRefreshLock(owner);
  }
}

async function findCustomerByName(
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  displayName: string,
  http: QboHttp,
) {
  const queried = await qboQuery<{
    QueryResponse?: { Customer?: Array<{ Id: string; DisplayName: string; PrimaryEmailAddr?: { Address?: string } }> };
  }>(
    connection,
    accessToken,
    `SELECT * FROM Customer WHERE DisplayName = '${escapeQboQueryValue(displayName)}'`,
    http,
  );
  return queried.QueryResponse?.Customer?.[0] ?? null;
}

async function createMappedCustomer(
  store: AgentStore,
  engagement: Engagement,
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  displayName: string,
  requestId: string,
  http: QboHttp,
  reuseExisting = false,
) {
  const existing = await findCustomerByName(connection, accessToken, displayName, http);
  if (existing) {
    if (!reuseExisting) {
      throw new AgentError(
        "QuickBooks customer match is not certain. Choose the customer or confirm creating a new one in admin.",
      );
    }
    await store.saveCustomer({
      engagementId: engagement.id,
      realmId: connection.realmId,
      customerId: existing.Id,
      displayName: existing.DisplayName,
    });
    return existing.Id;
  }
  try {
    const created = await qboCreateCustomer(
      connection,
      accessToken,
      displayName,
      engagement.intake.buyerEmail || null,
      requestId,
      http,
    );
    await store.saveCustomer({
      engagementId: engagement.id,
      realmId: connection.realmId,
      customerId: created.Id,
      displayName: created.DisplayName,
    });
    return created.Id;
  } catch (error) {
    if (reuseExisting) {
      const again = await findCustomerByName(connection, accessToken, displayName, http);
      if (again) {
        await store.saveCustomer({
          engagementId: engagement.id,
          realmId: connection.realmId,
          customerId: again.Id,
          displayName: again.DisplayName,
        });
        return again.Id;
      }
    }
    throw error;
  }
}

async function matchOrCreateCustomer(
  store: AgentStore,
  engagement: Engagement,
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  http: QboHttp,
) {
  const mapped = await store.getCustomer(engagement.id, connection.realmId);
  if (mapped && mapped.realmId === connection.realmId && mapped.customerId) {
    return mapped.customerId;
  }
  if (mapped?.displayName === "__create_new__") {
    return createMappedCustomer(
      store,
      engagement,
      connection,
      accessToken,
      distinctCustomerDisplayName(engagement.intake.buyerLegalName, engagement.reference),
      `new${engagement.id.replace(/-/g, "").slice(0, 40)}`,
      http,
      true,
    );
  }
  const displayName = sanitizeCustomerDisplayName(
    engagement.intake.buyerLegalName,
    engagement.reference,
  );
  const found = await findCustomerByName(connection, accessToken, displayName, http);
  if (found) {
    const foundEmail = found.PrimaryEmailAddr?.Address?.trim().toLowerCase() ?? "";
    const buyerEmail = engagement.intake.buyerEmail.trim().toLowerCase();
    if (!foundEmail || !buyerEmail || foundEmail !== buyerEmail) {
      throw new AgentError(
        "QuickBooks customer match is not certain. Choose the customer or confirm creating a new one in admin.",
      );
    }
    await store.saveCustomer({
      engagementId: engagement.id,
      realmId: connection.realmId,
      customerId: found.Id,
      displayName: found.DisplayName,
    });
    return found.Id;
  }
  try {
    return await createMappedCustomer(
      store,
      engagement,
      connection,
      accessToken,
      displayName,
      `cust${engagement.id.replace(/-/g, "").slice(0, 40)}`,
      http,
    );
  } catch (error) {
    if (error instanceof AgentError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : "";
    if (/duplicate name/i.test(message)) {
      throw new AgentError(
        "QuickBooks customer match is not certain. Choose the customer or confirm creating a new one in admin.",
      );
    }
    throw error;
  }
}

async function readInvoiceOrMissing(
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  invoiceId: string,
  http: QboHttp,
) {
  try {
    return await qboReadInvoice(connection, accessToken, invoiceId, http);
  } catch (error) {
    if (isQboNotFound(error)) {
      return null;
    }
    throw error;
  }
}

function invoiceRequestIdFor(delivery: DeliveryRecord) {
  if (delivery.rowVersion <= 1) {
    return delivery.invoiceRequestId;
  }
  return `v${delivery.rowVersion}${delivery.invoiceRequestId}`.slice(0, 50);
}

function clearedPending() {
  return {
    invoicePendingRequestId: null,
    invoicePendingBody: null,
    invoicePendingSyncToken: null,
    invoicePendingKind: null,
    invoicePendingRealmId: null,
    invoiceCreateSentAt: null,
    invoiceCreateUnknown: false,
  };
}

// Intuit documents a 45 second request timeout. Wait longer than that after the
// last send before treating an empty search as proof the create never landed.
export const CREATE_SETTLE_MS = 2 * 60 * 1000;
// Search a little before the recorded send time so clock skew cannot hide the invoice.
export const CREATE_TIME_SKEW_MS = 5 * 60 * 1000;
const INVOICE_QUERY_PAGE = 100;

function createDefinitelyRejected(error: unknown) {
  return error instanceof QboRequestError && (error.status === 400 || error.status === 429);
}

function createSettled(delivery: DeliveryRecord, now = Date.now()) {
  if (delivery.invoiceCreateSentAt == null) {
    return true;
  }
  return now - delivery.invoiceCreateSentAt >= CREATE_SETTLE_MS;
}

function correctionDetails(delivery: DeliveryRecord) {
  return `date ${delivery.deliveryDate}, ${delivery.adults} adults at $${delivery.adultRate}, ${delivery.juveniles} juveniles at $${delivery.juvenileRate}, total $${delivery.totalAmount}`;
}

async function markEditedInvoice(
  db: AgentStore,
  delivery: DeliveryRecord,
  lockOwner: string,
  engagement: Engagement,
  invoice: { Id: string; DocNumber?: string },
) {
  const saved = await finishInvoiceWork(db, delivery, lockOwner, {
    ...clearedPending(),
    invoiceDesired: "manual",
    invoiceStatus: "manual",
    invoiceId: invoice.Id,
    invoiceError: "This invoice was edited in QuickBooks. Update it there. The invoice was left unchanged.",
  });
  if (await db.claimAlert(`invoice-manual-${delivery.id}`, new Date().toISOString())) {
    await notifyVanProblem(
      `Handle invoice in QuickBooks — ${engagement.reference}`,
      `Delivery ${delivery.id} was corrected, but invoice ${invoice.DocNumber ?? invoice.Id} was edited in QuickBooks after this site last wrote it. Enter ${correctionDetails(delivery)} in QuickBooks. The invoice was left unchanged.`,
    );
  }
  return saved;
}

async function markSuspiciousInvoice(
  db: AgentStore,
  delivery: DeliveryRecord,
  lockOwner: string,
  engagement: Engagement,
  invoice: { Id: string; DocNumber?: string },
  reason: string,
) {
  const saved = await finishInvoiceWork(db, delivery, lockOwner, {
    ...clearedPending(),
    invoiceDesired: "manual",
    invoiceStatus: "manual",
    invoiceId: null,
    invoiceSuspectId: invoice.Id,
    invoiceSuspectDocNumber: invoice.DocNumber ?? invoice.Id,
    invoiceError: reason,
  });
  if (await db.claimAlert(`invoice-manual-${delivery.id}`, new Date().toISOString())) {
    await notifyVanProblem(
      `Handle invoice in QuickBooks — ${engagement.reference}`,
      `Delivery ${delivery.id} has no proven QuickBooks invoice. Check invoice ${invoice.DocNumber ?? invoice.Id}. ${reason} ${correctionDetails(delivery)}. QuickBooks was left unchanged.`,
    );
  }
  return saved;
}

async function markUnverifiedInvoice(
  db: AgentStore,
  delivery: DeliveryRecord,
  lockOwner: string,
  engagement: Engagement,
  invoice: { Id: string; DocNumber?: string },
  reason: string,
) {
  const saved = await finishInvoiceWork(db, delivery, lockOwner, {
    ...clearedPending(),
    invoiceDesired: "manual",
    invoiceStatus: "manual",
    invoiceId: invoice.Id || delivery.invoiceId,
    invoiceDocNumber: invoice.DocNumber ?? delivery.invoiceDocNumber,
    invoiceError: reason,
  });
  if (await db.claimAlert(`invoice-manual-${delivery.id}`, new Date().toISOString())) {
    await notifyVanProblem(
      `Handle invoice in QuickBooks — ${engagement.reference}`,
      `Delivery ${delivery.id} has invoice ${invoice.DocNumber ?? invoice.Id ?? "unknown"}, but this site could not verify that the invoice is unchanged. ${reason} Enter ${correctionDetails(delivery)} in QuickBooks. The invoice was left unchanged.`,
    );
  }
  return saved;
}

async function markRealmMismatch(
  db: AgentStore,
  delivery: DeliveryRecord,
  lockOwner: string,
  engagement: Engagement | null,
) {
  const saved = await finishInvoiceWork(db, delivery, lockOwner, {
    invoiceDesired: "manual",
    invoiceStatus: "manual",
    invoiceError: "The connected QuickBooks company is not the one that issued this invoice. The invoice was left unchanged.",
  });
  if (engagement && (await db.claimAlert(`invoice-realm-${delivery.id}`, new Date().toISOString()))) {
    await notifyVanProblem(
      `Handle invoice in QuickBooks — ${engagement.reference}`,
      `Delivery ${delivery.id} belongs to a different QuickBooks company than the one now connected. Enter ${correctionDetails(delivery)} in QuickBooks. The invoice was left unchanged.`,
    );
  }
  return saved;
}

function realmMismatch(
  delivery: DeliveryRecord,
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
) {
  return Boolean(delivery.qboRealmId && delivery.qboRealmId !== connection.realmId);
}

async function recoverPendingCreate(
  db: AgentStore,
  delivery: DeliveryRecord,
  lockOwner: string,
  engagement: Engagement,
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  http: QboHttp,
  customerId: string | null,
): Promise<
  | { kind: "ok"; invoice: FoundInvoice; establishedToken: string }
  | { kind: "missing" }
  | { kind: "stopped"; delivery: DeliveryRecord | null }
> {
  if (delivery.invoicePendingRealmId && delivery.invoicePendingRealmId !== connection.realmId) {
    return {
      kind: "stopped",
      delivery: await markRealmMismatch(db, delivery, lockOwner, engagement),
    };
  }
  const searched = await searchCreateInvoices(db, delivery, connection, accessToken, http);
  if (searched.matches.length > 1) {
    return {
      kind: "stopped",
      delivery: await markSuspiciousInvoice(
        db,
        delivery,
        lockOwner,
        engagement,
        searched.matches[0],
        `More than one QuickBooks invoice matches this delivery: ${searched.matches.map((row) => row.DocNumber ?? row.Id).join(", ")}.`,
      ),
    };
  }
  if (searched.matched) {
    if (invoiceMatchesCreate(searched.matched, delivery, customerId)) {
      return { kind: "ok", invoice: searched.matched, establishedToken: searched.matched.SyncToken };
    }
    const emailedOnly =
      searched.matched.EmailStatus === "EmailSent" &&
      invoiceMatchesCreate({ ...searched.matched, SyncToken: "0" }, delivery, customerId);
    return {
      kind: "stopped",
      delivery: await markUnverifiedInvoice(
        db,
        delivery,
        lockOwner,
        engagement,
        searched.matched,
        emailedOnly
          ? "This invoice was already emailed. Update it in QuickBooks."
          : "This invoice was edited in QuickBooks or no longer matches the delivery. Update it there.",
      ),
    };
  }
  const possible = searched.recent.find((invoice) => {
    const sameCustomer = Boolean(customerId && invoice.CustomerRef?.value === customerId);
    const sameTotal =
      invoiceLineTotal(invoice) === delivery.totalAmount ||
      Number(invoice.TotalAmt) === delivery.totalAmount ||
      (delivery.invoicePendingBody
        ? invoiceLineTotal(invoice) ===
          ((JSON.parse(delivery.invoicePendingBody) as { Line?: Array<{ Amount?: number }> }).Line ?? []).reduce(
            (sum, line) => sum + Number(line.Amount || 0),
            0,
          )
        : false);
    return sameCustomer || sameTotal;
  });
  if (possible) {
    return {
      kind: "stopped",
      delivery: await markSuspiciousInvoice(
        db,
        delivery,
        lockOwner,
        engagement,
        possible,
        `A QuickBooks invoice created since this delivery was sent may be unrelated. Check invoice ${possible.DocNumber ?? possible.Id}.`,
      ),
    };
  }
  if (!createSettled(delivery)) {
    throw new Error("Waiting for QuickBooks to finish the earlier invoice create.");
  }
  return { kind: "missing" };
}

async function replayPendingWrite(
  db: AgentStore,
  delivery: DeliveryRecord,
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  http: QboHttp,
) {
  if (!delivery.invoicePendingRequestId || !delivery.invoicePendingBody || !delivery.invoicePendingKind) {
    return null;
  }
  const body = JSON.parse(delivery.invoicePendingBody) as Record<string, unknown>;
  if (delivery.invoicePendingKind === "void") {
    return qboVoidInvoice(
      connection,
      accessToken,
      { Id: String(body.Id), SyncToken: String(body.SyncToken) },
      delivery.invoicePendingRequestId,
      http,
    );
  }
  return qboCreateInvoice(connection, accessToken, body, delivery.invoicePendingRequestId, http);
}

async function noteInvoiceTax(
  store: AgentStore,
  delivery: DeliveryRecord,
  engagement: Engagement,
  invoice: { TotalAmt?: number; DocNumber?: string; Id: string; TxnTaxDetail?: { TotalTax?: number } },
) {
  if (!(Number(invoice.TxnTaxDetail?.TotalTax) > 0)) {
    return;
  }
  if (invoice.TotalAmt == null || Number(invoice.TotalAmt) === delivery.totalAmount) {
    return;
  }
  if (await store.claimAlert(`invoice-tax-${delivery.id}`, new Date().toISOString())) {
    await notifyVanProblem(
      `QuickBooks invoice total includes tax — ${engagement.reference}`,
      `Invoice ${invoice.DocNumber ?? invoice.Id} total is $${Number(invoice.TotalAmt).toLocaleString("en-US")}, which differs from the delivery line total $${delivery.totalAmount.toLocaleString("en-US")}. QuickBooks may have added sales tax. The invoice lines were left as recorded.`,
    );
  }
}

function invoiceDocNumber(delivery: DeliveryRecord) {
  return `CP${delivery.id.replace(/-/g, "").slice(0, 12)}`.slice(0, 21);
}

function invoicePayload(
  delivery: DeliveryRecord,
  engagement: Engagement,
  customerId: string,
  itemId: string,
  itemName: string | null,
) {
  const lines = [];
  if (delivery.adults > 0) {
    lines.push({
      DetailType: "SalesItemLineDetail",
      Amount: delivery.adultAmount,
      Description: `Adult gopher tortoises accepted — permit ${delivery.permitNumber} — ${engagement.reference}`,
      SalesItemLineDetail: {
        ItemRef: { value: itemId, name: itemName ?? undefined },
        Qty: delivery.adults,
        UnitPrice: delivery.adultRate,
      },
    });
  }
  if (delivery.juveniles > 0) {
    lines.push({
      DetailType: "SalesItemLineDetail",
      Amount: delivery.juvenileAmount,
      Description: `Juvenile gopher tortoises accepted — permit ${delivery.permitNumber} — ${engagement.reference}`,
      SalesItemLineDetail: {
        ItemRef: { value: itemId, name: itemName ?? undefined },
        Qty: delivery.juveniles,
        UnitPrice: delivery.juvenileRate,
      },
    });
  }
  return {
    DocNumber: invoiceDocNumber(delivery),
    TxnDate: delivery.deliveryDate,
    PrivateNote: `Canaan Preserve ${engagement.reference} permit ${delivery.permitNumber} delivery ${delivery.id}`,
    CustomerRef: { value: customerId },
    EmailStatus: "NotSet",
    Line: lines,
  };
}

async function findInvoiceByDocNumber(
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  docNumber: string,
  http: QboHttp,
) {
  const queried = await qboQuery<{ QueryResponse?: { Invoice?: Array<{ Id: string; SyncToken: string; DocNumber?: string; EmailStatus?: string; Balance?: number; TotalAmt?: number; TxnDate?: string; PrivateNote?: string; Line?: Array<{ Amount?: number; DetailType?: string; SalesItemLineDetail?: { Qty?: number; UnitPrice?: number } }> }> } }>(
    connection,
    accessToken,
    `SELECT * FROM Invoice WHERE DocNumber = '${docNumber}'`,
    http,
  );
  return queried.QueryResponse?.Invoice?.[0] ?? null;
}

type FoundInvoice = {
  Id: string;
  SyncToken: string;
  DocNumber?: string;
  EmailStatus?: string;
  Balance?: number;
  TotalAmt?: number;
  PrivateNote?: string;
  CustomerRef?: { value: string };
  Line?: Array<{ Amount?: number; DetailType?: string; SalesItemLineDetail?: { Qty?: number; UnitPrice?: number } }>;
  TxnTaxDetail?: { TotalTax?: number };
  MetaData?: { CreateTime?: string };
};

async function queryInvoices(
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  where: string,
  http: QboHttp,
) {
  const invoices: FoundInvoice[] = [];
  let start = 1;
  for (;;) {
    const queried = await qboQuery<{ QueryResponse?: { Invoice?: FoundInvoice[] } }>(
      connection,
      accessToken,
      `SELECT * FROM Invoice WHERE ${where} STARTPOSITION ${start} MAXRESULTS ${INVOICE_QUERY_PAGE}`,
      http,
    );
    const page = queried.QueryResponse?.Invoice ?? [];
    invoices.push(...page);
    if (page.length < INVOICE_QUERY_PAGE) {
      return invoices;
    }
    start += INVOICE_QUERY_PAGE;
    if (start > 10000) {
      throw new Error("QuickBooks invoice search did not finish.");
    }
  }
}

function invoiceLineTotal(invoice: FoundInvoice) {
  return (invoice.Line ?? [])
    .filter((line) => line.DetailType !== "SubTotalLineDetail")
    .reduce((sum, line) => sum + Number(line.Amount || 0), 0);
}

function invoiceMatchesCreate(
  invoice: FoundInvoice,
  delivery: DeliveryRecord,
  customerId: string | null,
) {
  let expectedTotal = delivery.totalAmount;
  let expectedCustomer = customerId;
  if (delivery.invoicePendingBody) {
    const body = JSON.parse(delivery.invoicePendingBody) as {
      CustomerRef?: { value?: string };
      Line?: Array<{ Amount?: number }>;
    };
    expectedTotal = (body.Line ?? []).reduce((sum, line) => sum + Number(line.Amount || 0), 0);
    expectedCustomer = body.CustomerRef?.value ?? customerId;
  }
  const customerOk = !expectedCustomer || invoice.CustomerRef?.value === expectedCustomer;
  const amountOk = invoiceLineTotal(invoice) === expectedTotal;
  return invoice.SyncToken === "0" && customerOk && amountOk;
}

async function linkedInvoiceIds(db: AgentStore, delivery: DeliveryRecord) {
  const rows = await db.listDeliveries(delivery.engagementId);
  return new Set(rows.filter((row) => row.id !== delivery.id && row.invoiceId).map((row) => row.invoiceId as string));
}

async function searchCreateInvoices(
  db: AgentStore,
  delivery: DeliveryRecord,
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  http: QboHttp,
) {
  const docNumber = invoiceDocNumber(delivery);
  const byNumber = await queryInvoices(
    connection,
    accessToken,
    `DocNumber = '${escapeQboQueryValue(docNumber)}'`,
    http,
  );
  const sentAt = delivery.invoiceCreateSentAt ?? Date.now();
  const since = new Date(sentAt - CREATE_TIME_SKEW_MS).toISOString();
  const recent = await queryInvoices(
    connection,
    accessToken,
    `MetaData.CreateTime >= '${since}'`,
    http,
  );
  const linked = await linkedInvoiceIds(db, delivery);
  const unlinked = recent.filter((invoice) => {
    if (linked.has(invoice.Id)) {
      return false;
    }
    const note = invoice.PrivateNote ?? "";
    return !note.includes(" delivery ") || note.includes(delivery.id);
  });
  const byNote = unlinked.filter((invoice) => (invoice.PrivateNote ?? "").includes(delivery.id));
  const matches = [...byNumber, ...byNote].filter(
    (invoice, index, rows) => rows.findIndex((row) => row.Id === invoice.Id) === index,
  );
  return {
    matched: matches.length === 1 ? matches[0] : null,
    matches,
    recent: unlinked,
  };
}

async function findExistingDeliveryInvoice(
  delivery: DeliveryRecord,
  connection: Awaited<ReturnType<typeof ensureAccessToken>>["connection"],
  accessToken: string,
  http: QboHttp,
  store?: AgentStore,
) {
  if (delivery.invoiceId && !realmMismatch(delivery, connection)) {
    const byId = await readInvoiceOrMissing(connection, accessToken, delivery.invoiceId, http);
    if (byId) {
      return byId;
    }
  }
  if (store) {
    const searched = await searchCreateInvoices(store, delivery, connection, accessToken, http);
    return searched.matches.length === 1 ? searched.matched : null;
  }
  return findInvoiceByDocNumber(connection, accessToken, invoiceDocNumber(delivery), http);
}

async function markUnknownCreateManual(
  db: AgentStore,
  delivery: DeliveryRecord,
  lockOwner: string,
  engagement: Engagement,
  invoice: { Id: string; DocNumber?: string } | null,
) {
  const docNumber = invoiceDocNumber(delivery);
  return markUnverifiedInvoice(
    db,
    delivery,
    lockOwner,
    engagement,
    invoice ?? { Id: delivery.invoiceId ?? "", DocNumber: docNumber },
    invoice
      ? `Check QuickBooks invoice ${invoice.DocNumber ?? invoice.Id} for this delivery.`
      : `No QuickBooks invoice was found for invoice number ${docNumber}.`,
  );
}

export async function createInvoiceForDelivery(
  deliveryId: string,
  options?: { store?: AgentStore; http?: QboHttp; notify?: boolean; force?: boolean },
): Promise<DeliveryRecord | null> {
  if (!agentPortalEnabled()) {
    return null;
  }
  const db = options?.store ?? (await getAgentStore());
  const http = options?.http ?? defaultQboHttp();
  const lockOwner = crypto.randomUUID();
  const claimed = await db.claimInvoiceWork(deliveryId, Date.now(), lockOwner, INVOICE_LOCK_TTL_MS);
  if (!claimed) {
    return db.getDelivery(deliveryId);
  }
  const delivery = claimed;
  if (delivery.invoiceDesired === "void" || delivery.status === "voided") {
    return settleVoidInvoice(delivery, lockOwner, { store: db, http });
  }
  if (delivery.invoiceDesired === "update") {
    return settleUpdatedInvoice(delivery, lockOwner, { store: db, http });
  }
  const engagement = await getEngagement(delivery.engagementId);
  if (!engagement) {
    await db.releaseInvoiceLock(delivery.id, lockOwner);
    return delivery;
  }
  try {
    const { connection, accessToken } = await ensureAccessToken(db, http);
    if (!connection.incomeItemId) {
      throw new Error("Choose a QuickBooks income item before invoices can be created.");
    }
    const customerId = await matchOrCreateCustomer(db, engagement, connection, accessToken, http);
    const docNumber = invoiceDocNumber(delivery);
    if (
      (realmMismatch(delivery, connection) && (delivery.invoiceId || delivery.invoicePendingKind === "create")) ||
      (delivery.invoicePendingRealmId && delivery.invoicePendingRealmId !== connection.realmId)
    ) {
      return markRealmMismatch(db, delivery, lockOwner, engagement);
    }
    let invoice: {
      Id: string;
      SyncToken: string;
      DocNumber?: string;
      EmailStatus?: string;
      Balance?: number;
      TotalAmt?: number;
      TxnTaxDetail?: { TotalTax?: number };
    } | null = null;
    let establishedToken: string | null = null;
    if (delivery.invoicePendingKind === "create" && delivery.invoicePendingRequestId && delivery.invoicePendingBody) {
      const recovered = await recoverPendingCreate(db, delivery, lockOwner, engagement, connection, accessToken, http, customerId);
      if (recovered.kind === "stopped") {
        return recovered.delivery;
      }
      if (recovered.kind === "ok") {
        invoice = recovered.invoice;
        establishedToken = recovered.establishedToken;
      }
    } else {
      invoice =
        delivery.invoiceId && (!delivery.qboRealmId || delivery.qboRealmId === connection.realmId)
          ? await readInvoiceOrMissing(connection, accessToken, delivery.invoiceId, http)
          : await findInvoiceByDocNumber(connection, accessToken, docNumber, http);
      if (!invoice && delivery.invoiceId) {
        invoice = await findInvoiceByDocNumber(connection, accessToken, docNumber, http);
      }
      if (invoice) {
        if (!delivery.invoiceSyncToken) {
          return markUnverifiedInvoice(
            db,
            delivery,
            lockOwner,
            engagement,
            invoice,
            "This invoice has no stored SyncToken, so it was left unchanged.",
          );
        }
        if (invoice.SyncToken !== delivery.invoiceSyncToken) {
          return markEditedInvoice(db, delivery, lockOwner, engagement, invoice);
        }
        establishedToken = delivery.invoiceSyncToken;
      }
    }
    if (!invoice) {
      const payload = invoicePayload(delivery, engagement, customerId, connection.incomeItemId, connection.incomeItemName);
      const requestId = delivery.invoicePendingRequestId ?? delivery.invoiceRequestId;
      const sentAt = delivery.invoiceCreateSentAt ?? Date.now();
      await db.savePendingWrite(delivery.id, {
        requestId,
        body: JSON.stringify(payload),
        syncToken: null,
        kind: "create",
        realmId: connection.realmId,
        sentAt,
        unknown: true,
      });
      delivery.invoicePendingRequestId = requestId;
      delivery.invoicePendingBody = JSON.stringify(payload);
      delivery.invoicePendingSyncToken = null;
      delivery.invoicePendingKind = "create";
      delivery.invoicePendingRealmId = connection.realmId;
      delivery.invoiceCreateSentAt = sentAt;
      delivery.invoiceCreateUnknown = true;
      try {
        invoice = await qboCreateInvoice(connection, accessToken, payload, requestId, http);
        establishedToken = invoice.SyncToken;
      } catch (error) {
        if (createDefinitelyRejected(error)) {
          await db.savePendingWrite(delivery.id, {
            requestId,
            body: JSON.stringify(payload),
            syncToken: null,
            kind: "create",
            realmId: connection.realmId,
            sentAt,
            unknown: false,
          });
          delivery.invoiceCreateUnknown = false;
        }
        const recovered = await recoverPendingCreate(db, delivery, lockOwner, engagement, connection, accessToken, http, customerId);
        if (recovered.kind === "stopped") {
          return recovered.delivery;
        }
        if (recovered.kind !== "ok") {
          throw error;
        }
        invoice = recovered.invoice;
        establishedToken = recovered.establishedToken;
      }
    }
    if (!invoice || !establishedToken) {
      return markUnverifiedInvoice(
        db,
        delivery,
        lockOwner,
        engagement,
        invoice ?? { Id: delivery.invoiceId ?? "", DocNumber: docNumber },
        "This site could not establish the invoice SyncToken from its own create, so the invoice was left unchanged.",
      );
    }
    const next: DeliveryRecord = {
      ...delivery,
      invoiceStatus: "created",
      invoiceId: invoice.Id,
      invoiceDocNumber: invoice.DocNumber ?? docNumber,
      invoiceSuspectId: null,
      invoiceSuspectDocNumber: null,
      invoiceSyncToken: establishedToken,
      invoiceEmailStatus: invoice.EmailStatus ?? "NotSet",
      invoiceBalance: invoice.Balance ?? delivery.totalAmount,
      invoiceTotal: invoice.TotalAmt ?? delivery.totalAmount,
      invoiceUrl: invoiceUrlFor(invoice.Id),
      invoiceError: null,
      invoiceAttempts: delivery.invoiceAttempts + 1,
      invoiceNextRetryAt: null,
      qboCustomerId: customerId,
      qboRealmId: connection.realmId,
      ...clearedPending(),
    };
    const latest = await db.getDelivery(delivery.id);
    if (!latest || latest.rowVersion !== delivery.rowVersion || latest.status === "voided" || latest.invoiceDesired !== "create") {
      await db.rememberInvoice(delivery.id, {
        invoiceId: invoice.Id,
        docNumber: invoice.DocNumber ?? docNumber,
        syncToken: establishedToken,
        realmId: connection.realmId,
      });
      return settleInvoice(delivery.id, { store: db, http, notify: options?.notify });
    }
    next.invoiceDesired = "none";
    next.rowVersion = latest.rowVersion;
    const saved = await db.saveInvoiceResult(next, lockOwner);
    if (!saved) {
      await db.rememberInvoice(delivery.id, {
        invoiceId: invoice.Id,
        docNumber: invoice.DocNumber ?? docNumber,
        syncToken: establishedToken,
        realmId: connection.realmId,
      });
      return db.getDelivery(delivery.id);
    }
    await db.clearAlert(`invoice-${delivery.id}`);
    await noteInvoiceTax(db, delivery, engagement, invoice);
    if (options?.notify !== false) {
      await notifyVanInvoiceReady({
        reference: engagement.reference,
        engagementId: engagement.id,
        permitNumber: delivery.permitNumber,
        adults: delivery.adults,
        juveniles: delivery.juveniles,
        total: next.invoiceTotal ?? delivery.totalAmount,
        invoiceUrl: next.invoiceUrl,
        invoiceNumber: next.invoiceDocNumber,
      });
    }
    return next;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invoice creation failed.";
    const attempts = delivery.invoiceAttempts + 1;
    const failed: DeliveryRecord = {
      ...delivery,
      invoiceStatus: "failed",
      invoiceError: message.slice(0, 300),
      invoiceAttempts: attempts,
      invoiceNextRetryAt: Date.now() + (attempts === 1 ? CREATE_SETTLE_MS : backoffMs(attempts)),
    };
    const saved = await db.saveInvoiceResult(failed, lockOwner);
    if (!saved) {
      await db.releaseInvoiceLock(delivery.id, lockOwner);
      return db.getDelivery(delivery.id);
    }
    if (
      !/Waiting for QuickBooks to finish/.test(message) &&
      (await db.claimAlert(`invoice-${delivery.id}`, new Date().toISOString()))
    ) {
      await notifyVanProblem(
        `Invoice creation failed — ${engagement.reference}`,
        `Delivery ${delivery.id} was saved, but the QuickBooks invoice was not created: ${message.slice(0, 200)}`,
      );
    }
    return (await db.getDelivery(delivery.id)) ?? failed;
  }
}

async function settleInvoice(
  deliveryId: string,
  options?: { store?: AgentStore; http?: QboHttp; notify?: boolean },
): Promise<DeliveryRecord | null> {
  return createInvoiceForDelivery(deliveryId, options);
}

async function finishInvoiceWork(
  db: AgentStore,
  delivery: DeliveryRecord,
  lockOwner: string,
  patch: Partial<DeliveryRecord>,
) {
  const saved = await db.saveInvoiceResult({ ...delivery, ...patch }, lockOwner);
  if (!saved) {
    await db.releaseInvoiceLock(delivery.id, lockOwner);
  }
  return db.getDelivery(delivery.id);
}

async function settleVoidInvoice(
  delivery: DeliveryRecord,
  lockOwner: string,
  options: { store: AgentStore; http?: QboHttp },
): Promise<DeliveryRecord | null> {
  const db = options.store;
  const http = options.http ?? defaultQboHttp();
  const engagement = await getEngagement(delivery.engagementId);
  try {
    const { connection, accessToken } = await ensureAccessToken(db, http);
    if (realmMismatch(delivery, connection) && delivery.invoiceId) {
      return markRealmMismatch(db, delivery, lockOwner, engagement);
    }
    let invoice = await findExistingDeliveryInvoice(delivery, connection, accessToken, http, db);
    if (!invoice && delivery.invoicePendingKind === "create" && engagement) {
      const customerId = delivery.qboCustomerId;
      const recovered = await recoverPendingCreate(db, delivery, lockOwner, engagement, connection, accessToken, http, customerId);
      if (recovered.kind === "stopped") {
        if (engagement && (await db.claimAlert(`invoice-void-unconfirmed-${delivery.id}`, new Date().toISOString()))) {
          await notifyVanProblem(
            `Void did not reach QuickBooks — ${engagement.reference}`,
            `Delivery ${delivery.id} was voided, but the invoice could not be confirmed in QuickBooks. Look for invoice number ${invoiceDocNumber(delivery)} or a recent invoice for this customer. ${correctionDetails(delivery)}.`,
          );
        }
        return recovered.delivery;
      }
      if (recovered.kind === "ok") {
        invoice = recovered.invoice;
      }
    }
    if (!invoice) {
      if (delivery.invoiceCreateUnknown && !createSettled(delivery)) {
        throw new Error("Waiting for QuickBooks to finish the earlier invoice create.");
      }
      if (delivery.invoiceSuspectId || delivery.invoiceSuspectDocNumber) {
        const saved = await finishInvoiceWork(db, delivery, lockOwner, {
          invoiceDesired: "manual",
          invoiceStatus: "manual",
          invoiceError: `Void did not reach QuickBooks. Check invoice ${delivery.invoiceSuspectDocNumber ?? delivery.invoiceSuspectId}.`,
        });
        if (engagement && (await db.claimAlert(`invoice-void-unconfirmed-${delivery.id}`, new Date().toISOString()))) {
          await notifyVanProblem(
            `Void did not reach QuickBooks — ${engagement.reference}`,
            `Delivery ${delivery.id} was voided, but no proven invoice was found. Check invoice ${delivery.invoiceSuspectDocNumber ?? delivery.invoiceSuspectId}. ${correctionDetails(delivery)}. QuickBooks was left unchanged.`,
          );
        }
        return saved;
      }
      return await finishInvoiceWork(db, delivery, lockOwner, {
        invoiceDesired: "none",
        invoiceStatus: "voided",
        invoiceError: null,
      });
    }
    if (invoice.TotalAmt === 0) {
      return await finishInvoiceWork(db, delivery, lockOwner, {
        invoiceDesired: "none",
        invoiceStatus: "voided",
        invoiceId: invoice.Id,
        invoiceSyncToken: invoice.SyncToken,
        invoiceError: null,
      });
    }
    if (invoiceIsLiveLocked(invoice)) {
      const saved = await finishInvoiceWork(db, delivery, lockOwner, {
        invoiceDesired: "manual",
        invoiceStatus: "manual",
        invoiceId: invoice.Id,
        invoiceError: "This invoice was already sent or paid. Void it in QuickBooks.",
      });
      if (engagement && (await db.claimAlert(`invoice-void-manual-${delivery.id}`, new Date().toISOString()))) {
        await notifyVanProblem(
          `Handle invoice in QuickBooks — ${engagement.reference}`,
          `Delivery ${delivery.id} was voided, but invoice ${invoice.DocNumber ?? invoice.Id} was already emailed or paid. Void or credit it in QuickBooks. ${correctionDetails(delivery)}. The invoice was left unchanged.`,
        );
      }
      return saved;
    }
    const voidBody = { Id: invoice.Id, SyncToken: invoice.SyncToken };
    const voidRequestId =
      delivery.invoicePendingKind === "void" && delivery.invoicePendingRequestId
        ? delivery.invoicePendingRequestId
        : `void${delivery.id.replace(/-/g, "").slice(0, 40)}`;
    await db.savePendingWrite(delivery.id, {
      requestId: voidRequestId,
      body: JSON.stringify(voidBody),
      syncToken: invoice.SyncToken,
      kind: "void",
    });
    delivery.invoicePendingRequestId = voidRequestId;
    delivery.invoicePendingBody = JSON.stringify(voidBody);
    delivery.invoicePendingSyncToken = invoice.SyncToken;
    delivery.invoicePendingKind = "void";
    let voided;
    try {
      voided = await qboVoidInvoice(connection, accessToken, voidBody, voidRequestId, http);
    } catch (error) {
      if (!isQboStale(error)) {
        throw error;
      }
      const latestInvoice = await readInvoiceOrMissing(connection, accessToken, invoice.Id, http);
      if (!latestInvoice || latestInvoice.TotalAmt === 0) {
        return await finishInvoiceWork(db, delivery, lockOwner, {
          ...clearedPending(),
          invoiceDesired: "none",
          invoiceStatus: "voided",
          invoiceId: invoice.Id,
          invoiceSyncToken: latestInvoice?.SyncToken ?? invoice.SyncToken,
          invoiceError: null,
        });
      }
      if (invoiceIsLiveLocked(latestInvoice)) {
        const saved = await finishInvoiceWork(db, delivery, lockOwner, {
          ...clearedPending(),
          invoiceDesired: "manual",
          invoiceStatus: "manual",
          invoiceId: latestInvoice.Id,
          invoiceError: "This invoice was already sent or paid. Void it in QuickBooks.",
        });
        if (engagement && (await db.claimAlert(`invoice-void-manual-${delivery.id}`, new Date().toISOString()))) {
          await notifyVanProblem(
            `Handle invoice in QuickBooks — ${engagement.reference}`,
            `Delivery ${delivery.id} was voided, but invoice ${latestInvoice.DocNumber ?? latestInvoice.Id} was already emailed or paid. Void or credit it in QuickBooks. ${correctionDetails(delivery)}. The invoice was left unchanged.`,
          );
        }
        return saved;
      }
      const retryBody = { Id: latestInvoice.Id, SyncToken: latestInvoice.SyncToken };
      await db.savePendingWrite(delivery.id, {
        requestId: `${voidRequestId}r`.slice(0, 50),
        body: JSON.stringify(retryBody),
        syncToken: latestInvoice.SyncToken,
        kind: "void",
      });
      voided = await qboVoidInvoice(connection, accessToken, retryBody, `${voidRequestId}r`.slice(0, 50), http);
    }
    return await finishInvoiceWork(db, delivery, lockOwner, {
      ...clearedPending(),
      invoiceDesired: "none",
      invoiceStatus: "voided",
      invoiceId: voided.Id,
      invoiceSyncToken: voided.SyncToken,
      invoiceError: null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to void QuickBooks invoice.";
    const failed = await finishInvoiceWork(db, delivery, lockOwner, {
      invoiceStatus: "failed",
      invoiceError: message.slice(0, 300),
      invoiceNextRetryAt: Date.now() + backoffMs(1),
    });
    if (
      engagement &&
      !/Waiting for QuickBooks to finish/.test(message) &&
      (await db.claimAlert(`invoice-void-unconfirmed-${delivery.id}`, new Date().toISOString()))
    ) {
      await notifyVanProblem(
        `Void did not reach QuickBooks — ${engagement.reference}`,
        `Delivery ${delivery.id} was voided, but the void did not reach QuickBooks. Look for invoice number ${invoiceDocNumber(delivery)} or a recent invoice for this customer. ${correctionDetails(delivery)}. ${message.slice(0, 200)}`,
      );
    }
    return failed;
  }
}

async function settleUpdatedInvoice(
  delivery: DeliveryRecord,
  lockOwner: string,
  options: { store: AgentStore; http?: QboHttp },
): Promise<DeliveryRecord | null> {
  const db = options.store;
  const http = options.http ?? defaultQboHttp();
  const engagement = await getEngagement(delivery.engagementId);
  if (!engagement) {
    await db.releaseInvoiceLock(delivery.id, lockOwner);
    return delivery;
  }
  try {
    const { connection, accessToken } = await ensureAccessToken(db, http);
    if (realmMismatch(delivery, connection) && delivery.invoiceId) {
      return markRealmMismatch(db, delivery, lockOwner, engagement);
    }
    if (!connection.incomeItemId) {
      throw new Error("Choose a QuickBooks income item before invoices can be created.");
    }
    const customerId =
      delivery.qboCustomerId && delivery.qboRealmId === connection.realmId
        ? delivery.qboCustomerId
        : await matchOrCreateCustomer(db, engagement, connection, accessToken, http);
    const docNumber = invoiceDocNumber(delivery);
    if (delivery.invoicePendingKind === "create" && delivery.invoicePendingRequestId) {
      const recovered = await recoverPendingCreate(
        db,
        delivery,
        lockOwner,
        engagement,
        connection,
        accessToken,
        http,
        delivery.qboCustomerId,
      );
      if (recovered.kind === "stopped") {
        return recovered.delivery;
      }
      if (recovered.kind === "ok") {
        delivery.invoiceId = recovered.invoice.Id;
        delivery.invoiceSyncToken = recovered.establishedToken;
        delivery.invoicePendingRequestId = null;
        delivery.invoicePendingBody = null;
        delivery.invoicePendingSyncToken = null;
        delivery.invoicePendingKind = null;
      }
    } else if (delivery.invoicePendingRequestId) {
      try {
        const replayed = await replayPendingWrite(db, delivery, connection, accessToken, http);
        if (replayed) {
          delivery.invoiceId = replayed.Id;
          delivery.invoiceSyncToken = replayed.SyncToken;
          delivery.invoicePendingRequestId = null;
          delivery.invoicePendingBody = null;
          delivery.invoicePendingSyncToken = null;
          delivery.invoicePendingKind = null;
        }
      } catch (error) {
        if (isQboStale(error)) {
          const current = delivery.invoiceId
            ? await readInvoiceOrMissing(connection, accessToken, delivery.invoiceId, http)
            : await findInvoiceByDocNumber(connection, accessToken, docNumber, http);
          return markEditedInvoice(db, delivery, lockOwner, engagement, current ?? { Id: delivery.invoiceId ?? "", DocNumber: docNumber });
        }
        throw error;
      }
    }
    let invoice = await findExistingDeliveryInvoice(delivery, connection, accessToken, http, db);
    if (!invoice && delivery.invoiceSuspectId) {
      return markSuspiciousInvoice(
        db,
        delivery,
        lockOwner,
        engagement,
        {
          Id: delivery.invoiceSuspectId ?? "",
          DocNumber: delivery.invoiceSuspectDocNumber ?? invoiceDocNumber(delivery),
        },
        "No proven invoice was found for this correction.",
      );
    }
    if (!invoice) {
      const payload = invoicePayload(delivery, engagement, customerId, connection.incomeItemId, connection.incomeItemName);
      const requestId = invoiceRequestIdFor(delivery);
      await db.savePendingWrite(delivery.id, {
        requestId,
        body: JSON.stringify(payload),
        syncToken: null,
        kind: "create",
        realmId: connection.realmId,
        sentAt: Date.now(),
        unknown: true,
      });
      invoice = await qboCreateInvoice(connection, accessToken, payload, requestId, http);
    } else if (invoiceIsLiveLocked(invoice)) {
      const saved = await finishInvoiceWork(db, delivery, lockOwner, {
        invoiceDesired: "manual",
        invoiceStatus: "manual",
        invoiceError: "This invoice was already sent or paid. Update it in QuickBooks.",
      });
      if (await db.claimAlert(`invoice-manual-${delivery.id}`, new Date().toISOString())) {
        await notifyVanProblem(
          `Handle invoice in QuickBooks — ${engagement.reference}`,
          `Delivery ${delivery.id} was corrected, but invoice ${invoice.DocNumber ?? invoice.Id} was already emailed or paid. Enter ${correctionDetails(delivery)} in QuickBooks. The invoice was left unchanged.`,
        );
      }
      return saved;
    } else if (!delivery.invoiceSyncToken) {
      return markUnverifiedInvoice(
        db,
        delivery,
        lockOwner,
        engagement,
        invoice,
        "This invoice has no stored SyncToken, so it was left unchanged.",
      );
    } else if (invoice.EmailStatus === "EmailSent") {
      const saved = await finishInvoiceWork(db, delivery, lockOwner, {
        invoiceDesired: "manual",
        invoiceStatus: "manual",
        invoiceId: invoice.Id,
        invoiceError: "This invoice was already emailed. Update it in QuickBooks.",
      });
      if (await db.claimAlert(`invoice-manual-${delivery.id}`, new Date().toISOString())) {
        await notifyVanProblem(
          `Handle invoice in QuickBooks — ${engagement.reference}`,
          `Delivery ${delivery.id} was corrected, but invoice ${invoice.DocNumber ?? invoice.Id} was already emailed. Enter ${correctionDetails(delivery)} in QuickBooks. The invoice was left unchanged.`,
        );
      }
      return saved;
    } else if (invoice.SyncToken !== delivery.invoiceSyncToken) {
      return markEditedInvoice(db, delivery, lockOwner, engagement, invoice);
    } else {
      const payload = {
        ...invoicePayload(delivery, engagement, customerId, connection.incomeItemId, connection.incomeItemName),
        Id: invoice.Id,
        SyncToken: invoice.SyncToken,
        sparse: true,
      };
      const requestId = `upd${delivery.id.replace(/-/g, "").slice(0, 40)}${delivery.rowVersion}`.slice(0, 50);
      await db.savePendingWrite(delivery.id, {
        requestId,
        body: JSON.stringify(payload),
        syncToken: invoice.SyncToken,
        kind: "update",
      });
      delivery.invoicePendingRequestId = requestId;
      delivery.invoicePendingBody = JSON.stringify(payload);
      delivery.invoicePendingSyncToken = invoice.SyncToken;
      delivery.invoicePendingKind = "update";
      try {
        invoice = await qboUpdateInvoice(connection, accessToken, payload, requestId, http);
      } catch (error) {
        if (isQboStale(error)) {
          return markEditedInvoice(db, delivery, lockOwner, engagement, invoice);
        }
        throw error;
      }
    }
    await noteInvoiceTax(db, delivery, engagement, invoice);
    const latest = await db.getDelivery(delivery.id);
    if (!latest || latest.rowVersion !== delivery.rowVersion || latest.status === "voided") {
      await db.rememberInvoice(delivery.id, {
        invoiceId: invoice.Id,
        docNumber: invoice.DocNumber ?? docNumber,
        syncToken: invoice.SyncToken,
        realmId: connection.realmId,
      });
      return settleInvoice(delivery.id, { store: db, http, notify: false });
    }
    return await finishInvoiceWork(db, delivery, lockOwner, {
      ...clearedPending(),
      invoiceDesired: "none",
      invoiceStatus: "created",
      invoiceId: invoice.Id,
      invoiceDocNumber: invoice.DocNumber ?? docNumber,
      invoiceSyncToken: invoice.SyncToken,
      invoiceTotal: invoice.TotalAmt ?? delivery.totalAmount,
      invoiceBalance: invoice.Balance ?? delivery.totalAmount,
      qboCustomerId: customerId,
      qboRealmId: connection.realmId,
      invoiceError: null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to update QuickBooks.";
    const failed = await finishInvoiceWork(db, delivery, lockOwner, {
      invoiceStatus: "failed",
      invoiceError: message.slice(0, 300),
      invoiceNextRetryAt: Date.now() + backoffMs(1),
    });
    if (
      !/Waiting for QuickBooks to finish/.test(message) &&
      (await db.claimAlert(`invoice-change-${delivery.id}`, new Date().toISOString()))
    ) {
      await notifyVanProblem(
        `Invoice update failed — ${engagement.reference}`,
        `Delivery ${delivery.id} was corrected, but QuickBooks could not be updated: ${message.slice(0, 200)}`,
      );
    }
    return failed;
  }
}

export async function retryInvoiceNow(
  deliveryId: string,
  options?: { store?: AgentStore; http?: QboHttp },
) {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
  const db = options?.store ?? (await getAgentStore());
  const current = await db.getDelivery(deliveryId);
  if (!current) {
    throw new AgentError("Delivery not found.");
  }
  await db.queueInvoiceRetry(deliveryId, Date.now());
  const settled = await createInvoiceForDelivery(deliveryId, {
    store: db,
    http: options?.http,
    notify: true,
  });
  const latest = settled ?? (await db.getDelivery(deliveryId));
  if (!latest) {
    throw new AgentError("Delivery not found.");
  }
  if (latest.invoiceLockOwner && latest.invoiceStatus === "creating") {
    return { delivery: latest, message: "Invoice retry is already running." };
  }
  if (latest.invoiceStatus === "created") {
    return { delivery: latest, message: "The QuickBooks invoice is ready to check and send." };
  }
  if (latest.invoiceStatus === "voided") {
    return { delivery: latest, message: "The QuickBooks invoice was voided." };
  }
  if (latest.invoiceStatus === "manual") {
    return { delivery: latest, message: latest.invoiceError ?? "Handle this invoice in QuickBooks." };
  }
  if (latest.invoiceStatus === "failed") {
    return { delivery: latest, message: latest.invoiceError ?? "The invoice retry failed." };
  }
  return { delivery: latest, message: "The invoice retry finished." };
}

export async function confirmNoInvoiceAndCreate(
  deliveryId: string,
  options?: { store?: AgentStore; http?: QboHttp },
) {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
  const db = options?.store ?? (await getAgentStore());
  const delivery = await db.getDelivery(deliveryId);
  if (!delivery || delivery.status === "voided") {
    throw new AgentError("Delivery not found.");
  }
  if (delivery.invoiceId) {
    throw new AgentError("This delivery already has a proven QuickBooks invoice.");
  }
  const engagement = await getEngagement(delivery.engagementId);
  if (!engagement) {
    throw new AgentError("Engagement not found.");
  }
  const http = options?.http ?? defaultQboHttp();
  const { connection, accessToken } = await ensureAccessToken(db, http);
  const searched = await searchCreateInvoices(db, delivery, connection, accessToken, http);
  if (searched.matches.length > 0) {
    await db.addAudit({
      id: crypto.randomUUID(),
      deliveryId: delivery.id,
      action: "invoice_recheck",
      reason: "Van confirmed no invoice exists, but the recheck found a matching invoice.",
      actor: "admin",
      at: new Date().toISOString(),
      beforeJson: JSON.stringify(delivery),
      afterJson: JSON.stringify({ matches: searched.matches.map((row) => row.DocNumber ?? row.Id) }),
    });
    if (searched.matches.length === 1 && invoiceMatchesCreate(searched.matches[0], delivery, delivery.qboCustomerId)) {
      await db.saveDelivery({
        ...delivery,
        invoiceId: searched.matches[0].Id,
        invoiceDocNumber: searched.matches[0].DocNumber ?? invoiceDocNumber(delivery),
        invoiceSyncToken: searched.matches[0].SyncToken,
        invoiceStatus: "created",
        invoiceDesired: "none",
        invoiceSuspectId: null,
        invoiceSuspectDocNumber: null,
        invoiceError: null,
      });
      return (await db.getDelivery(delivery.id))!;
    }
    throw new AgentError("A matching QuickBooks invoice was found. Check it before creating another.");
  }
  await db.addAudit({
    id: crypto.randomUUID(),
    deliveryId: delivery.id,
    action: "invoice_create_confirmed",
    reason: "No invoice exists for this delivery, create it",
    actor: "admin",
    at: new Date().toISOString(),
    beforeJson: JSON.stringify(delivery),
    afterJson: JSON.stringify({ invoiceDesired: "create" }),
  });
  await db.saveDelivery({
    ...delivery,
    invoiceDesired: "create",
    invoiceStatus: "pending",
    invoiceNextRetryAt: Date.now(),
    invoiceSuspectId: delivery.invoiceSuspectId,
    invoiceSuspectDocNumber: delivery.invoiceSuspectDocNumber,
  });
  return (await createInvoiceForDelivery(delivery.id, { store: db, http, notify: true })) ?? delivery;
}

export async function retryDueInvoices(store?: AgentStore, http?: QboHttp) {
  if (!agentPortalEnabled()) {
    return { attempted: 0 };
  }
  const db = store ?? (await getAgentStore());
  const due = await db.listDueInvoices(Date.now(), 10);
  for (const row of due) {
    await settleInvoice(row.id, { store: db, http, notify: true });
  }
  const connection = await db.getQboConnection();
  if (connection?.status === "expired" || connection?.status === "revoked") {
    if (await db.claimAlert("qbo-connection", new Date().toISOString())) {
      await notifyVanProblem(
        "QuickBooks connection needs attention",
        "The QuickBooks connection expired or was revoked. Reconnect it on the admin QuickBooks page.",
      );
    }
  }
  return { attempted: due.length };
}

export async function correctDelivery(input: {
  deliveryId: string;
  adults: unknown;
  juveniles: unknown;
  deliveryDate: string;
  reason: string;
  store?: AgentStore;
  http?: QboHttp;
  invoiceAlreadySent?: boolean;
}) {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
  const reason = input.reason.trim();
  if (!reason) {
    throw new AgentError("Enter a reason for the correction.");
  }
  if (typeof input.invoiceAlreadySent !== "boolean") {
    throw new AgentError("Say whether this invoice was already sent to the buyer.");
  }
  const db = input.store ?? (await getAgentStore());
  const stored = await db.getDelivery(input.deliveryId);
  if (!stored || stored.status === "voided") {
    throw new AgentError("Delivery not found.");
  }
  const delivery = { ...stored };
  const alreadyManual = stored.invoiceDesired === "manual" || stored.invoiceStatus === "manual";
  const adults = parseCount(input.adults, "adults accepted");
  const juveniles = parseCount(input.juveniles, "juveniles accepted");
  if (adults + juveniles === 0) {
    throw new AgentError("Enter at least one adult or juvenile.");
  }
  const engagement = await getEngagement(delivery.engagementId);
  if (!engagement) {
    throw new AgentError("Engagement not found.");
  }
  const settings = await db.getSettings(engagement.id);
  try {
    assertDeliveryDate(input.deliveryDate, {
      expiration: engagementExpiration(engagement.effectiveDate),
      expirationOverride: settings.expirationOverride,
    });
  } catch (error) {
    throw new AgentError(error instanceof Error ? error.message : "Enter a valid delivery date.");
  }
  const amounts = snapshotAmounts(adults, juveniles, delivery.adultRate, delivery.juvenileRate);
  const next: DeliveryRecord = {
    ...delivery,
    adults,
    juveniles,
    deliveryDate: input.deliveryDate,
    status: "corrected",
    ...amounts,
  };
  const applied = await db.applyCorrection(next, engagement.intake.tortoiseCount, settings.capacityOverride, {
    id: crypto.randomUUID(),
    deliveryId: delivery.id,
    action: "corrected",
    reason,
    actor: "admin",
    at: new Date().toISOString(),
    beforeJson: JSON.stringify(delivery),
    afterJson: JSON.stringify(next),
  });
  if (applied === "missing") {
    throw new AgentError("This delivery changed. Reload and try again.");
  }
  if (applied === "capacity") {
    throw new AgentError("This correction would exceed reserved capacity.");
  }
  if (input.invoiceAlreadySent) {
    const current = await db.getDelivery(delivery.id);
    if (current) {
      await db.markInvoiceManual(
        current.id,
        current.rowVersion,
        "Van marked this invoice as already sent. Handle the correction in QuickBooks. The existing invoice was left unchanged.",
      );
    }
    await notifyVanProblem(
      `Handle invoice in QuickBooks — ${engagement.reference}`,
      `Delivery ${delivery.id} was corrected after the invoice was marked sent. Enter ${correctionDetails({ ...delivery, adults, juveniles, deliveryDate: input.deliveryDate, ...amounts })} in QuickBooks.`,
    );
  } else {
    await settleInvoice(delivery.id, { store: db, http: input.http, notify: false });
    const current = await db.getDelivery(delivery.id);
    const unchanged =
      stored.adults === adults && stored.juveniles === juveniles && stored.deliveryDate === input.deliveryDate;
    if (alreadyManual && current?.invoiceDesired === "manual" && !unchanged) {
      if (await db.claimAlert(`invoice-manual-correction-${delivery.id}-${current.rowVersion}`, new Date().toISOString())) {
        await notifyVanProblem(
          `Handle invoice in QuickBooks — ${engagement.reference}`,
          `Delivery ${delivery.id} was corrected again while its invoice is manual. Enter ${correctionDetails(current)} in QuickBooks. The invoice was left unchanged.`,
        );
      }
    }
  }
  if (fwcMatchEnabled()) {
    try {
      const { refreshFwcAlertsForPermit } = await import("../fwc/service");
      await refreshFwcAlertsForPermit(delivery.permitId, { agentStore: db });
    } catch (error) {
      console.error("[fwc] alert refresh after correction failed", error);
    }
  }
  try {
    const { recipientRecordsEnabled } = await import("../feature-flags");
    if (recipientRecordsEnabled()) {
      const { syncTransferForDelivery } = await import("../recipient/service");
      const current = await db.getDelivery(delivery.id);
      if (current) {
        await syncTransferForDelivery(current);
      }
    }
  } catch (error) {
    console.error("[recipient] transfer update after correction failed", error);
  }
  return (await db.getDelivery(delivery.id)) ?? next;
}

export async function voidDelivery(input: {
  deliveryId: string;
  reason: string;
  store?: AgentStore;
  http?: QboHttp;
  invoiceAlreadySent?: boolean;
}) {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
  const reason = input.reason.trim();
  if (!reason) {
    throw new AgentError("Enter a reason for the void.");
  }
  if (typeof input.invoiceAlreadySent !== "boolean") {
    throw new AgentError("Say whether this invoice was already sent to the buyer.");
  }
  const db = input.store ?? (await getAgentStore());
  const delivery = await db.markVoided(input.deliveryId);
  if (!delivery) {
    throw new AgentError("Delivery not found.");
  }
  const next: DeliveryRecord = { ...delivery, status: "voided", invoiceDesired: "void" };
  await db.addAudit({
    id: crypto.randomUUID(),
    deliveryId: delivery.id,
    action: "voided",
    reason,
    actor: "admin",
    at: new Date().toISOString(),
    beforeJson: JSON.stringify(delivery),
    afterJson: JSON.stringify(next),
  });
  const engagement = await getEngagement(delivery.engagementId);
  if (input.invoiceAlreadySent) {
    const current = await db.getDelivery(delivery.id);
    if (current) {
      await db.markInvoiceManual(
        current.id,
        current.rowVersion,
        "Van marked this invoice as already sent. Handle the void in QuickBooks. The existing invoice was left unchanged.",
      );
    }
    if (engagement) {
      await notifyVanProblem(
        `Handle invoice in QuickBooks — ${engagement.reference}`,
        `Delivery ${delivery.id} was voided after the invoice was marked sent. Void it in QuickBooks.`,
      );
    }
  } else {
    await settleInvoice(delivery.id, { store: db, http: input.http, notify: false });
  }
  if (fwcMatchEnabled()) {
    try {
      const { refreshFwcAlertsForPermit } = await import("../fwc/service");
      await refreshFwcAlertsForPermit(delivery.permitId, { agentStore: db });
    } catch (error) {
      console.error("[fwc] alert refresh after void failed", error);
    }
  }
  try {
    const { recipientRecordsEnabled } = await import("../feature-flags");
    if (recipientRecordsEnabled()) {
      const { markTransferVoided } = await import("../recipient/service");
      await markTransferVoided({ ...delivery, status: "voided" });
    }
  } catch (error) {
    console.error("[recipient] transfer void failed", error);
  }
  return (await db.getDelivery(delivery.id)) ?? next;
}


export async function startQboConnect(store?: AgentStore, adminSession = "") {
  if (!qboSetupEnabled()) {
    throw new AgentError("QuickBooks setup is switched off.");
  }
  const db = store ?? (await getAgentStore());
  const state = randomToken(24);
  await db.saveOAuthState(state, qboEnvironment(), Date.now() + 10 * 60 * 1000, adminSession);
  const creds = qboClientCredentials();
  const clientId = creds?.clientId ?? (qboEnvironment() === "mock" ? "mock-client" : "");
  if (!clientId) {
    throw new AgentError("QuickBooks client id is not set.");
  }
  const url = new URL(QBO_AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", QBO_SCOPE);
  url.searchParams.set("redirect_uri", qboRedirectUri());
  url.searchParams.set("state", state);
  return url.toString();
}

export async function finishQboConnect(input: {
  code: string;
  state: string;
  realmId: string;
  store?: AgentStore;
  http?: QboHttp;
  adminSession?: string;
}) {
  const db = input.store ?? (await getAgentStore());
  const taken = await db.takeOAuthState(input.state, Date.now(), input.adminSession ?? "");
  if (!taken) {
    throw new AgentError("QuickBooks sign-in state was invalid or expired.");
  }
  if (taken.environment !== qboEnvironment()) {
    throw new AgentError("QuickBooks environment mismatch.");
  }
  const http = input.http ?? defaultQboHttp();
  if (qboEnvironment() === "mock") {
    const { getQboMockState } = await import("../qbo/mock");
    getQboMockState().revoked = false;
    const tokens = {
      access_token: "mock-access-token",
      refresh_token: "mock-refresh-token",
      expires_in: 3600,
      x_refresh_token_expires_in: 8640000,
    };
    const previous = await db.getQboConnection();
    const realmId = input.realmId || "mock-realm";
    const connection = await connectionFromTokenResponse(
      tokens,
      realmId,
      "mock",
      previous && previous.realmId === realmId ? previous : null,
    );
    await db.saveQboConnection(connection);
    await db.clearAlert("qbo-connection");
    return connection;
  }
  const tokens = await exchangeAuthorizationCode(input.code, qboRedirectUri(), http);
  const previous = await db.getQboConnection();
  const connection = await connectionFromTokenResponse(
    tokens,
    input.realmId,
    qboEnvironment(),
    previous && previous.realmId === input.realmId ? previous : null,
  );
  await db.saveQboConnection(connection);
  await db.clearAlert("qbo-connection");
  return connection;
}

export async function disconnectQbo(store?: AgentStore, http?: QboHttp) {
  const db = store ?? (await getAgentStore());
  const connection = await db.getQboConnection();
  if (!connection) {
    return;
  }
  let lastError: string | null = null;
  try {
    if (connection.refreshTokenEnc) {
      const refresh = await decryptRefreshToken(connection);
      await revokeRefreshToken(refresh, http ?? defaultQboHttp());
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message : "QuickBooks revoke failed.";
    await notifyVanProblem(
      "QuickBooks disconnect needs attention",
      `The local QuickBooks tokens were deleted, but Intuit revoke failed: ${lastError}`,
    );
  }
  await db.saveQboConnection({
    ...connection,
    status: "disconnected",
    refreshTokenEnc: "",
    accessTokenEnc: null,
    lastError,
  });
}

export async function saveQboIncomeItem(itemId: string, itemName: string, store?: AgentStore) {
  const db = store ?? (await getAgentStore());
  const connection = await db.getQboConnection();
  if (!connection || connection.status !== "connected") {
    throw new AgentError("Connect QuickBooks first.");
  }
  await db.saveQboConnection({ ...connection, incomeItemId: itemId, incomeItemName: itemName });
}

/** Read-only QuickBooks access for payment snapshots. Uses the existing lock and token refresh. */
export async function getQboReadAccess(store?: AgentStore, http?: QboHttp) {
  const db = store ?? (await getAgentStore());
  const client = http ?? defaultQboHttp();
  return ensureAccessToken(db, client);
}

export async function lookupQboCustomer(
  customerId: string,
  store?: AgentStore,
  http?: QboHttp,
) {
  const db = store ?? (await getAgentStore());
  const client = http ?? defaultQboHttp();
  const { connection, accessToken } = await ensureAccessToken(db, client);
  try {
    return await qboReadCustomer(connection, accessToken, customerId, client);
  } catch (error) {
    if (isQboNotFound(error)) {
      throw new AgentError("That QuickBooks customer id was not found in the connected company.");
    }
    throw error;
  }
}

export async function saveConfirmedQboCustomer(input: {
  engagementId: string;
  customerId: string;
  store?: AgentStore;
  http?: QboHttp;
}) {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
  const customer = await lookupQboCustomer(input.customerId, input.store, input.http);
  const db = input.store ?? (await getAgentStore());
  const connection = await db.getQboConnection();
  if (!connection) {
    throw new AgentError("Connect QuickBooks first.");
  }
  await db.saveCustomer({
    engagementId: input.engagementId,
    realmId: connection.realmId,
    customerId: customer.Id,
    displayName: customer.DisplayName,
  });
  return customer;
}

export async function requestCreateNewQboCustomer(engagementId: string, store?: AgentStore) {
  if (!agentPortalEnabled()) {
    throw new AgentError("The agent portal is switched off.");
  }
  const db = store ?? (await getAgentStore());
  const connection = await db.getQboConnection();
  if (!connection || connection.status !== "connected") {
    throw new AgentError("Connect QuickBooks first.");
  }
  const existing = await db.getCustomer(engagementId, connection.realmId);
  if (existing?.customerId) {
    return existing;
  }
  await db.saveCustomer({
    engagementId,
    realmId: connection.realmId,
    customerId: "",
    displayName: "__create_new__",
  });
  return db.getCustomer(engagementId, connection.realmId);
}

export async function listQboItems(store?: AgentStore, http?: QboHttp) {
  const db = store ?? (await getAgentStore());
  const client = http ?? defaultQboHttp();
  const { connection, accessToken } = await ensureAccessToken(db, client);
  const queried = await qboQuery<{ QueryResponse?: { Item?: Array<{ Id: string; Name: string; Type?: string }> } }>(
    connection,
    accessToken,
    "SELECT * FROM Item MAXRESULTS 100",
    client,
  );
  return queried.QueryResponse?.Item ?? [];
}

export function agentCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: AGENT_SESSION_TTL_MS / 1000,
  };
}
