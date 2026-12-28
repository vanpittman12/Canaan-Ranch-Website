import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engagement } from "./types";
import type { MissingEnvelopeD1 } from "./docusign-missing-envelopes";

vi.mock("server-only", () => ({}));

const store = vi.hoisted(() => ({
  listEngagements: vi.fn(),
  saveEngagement: vi.fn(),
}));
const docusign = vi.hoisted(() => ({
  getLiveEnvelopeStatus: vi.fn(),
  syncLiveEnvelope: vi.fn(),
}));

vi.mock("@/lib/store", () => store);
vi.mock("./store", () => store);
vi.mock("@/lib/docusign-complete", () => ({ syncLiveEnvelope: docusign.syncLiveEnvelope }));
vi.mock("./docusign-complete", () => ({ syncLiveEnvelope: docusign.syncLiveEnvelope }));
vi.mock("./docusign", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./docusign")>()),
  getLiveEnvelopeStatus: docusign.getLiveEnvelopeStatus,
}));
vi.mock("@/lib/docusign", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./docusign")>()),
  getLiveEnvelopeStatus: docusign.getLiveEnvelopeStatus,
}));

const { pollOpenEnvelopes } = await import("./docusign-refresh");
const {
  createD1MissingEnvelopeStore,
  isEnvelopeDoesNotExistError,
  resetMissingEnvelopeStoreForTests,
} = await import("./docusign-missing-envelopes");

const GONE = "aaf92e3e-ed6e-8b67-805f-4de493ba1538";
const LIVE = "11111111-2222-4333-8444-555555555555";
const originalEnv = { ...process.env };

function engagement(
  overrides: Partial<Engagement> = {},
  docusignOverrides: Record<string, unknown> = {},
): Engagement {
  return {
    id: "eng-gone",
    reference: "CP-2026-ACFA",
    status: "accepted",
    signingMethod: "docusign",
    signedArtifact: null,
    reservationLetter: { status: "none" },
    reviews: [],
    changeRequestNote: null,
    acceptedAt: "2026-11-21T15:00:00.000Z",
    executedAt: null,
    archivedAt: null,
    updatedAt: "2026-11-21T15:00:00.000Z",
    docusign: {
      mode: "live",
      envelopeId: GONE,
      status: "sent",
      sentAt: "2026-11-21T15:00:00.000Z",
      completedAt: null,
      lastMessage: "DocuSign live: envelope sent.",
      recipients: [],
      ...docusignOverrides,
    },
    ...overrides,
  } as unknown as Engagement;
}

function goneError() {
  return new Error(
    "DocuSign Envelopes:get failed (404 ENVELOPE_DOES_NOT_EXIST): The envelope specified either does not exist or you have no rights to it.",
  );
}

/** D1-shaped adapter over node:sqlite so the real SQL is exercised. */
function sqliteD1(): MissingEnvelopeD1 | null {
  let DatabaseSync:
    | (new (path: string) => {
        prepare(sql: string): {
          get(...args: unknown[]): Record<string, unknown> | undefined;
          all(...args: unknown[]): Record<string, unknown>[];
          run(...args: unknown[]): { changes: number | bigint };
        };
      })
    | undefined;
  try {
    const require = createRequire(import.meta.url);
    ({ DatabaseSync } = require("node:sqlite"));
  } catch {
    return null;
  }
  if (!DatabaseSync) {
    return null;
  }
  const db = new DatabaseSync(":memory:");
  type Stmt = ReturnType<MissingEnvelopeD1["prepare"]>;
  const make = (sql: string, args: unknown[] = []): Stmt => ({
    bind: (...values: unknown[]) => make(sql, values),
    first: async <T,>() => (db.prepare(sql).get(...args) ?? null) as T | null,
    all: async <T,>() => ({ results: db.prepare(sql).all(...args) as T[] }),
    run: async () => {
      const result = db.prepare(sql).run(...args);
      return { meta: { changes: Number(result.changes) } };
    },
  });
  return {
    prepare: (sql: string) => make(sql),
    batch: async (statements: Stmt[]) => {
      for (const statement of statements) {
        await statement.run();
      }
      return [];
    },
  };
}

beforeEach(() => {
  process.env.DOCUSIGN_ENABLED = "true";
  resetMissingEnvelopeStoreForTests();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  docusign.getLiveEnvelopeStatus.mockResolvedValue({ envelopeId: LIVE, status: "sent" });
  docusign.syncLiveEnvelope.mockImplementation(async (item: Engagement) => item);
  store.saveEngagement.mockImplementation(async (item: Engagement) => item);
});

