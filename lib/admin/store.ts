/**
 * Admin oversight persistence. D1 on Cloudflare (runtime CREATE TABLE IF NOT
 * EXISTS + migration 0007). Local/dev/tests use memory, optionally persisted
 * to data/admin-oversight.json when STORAGE_ADAPTER is file.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveStorageAdapter } from "../storage/resolve";
import { ADMIN_OVERSIGHT_SCHEMA } from "./schema";
import type {
  AdminEvent,
  AdminNote,
  PaymentRefreshState,
  PaymentSnapshot,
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

export type AdminOversightStore = {
  listNotes(engagementId: string): Promise<AdminNote[]>;
  addNote(note: AdminNote): Promise<void>;
  deleteNote(id: string, engagementId: string): Promise<boolean>;
  listEvents(engagementId: string): Promise<AdminEvent[]>;
  addEvent(event: AdminEvent): Promise<void>;
  getSnapshot(deliveryId: string): Promise<PaymentSnapshot | null>;
  listSnapshots(): Promise<PaymentSnapshot[]>;
  saveSnapshot(snapshot: PaymentSnapshot): Promise<void>;
  getRefreshState(): Promise<PaymentRefreshState>;
  saveRefreshState(state: PaymentRefreshState): Promise<void>;
};

type MemoryData = {
  notes: AdminNote[];
  events: AdminEvent[];
  snapshots: PaymentSnapshot[];
  refresh: PaymentRefreshState;
};

function emptyMemory(): MemoryData {
  return {
    notes: [],
    events: [],
    snapshots: [],
    refresh: { lastAttemptAt: null, lastSuccessAt: null, lastError: null },
  };
}

let memory = emptyMemory();
let persistEnabled = false;

function dataPath() {
  const dir = process.env.STORAGE_DATA_DIR
    ? path.resolve(process.env.STORAGE_DATA_DIR)
    : path.join(process.cwd(), "data");
  return path.join(dir, "admin-oversight.json");
}

async function loadMemoryFromDisk() {
  try {
    const raw = await readFile(dataPath(), "utf8");
    const parsed = JSON.parse(raw) as MemoryData;
    memory = {
      notes: parsed.notes ?? [],
      events: parsed.events ?? [],
      snapshots: parsed.snapshots ?? [],
      refresh: parsed.refresh ?? emptyMemory().refresh,
    };
  } catch {
    memory = emptyMemory();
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

function parsePayments(raw: string | null): PaymentSnapshot["payments"] {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as PaymentSnapshot["payments"];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function snapshotFromDb(row: Record<string, unknown>): PaymentSnapshot {
  return {
    deliveryId: String(row.delivery_id),
    engagementId: String(row.engagement_id),
    qboInvoiceId: String(row.qbo_invoice_id),
    docNumber: row.doc_number ? String(row.doc_number) : null,
    status: row.status as PaymentSnapshot["status"],
    amountPaid: Number(row.amount_paid ?? 0),
    dateLastPaid: row.date_last_paid ? String(row.date_last_paid) : null,
    balance: row.balance == null ? null : Number(row.balance),
    totalAmt: row.total_amt == null ? null : Number(row.total_amt),
    totalTax: row.total_tax == null ? null : Number(row.total_tax),
    pretaxAmt: row.pretax_amt == null ? null : Number(row.pretax_amt),
    creditedAmt: row.credited_amt == null ? null : Number(row.credited_amt),
    pretaxNeedsCheck: Number(row.pretax_needs_check ?? 0) === 1,
    dueDate: row.due_date ? String(row.due_date) : null,
    emailStatus: row.email_status ? String(row.email_status) : null,
    payments: parsePayments(row.payments_json ? String(row.payments_json) : null),
    lastRefreshed: String(row.last_refreshed),
    lastError: row.last_error ? String(row.last_error) : null,
  };
}

export function createMemoryAdminStore(): AdminOversightStore {
  return {
    async listNotes(engagementId) {
      return memory.notes
        .filter((row) => row.engagementId === engagementId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async addNote(note) {
      memory.notes.push(note);
      await saveMemoryToDisk();
    },
    async deleteNote(id, engagementId) {
      const before = memory.notes.length;
      memory.notes = memory.notes.filter((row) => !(row.id === id && row.engagementId === engagementId));
      await saveMemoryToDisk();
      return memory.notes.length < before;
    },
    async listEvents(engagementId) {
      return memory.events
        .filter((row) => row.engagementId === engagementId)
        .sort((a, b) => b.at.localeCompare(a.at));
    },
    async addEvent(event) {
      memory.events.push(event);
      await saveMemoryToDisk();
    },
    async getSnapshot(deliveryId) {
      return memory.snapshots.find((row) => row.deliveryId === deliveryId) ?? null;
    },
    async listSnapshots() {
      return [...memory.snapshots];
    },
    async saveSnapshot(snapshot) {
      const index = memory.snapshots.findIndex((row) => row.deliveryId === snapshot.deliveryId);
      if (index === -1) {
        memory.snapshots.push(snapshot);
      } else {
        memory.snapshots[index] = snapshot;
      }
      await saveMemoryToDisk();
    },
    async getRefreshState() {
      return { ...memory.refresh };
    },
    async saveRefreshState(state) {
      memory.refresh = { ...state };
      await saveMemoryToDisk();
    },
  };
}

const d1Ready = new WeakSet<D1Binding>();

export function createD1AdminStore(db: D1Binding): AdminOversightStore {
  const ensure = async () => {
    if (d1Ready.has(db)) {
      return;
    }
    await db.batch(
      ADMIN_OVERSIGHT_SCHEMA.filter((sql) => !sql.startsWith("INSERT OR IGNORE")).map((sql) => db.prepare(sql)),
    );
    const payoutLinks = await db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'firm_commission_payout_invoices'`)
      .first();
    if (payoutLinks) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO firm_commission_invoice_claims (invoice_id, payout_id, created_at)
           SELECT invoice_id, MIN(payout_id), '1970-01-01T00:00:00.000Z'
           FROM firm_commission_payout_invoices
           GROUP BY invoice_id`,
        )
        .run();
    }
    for (const column of [
      "total_tax REAL",
      "pretax_amt REAL",
      "credited_amt REAL",
      "pretax_needs_check INTEGER NOT NULL DEFAULT 0",
    ]) {
      try {
        await db.prepare(`ALTER TABLE invoice_payment_snapshots ADD COLUMN ${column}`).run();
      } catch {
        // Column already exists on databases created from the current schema.
      }
    }
    d1Ready.add(db);
  };

  return {
    async listNotes(engagementId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM admin_notes WHERE engagement_id = ? ORDER BY created_at DESC`)
        .bind(engagementId)
        .all();
      return results.map((row) => ({
        id: String(row.id),
        engagementId: String(row.engagement_id),
        body: String(row.body),
        author: String(row.author),
        createdAt: String(row.created_at),
      }));
    },
    async addNote(note) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO admin_notes (id, engagement_id, body, author, created_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(note.id, note.engagementId, note.body, note.author, note.createdAt)
        .run();
    },
    async deleteNote(id, engagementId) {
      await ensure();
      const result = await db
        .prepare(`DELETE FROM admin_notes WHERE id = ? AND engagement_id = ?`)
        .bind(id, engagementId)
        .run();
      return Number(result.meta?.changes ?? 0) > 0;
    },
    async listEvents(engagementId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM admin_events WHERE engagement_id = ? ORDER BY at DESC`)
        .bind(engagementId)
        .all();
      return results.map((row) => ({
        id: String(row.id),
        engagementId: String(row.engagement_id),
        kind: String(row.kind),
        summary: String(row.summary),
        actor: String(row.actor),
        at: String(row.at),
        detail: row.detail ? String(row.detail) : null,
      }));
    },
    async addEvent(event) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO admin_events (id, engagement_id, kind, summary, actor, at, detail)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(event.id, event.engagementId, event.kind, event.summary, event.actor, event.at, event.detail)
        .run();
    },
    async getSnapshot(deliveryId) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM invoice_payment_snapshots WHERE delivery_id = ?`)
        .bind(deliveryId)
        .first();
      return row ? snapshotFromDb(row) : null;
    },
    async listSnapshots() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM invoice_payment_snapshots`).all();
      return results.map(snapshotFromDb);
    },
    async saveSnapshot(snapshot) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO invoice_payment_snapshots (
            delivery_id, engagement_id, qbo_invoice_id, doc_number, status, amount_paid,
            date_last_paid, balance, total_amt, total_tax, pretax_amt, credited_amt, pretax_needs_check,
            due_date, email_status, payments_json, last_refreshed, last_error
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(delivery_id) DO UPDATE SET
            engagement_id=excluded.engagement_id,
            qbo_invoice_id=excluded.qbo_invoice_id,
            doc_number=excluded.doc_number,
            status=excluded.status,
            amount_paid=excluded.amount_paid,
            date_last_paid=excluded.date_last_paid,
            balance=excluded.balance,
            total_amt=excluded.total_amt,
            total_tax=excluded.total_tax,
            pretax_amt=excluded.pretax_amt,
            credited_amt=excluded.credited_amt,
            pretax_needs_check=excluded.pretax_needs_check,
            due_date=excluded.due_date,
            email_status=excluded.email_status,
            payments_json=excluded.payments_json,
            last_refreshed=excluded.last_refreshed,
            last_error=excluded.last_error`,
        )
        .bind(
          snapshot.deliveryId,
          snapshot.engagementId,
          snapshot.qboInvoiceId,
          snapshot.docNumber,
          snapshot.status,
          snapshot.amountPaid,
          snapshot.dateLastPaid,
          snapshot.balance,
          snapshot.totalAmt,
          snapshot.totalTax,
          snapshot.pretaxAmt,
          snapshot.creditedAmt,
          snapshot.pretaxNeedsCheck ? 1 : 0,
          snapshot.dueDate,
          snapshot.emailStatus,
          JSON.stringify(snapshot.payments),
          snapshot.lastRefreshed,
          snapshot.lastError,
        )
        .run();
    },
    async getRefreshState() {
      await ensure();
      const row = await db.prepare(`SELECT * FROM payment_refresh_state WHERE id = 1`).first();
      return {
        lastAttemptAt: row?.last_attempt_at ? String(row.last_attempt_at) : null,
        lastSuccessAt: row?.last_success_at ? String(row.last_success_at) : null,
        lastError: row?.last_error ? String(row.last_error) : null,
      };
    },
    async saveRefreshState(state) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO payment_refresh_state (id, last_attempt_at, last_success_at, last_error)
           VALUES (1, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             last_attempt_at=excluded.last_attempt_at,
             last_success_at=excluded.last_success_at,
             last_error=excluded.last_error`,
        )
        .bind(state.lastAttemptAt, state.lastSuccessAt, state.lastError)
        .run();
    },
  };
}

let cached: AdminOversightStore | null = null;

export function resetAdminStoreForTests() {
  memory = emptyMemory();
  persistEnabled = false;
  cached = null;
}

export async function getAdminStore(): Promise<AdminOversightStore> {
  if (resolveStorageAdapter() === "cloudflare") {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const { env } = await getCloudflareContext({ async: true });
    const db = (env as { ENGAGEMENTS?: D1Binding }).ENGAGEMENTS;
    if (!db) {
      throw new Error("Admin oversight requires the ENGAGEMENTS D1 binding.");
    }
    return createD1AdminStore(db);
  }
  persistEnabled = process.env.NODE_ENV !== "test" && process.env.VITEST !== "true";
  if (!cached) {
    cached = createMemoryAdminStore();
  }
  if (persistEnabled) {
    await loadMemoryFromDisk();
  }
  return cached;
}
