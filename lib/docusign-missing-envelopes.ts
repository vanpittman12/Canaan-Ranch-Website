/**
 * Envelopes DocuSign has reported as gone (`404 ENVELOPE_DOES_NOT_EXIST`).
 *
 * The 15-minute poller records those envelope ids here and skips them on later
 * runs. The engagement row itself is left unchanged.
 *
 * Production (STORAGE_ADAPTER=cloudflare) stores rows in the ENGAGEMENTS D1
 * database. The table is created lazily (CREATE TABLE IF NOT EXISTS), like
 * lib/intake-drafts.ts, and also ships as
 * migrations/0004_docusign_missing_envelopes.sql so a missed remote migration
 * cannot break polling. Other adapters (local dev, tests) use an in-memory set.
 */
import { resolveStorageAdapter } from "./storage/resolve";

type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  first<T extends Record<string, unknown>>(): Promise<T | null>;
  all<T extends Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
};

export type MissingEnvelopeD1 = {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
};

export type MissingEnvelopeMark = {
  envelopeId: string;
  engagementId: string;
  reference: string;
  markedAt?: string;
};

export type MissingEnvelopeStore = {
  listIds(): Promise<Set<string>>;
  /** True when this call inserted the marker; false when it was already stored. */
  markMissing(mark: MissingEnvelopeMark): Promise<boolean>;
};

export const DOCUSIGN_MISSING_ENVELOPES_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS docusign_missing_envelopes (
    envelope_id TEXT PRIMARY KEY,
    engagement_id TEXT NOT NULL,
    reference TEXT NOT NULL,
    marked_at TEXT NOT NULL
  )`,
];

/**
 * True only for DocuSign Envelopes:get 404 ENVELOPE_DOES_NOT_EXIST.
 * Generic 404s, auth failures, and transient errors stay retryable.
 */
export function isEnvelopeDoesNotExistError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /DocuSign Envelopes:get failed \(404 ENVELOPE_DOES_NOT_EXIST\)/.test(message);
}

const memoryMissing = new Map<string, MissingEnvelopeMark>();

export function createMemoryMissingEnvelopeStore(): MissingEnvelopeStore {
  return {
    async listIds() {
      return new Set(memoryMissing.keys());
    },
    async markMissing(mark) {
      if (memoryMissing.has(mark.envelopeId)) {
        return false;
      }
      memoryMissing.set(mark.envelopeId, {
        ...mark,
        markedAt: mark.markedAt ?? new Date().toISOString(),
      });
      return true;
    },
  };
}

/** Per-isolate flag so the lazy CREATE TABLE runs once, not per poll. */
const sharedSchemaState = { ready: false };

export function createD1MissingEnvelopeStore(
  db: MissingEnvelopeD1,
  schema: { ready: boolean } = { ready: false },
): MissingEnvelopeStore {
  const ensure = async () => {
    if (schema.ready) {
      return;
    }
    await db.batch(DOCUSIGN_MISSING_ENVELOPES_SCHEMA.map((sql) => db.prepare(sql)));
    schema.ready = true;
  };

  return {
    async listIds() {
      await ensure();
      const { results } = await db
        .prepare(`SELECT envelope_id FROM docusign_missing_envelopes`)
        .all<{ envelope_id: string }>();
      return new Set(results.map((row) => row.envelope_id));
    },
    async markMissing(mark) {
      await ensure();
      const markedAt = mark.markedAt ?? new Date().toISOString();
      const result = await db
        .prepare(
          `INSERT OR IGNORE INTO docusign_missing_envelopes
             (envelope_id, engagement_id, reference, marked_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(mark.envelopeId, mark.engagementId, mark.reference, markedAt)
        .run();
      return (result.meta?.changes ?? 0) > 0;
    },
  };
}

let memoryStore: MissingEnvelopeStore | null = null;

export function resetMissingEnvelopeStoreForTests() {
  memoryMissing.clear();
  memoryStore = null;
  sharedSchemaState.ready = false;
}

export async function getMissingEnvelopeStore(): Promise<MissingEnvelopeStore> {
  if (resolveStorageAdapter() !== "cloudflare") {
    memoryStore ??= createMemoryMissingEnvelopeStore();
    return memoryStore;
  }
  const { getCloudflareContext } = await import("@opennextjs/cloudflare");
  const { env } = await getCloudflareContext({ async: true });
  const db = (env as { ENGAGEMENTS?: MissingEnvelopeD1 }).ENGAGEMENTS;
  if (!db) {
    throw new Error("missing DocuSign envelopes require the ENGAGEMENTS D1 binding");
  }
  return createD1MissingEnvelopeStore(db, sharedSchemaState);
}
