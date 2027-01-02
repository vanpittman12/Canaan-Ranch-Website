/**
 * Agent portal persistence. D1 on Cloudflare (runtime CREATE TABLE IF NOT
 * EXISTS + migration 0005). Local/dev/tests use an in-memory store, optionally
 * persisted to data/agent-portal.json when STORAGE_ADAPTER is file.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveStorageAdapter } from "../storage/resolve";
import { AGENT_FIRMS_SCHEMA, AGENT_PORTAL_SCHEMA } from "./schema";
import { firmsEnabled } from "../feature-flags";
import { resetFirmStoreForTests } from "./firm-store";
import type {
  AgentRecord,
  AgentSessionRecord,
  DeliveryAuditRecord,
  DeliveryRecord,
  DeliverySettings,
  LoginTokenRecord,
  PermitRecord,
  QboConnectionRecord,
  QboCustomerRecord,
} from "./types";

type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  first<T extends Record<string, unknown>>(): Promise<T | null>;
  all<T extends Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success?: boolean; meta?: { changes?: number } }>;
};
type D1Binding = {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<Array<{ meta?: { changes?: number } }>>;
};

export type AgentStore = {
  listAgents(): Promise<AgentRecord[]>;
  getAgent(id: string): Promise<AgentRecord | null>;
  getAgentByEmail(email: string): Promise<AgentRecord | null>;
  saveAgent(agent: AgentRecord): Promise<void>;
  expireLoginTokensForEmail(email: string, now: number): Promise<void>;
  listPermits(engagementId: string): Promise<PermitRecord[]>;
  listPermitsByEmail(email: string): Promise<PermitRecord[]>;
  listAllPermits(): Promise<PermitRecord[]>;
  getPermit(id: string): Promise<PermitRecord | null>;
  upsertPermit(permit: PermitRecord): Promise<void>;
  saveLoginToken(token: LoginTokenRecord): Promise<void>;
  getLoginTokenByHash(hash: string): Promise<LoginTokenRecord | null>;
  markLoginTokenUsed(id: string, usedAt: number): Promise<boolean>;
  saveSession(session: AgentSessionRecord): Promise<void>;
  getSessionByHash(hash: string): Promise<AgentSessionRecord | null>;
  revokeSessionsForEmail(email: string, now: number): Promise<void>;
  getSettings(engagementId: string): Promise<DeliverySettings>;
  saveSettings(settings: DeliverySettings): Promise<void>;
  ensureCapacity(engagementId: string, reserved: number): Promise<void>;
  tryAddCapacity(engagementId: string, count: number, override: boolean): Promise<boolean>;
  releaseCapacity(engagementId: string, count: number): Promise<void>;
  getCapacity(engagementId: string): Promise<{ reserved: number; acceptedTotal: number } | null>;
  insertDelivery(delivery: DeliveryRecord): Promise<"inserted" | "duplicate">;
  getDelivery(id: string): Promise<DeliveryRecord | null>;
  getDeliveryByNonce(nonce: string): Promise<DeliveryRecord | null>;
  listDeliveries(engagementId: string): Promise<DeliveryRecord[]>;
  listAllDeliveries(): Promise<DeliveryRecord[]>;
  listDeliveriesForPermit(permitId: string): Promise<DeliveryRecord[]>;
  saveDelivery(delivery: DeliveryRecord): Promise<void>;
  markInvoiceManual(id: string, rowVersion: number, error: string): Promise<boolean>;
  saveInvoiceResult(delivery: DeliveryRecord, lockOwner: string): Promise<boolean>;
  rememberInvoice(
    id: string,
    invoice: { invoiceId: string; docNumber: string | null; syncToken: string | null; realmId: string | null },
  ): Promise<void>;
  releaseInvoiceLock(id: string, lockOwner: string): Promise<void>;
  recordDelivery(
    delivery: DeliveryRecord,
    reserved: number,
    override: boolean,
    agentEmail: string,
  ): Promise<"inserted" | "duplicate" | "capacity" | "forbidden">;
  markVoided(id: string): Promise<DeliveryRecord | null>;
  applyCorrection(
    next: DeliveryRecord,
    reserved: number,
    override: boolean,
    audit: DeliveryAuditRecord,
  ): Promise<"ok" | "capacity" | "missing">;
  savePendingWrite(
    id: string,
    pending: {
      requestId: string;
      body: string;
      syncToken: string | null;
      kind: "create" | "update" | "void";
      realmId?: string | null;
      sentAt?: number | null;
      unknown?: boolean;
    },
  ): Promise<void>;
  claimInvoiceWork(id: string, now: number, owner: string, ttlMs: number): Promise<DeliveryRecord | null>;
  queueInvoiceRetry(id: string, now: number): Promise<void>;
  listDueInvoices(now: number, limit: number): Promise<DeliveryRecord[]>;
  addAudit(row: DeliveryAuditRecord): Promise<void>;
  listAudit(deliveryId: string): Promise<DeliveryAuditRecord[]>;
  listAllAudit(): Promise<DeliveryAuditRecord[]>;
  getQboConnection(): Promise<QboConnectionRecord | null>;
  saveQboConnection(connection: QboConnectionRecord): Promise<void>;
  saveOAuthState(state: string, environment: string, expiresAt: number, adminSession: string): Promise<void>;
  takeOAuthState(state: string, now: number, adminSession: string): Promise<{ environment: string } | null>;
  getCustomer(engagementId: string, realmId: string): Promise<QboCustomerRecord | null>;
  saveCustomer(row: QboCustomerRecord): Promise<void>;
  claimAlert(problemKey: string, sentAt: string): Promise<boolean>;
  clearAlert(problemKey: string): Promise<void>;
  acquireRefreshLock(owner: string, now: number, ttlMs: number): Promise<boolean>;
  releaseRefreshLock(owner: string): Promise<void>;
};

type MemoryData = {
  agents: AgentRecord[];
  permits: PermitRecord[];
  tokens: LoginTokenRecord[];
  sessions: AgentSessionRecord[];
  settings: DeliverySettings[];
  capacity: Array<{ engagementId: string; reserved: number; acceptedTotal: number }>;
  deliveries: DeliveryRecord[];
  audit: DeliveryAuditRecord[];
  connection: QboConnectionRecord | null;
  oauth: Array<{ state: string; environment: string; expiresAt: number; adminSession: string }>;
  customers: QboCustomerRecord[];
  alerts: Array<{ problemKey: string; sentAt: string }>;
  lock: { lockedUntil: number; owner: string } | null;
};

function emptyMemory(): MemoryData {
  return {
    agents: [],
    permits: [],
    tokens: [],
    sessions: [],
    settings: [],
    capacity: [],
    deliveries: [],
    audit: [],
    connection: null,
    oauth: [],
    customers: [],
    alerts: [],
    lock: null,
  };
}

let memory = emptyMemory();
let memoryLock: Promise<void> = Promise.resolve();
let persistEnabled = false;

function withMemoryLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = memoryLock.then(fn, fn);
  memoryLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function dataPath() {
  const dir = process.env.STORAGE_DATA_DIR
    ? path.resolve(process.env.STORAGE_DATA_DIR)
    : path.join(process.cwd(), "data");
  return path.join(dir, "agent-portal.json");
}

async function loadMemoryFromDisk() {
  if (!persistEnabled) {
    return;
  }
  try {
    const raw = await readFile(dataPath(), "utf8");
    memory = { ...emptyMemory(), ...(JSON.parse(raw) as MemoryData) };
    memory.agents = memory.agents.map((row) => ({
      ...row,
      fwcAgentGta: row.fwcAgentGta ?? null,
      firmId: row.firmId ?? null,
    }));
    memory.deliveries = memory.deliveries.map((row) => ({
      ...row,
      invoiceDesired: row.invoiceDesired ?? (row.status === "voided" ? "none" : row.invoiceStatus === "created" ? "none" : "create"),
      rowVersion: row.rowVersion ?? 1,
    }));
  } catch {
    /* first run */
  }
}

async function saveMemoryToDisk() {
  if (!persistEnabled) {
    return;
  }
  const file = dataPath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(memory), "utf8");
}

export function resetAgentStoreForTests() {
  memory = emptyMemory();
  persistEnabled = false;
  resetFirmStoreForTests();
}

function defaultSettings(engagementId: string): DeliverySettings {
  return {
    engagementId,
    capacityOverride: false,
    expirationOverride: false,
    updatedAt: new Date(0).toISOString(),
  };
}

