/**
 * Firm persistence. D1 on Cloudflare. Local/dev/tests use memory, optionally
 * persisted to data/agent-firms.json when STORAGE_ADAPTER is file.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveStorageAdapter } from "../storage/resolve";
import { firmsEnabled } from "../feature-flags";
import { AGENT_FIRMS_SCHEMA } from "./schema";
import type {
  CommissionAuditRecord,
  CommissionPayoutRecord,
  EngagementFirmAssignment,
  EngagementFirmSuggestion,
  FirmAssignmentAudit,
  FirmRecord,
  LetterIssueRecord,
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

export type FirmStore = {
  listFirms(): Promise<FirmRecord[]>;
  getFirm(id: string): Promise<FirmRecord | null>;
  saveFirm(firm: FirmRecord): Promise<void>;
  getAssignment(engagementId: string): Promise<EngagementFirmAssignment | null>;
  listAssignmentsForFirm(firmId: string): Promise<EngagementFirmAssignment[]>;
  listAssignments(): Promise<EngagementFirmAssignment[]>;
  saveAssignment(row: EngagementFirmAssignment): Promise<void>;
  getSuggestion(engagementId: string): Promise<EngagementFirmSuggestion | null>;
  listSuggestions(): Promise<EngagementFirmSuggestion[]>;
  saveSuggestion(row: EngagementFirmSuggestion): Promise<void>;
  addAssignmentAudit(row: FirmAssignmentAudit): Promise<void>;
  listAssignmentAudit(engagementId: string): Promise<FirmAssignmentAudit[]>;
  getMigrationState(): Promise<string | null>;
  saveMigrationState(migratedAt: string): Promise<void>;
  getLetterIssue(engagementId: string): Promise<LetterIssueRecord | null>;
  listIssuedEngagementIds(): Promise<string[]>;
  listOpenLetterClaims(): Promise<LetterIssueRecord[]>;
  claimLetterIssue(engagementId: string, owner: string, now: number): Promise<"claimed" | "issued" | "busy">;
  takeOverLetterClaim(engagementId: string, owner: string, now: number): Promise<"claimed" | "issued" | "busy">;
  completeLetterIssue(
    engagementId: string,
    owner: string,
    issue: Omit<LetterIssueRecord, "claimOwner" | "claimUntil" | "engagementId">,
  ): Promise<boolean>;
  markLetterIssued(
    engagementId: string,
    issue: Omit<LetterIssueRecord, "claimOwner" | "claimUntil" | "engagementId">,
  ): Promise<void>;
  releaseLetterClaim(engagementId: string, owner: string): Promise<void>;
  getOverride(engagementId: string): Promise<string | null>;
  saveOverride(engagementId: string, percent: string | null, updatedAt: string): Promise<void>;
  addCommissionAudit(row: CommissionAuditRecord): Promise<void>;
  listCommissionAudit(filter: { firmId?: string; engagementId?: string }): Promise<CommissionAuditRecord[]>;
  savePayout(row: CommissionPayoutRecord): Promise<void>;
  listPayouts(firmId?: string): Promise<CommissionPayoutRecord[]>;
  getPayout(id: string): Promise<CommissionPayoutRecord | null>;
};

type MemoryData = {
  firms: FirmRecord[];
  assignments: EngagementFirmAssignment[];
  suggestions: EngagementFirmSuggestion[];
  assignmentAudit: FirmAssignmentAudit[];
  issues: LetterIssueRecord[];
  overrides: Array<{ engagementId: string; percent: string | null; updatedAt: string }>;
  commissionAudit: CommissionAuditRecord[];
  payouts: CommissionPayoutRecord[];
  migratedAt: string | null;
};

function emptyMemory(): MemoryData {
  return {
    firms: [],
    assignments: [],
    suggestions: [],
    assignmentAudit: [],
    issues: [],
    overrides: [],
    commissionAudit: [],
    payouts: [],
    migratedAt: null,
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
  return path.join(dir, "agent-firms.json");
}

async function loadMemoryFromDisk() {
  if (!persistEnabled) {
    return;
  }
  try {
    const raw = await readFile(dataPath(), "utf8");
    memory = { ...emptyMemory(), ...(JSON.parse(raw) as MemoryData) };
    memory.suggestions = memory.suggestions ?? [];
    memory.migratedAt = memory.migratedAt ?? null;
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

export function resetFirmStoreForTests() {
  memory = emptyMemory();
  persistEnabled = false;
}

function cloneFirm(row: FirmRecord): FirmRecord {
  return { ...row, gtaNumbers: [...row.gtaNumbers] };
}

export function createMemoryFirmStore(): FirmStore {
  return {
    async listFirms() {
      return memory.firms.map(cloneFirm).sort((a, b) => a.name.localeCompare(b.name));
    },
    async getFirm(id) {
      const row = memory.firms.find((item) => item.id === id);
      return row ? cloneFirm(row) : null;
    },
    async saveFirm(firm) {
      await withMemoryLock(async () => {
        const index = memory.firms.findIndex((row) => row.id === firm.id);
        if (index === -1) {
          memory.firms.push(cloneFirm(firm));
        } else {
          memory.firms[index] = cloneFirm(firm);
        }
        await saveMemoryToDisk();
      });
    },
    async getAssignment(engagementId) {
      return memory.assignments.find((row) => row.engagementId === engagementId) ?? null;
    },
    async listAssignmentsForFirm(firmId) {
      return memory.assignments.filter((row) => row.firmId === firmId);
    },
    async listAssignments() {
      return [...memory.assignments];
    },
    async saveAssignment(row) {
      await withMemoryLock(async () => {
        const index = memory.assignments.findIndex((item) => item.engagementId === row.engagementId);
        if (index === -1) {
          memory.assignments.push({ ...row });
        } else {
          memory.assignments[index] = { ...row };
        }
        await saveMemoryToDisk();
      });
    },
    async getSuggestion(engagementId) {
      return memory.suggestions.find((row) => row.engagementId === engagementId) ?? null;
    },
    async listSuggestions() {
      return [...memory.suggestions];
    },
    async saveSuggestion(row) {
      await withMemoryLock(async () => {
        const index = memory.suggestions.findIndex((item) => item.engagementId === row.engagementId);
        if (index === -1) {
          memory.suggestions.push({ ...row });
        } else {
          memory.suggestions[index] = { ...row };
        }
        await saveMemoryToDisk();
      });
    },
    async getMigrationState() {
      return memory.migratedAt;
    },
    async saveMigrationState(migratedAt) {
      await withMemoryLock(async () => {
        memory.migratedAt = migratedAt;
        await saveMemoryToDisk();
      });
    },
    async addAssignmentAudit(row) {
      await withMemoryLock(async () => {
        memory.assignmentAudit.push({ ...row });
        await saveMemoryToDisk();
      });
    },
    async listAssignmentAudit(engagementId) {
      return memory.assignmentAudit.filter((row) => row.engagementId === engagementId);
    },
    async getLetterIssue(engagementId) {
      return memory.issues.find((row) => row.engagementId === engagementId) ?? null;
    },
    async listIssuedEngagementIds() {
      return memory.issues.filter((row) => row.issuedAt).map((row) => row.engagementId);
    },
    async listOpenLetterClaims() {
      return memory.issues.filter((row) => row.claimOwner && !row.issuedAt);
    },
    async claimLetterIssue(engagementId, owner, now) {
      return withMemoryLock(async () => {
        let row = memory.issues.find((item) => item.engagementId === engagementId);
        if (!row) {
          row = {
            engagementId,
            issuedAt: null,
            issuedByKind: null,
            issuedById: null,
            issuedByLabel: null,
            claimOwner: owner,
            claimUntil: now,
          };
          memory.issues.push(row);
          await saveMemoryToDisk();
          return "claimed";
        }
        if (row.issuedAt) {
          return "issued";
        }
        if (row.claimOwner && row.claimOwner !== owner) {
          return "busy";
        }
        row.claimOwner = owner;
        row.claimUntil = row.claimUntil ?? now;
        await saveMemoryToDisk();
        return "claimed";
      });
    },
    async takeOverLetterClaim(engagementId, owner, now) {
      return withMemoryLock(async () => {
        const row = memory.issues.find((item) => item.engagementId === engagementId);
        if (!row) {
          memory.issues.push({
            engagementId,
            issuedAt: null,
            issuedByKind: null,
            issuedById: null,
            issuedByLabel: null,
            claimOwner: owner,
            claimUntil: now,
          });
          await saveMemoryToDisk();
          return "claimed";
        }
        if (row.issuedAt) {
          return "issued";
        }
        row.claimOwner = owner;
        row.claimUntil = now;
        await saveMemoryToDisk();
        return "claimed";
      });
    },
    async markLetterIssued(engagementId, issue) {
      await withMemoryLock(async () => {
        let row = memory.issues.find((item) => item.engagementId === engagementId);
        if (!row) {
          row = {
            engagementId,
            issuedAt: issue.issuedAt,
            issuedByKind: issue.issuedByKind,
            issuedById: issue.issuedById,
            issuedByLabel: issue.issuedByLabel,
            claimOwner: null,
            claimUntil: null,
          };
          memory.issues.push(row);
        } else if (!row.issuedAt) {
          row.issuedAt = issue.issuedAt;
          row.issuedByKind = issue.issuedByKind;
          row.issuedById = issue.issuedById;
          row.issuedByLabel = issue.issuedByLabel;
          row.claimOwner = null;
          row.claimUntil = null;
        }
        await saveMemoryToDisk();
      });
    },
    async completeLetterIssue(engagementId, owner, issue) {
      return withMemoryLock(async () => {
        const row = memory.issues.find((item) => item.engagementId === engagementId);
        if (!row || row.issuedAt || row.claimOwner !== owner) {
          return false;
        }
        row.issuedAt = issue.issuedAt;
        row.issuedByKind = issue.issuedByKind;
        row.issuedById = issue.issuedById;
        row.issuedByLabel = issue.issuedByLabel;
        row.claimOwner = null;
        row.claimUntil = null;
        await saveMemoryToDisk();
        return true;
      });
    },
    async releaseLetterClaim(engagementId, owner) {
      await withMemoryLock(async () => {
        const row = memory.issues.find((item) => item.engagementId === engagementId);
        if (row && !row.issuedAt && row.claimOwner === owner) {
          row.claimOwner = null;
          row.claimUntil = null;
        }
        await saveMemoryToDisk();
      });
    },
    async getOverride(engagementId) {
      return memory.overrides.find((row) => row.engagementId === engagementId)?.percent ?? null;
    },
    async saveOverride(engagementId, percent, updatedAt) {
      await withMemoryLock(async () => {
        const index = memory.overrides.findIndex((row) => row.engagementId === engagementId);
        if (index === -1) {
          memory.overrides.push({ engagementId, percent, updatedAt });
        } else {
          memory.overrides[index] = { engagementId, percent, updatedAt };
        }
        await saveMemoryToDisk();
      });
    },
    async addCommissionAudit(row) {
      await withMemoryLock(async () => {
        memory.commissionAudit.push({ ...row });
        await saveMemoryToDisk();
      });
    },
    async listCommissionAudit(filter) {
      return memory.commissionAudit.filter((row) => {
        if (filter.firmId && row.firmId !== filter.firmId) {
          return false;
        }
        if (filter.engagementId && row.engagementId !== filter.engagementId) {
          return false;
        }
        return true;
      });
    },
    async savePayout(row) {
      await withMemoryLock(async () => {
        const taken = new Set(memory.payouts.flatMap((item) => item.invoiceIds));
        if (row.invoiceIds.some((invoiceId) => taken.has(invoiceId))) {
          throw new Error("That invoice is already covered by a payout.");
        }
        memory.payouts.push({ ...row, invoiceIds: [...row.invoiceIds] });
        await saveMemoryToDisk();
      });
    },
    async listPayouts(firmId) {
      return memory.payouts
        .filter((row) => !firmId || row.firmId === firmId)
        .map((row) => ({ ...row, invoiceIds: [...row.invoiceIds] }));
    },
    async getPayout(id) {
      const row = memory.payouts.find((item) => item.id === id);
      return row ? { ...row, invoiceIds: [...row.invoiceIds] } : null;
    },
  };
}

function asBool(value: unknown) {
  return Number(value) === 1;
}

async function ensureInvoiceClaims(db: D1Binding) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS firm_commission_invoice_claims (
        invoice_id TEXT PRIMARY KEY,
        payout_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
    )
    .run();
  const links = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'firm_commission_payout_invoices'`)
    .first();
  if (!links) {
    return;
  }
  const { results: duplicates } = await db
    .prepare(
      `SELECT invoice_id FROM firm_commission_payout_invoices GROUP BY invoice_id HAVING COUNT(*) > 1`,
    )
    .all();
  await db
    .prepare(
      `INSERT OR IGNORE INTO firm_commission_invoice_claims (invoice_id, payout_id, created_at)
       SELECT invoice_id, MIN(payout_id), '1970-01-01T00:00:00.000Z'
       FROM firm_commission_payout_invoices
       GROUP BY invoice_id`,
    )
    .run();
  if (duplicates.length === 0) {
    return;
  }
  const invoiceIds = duplicates.map((row) => String(row.invoice_id));
  const { getAgentStore } = await import("./store");
  const { notifyVanProblem } = await import("./notify");
  const agents = await getAgentStore();
  if (await agents.claimAlert("commission-duplicate-payouts", new Date().toISOString())) {
    await notifyVanProblem(
      "Commission payouts need attention",
      `These invoices were already on more than one payout: ${invoiceIds.join(", ")}.`,
    );
  }
}

async function gtasForFirm(db: D1Binding, firmId: string) {
  const { results } = await db.prepare(`SELECT gta FROM firm_gta_numbers WHERE firm_id = ? ORDER BY gta`).bind(firmId).all();
  return results.map((row) => String(row.gta));
}

async function firmFromDb(db: D1Binding, row: Record<string, unknown>): Promise<FirmRecord> {
  return {
    id: String(row.id),
    name: String(row.name),
    status: row.status === "deactivated" ? "deactivated" : "active",
    needsReview: asBool(row.needs_review),
    commissionPercent: row.commission_percent ? String(row.commission_percent) : "7.00",
    gtaNumbers: await gtasForFirm(db, String(row.id)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    deactivatedAt: row.deactivated_at ? String(row.deactivated_at) : null,
  };
}

const d1SchemaReady = new WeakSet<D1Binding>();

export function createD1FirmStore(db: D1Binding): FirmStore {
  const ensure = async () => {
    if (d1SchemaReady.has(db)) {
      return;
    }
    if (!firmsEnabled()) {
      return;
    }
    await db.batch(AGENT_FIRMS_SCHEMA.map((sql) => db.prepare(sql)));
    await ensureInvoiceClaims(db);
    d1SchemaReady.add(db);
  };

  return {
    async listFirms() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM firms ORDER BY name`).all();
      const firms = [];
      for (const row of results) {
        firms.push(await firmFromDb(db, row));
      }
      return firms;
    },
    async getFirm(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM firms WHERE id = ?`).bind(id).first();
      return row ? firmFromDb(db, row) : null;
    },
    async saveFirm(firm) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO firms (id, name, status, needs_review, commission_percent, created_at, updated_at, deactivated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name=excluded.name, status=excluded.status, needs_review=excluded.needs_review,
             commission_percent=excluded.commission_percent, updated_at=excluded.updated_at, deactivated_at=excluded.deactivated_at`,
        )
        .bind(
          firm.id,
          firm.name,
          firm.status,
          firm.needsReview ? 1 : 0,
          firm.commissionPercent,
          firm.createdAt,
          firm.updatedAt,
          firm.deactivatedAt,
        )
        .run();
      await db.prepare(`DELETE FROM firm_gta_numbers WHERE firm_id = ?`).bind(firm.id).run();
      for (const gta of firm.gtaNumbers) {
        await db.prepare(`INSERT INTO firm_gta_numbers (firm_id, gta) VALUES (?, ?)`).bind(firm.id, gta).run();
      }
    },
    async getAssignment(engagementId) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM engagement_firm_assignments WHERE engagement_id = ?`)
        .bind(engagementId)
        .first();
      if (!row) {
        return null;
      }
      return {
        engagementId,
        firmId: row.firm_id ? String(row.firm_id) : null,
        assignedAt: row.assigned_at ? String(row.assigned_at) : null,
        assignedBy: row.assigned_by ? String(row.assigned_by) : null,
      };
    },
    async listAssignmentsForFirm(firmId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM engagement_firm_assignments WHERE firm_id = ?`)
        .bind(firmId)
        .all();
      return results.map((row) => ({
        engagementId: String(row.engagement_id),
        firmId: row.firm_id ? String(row.firm_id) : null,
        assignedAt: row.assigned_at ? String(row.assigned_at) : null,
        assignedBy: row.assigned_by ? String(row.assigned_by) : null,
      }));
    },
    async listAssignments() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM engagement_firm_assignments`).all();
      return results.map((row) => ({
        engagementId: String(row.engagement_id),
        firmId: row.firm_id ? String(row.firm_id) : null,
        assignedAt: row.assigned_at ? String(row.assigned_at) : null,
        assignedBy: row.assigned_by ? String(row.assigned_by) : null,
      }));
    },
    async saveAssignment(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_firm_assignments (engagement_id, firm_id, assigned_at, assigned_by)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(engagement_id) DO UPDATE SET firm_id=excluded.firm_id, assigned_at=excluded.assigned_at, assigned_by=excluded.assigned_by`,
        )
        .bind(row.engagementId, row.firmId, row.assignedAt, row.assignedBy)
        .run();
    },
    async getSuggestion(engagementId) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM engagement_firm_suggestions WHERE engagement_id = ?`)
        .bind(engagementId)
        .first();
      if (!row) {
        return null;
      }
      return {
        engagementId,
        firmId: String(row.firm_id),
        reason: String(row.reason),
        createdAt: String(row.created_at),
      };
    },
    async listSuggestions() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM engagement_firm_suggestions`).all();
      return results.map((row) => ({
        engagementId: String(row.engagement_id),
        firmId: String(row.firm_id),
        reason: String(row.reason),
        createdAt: String(row.created_at),
      }));
    },
    async saveSuggestion(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_firm_suggestions (engagement_id, firm_id, reason, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(engagement_id) DO UPDATE SET firm_id=excluded.firm_id, reason=excluded.reason, created_at=excluded.created_at`,
        )
        .bind(row.engagementId, row.firmId, row.reason, row.createdAt)
        .run();
    },
    async getMigrationState() {
      await ensure();
      const row = await db.prepare(`SELECT agents_migrated_at FROM firm_migration_state WHERE id = 1`).first();
      return row?.agents_migrated_at ? String(row.agents_migrated_at) : null;
    },
    async saveMigrationState(migratedAt) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO firm_migration_state (id, agents_migrated_at) VALUES (1, ?)
           ON CONFLICT(id) DO UPDATE SET agents_migrated_at=excluded.agents_migrated_at`,
        )
        .bind(migratedAt)
        .run();
    },
    async addAssignmentAudit(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO firm_assignment_audit (id, engagement_id, action, from_firm_id, to_firm_id, actor, at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.id, row.engagementId, row.action, row.fromFirmId, row.toFirmId, row.actor, row.at)
        .run();
    },
    async listAssignmentAudit(engagementId) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM firm_assignment_audit WHERE engagement_id = ? ORDER BY at`)
        .bind(engagementId)
        .all();
      return results.map((row) => ({
        id: String(row.id),
        engagementId: String(row.engagement_id),
        action: row.action as FirmAssignmentAudit["action"],
        fromFirmId: row.from_firm_id ? String(row.from_firm_id) : null,
        toFirmId: row.to_firm_id ? String(row.to_firm_id) : null,
        actor: String(row.actor),
        at: String(row.at),
      }));
    },
    async getLetterIssue(engagementId) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM reservation_letter_issues WHERE engagement_id = ?`).bind(engagementId).first();
      if (!row) {
        return null;
      }
      return {
        engagementId,
        issuedAt: row.issued_at ? String(row.issued_at) : null,
        issuedByKind:
          row.issued_by_kind === "firm"
            ? "firm"
            : row.issued_by_kind === "admin"
              ? "admin"
              : row.issued_by_kind === "before_tracking"
                ? "before_tracking"
                : null,
        issuedById: row.issued_by_id ? String(row.issued_by_id) : null,
        issuedByLabel: row.issued_by_label ? String(row.issued_by_label) : null,
        claimOwner: row.claim_owner ? String(row.claim_owner) : null,
        claimUntil: row.claim_until == null ? null : Number(row.claim_until),
      };
    },
    async listIssuedEngagementIds() {
      await ensure();
      const { results } = await db
        .prepare(`SELECT engagement_id FROM reservation_letter_issues WHERE issued_at IS NOT NULL`)
        .all();
      return results.map((row) => String(row.engagement_id));
    },
    async listOpenLetterClaims() {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM reservation_letter_issues WHERE claim_owner IS NOT NULL AND issued_at IS NULL`)
        .all();
      const rows: LetterIssueRecord[] = [];
      for (const row of results) {
        const issue = await this.getLetterIssue(String(row.engagement_id));
        if (issue) {
          rows.push(issue);
        }
      }
      return rows;
    },
    async claimLetterIssue(engagementId, owner, now) {
      await ensure();
      const inserted = await db
        .prepare(
          `INSERT OR IGNORE INTO reservation_letter_issues
            (engagement_id, issued_at, issued_by_kind, issued_by_id, issued_by_label, claim_owner, claim_until)
           VALUES (?, NULL, NULL, NULL, NULL, ?, ?)`,
        )
        .bind(engagementId, owner, now)
        .run();
      if ((inserted.meta?.changes ?? 0) > 0) {
        return "claimed";
      }
      const current = await this.getLetterIssue(engagementId);
      if (current?.issuedAt) {
        return "issued";
      }
      if (current?.claimOwner && current.claimOwner !== owner) {
        return "busy";
      }
      const taken = await db
        .prepare(
          `UPDATE reservation_letter_issues SET claim_owner = ?, claim_until = COALESCE(claim_until, ?)
           WHERE engagement_id = ? AND issued_at IS NULL AND (claim_owner IS NULL OR claim_owner = ?)`,
        )
        .bind(owner, now, engagementId, owner)
        .run();
      if ((taken.meta?.changes ?? 0) > 0) {
        return "claimed";
      }
      const again = await this.getLetterIssue(engagementId);
      return again?.issuedAt ? "issued" : "busy";
    },
    async takeOverLetterClaim(engagementId, owner, now) {
      await ensure();
      const current = await this.getLetterIssue(engagementId);
      if (current?.issuedAt) {
        return "issued";
      }
      await db
        .prepare(
          `INSERT INTO reservation_letter_issues
            (engagement_id, issued_at, issued_by_kind, issued_by_id, issued_by_label, claim_owner, claim_until)
           VALUES (?, NULL, NULL, NULL, NULL, ?, ?)
           ON CONFLICT(engagement_id) DO UPDATE SET claim_owner=excluded.claim_owner, claim_until=excluded.claim_until
           WHERE reservation_letter_issues.issued_at IS NULL`,
        )
        .bind(engagementId, owner, now)
        .run();
      const again = await this.getLetterIssue(engagementId);
      return again?.issuedAt ? "issued" : "claimed";
    },
    async markLetterIssued(engagementId, issue) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO reservation_letter_issues
            (engagement_id, issued_at, issued_by_kind, issued_by_id, issued_by_label, claim_owner, claim_until)
           VALUES (?, ?, ?, ?, ?, NULL, NULL)
           ON CONFLICT(engagement_id) DO UPDATE SET
             issued_at=COALESCE(reservation_letter_issues.issued_at, excluded.issued_at),
             issued_by_kind=COALESCE(reservation_letter_issues.issued_by_kind, excluded.issued_by_kind),
             issued_by_id=COALESCE(reservation_letter_issues.issued_by_id, excluded.issued_by_id),
             issued_by_label=COALESCE(reservation_letter_issues.issued_by_label, excluded.issued_by_label),
             claim_owner=NULL, claim_until=NULL`,
        )
        .bind(engagementId, issue.issuedAt, issue.issuedByKind, issue.issuedById, issue.issuedByLabel)
        .run();
    },
    async completeLetterIssue(engagementId, owner, issue) {
      await ensure();
      const result = await db
        .prepare(
          `UPDATE reservation_letter_issues
           SET issued_at = ?, issued_by_kind = ?, issued_by_id = ?, issued_by_label = ?,
               claim_owner = NULL, claim_until = NULL
           WHERE engagement_id = ? AND issued_at IS NULL AND claim_owner = ?`,
        )
        .bind(issue.issuedAt, issue.issuedByKind, issue.issuedById, issue.issuedByLabel, engagementId, owner)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async releaseLetterClaim(engagementId, owner) {
      await ensure();
      await db
        .prepare(
          `UPDATE reservation_letter_issues SET claim_owner = NULL, claim_until = NULL
           WHERE engagement_id = ? AND issued_at IS NULL AND claim_owner = ?`,
        )
        .bind(engagementId, owner)
        .run();
    },
    async getOverride(engagementId) {
      await ensure();
      const row = await db
        .prepare(`SELECT commission_percent FROM engagement_commission_overrides WHERE engagement_id = ?`)
        .bind(engagementId)
        .first();
      return row?.commission_percent ? String(row.commission_percent) : null;
    },
    async saveOverride(engagementId, percent, updatedAt) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_commission_overrides (engagement_id, commission_percent, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(engagement_id) DO UPDATE SET commission_percent=excluded.commission_percent, updated_at=excluded.updated_at`,
        )
        .bind(engagementId, percent, updatedAt)
        .run();
    },
    async addCommissionAudit(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO firm_commission_audit (id, firm_id, engagement_id, previous_percent, next_percent, actor, at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.id, row.firmId, row.engagementId, row.previousPercent, row.nextPercent, row.actor, row.at)
        .run();
    },
    async listCommissionAudit(filter) {
      await ensure();
      const { results } = filter.engagementId
        ? await db
            .prepare(`SELECT * FROM firm_commission_audit WHERE engagement_id = ? ORDER BY at`)
            .bind(filter.engagementId)
            .all()
        : filter.firmId
          ? await db.prepare(`SELECT * FROM firm_commission_audit WHERE firm_id = ? ORDER BY at`).bind(filter.firmId).all()
          : await db.prepare(`SELECT * FROM firm_commission_audit ORDER BY at`).all();
      return results.map((row) => ({
        id: String(row.id),
        firmId: row.firm_id ? String(row.firm_id) : null,
        engagementId: row.engagement_id ? String(row.engagement_id) : null,
        previousPercent: row.previous_percent ? String(row.previous_percent) : null,
        nextPercent: row.next_percent ? String(row.next_percent) : null,
        actor: String(row.actor),
        at: String(row.at),
      }));
    },
    async savePayout(row) {
      await ensure();
      const statements = [
        db
          .prepare(
            `INSERT INTO firm_commission_payouts
              (id, firm_id, amount_cents, paid_date, reference, note, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(row.id, row.firmId, row.amountCents, row.paidDate, row.reference, row.note, row.createdBy, row.createdAt),
        ...row.invoiceIds.map((invoiceId) =>
          db
            .prepare(`INSERT INTO firm_commission_payout_invoices (payout_id, invoice_id) VALUES (?, ?)`)
            .bind(row.id, invoiceId),
        ),
        ...row.invoiceIds.map((invoiceId) =>
          db
            .prepare(
              `INSERT INTO firm_commission_invoice_claims (invoice_id, payout_id, created_at) VALUES (?, ?, ?)`,
            )
            .bind(invoiceId, row.id, row.createdAt),
        ),
      ];
      try {
        await db.batch(statements);
      } catch {
        throw new Error("That invoice is already covered by a payout.");
      }
    },
    async listPayouts(firmId) {
      await ensure();
      const { results } = firmId
        ? await db.prepare(`SELECT * FROM firm_commission_payouts WHERE firm_id = ? ORDER BY paid_date, created_at`).bind(firmId).all()
        : await db.prepare(`SELECT * FROM firm_commission_payouts ORDER BY paid_date, created_at`).all();
      const payouts: CommissionPayoutRecord[] = [];
      for (const row of results) {
        payouts.push((await this.getPayout(String(row.id)))!);
      }
      return payouts;
    },
    async getPayout(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM firm_commission_payouts WHERE id = ?`).bind(id).first();
      if (!row) {
        return null;
      }
      const invoices = await db
        .prepare(`SELECT invoice_id FROM firm_commission_payout_invoices WHERE payout_id = ? ORDER BY invoice_id`)
        .bind(id)
        .all();
      return {
        id: String(row.id),
        firmId: String(row.firm_id),
        amountCents: Number(row.amount_cents),
        paidDate: String(row.paid_date),
        reference: row.reference ? String(row.reference) : null,
        note: row.note ? String(row.note) : null,
        invoiceIds: invoices.results.map((item) => String(item.invoice_id)),
        createdBy: String(row.created_by),
        createdAt: String(row.created_at),
      };
    },
  };
}

let cached: FirmStore | null = null;

export async function getFirmStore(): Promise<FirmStore> {
  if (resolveStorageAdapter() === "cloudflare") {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const { env } = await getCloudflareContext({ async: true });
    const db = (env as { ENGAGEMENTS?: D1Binding }).ENGAGEMENTS;
    if (!db) {
      throw new Error("Agent firms require the ENGAGEMENTS D1 binding.");
    }
    return createD1FirmStore(db);
  }
  persistEnabled = process.env.NODE_ENV !== "test" && process.env.VITEST !== "true";
  if (!cached) {
    cached = createMemoryFirmStore();
  }
  if (persistEnabled) {
    await loadMemoryFromDisk();
  }
  return cached;
}
