/**
 * FWC match persistence. D1 on Cloudflare. Local/dev/tests use memory,
 * optionally persisted to data/fwc-match.json when STORAGE_ADAPTER is file.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveStorageAdapter } from "../storage/resolve";
import { FWC_MATCH_SCHEMA } from "./schema";
import type { FwcCheckRecord, FwcErrorResult, FwcGoodResult, FwcLookupResult, FwcLookupState } from "./types";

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

export type CheckWriteGuard = {
  expectedCheckVersion: number;
  expectedPermitNumber: string;
  futureCutoffIso?: string;
};

export type FwcStore = {
  getCheck(permitId: string): Promise<FwcCheckRecord | null>;
  saveCheck(check: FwcCheckRecord): Promise<void>;
  saveCheckIfCurrent(check: FwcCheckRecord, guard: CheckWriteGuard): Promise<boolean>;
  saveCheckResult(check: FwcCheckRecord, guard: CheckWriteGuard): Promise<boolean>;
  getLookupState(): Promise<FwcLookupState>;
  saveLookupState(state: FwcLookupState): Promise<void>;
};

function resultMayReplace(existing: FwcCheckRecord | null, incoming: FwcCheckRecord, futureCutoffIso: string) {
  if (!existing?.lastResultAt) {
    return true;
  }
  if (existing.lastResultAt > futureCutoffIso) {
    return true;
  }
  if (!incoming.lastResultAt) {
    return false;
  }
  return incoming.lastResultAt >= existing.lastResultAt;
}

function versionMatches(existing: FwcCheckRecord | null, guard: CheckWriteGuard) {
  return Boolean(existing && existing.checkVersion === guard.expectedCheckVersion);
}

type MemoryData = {
  checks: FwcCheckRecord[];
  state: FwcLookupState;
};

function emptyMemory(): MemoryData {
  return { checks: [], state: { lastSuccessAt: null, lastAttemptAt: null } };
}

let memory = emptyMemory();
let persistEnabled = false;

function dataPath() {
  const dir = process.env.STORAGE_DATA_DIR
    ? path.resolve(process.env.STORAGE_DATA_DIR)
    : path.join(process.cwd(), "data");
  return path.join(dir, "fwc-match.json");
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

export function resetFwcStoreForTests() {
  memory = emptyMemory();
  persistEnabled = false;
}

export function emptyCheck(permitId: string): FwcCheckRecord {
  return {
    permitId,
    checkVersion: 1,
    listedPermitNumber: null,
    listedVersion: null,
    lastSuccessPermitNumber: null,
    lastSuccessVersion: null,
    recheckRequested: false,
    lastResult: null,
    lastSuccessAt: null,
    lastResultAt: null,
    lastGood: null,
    lastErrorResult: null,
    lastErrorDetail: null,
    lastErrorAt: null,
    confirmedAt: null,
    confirmedFingerprint: null,
    lastMismatchFingerprint: null,
  };
}

function parseGood(raw: string | null): FwcGoodResult | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as FwcGoodResult;
  } catch {
    return null;
  }
}

function checkFromDb(row: Record<string, unknown>): FwcCheckRecord {
  return {
    permitId: String(row.permit_id),
    checkVersion: Number(row.check_version ?? 1),
    listedPermitNumber: row.listed_permit_number ? String(row.listed_permit_number) : null,
    listedVersion: row.listed_version == null ? null : Number(row.listed_version),
    lastSuccessPermitNumber: row.last_success_permit_number ? String(row.last_success_permit_number) : null,
    lastSuccessVersion: row.last_success_version == null ? null : Number(row.last_success_version),
    recheckRequested: Number(row.recheck_requested) === 1,
    lastResult: (row.last_result as FwcLookupResult | null) ?? null,
    lastSuccessAt: row.last_success_at ? String(row.last_success_at) : null,
    lastResultAt: row.last_result_at ? String(row.last_result_at) : null,
    lastGood: parseGood(row.last_good_json ? String(row.last_good_json) : null),
    lastErrorResult: (row.last_error_result as FwcErrorResult | null) ?? null,
    lastErrorDetail: row.last_error_detail ? String(row.last_error_detail) : null,
    lastErrorAt: row.last_error_at ? String(row.last_error_at) : null,
    confirmedAt: row.confirmed_at ? String(row.confirmed_at) : null,
    confirmedFingerprint: row.confirmed_fingerprint ? String(row.confirmed_fingerprint) : null,
    lastMismatchFingerprint: row.last_mismatch_fingerprint ? String(row.last_mismatch_fingerprint) : null,
  };
}

export function createMemoryFwcStore(): FwcStore {
  return {
    async getCheck(permitId) {
      const row = memory.checks.find((item) => item.permitId === permitId);
      return row ? { ...row, lastGood: row.lastGood ? { ...row.lastGood } : null } : null;
    },
    async saveCheck(check) {
      const index = memory.checks.findIndex((row) => row.permitId === check.permitId);
      if (index === -1) {
        memory.checks.push({ ...check });
      } else {
        memory.checks[index] = { ...check };
      }
      await saveMemoryToDisk();
    },
    async saveCheckIfCurrent(check, guard) {
      const existing = memory.checks.find((row) => row.permitId === check.permitId) ?? null;
      if (!versionMatches(existing, guard)) {
        return false;
      }
      await this.saveCheck(check);
      return true;
    },
    async saveCheckResult(check, guard) {
      const existing = memory.checks.find((row) => row.permitId === check.permitId) ?? null;
      if (!versionMatches(existing, guard)) {
        return false;
      }
      if (!resultMayReplace(existing, check, guard.futureCutoffIso ?? "")) {
        return false;
      }
      await this.saveCheck(check);
      return true;
    },
    async getLookupState() {
      return { ...memory.state };
    },
    async saveLookupState(state) {
      memory.state = { ...state };
      await saveMemoryToDisk();
    },
  };
}

const d1SchemaReady = new WeakSet<D1Binding>();

export function createD1FwcStore(db: D1Binding): FwcStore {
  const ensure = async () => {
    if (d1SchemaReady.has(db)) {
      return;
    }
    await db.batch(FWC_MATCH_SCHEMA.map((sql) => db.prepare(sql)));
    d1SchemaReady.add(db);
  };

  return {
    async getCheck(permitId) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM fwc_permit_checks WHERE permit_id = ?`).bind(permitId).first();
      return row ? checkFromDb(row) : null;
    },
    async saveCheck(check) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO fwc_permit_checks (
            permit_id, check_version, listed_permit_number, listed_version,
            last_success_permit_number, last_success_version, recheck_requested,
            last_result, last_success_at, last_result_at, last_good_json,
            last_error_result, last_error_detail, last_error_at,
            confirmed_at, confirmed_fingerprint, last_mismatch_fingerprint
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(permit_id) DO UPDATE SET
            check_version=excluded.check_version,
            listed_permit_number=excluded.listed_permit_number,
            listed_version=excluded.listed_version,
            last_success_permit_number=excluded.last_success_permit_number,
            last_success_version=excluded.last_success_version,
            recheck_requested=excluded.recheck_requested,
            last_result=excluded.last_result,
            last_success_at=excluded.last_success_at,
            last_result_at=excluded.last_result_at,
            last_good_json=excluded.last_good_json,
            last_error_result=excluded.last_error_result,
            last_error_detail=excluded.last_error_detail,
            last_error_at=excluded.last_error_at,
            confirmed_at=excluded.confirmed_at,
            confirmed_fingerprint=excluded.confirmed_fingerprint,
            last_mismatch_fingerprint=excluded.last_mismatch_fingerprint`,
        )
        .bind(
          check.permitId,
          check.checkVersion,
          check.listedPermitNumber,
          check.listedVersion,
          check.lastSuccessPermitNumber,
          check.lastSuccessVersion,
          check.recheckRequested ? 1 : 0,
          check.lastResult,
          check.lastSuccessAt,
          check.lastResultAt,
          check.lastGood ? JSON.stringify(check.lastGood) : null,
          check.lastErrorResult,
          check.lastErrorDetail,
          check.lastErrorAt,
          check.confirmedAt,
          check.confirmedFingerprint,
          check.lastMismatchFingerprint,
        )
        .run();
    },
    async saveCheckIfCurrent(check, guard) {
      await ensure();
      const result = await db
        .prepare(
          `UPDATE fwc_permit_checks SET
            check_version=?,
            listed_permit_number=?,
            listed_version=?,
            last_success_permit_number=?,
            last_success_version=?,
            recheck_requested=?,
            last_result=?,
            last_success_at=?,
            last_result_at=?,
            last_good_json=?,
            last_error_result=?,
            last_error_detail=?,
            last_error_at=?,
            confirmed_at=?,
            confirmed_fingerprint=?,
            last_mismatch_fingerprint=?
          WHERE permit_id = ?
            AND check_version = ?
            AND EXISTS (
              SELECT 1 FROM engagement_permits
              WHERE id = fwc_permit_checks.permit_id AND permit_number = ?
            )`,
        )
        .bind(
          check.checkVersion,
          check.listedPermitNumber,
          check.listedVersion,
          check.lastSuccessPermitNumber,
          check.lastSuccessVersion,
          check.recheckRequested ? 1 : 0,
          check.lastResult,
          check.lastSuccessAt,
          check.lastResultAt,
          check.lastGood ? JSON.stringify(check.lastGood) : null,
          check.lastErrorResult,
          check.lastErrorDetail,
          check.lastErrorAt,
          check.confirmedAt,
          check.confirmedFingerprint,
          check.lastMismatchFingerprint,
          check.permitId,
          guard.expectedCheckVersion,
          guard.expectedPermitNumber,
        )
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async saveCheckResult(check, guard) {
      await ensure();
      const result = await db
        .prepare(
          `UPDATE fwc_permit_checks SET
            check_version=?,
            listed_permit_number=?,
            listed_version=?,
            last_success_permit_number=?,
            last_success_version=?,
            recheck_requested=?,
            last_result=?,
            last_success_at=?,
            last_result_at=?,
            last_good_json=?,
            last_error_result=?,
            last_error_detail=?,
            last_error_at=?,
            confirmed_at=?,
            confirmed_fingerprint=?,
            last_mismatch_fingerprint=?
          WHERE permit_id = ?
            AND check_version = ?
            AND EXISTS (
              SELECT 1 FROM engagement_permits
              WHERE id = fwc_permit_checks.permit_id AND permit_number = ?
            )
            AND (
              last_result_at IS NULL
              OR last_result_at <= ?
              OR last_result_at > ?
            )`,
        )
        .bind(
          check.checkVersion,
          check.listedPermitNumber,
          check.listedVersion,
          check.lastSuccessPermitNumber,
          check.lastSuccessVersion,
          check.recheckRequested ? 1 : 0,
          check.lastResult,
          check.lastSuccessAt,
          check.lastResultAt,
          check.lastGood ? JSON.stringify(check.lastGood) : null,
          check.lastErrorResult,
          check.lastErrorDetail,
          check.lastErrorAt,
          check.confirmedAt,
          check.confirmedFingerprint,
          check.lastMismatchFingerprint,
          check.permitId,
          guard.expectedCheckVersion,
          guard.expectedPermitNumber,
          check.lastResultAt,
          guard.futureCutoffIso ?? "",
        )
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async getLookupState() {
      await ensure();
      const row = await db.prepare(`SELECT * FROM fwc_lookup_state WHERE id = 1`).first();
      return {
        lastSuccessAt: row?.last_success_at ? String(row.last_success_at) : null,
        lastAttemptAt: row?.last_attempt_at ? String(row.last_attempt_at) : null,
      };
    },
    async saveLookupState(state) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO fwc_lookup_state (id, last_success_at, last_attempt_at) VALUES (1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET last_success_at=excluded.last_success_at, last_attempt_at=excluded.last_attempt_at`,
        )
        .bind(state.lastSuccessAt, state.lastAttemptAt)
        .run();
    },
  };
}

let cached: FwcStore | null = null;

export async function getFwcStore(): Promise<FwcStore> {
  if (resolveStorageAdapter() === "cloudflare") {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const { env } = await getCloudflareContext({ async: true });
    const db = (env as { ENGAGEMENTS?: D1Binding }).ENGAGEMENTS;
    if (!db) {
      throw new Error("FWC matching requires the ENGAGEMENTS D1 binding.");
    }
    return createD1FwcStore(db);
  }
  persistEnabled = process.env.NODE_ENV !== "test" && process.env.VITEST !== "true";
  if (!cached) {
    cached = createMemoryFwcStore();
  }
  if (persistEnabled) {
    await loadMemoryFromDisk();
  }
  return cached;
}