export function createMemoryAgentStore(): AgentStore {
  return {
    async listAgents() {
      return memory.agents.map((row) => ({ ...row, fwcAgentGta: row.fwcAgentGta ?? null, firmId: row.firmId ?? null }));
    },
    async getAgent(id) {
      const row = memory.agents.find((item) => item.id === id);
      return row ? { ...row, fwcAgentGta: row.fwcAgentGta ?? null, firmId: row.firmId ?? null } : null;
    },
    async getAgentByEmail(email) {
      const row = memory.agents.find((item) => item.email === email);
      return row ? { ...row, fwcAgentGta: row.fwcAgentGta ?? null, firmId: row.firmId ?? null } : null;
    },
    async saveAgent(agent) {
      await withMemoryLock(async () => {
        const clash = memory.agents.find((row) => row.email === agent.email && row.id !== agent.id);
        if (clash) {
          throw new Error("That email is already used by another agent.");
        }
        const index = memory.agents.findIndex((row) => row.id === agent.id);
        if (index === -1) {
          memory.agents.push({ ...agent });
        } else {
          memory.agents[index] = { ...agent };
        }
        await saveMemoryToDisk();
      });
    },
    async expireLoginTokensForEmail(email, now) {
      await withMemoryLock(async () => {
        for (const token of memory.tokens) {
          if (token.email === email && !token.usedAt) {
            token.usedAt = now;
          }
        }
        await saveMemoryToDisk();
      });
    },
    async listPermits(engagementId) {
      return memory.permits.filter((row) => row.engagementId === engagementId).map((row) => hydratePermit(row));
    },
    async listAllPermits() {
      return memory.permits.map((row) => hydratePermit(row));
    },
    async listPermitsByEmail(email) {
      if (firmsEnabled()) {
        const agent = memory.agents.find((item) => item.email === email);
        if (!agent || agent.status !== "active" || !agent.firmId) {
          return [];
        }
        const { getFirmStore } = await import("./firm-store");
        const firms = await getFirmStore();
        const firm = await firms.getFirm(agent.firmId);
        if (!firm || firm.status !== "active") {
          return [];
        }
        const assigned = new Set(
          (await firms.listAssignmentsForFirm(firm.id)).map((row) => row.engagementId),
        );
        return memory.permits
          .filter((row) => assigned.has(row.engagementId) && row.status === "active")
          .map((row) => hydratePermit(row));
      }
      return memory.permits
        .filter((row) => {
          const agent = memory.agents.find((item) => item.id === row.agentId);
          return agent?.status === "active" && agent.email === email;
        })
        .map((row) => hydratePermit(row));
    },
    async getPermit(id) {
      const row = memory.permits.find((item) => item.id === id);
      return row ? hydratePermit(row) : null;
    },
    async upsertPermit(permit) {
      await withMemoryLock(async () => {
        const index = memory.permits.findIndex((row) => row.id === permit.id);
        if (index === -1) {
          memory.permits.push(permit);
        } else {
          memory.permits[index] = permit;
        }
        await saveMemoryToDisk();
      });
    },
    async saveLoginToken(token) {
      await withMemoryLock(async () => {
        memory.tokens.push(token);
        await saveMemoryToDisk();
      });
    },
    async getLoginTokenByHash(hash) {
      return memory.tokens.find((row) => row.tokenHash === hash) ?? null;
    },
    async markLoginTokenUsed(id, usedAt) {
      return withMemoryLock(async () => {
        const row = memory.tokens.find((item) => item.id === id);
        if (!row || row.usedAt) {
          return false;
        }
        row.usedAt = usedAt;
        await saveMemoryToDisk();
        return true;
      });
    },
    async saveSession(session) {
      await withMemoryLock(async () => {
        memory.sessions.push(session);
        await saveMemoryToDisk();
      });
    },
    async getSessionByHash(hash) {
      return memory.sessions.find((row) => row.tokenHash === hash) ?? null;
    },
    async revokeSessionsForEmail(email, now) {
      await withMemoryLock(async () => {
        for (const session of memory.sessions) {
          if (session.email === email && !session.revokedAt) {
            session.revokedAt = now;
          }
        }
        await saveMemoryToDisk();
      });
    },
    async getSettings(engagementId) {
      return memory.settings.find((row) => row.engagementId === engagementId) ?? defaultSettings(engagementId);
    },
    async saveSettings(settings) {
      await withMemoryLock(async () => {
        const index = memory.settings.findIndex((row) => row.engagementId === settings.engagementId);
        if (index === -1) {
          memory.settings.push(settings);
        } else {
          memory.settings[index] = settings;
        }
        await saveMemoryToDisk();
      });
    },
    async ensureCapacity(engagementId, reserved) {
      await withMemoryLock(async () => {
        const row = memory.capacity.find((item) => item.engagementId === engagementId);
        if (!row) {
          memory.capacity.push({ engagementId, reserved, acceptedTotal: 0 });
        } else {
          row.reserved = reserved;
        }
        await saveMemoryToDisk();
      });
    },
    async tryAddCapacity(engagementId, count, override) {
      return withMemoryLock(async () => {
        const row = memory.capacity.find((item) => item.engagementId === engagementId);
        if (!row) {
          return false;
        }
        if (!override && row.acceptedTotal + count > row.reserved) {
          return false;
        }
        row.acceptedTotal += count;
        await saveMemoryToDisk();
        return true;
      });
    },
    async releaseCapacity(engagementId, count) {
      await withMemoryLock(async () => {
        const row = memory.capacity.find((item) => item.engagementId === engagementId);
        if (row) {
          row.acceptedTotal = Math.max(0, row.acceptedTotal - count);
        }
        await saveMemoryToDisk();
      });
    },
    async getCapacity(engagementId) {
      const row = memory.capacity.find((item) => item.engagementId === engagementId);
      const acceptedTotal = memory.deliveries
        .filter((item) => item.engagementId === engagementId && item.status !== "voided")
        .reduce((sum, item) => sum + item.adults + item.juveniles, 0);
      return row ? { reserved: row.reserved, acceptedTotal } : { reserved: 0, acceptedTotal };
    },
    async insertDelivery(delivery) {
      return withMemoryLock(async () => {
        if (memory.deliveries.some((row) => row.submitNonce === delivery.submitNonce)) {
          return "duplicate";
        }
        memory.deliveries.push(delivery);
        await saveMemoryToDisk();
        return "inserted";
      });
    },
    async getDelivery(id) {
      return memory.deliveries.find((row) => row.id === id) ?? null;
    },
    async getDeliveryByNonce(nonce) {
      return memory.deliveries.find((row) => row.submitNonce === nonce) ?? null;
    },
    async listDeliveries(engagementId) {
      return memory.deliveries.filter((row) => row.engagementId === engagementId);
    },
    async listAllDeliveries() {
      return [...memory.deliveries];
    },
    async listDeliveriesForPermit(permitId) {
      return memory.deliveries.filter((row) => row.permitId === permitId);
    },
    async saveDelivery(delivery) {
      await withMemoryLock(async () => {
        const index = memory.deliveries.findIndex((row) => row.id === delivery.id);
        if (index === -1) {
          memory.deliveries.push(delivery);
        } else {
          memory.deliveries[index] = delivery;
        }
        await saveMemoryToDisk();
      });
    },
    async markInvoiceManual(id, rowVersion, error) {
      return withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === id);
        if (!row || row.rowVersion !== rowVersion) {
          return false;
        }
        row.invoiceDesired = "manual";
        row.invoiceStatus = "manual";
        row.invoiceError = error;
        await saveMemoryToDisk();
        return true;
      });
    },
    async saveInvoiceResult(delivery, lockOwner) {
      return withMemoryLock(async () => {
        const index = memory.deliveries.findIndex((row) => row.id === delivery.id);
        if (
          index === -1 ||
          memory.deliveries[index].invoiceLockOwner !== lockOwner ||
          memory.deliveries[index].rowVersion !== delivery.rowVersion
        ) {
          return false;
        }
        memory.deliveries[index] = { ...delivery, invoiceLockOwner: null, invoiceLockUntil: null };
        await saveMemoryToDisk();
        return true;
      });
    },
    async rememberInvoice(id, invoice) {
      await withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === id);
        if (!row) {
          return;
        }
        row.invoiceId = invoice.invoiceId;
        row.invoiceDocNumber = invoice.docNumber;
        row.invoiceSyncToken = invoice.syncToken;
        row.qboRealmId = invoice.realmId;
        if (row.invoiceDesired !== "manual" && row.invoiceDesired !== "none") {
          row.invoiceStatus = "pending";
          row.invoiceNextRetryAt = Date.now();
        }
        row.invoiceLockOwner = null;
        row.invoiceLockUntil = null;
        await saveMemoryToDisk();
      });
    },
    async releaseInvoiceLock(id, lockOwner) {
      await withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === id);
        if (row?.invoiceLockOwner === lockOwner) {
          row.invoiceLockOwner = null;
          row.invoiceLockUntil = null;
          if (row.invoiceStatus === "creating") {
            row.invoiceStatus = "pending";
            row.invoiceNextRetryAt = Date.now();
          }
        }
        await saveMemoryToDisk();
      });
    },
    async recordDelivery(delivery, reserved, override, agentEmail) {
      return withMemoryLock(async () => {
        if (memory.deliveries.some((row) => row.submitNonce === delivery.submitNonce)) {
          return "duplicate";
        }
        const permit = memory.permits.find((row) => row.id === delivery.permitId);
        if (firmsEnabled()) {
          const agent = memory.agents.find((row) => row.email === agentEmail);
          const { getFirmStore } = await import("./firm-store");
          const firms = await getFirmStore();
          const firm = agent?.firmId ? await firms.getFirm(agent.firmId) : null;
          const assignment = permit ? await firms.getAssignment(permit.engagementId) : null;
          if (
            !permit ||
            permit.status !== "active" ||
            !agent ||
            agent.status !== "active" ||
            !firm ||
            firm.status !== "active" ||
            assignment?.firmId !== firm.id
          ) {
            return "forbidden";
          }
        } else {
          const agent = memory.agents.find((row) => row.id === permit?.agentId);
          if (!permit || permit.status !== "active" || !agent || agent.status !== "active" || agent.email !== agentEmail) {
            return "forbidden";
          }
        }
        const accepted = memory.deliveries
          .filter((row) => row.engagementId === delivery.engagementId && row.status !== "voided")
          .reduce((sum, row) => sum + row.adults + row.juveniles, 0);
        if (!override && accepted + delivery.adults + delivery.juveniles > reserved) {
          return "capacity";
        }
        memory.deliveries.push(delivery);
        const cap = memory.capacity.find((row) => row.engagementId === delivery.engagementId);
        if (cap) {
          cap.acceptedTotal = accepted + delivery.adults + delivery.juveniles;
          cap.reserved = reserved;
        }
        await saveMemoryToDisk();
        return "inserted";
      });
    },
    async markVoided(id) {
      return withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === id);
        if (!row || row.status === "voided") {
          return null;
        }
        const previous = { ...row };
        row.status = "voided";
        row.rowVersion += 1;
        row.invoiceDesired = "void";
        row.invoiceStatus = "pending";
        row.invoiceNextRetryAt = Date.now();
        await saveMemoryToDisk();
        return previous;
      });
    },
    async applyCorrection(next, reserved, override, audit) {
      return withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === next.id);
        if (!row || row.status === "voided" || row.rowVersion !== next.rowVersion) {
          return "missing";
        }
        const accepted = memory.deliveries
          .filter((item) => item.engagementId === next.engagementId && item.status !== "voided" && item.id !== next.id)
          .reduce((sum, item) => sum + item.adults + item.juveniles, 0);
        if (!override && accepted + next.adults + next.juveniles > reserved) {
          return "capacity";
        }
        row.deliveryDate = next.deliveryDate;
        row.adults = next.adults;
        row.juveniles = next.juveniles;
        row.adultAmount = next.adultAmount;
        row.juvenileAmount = next.juvenileAmount;
        row.totalAmount = next.totalAmount;
        row.status = "corrected";
        row.rowVersion += 1;
        if (row.invoiceDesired !== "manual") {
          row.invoiceDesired = "update";
          row.invoiceStatus = "pending";
          row.invoiceNextRetryAt = Date.now();
        }
        memory.audit.push(audit);
        await saveMemoryToDisk();
        return "ok";
      });
    },
    async savePendingWrite(id, pending) {
      await withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === id);
        if (!row) {
          return;
        }
        row.invoicePendingRequestId = pending.requestId;
        row.invoicePendingBody = pending.body;
        row.invoicePendingSyncToken = pending.syncToken;
        row.invoicePendingKind = pending.kind;
        if (pending.realmId !== undefined) {
          row.invoicePendingRealmId = pending.realmId;
        }
        if (pending.sentAt !== undefined && row.invoiceCreateSentAt == null) {
          row.invoiceCreateSentAt = pending.sentAt;
        }
        if (pending.unknown !== undefined) {
          row.invoiceCreateUnknown = pending.unknown;
        }
        await saveMemoryToDisk();
      });
    },
    async queueInvoiceRetry(id, now) {
      await withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === id);
        if (!row || !["create", "update", "void"].includes(row.invoiceDesired)) {
          return;
        }
        if (row.invoiceStatus === "failed") {
          row.invoiceStatus = "pending";
        }
        row.invoiceNextRetryAt = now;
        await saveMemoryToDisk();
      });
    },
    async claimInvoiceWork(id, now, owner, ttlMs) {
      return withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === id);
        if (!row || !["create", "update", "void"].includes(row.invoiceDesired)) {
          return null;
        }
        if (row.invoiceLockUntil && row.invoiceLockUntil > now) {
          return null;
        }
        const expiredCreating =
          row.invoiceStatus === "creating" && (!row.invoiceLockUntil || row.invoiceLockUntil <= now);
        const ready =
          (row.invoiceStatus === "pending" || row.invoiceStatus === "failed") &&
          (!row.invoiceNextRetryAt || row.invoiceNextRetryAt <= now);
        if (!expiredCreating && !ready) {
          return null;
        }
        row.invoiceStatus = "creating";
        row.invoiceLockOwner = owner;
        row.invoiceLockUntil = now + ttlMs;
        await saveMemoryToDisk();
        return { ...row };
      });
    },
    async listDueInvoices(now, limit) {
      return memory.deliveries
        .filter((row) => {
          if (!["create", "update", "void"].includes(row.invoiceDesired)) {
            return false;
          }
          if (row.invoiceStatus === "creating" && (!row.invoiceLockUntil || row.invoiceLockUntil <= now)) {
            return true;
          }
          return (
            (row.invoiceStatus === "pending" || row.invoiceStatus === "failed") &&
            (!row.invoiceNextRetryAt || row.invoiceNextRetryAt <= now)
          );
        })
        .slice(0, limit);
    },
    async addAudit(row) {
      await withMemoryLock(async () => {
        memory.audit.push(row);
        await saveMemoryToDisk();
      });
    },
    async listAudit(deliveryId) {
      return memory.audit.filter((row) => row.deliveryId === deliveryId);
    },
    async listAllAudit() {
      return [...memory.audit];
    },
    async getQboConnection() {
      return memory.connection;
    },
    async saveQboConnection(connection) {
      await withMemoryLock(async () => {
        memory.connection = connection;
        await saveMemoryToDisk();
      });
    },
    async saveOAuthState(state, environment, expiresAt, adminSession) {
      await withMemoryLock(async () => {
        memory.oauth.push({ state, environment, expiresAt, adminSession });
        await saveMemoryToDisk();
      });
    },
    async takeOAuthState(state, now, adminSession) {
      return withMemoryLock(async () => {
        const index = memory.oauth.findIndex((row) => row.state === state);
        if (index === -1) {
          return null;
        }
        const row = memory.oauth[index];
        memory.oauth.splice(index, 1);
        await saveMemoryToDisk();
        if (row.expiresAt < now || row.adminSession !== adminSession) {
          return null;
        }
        return { environment: row.environment };
      });
    },
    async getCustomer(engagementId, realmId) {
      return (
        memory.customers.find((row) => row.engagementId === engagementId && row.realmId === realmId) ?? null
      );
    },
    async saveCustomer(row) {
      await withMemoryLock(async () => {
        const index = memory.customers.findIndex((item) => item.engagementId === row.engagementId);
        if (index === -1) {
          memory.customers.push(row);
        } else {
          memory.customers[index] = row;
        }
        await saveMemoryToDisk();
      });
    },
    async claimAlert(problemKey, sentAt) {
      return withMemoryLock(async () => {
        if (memory.alerts.some((row) => row.problemKey === problemKey)) {
          return false;
        }
        memory.alerts.push({ problemKey, sentAt });
        await saveMemoryToDisk();
        return true;
      });
    },
    async clearAlert(problemKey) {
      await withMemoryLock(async () => {
        memory.alerts = memory.alerts.filter((row) => row.problemKey !== problemKey);
        await saveMemoryToDisk();
      });
    },
    async acquireRefreshLock(owner, now, ttlMs) {
      return withMemoryLock(async () => {
        if (memory.lock && memory.lock.lockedUntil > now && memory.lock.owner !== owner) {
          return false;
        }
        memory.lock = { owner, lockedUntil: now + ttlMs };
        await saveMemoryToDisk();
        return true;
      });
    },
    async releaseRefreshLock(owner) {
      await withMemoryLock(async () => {
        if (memory.lock?.owner === owner) {
          memory.lock = null;
        }
        await saveMemoryToDisk();
      });
    },
  };
}