afterEach(() => {
  process.env = { ...originalEnv };
  resetMissingEnvelopeStoreForTests();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("isEnvelopeDoesNotExistError", () => {
  it("matches only Envelopes:get 404 ENVELOPE_DOES_NOT_EXIST", () => {
    expect(isEnvelopeDoesNotExistError(goneError())).toBe(true);
    expect(
      isEnvelopeDoesNotExistError(
        new Error("DocuSign Envelopes:get failed (404): not found"),
      ),
    ).toBe(false);
    expect(
      isEnvelopeDoesNotExistError(
        new Error("DocuSign Envelopes:get failed (404 NOT_FOUND): missing"),
      ),
    ).toBe(false);
    expect(
      isEnvelopeDoesNotExistError(
        new Error("DocuSign Envelopes:get failed (401 AUTHORIZATION_INVALID_TOKEN): bad token"),
      ),
    ).toBe(false);
    expect(isEnvelopeDoesNotExistError(new Error("DocuSign 500"))).toBe(false);
  });
});

describe("DocuSign poll missing envelopes", () => {
  it("stops polling after 404 ENVELOPE_DOES_NOT_EXIST, logs once, and leaves the engagement unchanged", async () => {
    const gone = engagement();
    const snapshot = structuredClone(gone);
    store.listEngagements.mockResolvedValue([gone]);
    docusign.getLiveEnvelopeStatus.mockRejectedValue(goneError());

    const first = await pollOpenEnvelopes();
    expect(first.missing).toBe(1);
    expect(first.failed).toBe(0);
    expect(first.refreshed).toBe(0);
    expect(docusign.getLiveEnvelopeStatus).toHaveBeenCalledTimes(1);
    expect(docusign.syncLiveEnvelope).not.toHaveBeenCalled();
    expect(store.saveEngagement).not.toHaveBeenCalled();
    expect(gone).toEqual(snapshot);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      "[docusign-poll] envelope missing for CP-2026-ACFA — DocuSign Envelopes:get failed (404 ENVELOPE_DOES_NOT_EXIST); marked missing and skipping future polls",
    );

    const second = await pollOpenEnvelopes();
    expect(second.open).toBe(0);
    expect(second.missing).toBe(0);
    expect(second.failed).toBe(0);
    expect(docusign.getLiveEnvelopeStatus).toHaveBeenCalledTimes(1);
    expect(store.saveEngagement).not.toHaveBeenCalled();
    expect(gone).toEqual(snapshot);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("keeps retrying transient, auth, and generic 404 errors", async () => {
    const retryable = [
      new Error("DocuSign Envelopes:get failed (500): upstream"),
      new Error("DocuSign token request failed (invalid_grant): auth down"),
      new Error("DocuSign Envelopes:get failed (401 AUTHORIZATION_INVALID_TOKEN): expired"),
      new Error("DocuSign Envelopes:get failed (404): not found"),
      new Error("DocuSign Envelopes:get failed (404 NOT_FOUND): missing"),
    ];

    for (const error of retryable) {
      resetMissingEnvelopeStoreForTests();
      vi.mocked(console.warn).mockClear();
      docusign.getLiveEnvelopeStatus.mockReset();
      store.listEngagements.mockResolvedValue([engagement()]);
      docusign.getLiveEnvelopeStatus.mockRejectedValue(error);

      const first = await pollOpenEnvelopes();
      const second = await pollOpenEnvelopes();
      expect(first.failed).toBe(1);
      expect(first.missing).toBe(0);
      expect(second.failed).toBe(1);
      expect(second.open).toBe(1);
      expect(docusign.getLiveEnvelopeStatus).toHaveBeenCalledTimes(2);
      expect(console.warn).toHaveBeenCalledWith(
        "[docusign-poll] refresh failed for CP-2026-ACFA",
        error.message,
      );
    }
  });

  it("continues polling other open envelopes when one is gone", async () => {
    const gone = engagement();
    const live = engagement(
      { id: "eng-live", reference: "CP-2026-LIVE", updatedAt: "2026-12-01T00:00:00.000Z" },
      { envelopeId: LIVE, status: "delivered" },
    );
    store.listEngagements.mockResolvedValue([gone, live]);
    docusign.getLiveEnvelopeStatus.mockImplementation(async (envelopeId: string) => {
      if (envelopeId === GONE) {
        throw goneError();
      }
      return { envelopeId, status: "delivered" };
    });

    const first = await pollOpenEnvelopes();
    expect(first.missing).toBe(1);
    expect(first.refreshed).toBe(1);
    expect(first.failed).toBe(0);
    expect(docusign.syncLiveEnvelope).toHaveBeenCalledWith(live, "delivered", undefined);

    docusign.getLiveEnvelopeStatus.mockClear();
    docusign.syncLiveEnvelope.mockClear();
    const second = await pollOpenEnvelopes();
    expect(second.open).toBe(1);
    expect(second.refreshed).toBe(1);
    expect(docusign.getLiveEnvelopeStatus).toHaveBeenCalledTimes(1);
    expect(docusign.getLiveEnvelopeStatus).toHaveBeenCalledWith(LIVE, undefined);
    expect(docusign.syncLiveEnvelope).toHaveBeenCalledWith(live, "delivered", undefined);
  });
});

describe("missing-envelope D1 store", () => {
  it("creates the table lazily and records a gone envelope once", async () => {
    const db = sqliteD1();
    if (!db) {
      return;
    }
    const missing = createD1MissingEnvelopeStore(db);
    expect(await missing.listIds()).toEqual(new Set());
    expect(
      await missing.markMissing({
        envelopeId: GONE,
        engagementId: "eng-gone",
        reference: "CP-2026-ACFA",
        markedAt: "2026-12-28T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      await missing.markMissing({
        envelopeId: GONE,
        engagementId: "eng-gone",
        reference: "CP-2026-ACFA",
      }),
    ).toBe(false);
    expect(await missing.listIds()).toEqual(new Set([GONE]));
  });

  it("ships a matching migration that is safe to re-run", () => {
    const migration = readFileSync("migrations/0004_docusign_missing_envelopes.sql", "utf8");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS docusign_missing_envelopes");
    const runtime = readFileSync("lib/docusign-missing-envelopes.ts", "utf8");
    expect(runtime).toContain("CREATE TABLE IF NOT EXISTS docusign_missing_envelopes");
  });
});
