/**
 * Abandoned-intake drafts ("left in the cart").
 *
 * Once a visitor on /intake has typed a valid email or phone, the form
 * autosaves what they have entered so far as a draft row. Submitting the
 * intake marks the draft completed. A Worker cron (worker.ts → scheduled →
 * /api/intake-drafts/sweep) emails Van once per draft that has sat idle for an
 * hour, and deletes drafts with no activity for 90 days.
 *
 * Visitors are never emailed from here: alert recipients come only from the
 * admin notification config (newEngagementRecipients).
 *
 * Production (STORAGE_ADAPTER=cloudflare) stores rows in the ENGAGEMENTS D1
 * database. The table is created lazily (CREATE TABLE IF NOT EXISTS) like
 * lib/security-state.ts, and also ships as migrations/0003_intake_drafts.sql.
 * Other adapters (local dev, tests) use an in-memory store with the same rules.
 */
import { resolveStorageAdapter } from "./storage/resolve";
import {
  DRAFT_ABANDON_AFTER_MS,
  DRAFT_ALERT_BATCH,
  DRAFT_FIELD_LABELS,
  DRAFT_FIELD_NAMES,
  DRAFT_RETENTION_MS,
  DRAFT_STEP_LABELS,
  isValidDraftId,
  pickDraftFields,
  type DraftFieldName,
  type DraftFields,
  type DraftRow,
  type DraftSave,
  type DraftStats,
  type DraftStatus,
} from "./intake-draft-shared";

export * from "./intake-draft-shared";

/* ------------------------------------------------------------------ store */

type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  first<T extends Record<string, unknown>>(): Promise<T | null>;
  all<T extends Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
};
export type DraftD1 = {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
};

export type DraftStore = {
  upsert(draft: DraftSave, now: number): Promise<{ status: DraftStatus }>;
  complete(id: string, engagementId: string, now: number): Promise<void>;
  listAbandoned(now: number, idleMs: number, limit: number): Promise<DraftRow[]>;
  /** Atomically claim the alert. False when another run already claimed it. */
  claimAlert(id: string, now: number): Promise<boolean>;
  releaseAlert(id: string): Promise<void>;
  purge(now: number, retentionMs: number): Promise<number>;
  stats(now: number, idleMs: number): Promise<DraftStats>;
  listRecent(limit: number): Promise<DraftRow[]>;
};