function asBool(value: unknown) {
  return Number(value) === 1;
}

function hydratePermit(row: PermitRecord): PermitRecord {
  const agent = memory.agents.find((item) => item.id === row.agentId);
  return {
    ...row,
    agentName: agent?.name ?? "",
    agentEmail: agent?.email ?? "",
  };
}

function agentFromDb(row: Record<string, unknown>): AgentRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email_normalized),
    status: row.status === "inactive" ? "inactive" : "active",
    invitedAt: row.invited_at ? String(row.invited_at) : null,
    deactivatedAt: row.deactivated_at ? String(row.deactivated_at) : null,
    createdAt: String(row.created_at),
    fwcAgentGta: row.fwc_agent_gta ? String(row.fwc_agent_gta) : null,
    firmId: null,
  };
}

async function gtaForAgent(db: D1Binding, agentId: string) {
  const row = await db.prepare(`SELECT fwc_agent_gta FROM agent_fwc_numbers WHERE agent_id = ?`).bind(agentId).first();
  return row?.fwc_agent_gta ? String(row.fwc_agent_gta) : null;
}

async function firmIdForAgent(db: D1Binding, agentId: string) {
  if (!firmsEnabled()) {
    return null;
  }
  try {
    const row = await db.prepare(`SELECT firm_id FROM agent_firm_memberships WHERE agent_id = ?`).bind(agentId).first();
    return row?.firm_id ? String(row.firm_id) : null;
  } catch {
    return null;
  }
}

