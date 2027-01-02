/**
 * Recipient-site persistence. D1 on Cloudflare. Local/dev/tests use memory,
 * optionally persisted to data/recipient-records.json when STORAGE_ADAPTER is file.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveStorageAdapter } from "../storage/resolve";
import { RECIPIENT_RECORDS_SCHEMA } from "./schema";
import {
  DEFAULT_ENDOWMENT_RATE_CENTS,
  DEFAULT_OVERDUE_DAYS,
  DEFAULT_RATE_EFFECTIVE_FROM,
  type EndowmentAccrual,
  type EndowmentDeposit,
  type ProjectSummaryRecord,
  type RateHistoryRecord,
  type RecipientSettings,
  type RecordAudit,
  type TortoiseLogRecord,
  type TransferRecord,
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

export type RecipientStore = {
  getSettings(): Promise<RecipientSettings>;
  saveSettings(settings: RecipientSettings): Promise<void>;
  listRateHistory(): Promise<RateHistoryRecord[]>;
  addRateHistory(row: RateHistoryRecord): Promise<void>;
  listLog(permitId: string, includeDeleted?: boolean): Promise<TortoiseLogRecord[]>;
  listAllLog(includeDeleted?: boolean): Promise<TortoiseLogRecord[]>;
  getLog(id: string): Promise<TortoiseLogRecord | null>;
  saveLog(row: TortoiseLogRecord): Promise<void>;
  addLogAudit(row: RecordAudit): Promise<void>;
  listLogAudit(permitId: string): Promise<RecordAudit[]>;
  getTransferByDelivery(deliveryId: string): Promise<TransferRecord | null>;
  getTransfer(id: string): Promise<TransferRecord | null>;
  listTransfers(permitId?: string): Promise<TransferRecord[]>;
  saveTransfer(row: TransferRecord): Promise<void>;
  addTransferAudit(row: RecordAudit): Promise<void>;
  listTransferAudit(permitId: string): Promise<RecordAudit[]>;
  getSummary(permitId: string): Promise<ProjectSummaryRecord | null>;
  listSummaries(): Promise<ProjectSummaryRecord[]>;
  saveSummary(row: ProjectSummaryRecord): Promise<void>;
  listAccruals(permitId?: string): Promise<EndowmentAccrual[]>;
  replacePermitAccruals(permitId: string, rows: EndowmentAccrual[]): Promise<void>;
  listDeposits(): Promise<EndowmentDeposit[]>;
  saveDeposit(row: EndowmentDeposit): Promise<void>;
};

type MemoryData = {
  settings: RecipientSettings | null;
  rates: RateHistoryRecord[];
  logs: TortoiseLogRecord[];
  logAudit: RecordAudit[];
  transfers: TransferRecord[];
  transferAudit: RecordAudit[];
  summaries: ProjectSummaryRecord[];
  accruals: EndowmentAccrual[];
  deposits: EndowmentDeposit[];
};

function defaultSettings(): RecipientSettings {
  return {
    endowmentRateCents: DEFAULT_ENDOWMENT_RATE_CENTS,
    overdueDays: DEFAULT_OVERDUE_DAYS,
    updatedAt: "1970-01-01T00:00:00.000Z",
    updatedBy: "system",
  };
}

function defaultRate(): RateHistoryRecord {
  return {
    id: "default-rate",
    rateCents: DEFAULT_ENDOWMENT_RATE_CENTS,
    effectiveFrom: DEFAULT_RATE_EFFECTIVE_FROM,
    createdAt: "1970-01-01T00:00:00.000Z",
    createdBy: "system",
  };
}

function emptyMemory(): MemoryData {
  return {
    settings: null,
    rates: [],
    logs: [],
    logAudit: [],
    transfers: [],
    transferAudit: [],
    summaries: [],
    accruals: [],
    deposits: [],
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
  return path.join(dir, "recipient-records.json");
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

export function resetRecipientStoreForTests() {
  memory = emptyMemory();
  persistEnabled = false;
}

function clone<T>(row: T): T {
  return JSON.parse(JSON.stringify(row)) as T;
}

function ensureMemoryDefaults() {
  if (!memory.settings) {
    memory.settings = defaultSettings();
  }
  if (memory.rates.length === 0) {
    memory.rates.push(defaultRate());
  }
}

export function createMemoryRecipientStore(): RecipientStore {
  return {
    async getSettings() {
      ensureMemoryDefaults();
      return clone(memory.settings!);
    },
    async saveSettings(settings) {
      await withMemoryLock(async () => {
        memory.settings = clone(settings);
        await saveMemoryToDisk();
      });
    },
    async listRateHistory() {
      ensureMemoryDefaults();
      return memory.rates.map(clone).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    },
    async addRateHistory(row) {
      await withMemoryLock(async () => {
        ensureMemoryDefaults();
        memory.rates.push(clone(row));
        await saveMemoryToDisk();
      });
    },
    async listLog(permitId, includeDeleted = false) {
      return memory.logs
        .filter((row) => row.permitId === permitId && (includeDeleted || !row.deletedAt))
        .map(clone)
        .sort((a, b) => a.rowNo - b.rowNo);
    },
    async listAllLog(includeDeleted = false) {
      return memory.logs.filter((row) => includeDeleted || !row.deletedAt).map(clone);
    },
    async getLog(id) {
      const row = memory.logs.find((item) => item.id === id);
      return row ? clone(row) : null;
    },
    async saveLog(row) {
      await withMemoryLock(async () => {
        const index = memory.logs.findIndex((item) => item.id === row.id);
        if (index === -1) {
          memory.logs.push(clone(row));
        } else {
          memory.logs[index] = clone(row);
        }
        await saveMemoryToDisk();
      });
    },
    async addLogAudit(row) {
      await withMemoryLock(async () => {
        memory.logAudit.push(clone(row));
        await saveMemoryToDisk();
      });
    },
    async listLogAudit(permitId) {
      return memory.logAudit.filter((row) => row.permitId === permitId).map(clone);
    },
    async getTransferByDelivery(deliveryId) {
      const row = memory.transfers.find((item) => item.deliveryId === deliveryId);
      return row ? clone(row) : null;
    },
    async getTransfer(id) {
      const row = memory.transfers.find((item) => item.id === id);
      return row ? clone(row) : null;
    },
    async listTransfers(permitId) {
      return memory.transfers
        .filter((row) => !permitId || row.permitId === permitId)
        .map(clone)
        .sort((a, b) => a.transferDate.localeCompare(b.transferDate) || a.createdAt.localeCompare(b.createdAt));
    },
    async saveTransfer(row) {
      await withMemoryLock(async () => {
        const duplicate = memory.transfers.find((item) => item.deliveryId === row.deliveryId && item.id !== row.id);
        if (duplicate) {
          throw new Error("A transfer record already exists for this delivery.");
        }
        const index = memory.transfers.findIndex((item) => item.id === row.id);
        if (index === -1) {
          memory.transfers.push(clone(row));
        } else {
          memory.transfers[index] = clone(row);
        }
        await saveMemoryToDisk();
      });
    },
    async addTransferAudit(row) {
      await withMemoryLock(async () => {
        memory.transferAudit.push(clone(row));
        await saveMemoryToDisk();
      });
    },
    async listTransferAudit(permitId) {
      return memory.transferAudit.filter((row) => row.permitId === permitId).map(clone);
    },
    async getSummary(permitId) {
      const row = memory.summaries.find((item) => item.permitId === permitId);
      return row ? clone(row) : null;
    },
    async listSummaries() {
      return memory.summaries.map(clone);
    },
    async saveSummary(row) {
      await withMemoryLock(async () => {
        const index = memory.summaries.findIndex((item) => item.permitId === row.permitId);
        if (index === -1) {
          memory.summaries.push(clone(row));
        } else {
          memory.summaries[index] = clone(row);
        }
        await saveMemoryToDisk();
      });
    },
    async listAccruals(permitId) {
      return memory.accruals.filter((row) => !permitId || row.permitId === permitId).map(clone);
    },
    async replacePermitAccruals(permitId, rows) {
      await withMemoryLock(async () => {
        memory.accruals = memory.accruals.filter((row) => row.permitId !== permitId).concat(rows.map(clone));
        await saveMemoryToDisk();
      });
    },
    async listDeposits() {
      return memory.deposits.map(clone).sort((a, b) => a.depositDate.localeCompare(b.depositDate));
    },
    async saveDeposit(row) {
      await withMemoryLock(async () => {
        memory.deposits.push(clone(row));
        await saveMemoryToDisk();
      });
    },
  };
}

function asBool(value: unknown) {
  return Number(value) === 1;
}

function asInt(value: unknown) {
  return value == null || value === "" ? null : Number(value);
}

function logFromDb(row: Record<string, unknown>): TortoiseLogRecord {
  return {
    id: String(row.id),
    permitId: String(row.permit_id),
    engagementId: String(row.engagement_id),
    rowNo: Number(row.row_no),
    dateReceived: String(row.date_received),
    tortoiseId: String(row.tortoise_id),
    sex: String(row.sex) as TortoiseLogRecord["sex"],
    sizeMm: asInt(row.size_mm),
    weightG: asInt(row.weight_g),
    health: row.health ? String(row.health) : null,
    releaseDate: row.release_date ? String(row.release_date) : null,
    markingType: row.marking_type ? String(row.marking_type) : null,
    markedBy: row.marked_by ? String(row.marked_by) : null,
    releasedBy: row.released_by ? String(row.released_by) : null,
    onMap: row.on_map ? String(row.on_map) : null,
    onTable: row.on_table ? String(row.on_table) : null,
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    createdBy: String(row.created_by),
    updatedBy: String(row.updated_by),
  };
}

function transferFromDb(row: Record<string, unknown>): TransferRecord {
  return {
    id: String(row.id),
    deliveryId: String(row.delivery_id),
    permitId: String(row.permit_id),
    engagementId: String(row.engagement_id),
    projectName: String(row.project_name),
    permitNo: String(row.permit_no),
    numberPermitted: Number(row.number_permitted),
    consultant: String(row.consultant),
    transferDate: String(row.transfer_date),
    permitteeName: String(row.permittee_name),
    signatureName: row.signature_name ? String(row.signature_name) : null,
    signatureDate: row.signature_date ? String(row.signature_date) : null,
    signatureStampedBy: row.signature_stamped_by ? String(row.signature_stamped_by) : null,
    signatureStampedAt: row.signature_stamped_at ? String(row.signature_stamped_at) : null,
    noTransferred: Number(row.no_transferred),
    noAccepted: Number(row.no_accepted),
    healthNotes: row.health_notes ? String(row.health_notes) : null,
    voided: asBool(row.voided),
    resignNeeded: asBool(row.resign_needed),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    updatedBy: row.updated_by ? String(row.updated_by) : null,
  };
}

function summaryFromDb(row: Record<string, unknown>): ProjectSummaryRecord {
  return {
    permitId: String(row.permit_id),
    engagementId: String(row.engagement_id),
    closed: asBool(row.closed),
    adultsCount: asInt(row.adults_count),
    juvenilesCount: asInt(row.juveniles_count),
    hatchlingsCount: asInt(row.hatchlings_count),
    nestsCount: asInt(row.nests_count),
    finalInvoiceSent: asBool(row.final_invoice_sent),
    consultantOverride: row.consultant_override ? String(row.consultant_override) : null,
    projectOverride: row.project_override ? String(row.project_override) : null,
    permitteeOverride: row.permittee_override ? String(row.permittee_override) : null,
    countyOverride: row.county_override ? String(row.county_override) : null,
    permittedOverride: asInt(row.permitted_override),
    expirationOverride: row.expiration_override ? String(row.expiration_override) : null,
    updatedAt: String(row.updated_at),
    updatedBy: String(row.updated_by),
  };
}

function accrualFromDb(row: Record<string, unknown>): EndowmentAccrual {
  return {
    id: String(row.id),
    permitId: String(row.permit_id),
    engagementId: String(row.engagement_id),
    source: row.source === "delivery" ? "delivery" : "log",
    sourceId: String(row.source_id),
    receivedDate: String(row.received_date),
    tortoiseCount: Number(row.tortoise_count),
    rateCents: Number(row.rate_cents),
    amountCents: Number(row.amount_cents),
    createdAt: String(row.created_at),
  };
}

const d1SchemaReady = new WeakSet<D1Binding>();

export function createD1RecipientStore(db: D1Binding): RecipientStore {
  const ensure = async () => {
    if (d1SchemaReady.has(db)) {
      return;
    }
    await db.batch(RECIPIENT_RECORDS_SCHEMA.map((sql) => db.prepare(sql)));
    for (const column of ["voided INTEGER NOT NULL DEFAULT 0", "resign_needed INTEGER NOT NULL DEFAULT 0"]) {
      try {
        await db.prepare(`ALTER TABLE transfer_records ADD COLUMN ${column}`).run();
      } catch {
        // Column already exists on databases created from the current schema.
      }
    }
    const settings = await db.prepare(`SELECT id FROM recipient_settings WHERE id = 1`).first();
    if (!settings) {
      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO recipient_settings (id, endowment_rate_cents, overdue_days, updated_at, updated_by)
           VALUES (1, ?, ?, ?, ?)`,
        )
        .bind(DEFAULT_ENDOWMENT_RATE_CENTS, DEFAULT_OVERDUE_DAYS, now, "system")
        .run();
    }
    const rate = await db.prepare(`SELECT id FROM recipient_rate_history LIMIT 1`).first();
    if (!rate) {
      await db
        .prepare(
          `INSERT INTO recipient_rate_history (id, rate_cents, effective_from, created_at, created_by)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind("default-rate", DEFAULT_ENDOWMENT_RATE_CENTS, DEFAULT_RATE_EFFECTIVE_FROM, "1970-01-01T00:00:00.000Z", "system")
        .run();
    }
    d1SchemaReady.add(db);
  };

  async function allocationsFor(depositId: string) {
    const { results } = await db
      .prepare(`SELECT permit_id, amount_cents FROM endowment_deposit_allocations WHERE deposit_id = ?`)
      .bind(depositId)
      .all();
    return results.map((row) => ({
      permitId: String(row.permit_id),
      amountCents: Number(row.amount_cents),
    }));
  }

  return {
    async getSettings() {
      await ensure();
      const row = await db.prepare(`SELECT * FROM recipient_settings WHERE id = 1`).first();
      return {
        endowmentRateCents: Number(row?.endowment_rate_cents ?? DEFAULT_ENDOWMENT_RATE_CENTS),
        overdueDays: Number(row?.overdue_days ?? DEFAULT_OVERDUE_DAYS),
        updatedAt: String(row?.updated_at ?? ""),
        updatedBy: String(row?.updated_by ?? "system"),
      };
    },
    async saveSettings(settings) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO recipient_settings (id, endowment_rate_cents, overdue_days, updated_at, updated_by)
           VALUES (1, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET endowment_rate_cents=excluded.endowment_rate_cents, overdue_days=excluded.overdue_days, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
        )
        .bind(settings.endowmentRateCents, settings.overdueDays, settings.updatedAt, settings.updatedBy)
        .run();
    },
    async listRateHistory() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM recipient_rate_history ORDER BY effective_from, created_at`).all();
      return results.map((row) => ({
        id: String(row.id),
        rateCents: Number(row.rate_cents),
        effectiveFrom: String(row.effective_from),
        createdAt: String(row.created_at),
        createdBy: String(row.created_by),
      }));
    },
    async addRateHistory(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO recipient_rate_history (id, rate_cents, effective_from, created_at, created_by)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(row.id, row.rateCents, row.effectiveFrom, row.createdAt, row.createdBy)
        .run();
    },
    async listLog(permitId, includeDeleted = false) {
      await ensure();
      const sql = includeDeleted
        ? `SELECT * FROM tortoise_log WHERE permit_id = ? ORDER BY row_no`
        : `SELECT * FROM tortoise_log WHERE permit_id = ? AND deleted_at IS NULL ORDER BY row_no`;
      const { results } = await db.prepare(sql).bind(permitId).all();
      return results.map(logFromDb);
    },
    async listAllLog(includeDeleted = false) {
      await ensure();
      const sql = includeDeleted
        ? `SELECT * FROM tortoise_log ORDER BY permit_id, row_no`
        : `SELECT * FROM tortoise_log WHERE deleted_at IS NULL ORDER BY permit_id, row_no`;
      const { results } = await db.prepare(sql).all();
      return results.map(logFromDb);
    },
    async getLog(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM tortoise_log WHERE id = ?`).bind(id).first();
      return row ? logFromDb(row) : null;
    },
    async saveLog(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO tortoise_log (
            id, permit_id, engagement_id, row_no, date_received, tortoise_id, sex, size_mm, weight_g, health,
            release_date, marking_type, marked_by, released_by, on_map, on_table, deleted_at, created_at, updated_at, created_by, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            row_no=excluded.row_no, date_received=excluded.date_received, tortoise_id=excluded.tortoise_id, sex=excluded.sex,
            size_mm=excluded.size_mm, weight_g=excluded.weight_g, health=excluded.health, release_date=excluded.release_date,
            marking_type=excluded.marking_type, marked_by=excluded.marked_by, released_by=excluded.released_by,
            on_map=excluded.on_map, on_table=excluded.on_table, deleted_at=excluded.deleted_at, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
        )
        .bind(
          row.id,
          row.permitId,
          row.engagementId,
          row.rowNo,
          row.dateReceived,
          row.tortoiseId,
          row.sex,
          row.sizeMm,
          row.weightG,
          row.health,
          row.releaseDate,
          row.markingType,
          row.markedBy,
          row.releasedBy,
          row.onMap,
          row.onTable,
          row.deletedAt,
          row.createdAt,
          row.updatedAt,
          row.createdBy,
          row.updatedBy,
        )
        .run();
    },
    async addLogAudit(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO tortoise_log_audit (id, log_id, permit_id, action, actor, at, before_json, after_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.id, row.recordId, row.permitId, row.action, row.actor, row.at, row.beforeJson, row.afterJson)
        .run();
    },
    async listLogAudit(permitId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM tortoise_log_audit WHERE permit_id = ? ORDER BY at`)
        .bind(permitId)
        .all();
      return results.map((row) => ({
        id: String(row.id),
        recordId: String(row.log_id),
        permitId: String(row.permit_id),
        action: String(row.action),
        actor: String(row.actor),
        at: String(row.at),
        beforeJson: row.before_json ? String(row.before_json) : null,
        afterJson: row.after_json ? String(row.after_json) : null,
      }));
    },
    async getTransferByDelivery(deliveryId) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM transfer_records WHERE delivery_id = ?`).bind(deliveryId).first();
      return row ? transferFromDb(row) : null;
    },
    async getTransfer(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM transfer_records WHERE id = ?`).bind(id).first();
      return row ? transferFromDb(row) : null;
    },
    async listTransfers(permitId) {
      await ensure();
      const { results } = permitId
        ? await db.prepare(`SELECT * FROM transfer_records WHERE permit_id = ? ORDER BY transfer_date, created_at`).bind(permitId).all()
        : await db.prepare(`SELECT * FROM transfer_records ORDER BY transfer_date, created_at`).all();
      return results.map(transferFromDb);
    },
    async saveTransfer(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO transfer_records (
            id, delivery_id, permit_id, engagement_id, project_name, permit_no, number_permitted, consultant, transfer_date,
            permittee_name, signature_name, signature_date, signature_stamped_by, signature_stamped_at,
            no_transferred, no_accepted, health_notes, voided, resign_needed, created_at, updated_at, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            project_name=excluded.project_name, permit_no=excluded.permit_no, number_permitted=excluded.number_permitted,
            consultant=excluded.consultant, transfer_date=excluded.transfer_date, permittee_name=excluded.permittee_name,
            signature_name=excluded.signature_name, signature_date=excluded.signature_date,
            signature_stamped_by=excluded.signature_stamped_by, signature_stamped_at=excluded.signature_stamped_at,
            no_transferred=excluded.no_transferred, no_accepted=excluded.no_accepted, health_notes=excluded.health_notes,
            voided=excluded.voided, resign_needed=excluded.resign_needed,
            updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
        )
        .bind(
          row.id,
          row.deliveryId,
          row.permitId,
          row.engagementId,
          row.projectName,
          row.permitNo,
          row.numberPermitted,
          row.consultant,
          row.transferDate,
          row.permitteeName,
          row.signatureName,
          row.signatureDate,
          row.signatureStampedBy,
          row.signatureStampedAt,
          row.noTransferred,
          row.noAccepted,
          row.healthNotes,
          row.voided ? 1 : 0,
          row.resignNeeded ? 1 : 0,
          row.createdAt,
          row.updatedAt,
          row.updatedBy,
        )
        .run();
    },
    async addTransferAudit(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO transfer_record_audit (id, transfer_id, permit_id, action, actor, at, before_json, after_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.id, row.recordId, row.permitId, row.action, row.actor, row.at, row.beforeJson, row.afterJson)
        .run();
    },
    async listTransferAudit(permitId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM transfer_record_audit WHERE permit_id = ? ORDER BY at`)
        .bind(permitId)
        .all();
      return results.map((row) => ({
        id: String(row.id),
        recordId: String(row.transfer_id),
        permitId: String(row.permit_id),
        action: String(row.action),
        actor: String(row.actor),
        at: String(row.at),
        beforeJson: row.before_json ? String(row.before_json) : null,
        afterJson: row.after_json ? String(row.after_json) : null,
      }));
    },
    async getSummary(permitId) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM project_summaries WHERE permit_id = ?`).bind(permitId).first();
      return row ? summaryFromDb(row) : null;
    },
    async listSummaries() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM project_summaries`).all();
      return results.map(summaryFromDb);
    },
    async saveSummary(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO project_summaries (
            permit_id, engagement_id, closed, adults_count, juveniles_count, hatchlings_count, nests_count, final_invoice_sent,
            consultant_override, project_override, permittee_override, county_override, permitted_override, expiration_override,
            updated_at, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(permit_id) DO UPDATE SET
            closed=excluded.closed, adults_count=excluded.adults_count, juveniles_count=excluded.juveniles_count,
            hatchlings_count=excluded.hatchlings_count, nests_count=excluded.nests_count, final_invoice_sent=excluded.final_invoice_sent,
            consultant_override=excluded.consultant_override, project_override=excluded.project_override,
            permittee_override=excluded.permittee_override, county_override=excluded.county_override,
            permitted_override=excluded.permitted_override, expiration_override=excluded.expiration_override,
            updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
        )
        .bind(
          row.permitId,
          row.engagementId,
          row.closed ? 1 : 0,
          row.adultsCount,
          row.juvenilesCount,
          row.hatchlingsCount,
          row.nestsCount,
          row.finalInvoiceSent ? 1 : 0,
          row.consultantOverride,
          row.projectOverride,
          row.permitteeOverride,
          row.countyOverride,
          row.permittedOverride,
          row.expirationOverride,
          row.updatedAt,
          row.updatedBy,
        )
        .run();
    },
    async listAccruals(permitId) {
      await ensure();
      const { results } = permitId
        ? await db.prepare(`SELECT * FROM endowment_accruals WHERE permit_id = ?`).bind(permitId).all()
        : await db.prepare(`SELECT * FROM endowment_accruals`).all();
      return results.map(accrualFromDb);
    },
    async replacePermitAccruals(permitId, rows) {
      await ensure();
      await db.prepare(`DELETE FROM endowment_accruals WHERE permit_id = ?`).bind(permitId).run();
      for (const row of rows) {
        await db
          .prepare(
            `INSERT INTO endowment_accruals (
              id, permit_id, engagement_id, source, source_id, received_date, tortoise_count, rate_cents, amount_cents, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            row.id,
            row.permitId,
            row.engagementId,
            row.source,
            row.sourceId,
            row.receivedDate,
            row.tortoiseCount,
            row.rateCents,
            row.amountCents,
            row.createdAt,
          )
          .run();
      }
    },
    async listDeposits() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM endowment_deposits ORDER BY deposit_date, created_at`).all();
      const deposits: EndowmentDeposit[] = [];
      for (const row of results) {
        deposits.push({
          id: String(row.id),
          depositDate: String(row.deposit_date),
          amountCents: Number(row.amount_cents),
          reference: String(row.reference),
          note: row.note ? String(row.note) : null,
          createdBy: String(row.created_by),
          createdAt: String(row.created_at),
          allocations: await allocationsFor(String(row.id)),
        });
      }
      return deposits;
    },
    async saveDeposit(row) {
      await ensure();
      await db.batch([
        db
          .prepare(
            `INSERT INTO endowment_deposits (id, deposit_date, amount_cents, reference, note, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(row.id, row.depositDate, row.amountCents, row.reference, row.note, row.createdBy, row.createdAt),
        ...row.allocations.map((allocation) =>
          db
            .prepare(
              `INSERT INTO endowment_deposit_allocations (deposit_id, permit_id, amount_cents) VALUES (?, ?, ?)`,
            )
            .bind(row.id, allocation.permitId, allocation.amountCents),
        ),
      ]);
    },
  };
}

let cached: RecipientStore | null = null;

export async function getRecipientStore(): Promise<RecipientStore> {
  if (resolveStorageAdapter() === "cloudflare") {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const { env } = await getCloudflareContext({ async: true });
    const db = (env as { ENGAGEMENTS?: D1Binding }).ENGAGEMENTS;
    if (!db) {
      throw new Error("Recipient records require the ENGAGEMENTS D1 binding.");
    }
    return createD1RecipientStore(db);
  }
  persistEnabled = process.env.NODE_ENV !== "test" && process.env.VITEST !== "true";
  if (!cached) {
    cached = createMemoryRecipientStore();
  }
  if (persistEnabled) {
    await loadMemoryFromDisk();
  }
  return cached;
}
