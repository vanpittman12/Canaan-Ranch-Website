/**
 * Admin settings persistence. D1 on Cloudflare (runtime CREATE TABLE IF NOT
 * EXISTS + migration 0010). Local/dev/tests use memory, optionally persisted
 * to data/admin-settings.json when STORAGE_ADAPTER is file.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveStorageAdapter } from "../storage/resolve";
import { ADMIN_SETTINGS_SCHEMA } from "./settings-schema";
import type {
  AdminSessionRecord,
  AdminSettingKey,
  AdminSettingRow,
  AdminSettingsAudit,
  EngagementLifecycle,
  RateProposal,
  RateSnapshot,
} from "./settings-types";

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

export type AdminSettingsStore = {
  getSetting(key: AdminSettingKey): Promise<AdminSettingRow | null>;
  listSettings(): Promise<AdminSettingRow[]>;
  saveSetting(row: AdminSettingRow): Promise<void>;
  addSettingsAudit(row: AdminSettingsAudit): Promise<void>;
  listSettingsAudit(): Promise<AdminSettingsAudit[]>;
  getRateSnapshot(engagementId: string): Promise<RateSnapshot | null>;
  saveRateSnapshot(row: RateSnapshot): Promise<void>;
  listRateSnapshots(): Promise<RateSnapshot[]>;
  getProposal(id: string): Promise<RateProposal | null>;
  listProposals(engagementId?: string): Promise<RateProposal[]>;
  getOpenProposal(engagementId: string): Promise<RateProposal | null>;
  saveProposal(row: RateProposal): Promise<void>;
  getLifecycle(engagementId: string): Promise<EngagementLifecycle | null>;
  listLifecycles(): Promise<EngagementLifecycle[]>;
  saveLifecycle(row: EngagementLifecycle): Promise<void>;
  getSession(id: string): Promise<AdminSessionRecord | null>;
  getSessionByHash(tokenHash: string): Promise<AdminSessionRecord | null>;
  listSessions(): Promise<AdminSessionRecord[]>;
  saveSession(row: AdminSessionRecord): Promise<void>;
};

type MemoryData = {
  settings: AdminSettingRow[];
  audit: AdminSettingsAudit[];
  snapshots: RateSnapshot[];
  proposals: RateProposal[];
  lifecycles: EngagementLifecycle[];
  sessions: AdminSessionRecord[];
};

function emptyMemory(): MemoryData {
  return {
    settings: [],
    audit: [],
    snapshots: [],
    proposals: [],
    lifecycles: [],
    sessions: [],
  };
}

let memory = emptyMemory();
let persistEnabled = false;

function dataPath() {
  const dir = process.env.STORAGE_DATA_DIR
    ? path.resolve(process.env.STORAGE_DATA_DIR)
    : path.join(process.cwd(), "data");
  return path.join(dir, "admin-settings.json");
}

async function loadMemoryFromDisk() {
  try {
    const raw = await readFile(dataPath(), "utf8");
    const parsed = JSON.parse(raw) as MemoryData;
    memory = {
      settings: parsed.settings ?? [],
      audit: parsed.audit ?? [],
      snapshots: parsed.snapshots ?? [],
      proposals: parsed.proposals ?? [],
      lifecycles: parsed.lifecycles ?? [],
      sessions: parsed.sessions ?? [],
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

function settingFromDb(row: Record<string, unknown>): AdminSettingRow {
  return {
    key: String(row.key) as AdminSettingKey,
    value: String(row.value),
    updatedAt: String(row.updated_at),
    updatedBy: String(row.updated_by),
  };
}

function auditFromDb(row: Record<string, unknown>): AdminSettingsAudit {
  return {
    id: String(row.id),
    settingKey: String(row.setting_key) as AdminSettingKey,
    oldValue: row.old_value == null ? null : String(row.old_value),
    newValue: String(row.new_value),
    actor: String(row.actor),
    at: String(row.at),
  };
}

function snapshotFromDb(row: Record<string, unknown>): RateSnapshot {
  return {
    engagementId: String(row.engagement_id),
    adultRate: Number(row.adult_rate),
    juvenileRate: Number(row.juvenile_rate),
    snapshottedAt: String(row.snapshotted_at),
    source: String(row.source),
  };
}

function proposalFromDb(row: Record<string, unknown>): RateProposal {
  return {
    id: String(row.id),
    engagementId: String(row.engagement_id),
    firmId: String(row.firm_id),
    adultRate: row.adult_rate == null ? null : Number(row.adult_rate),
    juvenileRate: row.juvenile_rate == null ? null : Number(row.juvenile_rate),
    note: String(row.note),
    status: String(row.status) as RateProposal["status"],
    proposedBy: String(row.proposed_by),
    proposedAt: String(row.proposed_at),
    decidedBy: row.decided_by == null ? null : String(row.decided_by),
    decidedAt: row.decided_at == null ? null : String(row.decided_at),
    decisionReason: row.decision_reason == null ? null : String(row.decision_reason),
  };
}

function lifecycleFromDb(row: Record<string, unknown>): EngagementLifecycle {
  return {
    engagementId: String(row.engagement_id),
    kind: String(row.kind) as EngagementLifecycle["kind"],
    reason: String(row.reason),
    actor: String(row.actor),
    at: String(row.at),
  };
}

function sessionFromDb(row: Record<string, unknown>): AdminSessionRecord {
  return {
    id: String(row.id),
    tokenHash: String(row.token_hash),
    userAgent: row.user_agent == null ? null : String(row.user_agent),
    ipRegion: row.ip_region == null ? null : String(row.ip_region),
    signedInAt: String(row.signed_in_at),
    lastSeenAt: String(row.last_seen_at),
    revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
  };
}

function createMemorySettingsStore(): AdminSettingsStore {
  return {
    async getSetting(key) {
      return memory.settings.find((row) => row.key === key) ?? null;
    },
    async listSettings() {
      return [...memory.settings];
    },
    async saveSetting(row) {
      const index = memory.settings.findIndex((item) => item.key === row.key);
      if (index === -1) {
        memory.settings.push(row);
      } else {
        memory.settings[index] = row;
      }
      await saveMemoryToDisk();
    },
    async addSettingsAudit(row) {
      memory.audit.unshift(row);
      await saveMemoryToDisk();
    },
    async listSettingsAudit() {
      return [...memory.audit];
    },
    async getRateSnapshot(engagementId) {
      return memory.snapshots.find((row) => row.engagementId === engagementId) ?? null;
    },
    async saveRateSnapshot(row) {
      const index = memory.snapshots.findIndex((item) => item.engagementId === row.engagementId);
      if (index === -1) {
        memory.snapshots.push(row);
      } else {
        memory.snapshots[index] = row;
      }
      await saveMemoryToDisk();
    },
    async listRateSnapshots() {
      return [...memory.snapshots];
    },
    async getProposal(id) {
      return memory.proposals.find((row) => row.id === id) ?? null;
    },
    async listProposals(engagementId) {
      const rows = engagementId
        ? memory.proposals.filter((row) => row.engagementId === engagementId)
        : memory.proposals;
      return [...rows].sort((a, b) => b.proposedAt.localeCompare(a.proposedAt));
    },
    async getOpenProposal(engagementId) {
      return (
        memory.proposals.find((row) => row.engagementId === engagementId && row.status === "open") ??
        null
      );
    },
    async saveProposal(row) {
      if (row.status === "open") {
        const open = memory.proposals.find(
          (item) => item.engagementId === row.engagementId && item.status === "open" && item.id !== row.id,
        );
        if (open) {
          throw new Error("This engagement already has an open rate proposal.");
        }
      }
      const index = memory.proposals.findIndex((item) => item.id === row.id);
      if (index === -1) {
        memory.proposals.push(row);
      } else {
        memory.proposals[index] = row;
      }
      await saveMemoryToDisk();
    },
    async getLifecycle(engagementId) {
      return memory.lifecycles.find((row) => row.engagementId === engagementId) ?? null;
    },
    async listLifecycles() {
      return [...memory.lifecycles];
    },
    async saveLifecycle(row) {
      const index = memory.lifecycles.findIndex((item) => item.engagementId === row.engagementId);
      if (index === -1) {
        memory.lifecycles.push(row);
      } else {
        memory.lifecycles[index] = row;
      }
      await saveMemoryToDisk();
    },
    async getSession(id) {
      return memory.sessions.find((row) => row.id === id) ?? null;
    },
    async getSessionByHash(tokenHash) {
      return memory.sessions.find((row) => row.tokenHash === tokenHash) ?? null;
    },
    async listSessions() {
      return [...memory.sessions].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
    },
    async saveSession(row) {
      const index = memory.sessions.findIndex((item) => item.id === row.id);
      if (index === -1) {
        memory.sessions.push(row);
      } else {
        memory.sessions[index] = row;
      }
      await saveMemoryToDisk();
    },
  };
}

const d1Ready = new WeakSet<D1Binding>();

export function createD1AdminSettingsStore(db: D1Binding): AdminSettingsStore {
  const ensure = async () => {
    if (d1Ready.has(db)) {
      return;
    }
    await db.batch(ADMIN_SETTINGS_SCHEMA.map((sql) => db.prepare(sql)));
    d1Ready.add(db);
  };

  return {
    async getSetting(key) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM admin_settings WHERE key = ?`).bind(key).first();
      return row ? settingFromDb(row) : null;
    },
    async listSettings() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM admin_settings`).all();
      return results.map(settingFromDb);
    },
    async saveSetting(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO admin_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
        )
        .bind(row.key, row.value, row.updatedAt, row.updatedBy)
        .run();
    },
    async addSettingsAudit(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO admin_settings_audit (id, setting_key, old_value, new_value, actor, at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.id, row.settingKey, row.oldValue, row.newValue, row.actor, row.at)
        .run();
    },
    async listSettingsAudit() {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM admin_settings_audit ORDER BY at DESC`)
        .all();
      return results.map(auditFromDb);
    },
    async getRateSnapshot(engagementId) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM engagement_rate_snapshots WHERE engagement_id = ?`)
        .bind(engagementId)
        .first();
      return row ? snapshotFromDb(row) : null;
    },
    async saveRateSnapshot(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_rate_snapshots (engagement_id, adult_rate, juvenile_rate, snapshotted_at, source)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(engagement_id) DO UPDATE SET
             adult_rate=excluded.adult_rate,
             juvenile_rate=excluded.juvenile_rate,
             snapshotted_at=excluded.snapshotted_at,
             source=excluded.source`,
        )
        .bind(row.engagementId, row.adultRate, row.juvenileRate, row.snapshottedAt, row.source)
        .run();
    },
    async listRateSnapshots() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM engagement_rate_snapshots`).all();
      return results.map(snapshotFromDb);
    },
    async getProposal(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM engagement_rate_proposals WHERE id = ?`).bind(id).first();
      return row ? proposalFromDb(row) : null;
    },
    async listProposals(engagementId) {
      await ensure();
      const query = engagementId
        ? db
            .prepare(
              `SELECT * FROM engagement_rate_proposals WHERE engagement_id = ? ORDER BY proposed_at DESC`,
            )
            .bind(engagementId)
        : db.prepare(`SELECT * FROM engagement_rate_proposals ORDER BY proposed_at DESC`);
      const { results } = await query.all();
      return results.map(proposalFromDb);
    },
    async getOpenProposal(engagementId) {
      await ensure();
      const row = await db
        .prepare(
          `SELECT * FROM engagement_rate_proposals WHERE engagement_id = ? AND status = 'open'`,
        )
        .bind(engagementId)
        .first();
      return row ? proposalFromDb(row) : null;
    },
    async saveProposal(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_rate_proposals (
             id, engagement_id, firm_id, adult_rate, juvenile_rate, note, status,
             proposed_by, proposed_at, decided_by, decided_at, decision_reason
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             adult_rate=excluded.adult_rate,
             juvenile_rate=excluded.juvenile_rate,
             note=excluded.note,
             status=excluded.status,
             decided_by=excluded.decided_by,
             decided_at=excluded.decided_at,
             decision_reason=excluded.decision_reason`,
        )
        .bind(
          row.id,
          row.engagementId,
          row.firmId,
          row.adultRate,
          row.juvenileRate,
          row.note,
          row.status,
          row.proposedBy,
          row.proposedAt,
          row.decidedBy,
          row.decidedAt,
          row.decisionReason,
        )
        .run();
    },
    async getLifecycle(engagementId) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM engagement_lifecycle WHERE engagement_id = ?`)
        .bind(engagementId)
        .first();
      return row ? lifecycleFromDb(row) : null;
    },
    async listLifecycles() {
      await ensure();
      const { results } = await db.prepare(`SELECT * FROM engagement_lifecycle`).all();
      return results.map(lifecycleFromDb);
    },
    async saveLifecycle(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO engagement_lifecycle (engagement_id, kind, reason, actor, at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(engagement_id) DO UPDATE SET
             kind=excluded.kind, reason=excluded.reason, actor=excluded.actor, at=excluded.at`,
        )
        .bind(row.engagementId, row.kind, row.reason, row.actor, row.at)
        .run();
    },
    async getSession(id) {
      await ensure();
      const row = await db.prepare(`SELECT * FROM admin_sessions WHERE id = ?`).bind(id).first();
      return row ? sessionFromDb(row) : null;
    },
    async getSessionByHash(tokenHash) {
      await ensure();
      const row = await db
        .prepare(`SELECT * FROM admin_sessions WHERE token_hash = ?`)
        .bind(tokenHash)
        .first();
      return row ? sessionFromDb(row) : null;
    },
    async listSessions() {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM admin_sessions ORDER BY last_seen_at DESC`)
        .all();
      return results.map(sessionFromDb);
    },
    async saveSession(row) {
      await ensure();
      await db
        .prepare(
          `INSERT INTO admin_sessions (id, token_hash, user_agent, ip_region, signed_in_at, last_seen_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             token_hash=excluded.token_hash,
             user_agent=excluded.user_agent,
             ip_region=excluded.ip_region,
             last_seen_at=excluded.last_seen_at,
             revoked_at=excluded.revoked_at`,
        )
        .bind(
          row.id,
          row.tokenHash,
          row.userAgent,
          row.ipRegion,
          row.signedInAt,
          row.lastSeenAt,
          row.revokedAt,
        )
        .run();
    },
  };
}

let cached: AdminSettingsStore | null = null;

export function resetAdminSettingsStoreForTests() {
  memory = emptyMemory();
  persistEnabled = false;
  cached = null;
}

export async function getAdminSettingsStore(): Promise<AdminSettingsStore> {
  if (resolveStorageAdapter() === "cloudflare") {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const { env } = await getCloudflareContext({ async: true });
    const db = (env as { ENGAGEMENTS?: D1Binding }).ENGAGEMENTS;
    if (!db) {
      throw new Error("Admin settings require the ENGAGEMENTS D1 binding.");
    }
    return createD1AdminSettingsStore(db);
  }
  persistEnabled = process.env.NODE_ENV !== "test" && process.env.VITEST !== "true";
  if (!cached) {
    cached = createMemorySettingsStore();
  }
  if (persistEnabled) {
    await loadMemoryFromDisk();
  }
  return cached;
}