async function withGta(db: D1Binding, agent: AgentRecord | null) {
  if (!agent) {
    return null;
  }
  return {
    ...agent,
    fwcAgentGta: await gtaForAgent(db, agent.id),
    firmId: await firmIdForAgent(db, agent.id),
  };
}

function permitFromDb(row: Record<string, unknown>): PermitRecord {
  return {
    id: String(row.id),
    engagementId: String(row.engagement_id),
    permitNumber: String(row.permit_number),
    agentId: row.agent_id ? String(row.agent_id) : null,
    agentName: String(row.agent_name ?? ""),
    agentEmail: String(row.agent_email ?? ""),
    status: row.status === "revoked" ? "revoked" : "active",
    invitedAt: row.invited_at ? String(row.invited_at) : null,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    createdAt: String(row.created_at),
  };
}

function deliveryFromDb(row: Record<string, unknown>): DeliveryRecord {
  return {
    id: String(row.id),
    engagementId: String(row.engagement_id),
    permitId: String(row.permit_id),
    permitNumber: String(row.permit_number),
    deliveryDate: String(row.delivery_date),
    adults: Number(row.adults),
    juveniles: Number(row.juveniles),
    note: row.note ? String(row.note) : null,
    submittedByEmail: String(row.submitted_by_email),
    submittedByName: String(row.submitted_by_name),
    submittedAt: String(row.submitted_at),
    status: row.status as DeliveryRecord["status"],
    adultRate: Number(row.adult_rate),
    juvenileRate: Number(row.juvenile_rate),
    adultAmount: Number(row.adult_amount),
    juvenileAmount: Number(row.juvenile_amount),
    totalAmount: Number(row.total_amount),
    submitNonce: String(row.submit_nonce),
    invoiceRequestId: String(row.invoice_request_id),
    invoiceStatus: row.invoice_status as DeliveryRecord["invoiceStatus"],
    invoiceId: row.invoice_id ? String(row.invoice_id) : null,
    invoiceDocNumber: row.invoice_doc_number ? String(row.invoice_doc_number) : null,
    invoiceSyncToken: row.invoice_sync_token ? String(row.invoice_sync_token) : null,
    invoiceEmailStatus: row.invoice_email_status ? String(row.invoice_email_status) : null,
    invoiceBalance: row.invoice_balance == null ? null : Number(row.invoice_balance),
    invoiceTotal: row.invoice_total == null ? null : Number(row.invoice_total),
    invoiceUrl: row.invoice_url ? String(row.invoice_url) : null,
    invoiceError: row.invoice_error ? String(row.invoice_error) : null,
    invoiceAttempts: Number(row.invoice_attempts ?? 0),
    invoiceNextRetryAt: row.invoice_next_retry_at == null ? null : Number(row.invoice_next_retry_at),
    invoiceAlerted: asBool(row.invoice_alerted),
    qboCustomerId: row.qbo_customer_id ? String(row.qbo_customer_id) : null,
    invoiceLockOwner: row.invoice_lock_owner ? String(row.invoice_lock_owner) : null,
    invoiceLockUntil: row.invoice_lock_until == null ? null : Number(row.invoice_lock_until),
    qboRealmId: row.qbo_realm_id ? String(row.qbo_realm_id) : null,
    invoiceDesired: (row.invoice_desired as DeliveryRecord["invoiceDesired"]) || "create",
    rowVersion: Number(row.row_version ?? 1),
    invoicePendingRequestId: row.invoice_pending_request_id ? String(row.invoice_pending_request_id) : null,
    invoicePendingBody: row.invoice_pending_body ? String(row.invoice_pending_body) : null,
    invoicePendingSyncToken: row.invoice_pending_sync_token ? String(row.invoice_pending_sync_token) : null,
    invoicePendingKind: (row.invoice_pending_kind as DeliveryRecord["invoicePendingKind"]) || null,
    invoicePendingRealmId: row.invoice_pending_realm_id ? String(row.invoice_pending_realm_id) : null,
    invoiceCreateSentAt: row.invoice_create_sent_at == null ? null : Number(row.invoice_create_sent_at),
    invoiceCreateUnknown: asBool(row.invoice_create_unknown),
    invoiceSuspectId: row.invoice_suspect_id ? String(row.invoice_suspect_id) : null,
    invoiceSuspectDocNumber: row.invoice_suspect_doc_number ? String(row.invoice_suspect_doc_number) : null,
  };
}

const d1SchemaReady = new WeakSet<D1Binding>();
const d1FirmSchemaReady = new WeakSet<D1Binding>();