export const INTAKE_DRAFTS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS intake_drafts (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    step TEXT NOT NULL,
    last_field TEXT,
    fields TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL,
    alerted_at INTEGER,
    completed_at INTEGER,
    engagement_id TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS intake_drafts_status_activity ON intake_drafts(status, alerted_at, last_activity_at)`,
  `CREATE INDEX IF NOT EXISTS intake_drafts_last_activity ON intake_drafts(last_activity_at)`,
];

function computeStats(rows: Array<{ status: string; lastActivityAt: number }>, now: number, idleMs: number): DraftStats {
  let completed = 0;
  let abandoned = 0;
  let inProgress = 0;
  for (const row of rows) {
    if (row.status === "completed") {
      completed += 1;
    } else if (now - row.lastActivityAt >= idleMs) {
      abandoned += 1;
    } else {
      inProgress += 1;
    }
  }
  const total = rows.length;
  return {
    total,
    completed,
    abandoned,
    inProgress,
    conversionRate: total ? completed / total : 0,
    dropOffRate: total ? abandoned / total : 0,
  };
}

function parseFields(json: unknown): DraftFields {
  if (typeof json !== "string") {
    return {};
  }
  try {
    const value = JSON.parse(json) as unknown;
    return value && typeof value === "object" ? pickDraftFields(value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

type DbRow = {
  id: string;
  status: string;
  step: string;
  last_field: string | null;
  fields: string;
  created_at: number;
  last_activity_at: number;
  alerted_at: number | null;
  completed_at: number | null;
  engagement_id: string | null;
};

function fromDb(row: DbRow): DraftRow {
  return {
    id: row.id,
    status: row.status === "completed" ? "completed" : "started",
    step: row.step,
    lastField: row.last_field,
    fields: parseFields(row.fields),
    createdAt: Number(row.created_at),
    lastActivityAt: Number(row.last_activity_at),
    alertedAt: row.alerted_at == null ? null : Number(row.alerted_at),
    completedAt: row.completed_at == null ? null : Number(row.completed_at),
    engagementId: row.engagement_id,
  };
}

/** Per-isolate flag so the lazy CREATE TABLE runs once, not per request. */
const sharedSchemaState = { ready: false };

export function createD1DraftStore(db: DraftD1, schema: { ready: boolean } = { ready: false }): DraftStore {
  const ensure = async () => {
    if (schema.ready) {
      return;
    }
    await db.batch(INTAKE_DRAFTS_SCHEMA.map((sql) => db.prepare(sql)));
    schema.ready = true;
  };

  return {
    async upsert(draft, now) {
      await ensure();
      // Completed drafts are frozen: a late debounced save cannot reopen them.
      await db
        .prepare(
          `INSERT INTO intake_drafts (id, status, step, last_field, fields, created_at, last_activity_at)
           VALUES (?1, 'started', ?2, ?3, ?4, ?5, ?5)
           ON CONFLICT(id) DO UPDATE SET
             step = excluded.step,
             last_field = excluded.last_field,
             fields = excluded.fields,
             last_activity_at = excluded.last_activity_at
           WHERE intake_drafts.status = 'started'`,
        )
        .bind(draft.id, draft.step, draft.lastField, JSON.stringify(draft.fields), now)
        .run();
      const row = await db
        .prepare(`SELECT status FROM intake_drafts WHERE id = ?`)
        .bind(draft.id)
        .first<{ status: string }>();
      return { status: row?.status === "completed" ? "completed" : "started" };
    },

    async complete(id, engagementId, now) {
      await ensure();
      // Fields are cleared on completion: the engagement now holds the data.
      await db
        .prepare(
          `INSERT INTO intake_drafts (id, status, step, last_field, fields, created_at, last_activity_at, completed_at, engagement_id)
           VALUES (?1, 'completed', 'review', NULL, '{}', ?2, ?2, ?2, ?3)
           ON CONFLICT(id) DO UPDATE SET
             status = 'completed',
             step = 'review',
             fields = '{}',
             last_activity_at = ?2,
             completed_at = ?2,
             engagement_id = ?3
           WHERE intake_drafts.status = 'started'`,
        )
        .bind(id, now, engagementId)
        .run();
    },

    async listAbandoned(now, idleMs, limit) {
      await ensure();
      const { results } = await db
        .prepare(
          `SELECT * FROM intake_drafts
           WHERE status = 'started' AND alerted_at IS NULL AND last_activity_at <= ?1
           ORDER BY last_activity_at ASC LIMIT ?2`,
        )
        .bind(now - idleMs, limit)
        .all<DbRow>();
      return results.map(fromDb);
    },

    async claimAlert(id, now) {
      await ensure();
      const result = await db
        .prepare(
          `UPDATE intake_drafts SET alerted_at = ?2
           WHERE id = ?1 AND status = 'started' AND alerted_at IS NULL`,
        )
        .bind(id, now)
        .run();
      return Number(result.meta?.changes ?? 0) > 0;
    },

    async releaseAlert(id) {
      await ensure();
      await db.prepare(`UPDATE intake_drafts SET alerted_at = NULL WHERE id = ?`).bind(id).run();
    },

    async purge(now, retentionMs) {
      await ensure();
      const result = await db
        .prepare(`DELETE FROM intake_drafts WHERE last_activity_at < ?`)
        .bind(now - retentionMs)
        .run();
      return Number(result.meta?.changes ?? 0);
    },

    async stats(now, idleMs) {
      await ensure();
      const row = await db
        .prepare(
          `SELECT
             COUNT(*) AS total,
             SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
             SUM(CASE WHEN status = 'started' AND last_activity_at <= ?1 THEN 1 ELSE 0 END) AS abandoned
           FROM intake_drafts`,
        )
        .bind(now - idleMs)
        .first<{ total: number; completed: number | null; abandoned: number | null }>();
      const total = Number(row?.total ?? 0);
      const completed = Number(row?.completed ?? 0);
      const abandoned = Number(row?.abandoned ?? 0);
      return {
        total,
        completed,
        abandoned,
        inProgress: Math.max(0, total - completed - abandoned),
        conversionRate: total ? completed / total : 0,
        dropOffRate: total ? abandoned / total : 0,
      };
    },

    async listRecent(limit) {
      await ensure();
      const { results } = await db
        .prepare(`SELECT * FROM intake_drafts ORDER BY last_activity_at DESC LIMIT ?`)
        .bind(limit)
        .all<DbRow>();
      return results.map(fromDb);
    },
  };
}

export function createMemoryDraftStore(): DraftStore {
  const rows = new Map<string, DraftRow>();
  return {
    async upsert(draft, now) {
      const existing = rows.get(draft.id);
      if (existing?.status === "completed") {
        return { status: "completed" };
      }
      rows.set(draft.id, {
        id: draft.id,
        status: "started",
        step: draft.step,
        lastField: draft.lastField,
        fields: { ...draft.fields },
        createdAt: existing?.createdAt ?? now,
        lastActivityAt: now,
        alertedAt: existing?.alertedAt ?? null,
        completedAt: null,
        engagementId: null,
      });
      return { status: "started" };
    },
    async complete(id, engagementId, now) {
      const existing = rows.get(id);
      if (existing?.status === "completed") {
        return;
      }
      rows.set(id, {
        id,
        status: "completed",
        step: "review",
        lastField: existing?.lastField ?? null,
        fields: {},
        createdAt: existing?.createdAt ?? now,
        lastActivityAt: now,
        alertedAt: existing?.alertedAt ?? null,
        completedAt: now,
        engagementId,
      });
    },
    async listAbandoned(now, idleMs, limit) {
      return [...rows.values()]
        .filter((row) => row.status === "started" && row.alertedAt == null && row.lastActivityAt <= now - idleMs)
        .sort((a, b) => a.lastActivityAt - b.lastActivityAt)
        .slice(0, limit)
        .map((row) => ({ ...row, fields: { ...row.fields } }));
    },
    async claimAlert(id, now) {
      const row = rows.get(id);
      if (!row || row.status !== "started" || row.alertedAt != null) {
        return false;
      }
      row.alertedAt = now;
      return true;
    },
    async releaseAlert(id) {
      const row = rows.get(id);
      if (row) {
        row.alertedAt = null;
      }
    },
    async purge(now, retentionMs) {
      let removed = 0;
      for (const [id, row] of rows) {
        if (row.lastActivityAt < now - retentionMs) {
          rows.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    async stats(now, idleMs) {
      return computeStats([...rows.values()], now, idleMs);
    },
    async listRecent(limit) {
      return [...rows.values()]
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
        .slice(0, limit)
        .map((row) => ({ ...row, fields: { ...row.fields } }));
    },
  };
}

let memoryStore: DraftStore | null = null;

export function resetDraftStoreForTests() {
  memoryStore = null;
}

export async function getDraftStore(): Promise<DraftStore> {
  if (resolveStorageAdapter() !== "cloudflare") {
    memoryStore ??= createMemoryDraftStore();
    return memoryStore;
  }
  // Read the binding per request (like lib/security-state.ts); only the
  // schema-ready flag is shared across requests in the isolate.
  const { getCloudflareContext } = await import("@opennextjs/cloudflare");
  const { env } = await getCloudflareContext({ async: true });
  const db = (env as { ENGAGEMENTS?: DraftD1 }).ENGAGEMENTS;
  if (!db) {
    throw new Error("intake drafts require the ENGAGEMENTS D1 binding");
  }
  return createD1DraftStore(db, sharedSchemaState);
}

/**
 * Mark the visitor's draft completed after a successful intake create.
 * Never throws: a draft-table problem must not break intake.
 */
export async function completeDraftSafely(
  draftId: unknown,
  engagementId: string,
  now = Date.now(),
  store?: DraftStore,
) {
  if (!isValidDraftId(draftId)) {
    return false;
  }
  try {
    await (store ?? (await getDraftStore())).complete(draftId.toLowerCase(), engagementId, now);
    return true;
  } catch (error) {
    console.error("[intake-draft] complete failed", error);
    return false;
  }
}

/* ------------------------------------------------------------------ alert */

export function draftDisplayName(fields: DraftFields) {
  return fields.buyerAttention || fields.buyerLegalName || fields.buyerEmail || fields.buyerPhone || "Unknown visitor";
}

export function describeStopPoint(row: Pick<DraftRow, "step" | "lastField">) {
  const step = DRAFT_STEP_LABELS[row.step] ?? row.step;
  const field =
    row.lastField && row.lastField in DRAFT_FIELD_LABELS
      ? DRAFT_FIELD_LABELS[row.lastField as DraftFieldName]
      : null;
  return field ? `${step} step, last field: ${field}` : `${step} step`;
}

export function formatEastern(ms: number) {
  return `${new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(ms))} ET`;
}

export type DraftAlertEmail = {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
};

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Build Van's alert. `to` and `from` come from admin config, never the draft. */
export function buildDraftAlertEmail(
  row: DraftRow,
  config: { from: string; to: string[]; adminUrl: string },
): DraftAlertEmail {
  const name = draftDisplayName(row.fields);
  const filled = DRAFT_FIELD_NAMES.filter((key) => row.fields[key]).map(
    (key) => [DRAFT_FIELD_LABELS[key], row.fields[key] as string] as const,
  );
  const stop = describeStopPoint(row);
  const subject = `Unfinished Canaan Preserve intake — ${name}`.slice(0, 200);
  const text = [
    "Someone started the intake form but has not submitted it for over an hour.",
    "No email was sent to the visitor.",
    "",
    `Name: ${name}`,
    `Email: ${row.fields.buyerEmail || "—"}`,
    `Phone: ${row.fields.buyerPhone || "—"}`,
    `Where they stopped: ${stop}`,
    `Started: ${formatEastern(row.createdAt)}`,
    `Last activity: ${formatEastern(row.lastActivityAt)}`,
    "",
    "What they filled in:",
    ...filled.map(([label, value]) => `- ${label}: ${value}`),
    "",
    `Unfinished intakes: ${config.adminUrl}`,
  ].join("\n");
  const html = [
    "<p>Someone started the intake form but has not submitted it for over an hour. No email was sent to the visitor.</p>",
    "<ul>",
    `<li><strong>Name:</strong> ${escapeHtml(name)}</li>`,
    `<li><strong>Email:</strong> ${escapeHtml(row.fields.buyerEmail || "—")}</li>`,
    `<li><strong>Phone:</strong> ${escapeHtml(row.fields.buyerPhone || "—")}</li>`,
    `<li><strong>Where they stopped:</strong> ${escapeHtml(stop)}</li>`,
    `<li><strong>Started:</strong> ${escapeHtml(formatEastern(row.createdAt))}</li>`,
    `<li><strong>Last activity:</strong> ${escapeHtml(formatEastern(row.lastActivityAt))}</li>`,
    "</ul>",
    "<p><strong>What they filled in:</strong></p>",
    "<ul>",
    ...filled.map(([label, value]) => `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`),
    "</ul>",
    `<p><a href="${escapeHtml(config.adminUrl)}">Open unfinished intakes</a></p>`,
  ].join("");
  return { from: config.from, to: [...config.to], subject, text, html };
}

export type SweepSummary = {
  selected: number;
  alerted: number;
  skipped: number;
  failed: number;
  purged: number;
};

/**
 * One cron pass: purge drafts idle for 90 days, then alert Van about idle
 * drafts (once each). A failed send releases the claim so the next run retries.
 */
export async function sweepIntakeDrafts(options: {
  store: DraftStore;
  send: (email: DraftAlertEmail) => Promise<void>;
  config: { from: string; to: string[]; adminUrl: string };
  now?: number;
  idleMs?: number;
  retentionMs?: number;
  batch?: number;
}): Promise<SweepSummary> {
  const now = options.now ?? Date.now();
  const idleMs = options.idleMs ?? DRAFT_ABANDON_AFTER_MS;
  const summary: SweepSummary = { selected: 0, alerted: 0, skipped: 0, failed: 0, purged: 0 };
  // Purge first so a 90-day-old draft is deleted, not alerted on.
  summary.purged = await options.store.purge(now, options.retentionMs ?? DRAFT_RETENTION_MS);
  const due = await options.store.listAbandoned(now, idleMs, options.batch ?? DRAFT_ALERT_BATCH);
  summary.selected = due.length;
  for (const row of due) {
    if (!(await options.store.claimAlert(row.id, now))) {
      summary.skipped += 1;
      continue;
    }
    try {
      await options.send(buildDraftAlertEmail(row, options.config));
      summary.alerted += 1;
    } catch (error) {
      summary.failed += 1;
      console.error(`[intake-draft] alert failed id=${row.id.slice(0, 8)}`, error);
      await options.store.releaseAlert(row.id);
    }
  }
  return summary;
}
