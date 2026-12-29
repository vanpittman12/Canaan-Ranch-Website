/**
 * Agent portal persistence. D1 on Cloudflare (runtime CREATE TABLE IF NOT
 * EXISTS + migration 0005). Local/dev/tests use an in-memory store, optionally
 * persisted to data/agent-portal.json when STORAGE_ADAPTER is file.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveStorageAdapter } from "../storage/resolve";
import { AGENT_PORTAL_SCHEMA } from "./schema";
import type {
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
  batch(statements: D1Statement[]): Promise<unknown>;
};

export type AgentStore = {
  listPermits(engagementId: string): Promise<PermitRecord[]>;
  listPermitsByEmail(email: string): Promise<PermitRecord[]>;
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
  listDeliveriesForPermit(permitId: string): Promise<DeliveryRecord[]>;
  saveDelivery(delivery: DeliveryRecord): Promise<void>;
  claimInvoiceWork(id: string, now: number): Promise<DeliveryRecord | null>;
  listDueInvoices(now: number, limit: number): Promise<DeliveryRecord[]>;
  addAudit(row: DeliveryAuditRecord): Promise<void>;
  listAudit(deliveryId: string): Promise<DeliveryAuditRecord[]>;
  getQboConnection(): Promise<QboConnectionRecord | null>;
  saveQboConnection(connection: QboConnectionRecord): Promise<void>;
  saveOAuthState(state: string, environment: string, expiresAt: number): Promise<void>;
  takeOAuthState(state: string, now: number): Promise<{ environment: string } | null>;
  getCustomer(engagementId: string): Promise<QboCustomerRecord | null>;
  saveCustomer(row: QboCustomerRecord): Promise<void>;
  claimAlert(problemKey: string, sentAt: string): Promise<boolean>;
  clearAlert(problemKey: string): Promise<void>;
  acquireRefreshLock(owner: string, now: number, ttlMs: number): Promise<boolean>;
  releaseRefreshLock(owner: string): Promise<void>;
};

type MemoryData = {
  permits: PermitRecord[];
  tokens: LoginTokenRecord[];
  sessions: AgentSessionRecord[];
  settings: DeliverySettings[];
  capacity: Array<{ engagementId: string; reserved: number; acceptedTotal: number }>;
  deliveries: DeliveryRecord[];
  audit: DeliveryAuditRecord[];
  connection: QboConnectionRecord | null;
  oauth: Array<{ state: string; environment: string; expiresAt: number }>;
  customers: QboCustomerRecord[];
  alerts: Array<{ problemKey: string; sentAt: string }>;
  lock: { lockedUntil: number; owner: string } | null;
};

function emptyMemory(): MemoryData {
  return {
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
    async listPermits(engagementId) {
      return memory.permits.filter((row) => row.engagementId === engagementId);
    },
    async listPermitsByEmail(email) {
      return memory.permits.filter((row) => row.agentEmail === email);
    },
    async getPermit(id) {
      return memory.permits.find((row) => row.id === id) ?? null;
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
      return row ? { reserved: row.reserved, acceptedTotal: row.acceptedTotal } : null;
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
    async claimInvoiceWork(id, now) {
      return withMemoryLock(async () => {
        const row = memory.deliveries.find((item) => item.id === id);
        if (!row) {
          return null;
        }
        if (row.invoiceStatus === "creating") {
          return null;
        }
        if (row.invoiceStatus !== "pending" && row.invoiceStatus !== "failed") {
          return null;
        }
        if (row.invoiceNextRetryAt && row.invoiceNextRetryAt > now) {
          return null;
        }
        row.invoiceStatus = "creating";
        await saveMemoryToDisk();
        return { ...row };
      });
    },
    async listDueInvoices(now, limit) {
      return memory.deliveries
        .filter(
          (row) =>
            (row.invoiceStatus === "pending" || row.invoiceStatus === "failed") &&
            (!row.invoiceNextRetryAt || row.invoiceNextRetryAt <= now) &&
            row.status !== "voided",
        )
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
    async getQboConnection() {
      return memory.connection;
    },
    async saveQboConnection(connection) {
      await withMemoryLock(async () => {
        memory.connection = connection;
        await saveMemoryToDisk();
      });
    },
    async saveOAuthState(state, environment, expiresAt) {
      await withMemoryLock(async () => {
        memory.oauth.push({ state, environment, expiresAt });
        await saveMemoryToDisk();
      });
    },
    async takeOAuthState(state, now) {
      return withMemoryLock(async () => {
        const index = memory.oauth.findIndex((row) => row.state === state);
        if (index === -1) {
          return null;
        }
        const row = memory.oauth[index];
        memory.oauth.splice(index, 1);
        await saveMemoryToDisk();
        if (row.expiresAt < now) {
          return null;
        }
        return { environment: row.environment };
      });
    },
    async getCustomer(engagementId) {
      return memory.customers.find((row) => row.engagementId === engagementId) ?? null;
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

function permitFromDb(row: Record<string, unknown>): PermitRecord {
  return {
    id: String(row.id),
    engagementId: String(row.engagement_id),
    permitNumber: String(row.permit_number),
    agentName: String(row.agent_name),
    agentEmail: String(row.agent_email),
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
  };
}

let d1SchemaReady = false;

export function createD1AgentStore(db: D1Binding): AgentStore {
  const ensure = async () => {
    if (d1SchemaReady) {
      return;
    }
    await db.batch(AGENT_PORTAL_SCHEMA.map((sql) => db.prepare(sql)));
    d1SchemaReady = true;
  };

  return {
    async listPermits(engagementId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM engagement_permits WHERE engagement_id = ? ORDER BY created_at`)
        .bind(engagementId)
        .all();
      return results.map(permitFromDb);
    },
    async listPermitsByEmail(email) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM engagement_permits WHERE agent_email = ?`)
        .bind(email)
        .all();
      return results.map(permitFromDb);
    },
    async getPermit(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM engagement_permits WHERE id = ?`).bind(id).first();
      return row ? permitFromDb(row) : null;
    },
    async upsertPermit(permit) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_permits (id, engagement_id, permit_number, agent_name, agent_email, status, invited_at, revoked_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET permit_number=excluded.permit_number, agent_name=excluded.agent_name, agent_email=excluded.agent_email, status=excluded.status, invited_at=excluded.invited_at, revoked_at=excluded.revoked_at`,
        )
        .bind(
          permit.id,
          permit.engagementId,
          permit.permitNumber,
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
        .prepare(`SELECT reserved, accepted_total FROM engagement_capacity WHERE engagement_id = ?`)
        .bind(engagementId)
        .first();
      return row ? { reserved: Number(row.reserved), acceptedTotal: Number(row.accepted_total) } : null;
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
              invoice_alerted, qbo_customer_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          )
          .run();
        return "inserted";
      } catch {
        return "duplicate";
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
            invoice_error=?, invoice_attempts=?, invoice_next_retry_at=?, invoice_alerted=?, qbo_customer_id=?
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
          delivery.id,
        )
        .run();
    },
    async claimInvoiceWork(id, now) {
      await ensure();
      const result = await db
        .prepare(
          `UPDATE deliveries SET invoice_status = 'creating'
           WHERE id = ? AND invoice_status IN ('pending', 'failed')
             AND (invoice_next_retry_at IS NULL OR invoice_next_retry_at <= ?)`,
        )
        .bind(id, now)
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
          `SELECT * FROM deliveries WHERE status != 'voided' AND invoice_status IN ('pending', 'failed')
           AND (invoice_next_retry_at IS NULL OR invoice_next_retry_at <= ?)
           ORDER BY submitted_at LIMIT ?`,
        )
        .bind(now, limit)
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
    async saveOAuthState(state, environment, expiresAt) {
      await ensure();
      await db
        .prepare(`INSERT INTO qbo_oauth_states (state, environment, expires_at) VALUES (?, ?, ?)`)
        .bind(state, environment, expiresAt)
        .run();
    },
    async takeOAuthState(state, now) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM qbo_oauth_states WHERE state = ?`).bind(state).first();
      await db.prepare(`DELETE FROM qbo_oauth_states WHERE state = ?`).bind(state).run();
      if (!row || Number(row.expires_at) < now) {
        return null;
      }
      return { environment: String(row.environment) };
    },
    async getCustomer(engagementId) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM qbo_customers WHERE engagement_id = ?`).bind(engagementId).first();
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