export function createD1AgentStore(db: D1Binding): AgentStore {
  const ensure = async () => {
    if (!d1SchemaReady.has(db)) {
    await db.batch(AGENT_PORTAL_SCHEMA.map((sql) => db.prepare(sql)));
    for (const column of [
      "invoice_pending_request_id TEXT",
      "invoice_pending_body TEXT",
      "invoice_pending_sync_token TEXT",
      "invoice_pending_kind TEXT",
      "invoice_pending_realm_id TEXT",
      "invoice_create_sent_at INTEGER",
      "invoice_create_unknown INTEGER NOT NULL DEFAULT 0",
      "invoice_suspect_id TEXT",
      "invoice_suspect_doc_number TEXT",
    ]) {
      try {
        await db.prepare(`ALTER TABLE deliveries ADD COLUMN ${column}`).run();
      } catch {
        // Column already exists on databases created from the current schema.
      }
    }
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS agent_fwc_numbers (
          agent_id TEXT PRIMARY KEY,
          fwc_agent_gta TEXT
        )`,
      )
      .run();
      d1SchemaReady.add(db);
    }
    if (firmsEnabled() && !d1FirmSchemaReady.has(db)) {
      await db.batch(AGENT_FIRMS_SCHEMA.map((sql) => db.prepare(sql)));
      d1FirmSchemaReady.add(db);
    }
  };

  return {
    async listAgents() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM agents ORDER BY name`).all();
      const agents = [];
      for (const row of results) {
        agents.push((await withGta(db, agentFromDb(row)))!);
      }
      return agents;
    },
    async getAgent(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM agents WHERE id = ?`).bind(id).first();
      return withGta(db, row ? agentFromDb(row) : null);
    },
    async getAgentByEmail(email) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM agents WHERE email_normalized = ?`).bind(email).first();
      return withGta(db, row ? agentFromDb(row) : null);
    },
    async saveAgent(agent) {
      await ensure();
      try {
        await db
          .prepare(
            `INSERT INTO agents (id, name, email, email_normalized, status, invited_at, deactivated_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, email=excluded.email, email_normalized=excluded.email_normalized, status=excluded.status, invited_at=excluded.invited_at, deactivated_at=excluded.deactivated_at`,
          )
          .bind(
            agent.id,
            agent.name,
            agent.email,
            agent.email,
            agent.status,
            agent.invitedAt,
            agent.deactivatedAt,
            agent.createdAt,
          )
          .run();
        if (firmsEnabled()) {
          const now = new Date().toISOString();
          if (agent.firmId) {
            await db
              .prepare(
                `INSERT INTO agent_firm_memberships (agent_id, firm_id, created_at, updated_at)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(agent_id) DO UPDATE SET firm_id=excluded.firm_id, updated_at=excluded.updated_at`,
              )
              .bind(agent.id, agent.firmId, now, now)
              .run();
          } else {
            await db.prepare(`DELETE FROM agent_firm_memberships WHERE agent_id = ?`).bind(agent.id).run();
          }
        }
        await db
          .prepare(
            `INSERT INTO agent_fwc_numbers (agent_id, fwc_agent_gta) VALUES (?, ?)
             ON CONFLICT(agent_id) DO UPDATE SET fwc_agent_gta=excluded.fwc_agent_gta`,
          )
          .bind(agent.id, agent.fwcAgentGta)
          .run();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/UNIQUE|constraint/i.test(message)) {
          throw new Error("That email is already used by another agent.");
        }
        throw error;
      }
    },
    async expireLoginTokensForEmail(email, now) {
      await ensure();
      await db
        .prepare(`UPDATE agent_login_tokens SET used_at = ? WHERE email = ? AND used_at IS NULL`)
        .bind(now, email)
        .run();
    },
    async listPermits(engagementId) {
      await ensure();
      const { results } = await db
        .prepare(
          `SELECT p.*, a.name AS agent_name, a.email_normalized AS agent_email
           FROM engagement_permits p LEFT JOIN agents a ON a.id = p.agent_id
           WHERE p.engagement_id = ? ORDER BY p.created_at`,
        )
        .bind(engagementId)
        .all();
      return results.map(permitFromDb);
    },
    async listAllPermits() {
      await ensure();
      const { results } = await db
        .prepare(
          `SELECT p.*, a.name AS agent_name, a.email_normalized AS agent_email
           FROM engagement_permits p LEFT JOIN agents a ON a.id = p.agent_id
           ORDER BY p.created_at`,
        )
        .all();
      return results.map(permitFromDb);
    },
    async listPermitsByEmail(email) {
      await ensure();
      if (firmsEnabled()) {
        const { results } = await db
          .prepare(
            `SELECT p.*, a.name AS agent_name, a.email_normalized AS agent_email
             FROM engagement_permits p
             JOIN engagement_firm_assignments efa ON efa.engagement_id = p.engagement_id
             JOIN firms f ON f.id = efa.firm_id
             JOIN agent_firm_memberships m ON m.firm_id = f.id
             JOIN agents u ON u.id = m.agent_id
             LEFT JOIN agents a ON a.id = p.agent_id
             WHERE u.email_normalized = ? AND u.status = 'active' AND f.status = 'active' AND p.status = 'active'`,
          )
          .bind(email)
          .all();
        return results.map(permitFromDb);
      }
      const { results } = await db
        .prepare(
          `SELECT p.*, a.name AS agent_name, a.email_normalized AS agent_email
           FROM engagement_permits p JOIN agents a ON a.id = p.agent_id
           WHERE a.email_normalized = ? AND a.status = 'active'`,
        )
        .bind(email)
        .all();
      return results.map(permitFromDb);
    },
    async getPermit(id) {
      await ensure();
      const row = await db
        .prepare(
          `SELECT p.*, a.name AS agent_name, a.email_normalized AS agent_email
           FROM engagement_permits p LEFT JOIN agents a ON a.id = p.agent_id
           WHERE p.id = ?`,
        )
        .bind(id)
        .first();
      return row ? permitFromDb(row) : null;
    },
    async upsertPermit(permit) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_permits (id, engagement_id, permit_number, agent_id, agent_name, agent_email, status, invited_at, revoked_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET permit_number=excluded.permit_number, agent_id=excluded.agent_id, agent_name=excluded.agent_name, agent_email=excluded.agent_email, status=excluded.status, invited_at=excluded.invited_at, revoked_at=excluded.revoked_at`,
        )
        .bind(
          permit.id,
          permit.engagementId,
          permit.permitNumber,
          permit.agentId,
          permit.agentName,
          permit.agentEmail,
          permit.status,
          permit.invitedAt,
          permit.revokedAt,
          permit.createdAt,
        )
        .run();
    },
    async saveLoginToken(token) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO agent_login_tokens (id, token_hash, email, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(token.id, token.tokenHash, token.email, token.expiresAt, token.usedAt, token.createdAt)
        .run();
    },
    async getLoginTokenByHash(hash) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM agent_login_tokens WHERE token_hash = ?`).bind(hash).first();
      if (!row) {
        return null;
      }
      return {
        id: String(row.id),
        tokenHash: String(row.token_hash),
        email: String(row.email),
        expiresAt: Number(row.expires_at),
        usedAt: row.used_at == null ? null : Number(row.used_at),
        createdAt: Number(row.created_at),
      };
    },
    async markLoginTokenUsed(id, usedAt) {
      await ensure();
      const result = await db
        .prepare(`UPDATE agent_login_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL`)
        .bind(usedAt, id)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async saveSession(session) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO agent_sessions (id, token_hash, email, expires_at, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(session.id, session.tokenHash, session.email, session.expiresAt, session.createdAt, session.revokedAt)
        .run();
    },
    async getSessionByHash(hash) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM agent_sessions WHERE token_hash = ?`).bind(hash).first();
      if (!row) {
        return null;
      }
      return {
        id: String(row.id),
        tokenHash: String(row.token_hash),
        email: String(row.email),
        expiresAt: Number(row.expires_at),
        createdAt: Number(row.created_at),
        revokedAt: row.revoked_at == null ? null : Number(row.revoked_at),
      };
    },
    async revokeSessionsForEmail(email, now) {
      await ensure();
      await db
        .prepare(`UPDATE agent_sessions SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL`)
        .bind(now, email)
        .run();
    },
    async getSettings(engagementId) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM engagement_delivery_settings WHERE engagement_id = ?`)
        .bind(engagementId)
        .first();
      if (!row) {
        return defaultSettings(engagementId);
      }
      return {
        engagementId,
        capacityOverride: asBool(row.capacity_override),
        expirationOverride: asBool(row.expiration_override),
        updatedAt: String(row.updated_at),
      };
    },
    async saveSettings(settings) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_delivery_settings (engagement_id, capacity_override, expiration_override, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(engagement_id) DO UPDATE SET capacity_override=excluded.capacity_override, expiration_override=excluded.expiration_override, updated_at=excluded.updated_at`,
        )
        .bind(
          settings.engagementId,
          settings.capacityOverride ? 1 : 0,
          settings.expirationOverride ? 1 : 0,
          settings.updatedAt,
        )
        .run();
    },
    async ensureCapacity(engagementId, reserved) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_capacity (engagement_id, reserved, accepted_total) VALUES (?, ?, 0)
           ON CONFLICT(engagement_id) DO UPDATE SET reserved=excluded.reserved`,
        )
        .bind(engagementId, reserved)
        .run();
    },
    async tryAddCapacity(engagementId, count, override) {
      await ensure();
      const result = override
        ? await db
            .prepare(
              `UPDATE engagement_capacity SET accepted_total = accepted_total + ? WHERE engagement_id = ?`,
            )
            .bind(count, engagementId)
            .run()
        : await db
            .prepare(
              `UPDATE engagement_capacity SET accepted_total = accepted_total + ? WHERE engagement_id = ? AND accepted_total + ? <= reserved`,
            )
            .bind(count, engagementId, count)
            .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async releaseCapacity(engagementId, count) {
      await ensure();
      await db
        .prepare(
          `UPDATE engagement_capacity SET accepted_total = CASE WHEN accepted_total > ? THEN accepted_total - ? ELSE 0 END WHERE engagement_id = ?`,
        )
        .bind(count, count, engagementId)
        .run();
    },
    async getCapacity(engagementId) {
      await ensure();
      const row = await db
        .prepare(`SELECT reserved FROM engagement_capacity WHERE engagement_id = ?`)
        .bind(engagementId)
        .first();
      const sum = await db
        .prepare(
          `SELECT COALESCE(SUM(adults + juveniles), 0) AS total FROM deliveries WHERE engagement_id = ? AND status != 'voided'`,
        )
        .bind(engagementId)
        .first<{ total: number }>();
      return {
        reserved: row ? Number(row.reserved) : 0,
        acceptedTotal: Number(sum?.total ?? 0),
      };
    },
    async insertDelivery(delivery) {
      await ensure();
      try {
        await db
          .prepare(
            `INSERT INTO deliveries (
              id, engagement_id, permit_id, permit_number, delivery_date, adults, juveniles, note,
              submitted_by_email, submitted_by_name, submitted_at, status, adult_rate, juvenile_rate,
              adult_amount, juvenile_amount, total_amount, submit_nonce, invoice_request_id, invoice_status,
              invoice_id, invoice_doc_number, invoice_sync_token, invoice_email_status, invoice_balance,
              invoice_total, invoice_url, invoice_error, invoice_attempts, invoice_next_retry_at,
              invoice_alerted, qbo_customer_id, invoice_lock_owner, invoice_lock_until, qbo_realm_id,
              invoice_desired, row_version
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            delivery.id,
            delivery.engagementId,
            delivery.permitId,
            delivery.permitNumber,
            delivery.deliveryDate,
            delivery.adults,
            delivery.juveniles,
            delivery.note,
            delivery.submittedByEmail,
            delivery.submittedByName,
            delivery.submittedAt,
            delivery.status,
            delivery.adultRate,
            delivery.juvenileRate,
            delivery.adultAmount,
            delivery.juvenileAmount,
            delivery.totalAmount,
            delivery.submitNonce,
            delivery.invoiceRequestId,
            delivery.invoiceStatus,
            delivery.invoiceId,
            delivery.invoiceDocNumber,
            delivery.invoiceSyncToken,
            delivery.invoiceEmailStatus,
            delivery.invoiceBalance,
            delivery.invoiceTotal,
            delivery.invoiceUrl,
            delivery.invoiceError,
            delivery.invoiceAttempts,
            delivery.invoiceNextRetryAt,
            delivery.invoiceAlerted ? 1 : 0,
            delivery.qboCustomerId,
            delivery.invoiceLockOwner,
            delivery.invoiceLockUntil,
            delivery.qboRealmId,
            delivery.invoiceDesired,
            delivery.rowVersion,
          )
          .run();
        return "inserted";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/UNIQUE|constraint/i.test(message)) {
          return "duplicate";
        }
        throw error;
      }
    },
    async getDelivery(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM deliveries WHERE id = ?`).bind(id).first();
      return row ? deliveryFromDb(row) : null;
    },
    async getDeliveryByNonce(nonce) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM deliveries WHERE submit_nonce = ?`).bind(nonce).first();
      return row ? deliveryFromDb(row) : null;
    },
    async listDeliveries(engagementId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM deliveries WHERE engagement_id = ? ORDER BY submitted_at`)
        .bind(engagementId)
        .all();
      return results.map(deliveryFromDb);
    },
    async listAllDeliveries() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM deliveries ORDER BY submitted_at`).all();
      return results.map(deliveryFromDb);
    },
    async listDeliveriesForPermit(permitId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM deliveries WHERE permit_id = ? ORDER BY submitted_at`)
        .bind(permitId)
        .all();
      return results.map(deliveryFromDb);
    },
    async saveDelivery(delivery) {
      await ensure();
      await db
        .prepare(
          `UPDATE deliveries SET delivery_date=?, adults=?, juveniles=?, note=?, status=?, adult_rate=?, juvenile_rate=?,
            adult_amount=?, juvenile_amount=?, total_amount=?, invoice_status=?, invoice_id=?, invoice_doc_number=?,
            invoice_sync_token=?, invoice_email_status=?, invoice_balance=?, invoice_total=?, invoice_url=?,
            invoice_error=?, invoice_attempts=?, invoice_next_retry_at=?, invoice_alerted=?, qbo_customer_id=?,
            invoice_lock_owner=?, invoice_lock_until=?, qbo_realm_id=?, invoice_desired=?, row_version=?,
            invoice_pending_realm_id=?, invoice_create_sent_at=?, invoice_create_unknown=?,
            invoice_suspect_id=?, invoice_suspect_doc_number=?
           WHERE id=?`,
        )
        .bind(
          delivery.deliveryDate,
          delivery.adults,
          delivery.juveniles,
          delivery.note,
          delivery.status,
          delivery.adultRate,
          delivery.juvenileRate,
          delivery.adultAmount,
          delivery.juvenileAmount,
          delivery.totalAmount,
          delivery.invoiceStatus,
          delivery.invoiceId,
          delivery.invoiceDocNumber,
          delivery.invoiceSyncToken,
          delivery.invoiceEmailStatus,
          delivery.invoiceBalance,
          delivery.invoiceTotal,
          delivery.invoiceUrl,
          delivery.invoiceError,
          delivery.invoiceAttempts,
          delivery.invoiceNextRetryAt,
          delivery.invoiceAlerted ? 1 : 0,
          delivery.qboCustomerId,
          delivery.invoiceLockOwner,
          delivery.invoiceLockUntil,
          delivery.qboRealmId,
          delivery.invoiceDesired,
          delivery.rowVersion,
          delivery.invoicePendingRealmId,
          delivery.invoiceCreateSentAt,
          delivery.invoiceCreateUnknown ? 1 : 0,
          delivery.invoiceSuspectId,
          delivery.invoiceSuspectDocNumber,
          delivery.id,
        )
        .run();
    },
    async markInvoiceManual(id, rowVersion, error) {
      await ensure();
      const result = await db
        .prepare(
          `UPDATE deliveries SET invoice_desired = 'manual', invoice_status = 'manual', invoice_error = ?
           WHERE id = ? AND row_version = ?`,
        )
        .bind(error, id, rowVersion)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async saveInvoiceResult(delivery, lockOwner) {
      await ensure();
      const result = await db
        .prepare(
          `UPDATE deliveries SET invoice_status=?, invoice_id=?, invoice_doc_number=?, invoice_sync_token=?,
            invoice_email_status=?, invoice_balance=?, invoice_total=?, invoice_url=?, invoice_error=?,
            invoice_attempts=?, invoice_next_retry_at=?, invoice_alerted=?, qbo_customer_id=?, qbo_realm_id=?,
            invoice_desired=?, invoice_pending_request_id=?, invoice_pending_body=?, invoice_pending_sync_token=?,
            invoice_pending_kind=?, invoice_pending_realm_id=?, invoice_create_sent_at=?, invoice_create_unknown=?,
            invoice_suspect_id=?, invoice_suspect_doc_number=?,
            invoice_lock_owner=NULL, invoice_lock_until=NULL
           WHERE id=? AND invoice_lock_owner=? AND row_version=?`,
        )
        .bind(
          delivery.invoiceStatus,
          delivery.invoiceId,
          delivery.invoiceDocNumber,
          delivery.invoiceSyncToken,
          delivery.invoiceEmailStatus,
          delivery.invoiceBalance,
          delivery.invoiceTotal,
          delivery.invoiceUrl,
          delivery.invoiceError,
          delivery.invoiceAttempts,
          delivery.invoiceNextRetryAt,
          delivery.invoiceAlerted ? 1 : 0,
          delivery.qboCustomerId,
          delivery.qboRealmId,
          delivery.invoiceDesired,
          delivery.invoicePendingRequestId,
          delivery.invoicePendingBody,
          delivery.invoicePendingSyncToken,
          delivery.invoicePendingKind,
          delivery.invoicePendingRealmId,
          delivery.invoiceCreateSentAt,
          delivery.invoiceCreateUnknown ? 1 : 0,
          delivery.invoiceSuspectId,
          delivery.invoiceSuspectDocNumber,
          delivery.id,
          lockOwner,
          delivery.rowVersion,
        )
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async savePendingWrite(id, pending) {
      await ensure();
      await db
        .prepare(
          `UPDATE deliveries SET invoice_pending_request_id=?, invoice_pending_body=?,
             invoice_pending_sync_token=?, invoice_pending_kind=?,
             invoice_pending_realm_id=COALESCE(?, invoice_pending_realm_id),
             invoice_create_sent_at=COALESCE(invoice_create_sent_at, ?),
             invoice_create_unknown=COALESCE(?, invoice_create_unknown)
           WHERE id=?`,
        )
        .bind(
          pending.requestId,
          pending.body,
          pending.syncToken,
          pending.kind,
          pending.realmId ?? null,
          pending.sentAt ?? null,
          pending.unknown == null ? null : pending.unknown ? 1 : 0,
          id,
        )
        .run();
    },
    async rememberInvoice(id, invoice) {
      await ensure();
      await db
        .prepare(
          `UPDATE deliveries SET invoice_id = ?, invoice_doc_number = ?, invoice_sync_token = ?, qbo_realm_id = ?,
             invoice_status = CASE WHEN invoice_desired IN ('manual', 'none') THEN invoice_status ELSE 'pending' END,
             invoice_next_retry_at = ?, invoice_lock_owner = NULL, invoice_lock_until = NULL
           WHERE id = ?`,
        )
        .bind(invoice.invoiceId, invoice.docNumber, invoice.syncToken, invoice.realmId, Date.now(), id)
        .run();
    },
    async releaseInvoiceLock(id, lockOwner) {
      await ensure();
      await db
        .prepare(
          `UPDATE deliveries SET invoice_lock_owner = NULL, invoice_lock_until = NULL,
             invoice_status = CASE WHEN invoice_status = 'creating' THEN 'pending' ELSE invoice_status END,
             invoice_next_retry_at = ?
           WHERE id = ? AND invoice_lock_owner = ?`,
        )
        .bind(Date.now(), id, lockOwner)
        .run();
    },
    async recordDelivery(delivery, reserved, override, agentEmail) {
      await ensure();
      await this.ensureCapacity(delivery.engagementId, reserved);
      try {
        const result = await db
          .prepare(
            `INSERT INTO deliveries (
              id, engagement_id, permit_id, permit_number, delivery_date, adults, juveniles, note,
              submitted_by_email, submitted_by_name, submitted_at, status, adult_rate, juvenile_rate,
              adult_amount, juvenile_amount, total_amount, submit_nonce, invoice_request_id, invoice_status,
              invoice_id, invoice_doc_number, invoice_sync_token, invoice_email_status, invoice_balance,
              invoice_total, invoice_url, invoice_error, invoice_attempts, invoice_next_retry_at,
              invoice_alerted, qbo_customer_id, invoice_lock_owner, invoice_lock_until, qbo_realm_id,
              invoice_desired, row_version
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS (
              ${
                firmsEnabled()
                  ? `SELECT 1 FROM engagement_permits p
              JOIN engagement_firm_assignments efa ON efa.engagement_id = p.engagement_id
              JOIN firms f ON f.id = efa.firm_id
              JOIN agent_firm_memberships m ON m.firm_id = f.id
              JOIN agents u ON u.id = m.agent_id
              WHERE p.id = ? AND p.status = 'active' AND u.status = 'active' AND f.status = 'active' AND u.email_normalized = ?`
                  : `SELECT 1 FROM engagement_permits p
              JOIN agents a ON a.id = p.agent_id
              WHERE p.id = ? AND p.status = 'active' AND a.status = 'active' AND a.email_normalized = ?`
              }
            ) AND (? = 1 OR (
              SELECT COALESCE(SUM(adults + juveniles), 0) FROM deliveries
              WHERE engagement_id = ? AND status != 'voided'
            ) + ? <= ?)`,
          )
          .bind(
            delivery.id,
            delivery.engagementId,
            delivery.permitId,
            delivery.permitNumber,
            delivery.deliveryDate,
            delivery.adults,
            delivery.juveniles,
            delivery.note,
            delivery.submittedByEmail,
            delivery.submittedByName,
            delivery.submittedAt,
            delivery.status,
            delivery.adultRate,
            delivery.juvenileRate,
            delivery.adultAmount,
            delivery.juvenileAmount,
            delivery.totalAmount,
            delivery.submitNonce,
            delivery.invoiceRequestId,
            delivery.invoiceStatus,
            delivery.invoiceId,
            delivery.invoiceDocNumber,
            delivery.invoiceSyncToken,
            delivery.invoiceEmailStatus,
            delivery.invoiceBalance,
            delivery.invoiceTotal,
            delivery.invoiceUrl,
            delivery.invoiceError,
            delivery.invoiceAttempts,
            delivery.invoiceNextRetryAt,
            delivery.invoiceAlerted ? 1 : 0,
            delivery.qboCustomerId,
            delivery.invoiceLockOwner,
            delivery.invoiceLockUntil,
            delivery.qboRealmId,
            delivery.invoiceDesired,
            delivery.rowVersion,
            delivery.permitId,
            agentEmail,
            override ? 1 : 0,
            delivery.engagementId,
            delivery.adults + delivery.juveniles,
            reserved,
          )
          .run();
        if ((result.meta?.changes ?? 0) === 0) {
          const permit = await this.getPermit(delivery.permitId);
          if (firmsEnabled()) {
            const agent = await this.getAgentByEmail(agentEmail);
            const { getFirmStore } = await import("./firm-store");
            const firms = getFirmStore();
            const firmStore = await firms;
            const firm = agent?.firmId ? await firmStore.getFirm(agent.firmId) : null;
            const assignment = permit ? await firmStore.getAssignment(permit.engagementId) : null;
            if (
              !permit ||
              permit.status !== "active" ||
              !agent ||
              agent.status !== "active" ||
              !firm ||
              firm.status !== "active" ||
              assignment?.firmId !== firm.id
            ) {
              return "forbidden";
            }
          } else {
            const agent = permit?.agentId ? await this.getAgent(permit.agentId) : null;
            if (!permit || permit.status !== "active" || !agent || agent.status !== "active" || agent.email !== agentEmail) {
              return "forbidden";
            }
          }
          return "capacity";
        }
        return "inserted";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/UNIQUE|constraint/i.test(message)) {
          return "duplicate";
        }
        throw error;
      }
    },
    async markVoided(id) {
      await ensure();
      const previous = await this.getDelivery(id);
      if (!previous || previous.status === "voided") {
        return null;
      }
      const result = await db
        .prepare(
          `UPDATE deliveries SET status = 'voided', row_version = row_version + 1,
             invoice_desired = 'void',
             invoice_status = 'pending',
             invoice_next_retry_at = ?
           WHERE id = ? AND status != 'voided' AND row_version = ?`,
        )
        .bind(Date.now(), id, previous.rowVersion)
        .run();
      return (result.meta?.changes ?? 0) > 0 ? previous : null;
    },
    async applyCorrection(next, reserved, override, audit) {
      await ensure();
      const results = await db.batch([
        db
          .prepare(
            `UPDATE deliveries SET delivery_date = ?, adults = ?, juveniles = ?, status = 'corrected',
               adult_amount = ?, juvenile_amount = ?, total_amount = ?, row_version = row_version + 1,
               invoice_desired = CASE WHEN invoice_desired = 'manual' THEN 'manual' ELSE 'update' END,
               invoice_status = CASE WHEN invoice_desired = 'manual' THEN invoice_status ELSE 'pending' END,
               invoice_next_retry_at = ?
             WHERE id = ? AND status != 'voided' AND row_version = ?
               AND (? = 1 OR (
                 SELECT COALESCE(SUM(adults + juveniles), 0) FROM deliveries
                 WHERE engagement_id = ? AND status != 'voided' AND id != ?
               ) + ? <= ?)`,
          )
          .bind(
            next.deliveryDate,
            next.adults,
            next.juveniles,
            next.adultAmount,
            next.juvenileAmount,
            next.totalAmount,
            Date.now(),
            next.id,
            next.rowVersion,
            override ? 1 : 0,
            next.engagementId,
            next.id,
            next.adults + next.juveniles,
            reserved,
          ),
        db
          .prepare(
            `INSERT INTO delivery_audit (id, delivery_id, action, reason, actor, at, before_json, after_json)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?
             WHERE changes() > 0`,
          )
          .bind(
            audit.id,
            audit.deliveryId,
            audit.action,
            audit.reason,
            audit.actor,
            audit.at,
            audit.beforeJson,
            audit.afterJson,
          ),
      ]);
      const changed = Number(results[0]?.meta?.changes ?? 0);
      if (changed > 0) {
        return "ok";
      }
      const current = await this.getDelivery(next.id);
      if (!current || current.status === "voided" || current.rowVersion !== next.rowVersion) {
        return "missing";
      }
      return "capacity";
    },
    async queueInvoiceRetry(id, now) {
      await ensure();
      await db
        .prepare(
          `UPDATE deliveries SET invoice_next_retry_at = ?,
             invoice_status = CASE WHEN invoice_status = 'failed' THEN 'pending' ELSE invoice_status END
           WHERE id = ? AND invoice_desired IN ('create', 'update', 'void')`,
        )
        .bind(now, id)
        .run();
    },
    async claimInvoiceWork(id, now, owner, ttlMs) {
      await ensure();
      const result = await db
        .prepare(
          `UPDATE deliveries SET invoice_status = 'creating', invoice_lock_owner = ?, invoice_lock_until = ?
           WHERE id = ? AND invoice_desired IN ('create', 'update', 'void')
             AND (invoice_lock_until IS NULL OR invoice_lock_until <= ?)
             AND (
             (invoice_status IN ('pending', 'failed') AND (invoice_next_retry_at IS NULL OR invoice_next_retry_at <= ?))
             OR (invoice_status = 'creating' AND (invoice_lock_until IS NULL OR invoice_lock_until <= ?))
           )`,
        )
        .bind(owner, now + ttlMs, id, now, now, now)
        .run();
      if ((result.meta?.changes ?? 0) === 0) {
        return null;
      }
      return this.getDelivery(id);
    },
    async listDueInvoices(now, limit) {
      await ensure();
      const { results } = await db
        .prepare(
          `SELECT * FROM deliveries WHERE invoice_desired IN ('create', 'update', 'void') AND (
             (invoice_status IN ('pending', 'failed') AND (invoice_next_retry_at IS NULL OR invoice_next_retry_at <= ?))
             OR (invoice_status = 'creating' AND (invoice_lock_until IS NULL OR invoice_lock_until <= ?))
           )
           ORDER BY submitted_at LIMIT ?`,
        )
        .bind(now, now, limit)
        .all();
      return results.map(deliveryFromDb);
    },
    async addAudit(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO delivery_audit (id, delivery_id, action, reason, actor, at, before_json, after_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.id, row.deliveryId, row.action, row.reason, row.actor, row.at, row.beforeJson, row.afterJson)
        .run();
    },
    async listAudit(deliveryId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM delivery_audit WHERE delivery_id = ? ORDER BY at`)
        .bind(deliveryId)
        .all();
      return results.map((row) => ({
        id: String(row.id),
        deliveryId: String(row.delivery_id),
        action: String(row.action),
        reason: String(row.reason),
        actor: String(row.actor),
        at: String(row.at),
        beforeJson: row.before_json ? String(row.before_json) : null,
        afterJson: row.after_json ? String(row.after_json) : null,
      }));
    },
    async listAllAudit() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM delivery_audit ORDER BY at`).all();
      return results.map((row) => ({
        id: String(row.id),
        deliveryId: String(row.delivery_id),
        action: String(row.action),
        reason: String(row.reason),
        actor: String(row.actor),
        at: String(row.at),
        beforeJson: row.before_json ? String(row.before_json) : null,
        afterJson: row.after_json ? String(row.after_json) : null,
      }));
    },
    async getQboConnection() {
      await ensure();
      const row = await db.prepare(`SELECT * FROM qbo_connection WHERE id = 1`).first();
      if (!row) {
        return null;
      }
      return {
        environment: String(row.environment),
        realmId: String(row.realm_id),
        refreshTokenEnc: String(row.refresh_token_enc),
        accessTokenEnc: row.access_token_enc ? String(row.access_token_enc) : null,
        accessExpiresAt: row.access_expires_at == null ? null : Number(row.access_expires_at),
        refreshExpiresAt: row.refresh_expires_at == null ? null : Number(row.refresh_expires_at),
        tokenVersion: Number(row.token_version),
        incomeItemId: row.income_item_id ? String(row.income_item_id) : null,
        incomeItemName: row.income_item_name ? String(row.income_item_name) : null,
        connectedAt: String(row.connected_at),
        status: row.status as QboConnectionRecord["status"],
        lastError: row.last_error ? String(row.last_error) : null,
      };
    },
    async saveQboConnection(connection) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO qbo_connection (
            id, environment, realm_id, refresh_token_enc, access_token_enc, access_expires_at, refresh_expires_at,
            token_version, income_item_id, income_item_name, connected_at, status, last_error
          ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET environment=excluded.environment, realm_id=excluded.realm_id,
            refresh_token_enc=excluded.refresh_token_enc, access_token_enc=excluded.access_token_enc,
            access_expires_at=excluded.access_expires_at, refresh_expires_at=excluded.refresh_expires_at,
            token_version=excluded.token_version, income_item_id=excluded.income_item_id,
            income_item_name=excluded.income_item_name, connected_at=excluded.connected_at,
            status=excluded.status, last_error=excluded.last_error`,
        )
        .bind(
          connection.environment,
          connection.realmId,
          connection.refreshTokenEnc,
          connection.accessTokenEnc,
          connection.accessExpiresAt,
          connection.refreshExpiresAt,
          connection.tokenVersion,
          connection.incomeItemId,
          connection.incomeItemName,
          connection.connectedAt,
          connection.status,
          connection.lastError,
        )
        .run();
    },
    async saveOAuthState(state, environment, expiresAt, adminSession) {
      await ensure();
      await db
        .prepare(`INSERT INTO qbo_oauth_states (state, environment, expires_at, admin_session) VALUES (?, ?, ?, ?)`)
        .bind(state, environment, expiresAt, adminSession)
        .run();
    },
    async takeOAuthState(state, now, adminSession) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM qbo_oauth_states WHERE state = ? AND admin_session = ?`)
        .bind(state, adminSession)
        .first();
      const deleted = await db
        .prepare(`DELETE FROM qbo_oauth_states WHERE state = ? AND admin_session = ?`)
        .bind(state, adminSession)
        .run();
      if (!row || (deleted.meta?.changes ?? 0) === 0 || Number(row.expires_at) < now) {
        return null;
      }
      return { environment: String(row.environment) };
    },
    async getCustomer(engagementId, realmId) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM qbo_customers WHERE engagement_id = ? AND realm_id = ?`)
        .bind(engagementId, realmId)
        .first();
      if (!row) {
        return null;
      }
      return {
        engagementId,
        realmId: String(row.realm_id),
        customerId: String(row.customer_id),
        displayName: String(row.display_name),
      };
    },
    async saveCustomer(customer) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO qbo_customers (engagement_id, realm_id, customer_id, display_name) VALUES (?, ?, ?, ?)
           ON CONFLICT(engagement_id) DO UPDATE SET realm_id=excluded.realm_id, customer_id=excluded.customer_id, display_name=excluded.display_name`,
        )
        .bind(customer.engagementId, customer.realmId, customer.customerId, customer.displayName)
        .run();
    },
    async claimAlert(problemKey, sentAt) {
      await ensure();
      try {
        await db.prepare(`INSERT INTO ops_alerts (problem_key, sent_at) VALUES (?, ?)`).bind(problemKey, sentAt).run();
        return true;
      } catch {
        return false;
      }
    },
    async clearAlert(problemKey) {
      await ensure();
      await db.prepare(`DELETE FROM ops_alerts WHERE problem_key = ?`).bind(problemKey).run();
    },
    async acquireRefreshLock(owner, now, ttlMs) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO qbo_refresh_lock (id, locked_until, owner) VALUES (1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET locked_until=excluded.locked_until, owner=excluded.owner
           WHERE qbo_refresh_lock.locked_until <= ? OR qbo_refresh_lock.owner = ?`,
        )
        .bind(now + ttlMs, owner, now, owner)
        .run();
      const row = await db.prepare(`SELECT owner, locked_until FROM qbo_refresh_lock WHERE id = 1`).first();
      return Boolean(row && String(row.owner) === owner && Number(row.locked_until) > now);
    },
    async releaseRefreshLock(owner) {
      await ensure();
      await db.prepare(`DELETE FROM qbo_refresh_lock WHERE id = 1 AND owner = ?`).bind(owner).run();
    },
  };
}

let cached: AgentStore | null = null;
let loadedDisk = false;

export async function getAgentStore(): Promise<AgentStore> {
  if (resolveStorageAdapter() === "cloudflare") {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const { env } = await getCloudflareContext({ async: true });
    const db = (env as { ENGAGEMENTS?: D1Binding }).ENGAGEMENTS;
    if (!db) {
      throw new Error("Agent portal requires the ENGAGEMENTS D1 binding.");
    }
    return createD1AgentStore(db);
  }
  persistEnabled = process.env.NODE_ENV !== "test" && process.env.VITEST !== "true";
  if (!cached) {
    cached = createMemoryAgentStore();
  }
  if (persistEnabled) {
    // Next.js can load this module in more than one server bundle. Re-read the
    // file so a connect in a route handler is visible to the admin page.
    await loadMemoryFromDisk();
    loadedDisk = true;
  }
  return cached;
}
