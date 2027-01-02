import { vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createD1AgentStore,
  createMemoryAgentStore,
  resetAgentStoreForTests,
  type AgentStore,
} from "./agent/store";
import {
  addPermit,
  consumeLoginToken,
  correctDelivery,
  createInvoiceForDelivery,
  disconnectQbo,
  finishQboConnect,
  peekLoginToken,
  requestAgentSignInLink,
  retryDueInvoices,
  startQboConnect,
  submitDelivery,
  voidDelivery,
} from "./agent/service";
import { encryptSecret } from "./qbo/crypto";
import { getQboMockState, qboMockFetch, resetQboMockState } from "./qbo/mock";
import { resetStoreCache } from "./storage/resolve";
import { saveEngagement } from "./store";
import type { IntakeFields } from "./types";
import { AGENT_COOKIE } from "./agent/service";
import { ADMIN_COOKIE } from "./auth";

const intake: IntakeFields = {
  buyerLegalName: "Suncoast Land Partners LLC",
  buyerAttention: "Morgan Hale",
  buyerTitle: "President",
  buyerEmail: "morgan@suncoast.example",
  buyerStreet: "400 Harbour Island Boulevard",
  buyerCity: "Tampa",
  buyerState: "FL",
  buyerPostalCode: "33602",
  buyerPhone: "813-555-0190",
  tortoiseCount: 6,
  perGtRate: 6000,
  relocationCounty: "Hillsborough",
  authorizedAgentName: "Casey Nguyen",
  authorizedAgentCompany: "Suncoast Permitting",
  donorCompanyAffiliation: "Lennar",
  donorSiteName: "Harbour test",
  donorSiteDescription: "Test",
  buyerWitnessName: "Lee Park",
  buyerWitnessEmail: "lee@ridge.example",
  sellerWitnessName: "Canaan Witness",
  sellerWitnessEmail: "vpittman@bourne-partners.com",
};

function sqliteD1() {
  const require = createRequire(import.meta.url);
  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (path: string) => {
      prepare(sql: string): {
        get(...args: unknown[]): Record<string, unknown> | undefined;
        all(...args: unknown[]): Record<string, unknown>[];
        run(...args: unknown[]): { changes: number | bigint };
      };
    };
  };
  const db = new DatabaseSync(":memory:");
  type Stmt = {
    bind(...values: unknown[]): Stmt;
    first<T>(): Promise<T | null>;
    all<T>(): Promise<{ results: T[] }>;
    run(): Promise<{ meta?: { changes?: number } }>;
  };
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
      const results = [];
      for (const statement of statements) {
        results.push(await statement.run());
      }
      return results;
    },
  };
}

async function seedExecuted(count = 6) {
  const { createEngagementRecord } = await import("./store");
  const created = await createEngagementRecord({ ...intake, tortoiseCount: count });
  await saveEngagement({
    ...created,
    status: "executed",
    effectiveDate: "2026-01-15",
    executedAt: "2026-01-20T00:00:00.000Z",
  });
  return (await import("./store")).getEngagement(created.id);
}

async function connectMock(store: AgentStore) {
  await store.saveQboConnection({
    environment: "mock",
    realmId: "mock-realm",
    refreshTokenEnc: await encryptSecret("mock-refresh-token"),
    accessTokenEnc: await encryptSecret("mock-access-token"),
    accessExpiresAt: Date.now() + 3600_000,
    refreshExpiresAt: Date.now() + 8640000_000,
    tokenVersion: 1,
    incomeItemId: "1",
    incomeItemName: "Gopher tortoise acceptance",
    connectedAt: new Date().toISOString(),
    status: "connected",
    lastError: null,
  });
}

function countingFetch() {
  let creates = 0;
  const inner = qboMockFetch();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.includes("/invoice") && !url.includes("operation=void")) {
      const body = String(init?.body ?? "");
      if (!body.includes('"Id"')) {
        creates += 1;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
    }
    return inner(input, init);
  }) as typeof fetch;
  return { fetchImpl, creates: () => creates };
}

const stores: Array<[string, () => AgentStore]> = [["memory", () => createMemoryAgentStore()]];
stores.push(["d1", () => createD1AgentStore(sqliteD1())]);

describe.each(stores)("QC fixes on %s store", (_name, makeStore) => {
  const original = { ...process.env };

  beforeEach(() => {
    process.env.STORAGE_ADAPTER = "file";
    process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-qc-"));
    process.env.QBO_SETUP_ENABLED = "true";
    process.env.AGENT_PORTAL_ENABLED = "true";
    process.env.QBO_ENVIRONMENT = "mock";
    resetStoreCache();
    resetAgentStoreForTests();
    resetQboMockState();
  });

  afterEach(() => {
    process.env = { ...original };
    resetStoreCache();
    resetAgentStoreForTests();
  });

  it("lets only the invoice lock holder create and notify", async () => {
    const store = makeStore();
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-LOCK",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    await connectMock(store);
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "lock-seed",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    await store.saveDelivery({
      ...(await store.getDelivery(delivery.id))!,
      invoiceStatus: "pending",
      invoiceDesired: "create",
      invoiceId: null,
      invoiceNextRetryAt: Date.now(),
    });
    getQboMockState().invoices = [];
    getQboMockState().requests.clear();
    const counted = countingFetch();
    await Promise.all([
      createInvoiceForDelivery(delivery.id, { store, http: { fetch: counted.fetchImpl }, notify: true }),
      createInvoiceForDelivery(delivery.id, { store, http: { fetch: counted.fetchImpl }, notify: true }),
    ]);
    expect(counted.creates()).toBe(1);
    expect(getQboMockState().invoices).toHaveLength(1);
  });

  it("recovers a creating lock after it expires and ignores a stale holder write", async () => {
    const store = makeStore();
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-EXP",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    await connectMock(store);
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "expire-seed",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceStatus: "creating",
      invoiceDesired: "create",
      invoiceId: null,
      invoiceLockUntil: Date.now() - 1,
      invoiceNextRetryAt: Date.now() - 1,
    });
    const due = await store.listDueInvoices(Date.now(), 10);
    expect(due.some((row) => row.id === delivery.id)).toBe(true);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const recovered = await store.getDelivery(delivery.id);
    expect(recovered?.invoiceStatus).toBe("created");
    const stale = await store.saveInvoiceResult(
      { ...current, invoiceStatus: "failed", invoiceError: "stale" },
      "old-owner",
    );
    expect(stale).toBe(false);
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");
  });

  it("releases capacity only once when void races itself or a correction", async () => {
    const store = makeStore();
    const engagement = await seedExecuted(6);
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-VOID",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    await connectMock(store);
    const first = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 3,
      juveniles: 0,
      submitNonce: "void-a",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 3,
      juveniles: 0,
      submitNonce: "void-b",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    await Promise.allSettled([
      voidDelivery({ deliveryId: first.id, reason: "dup", store, http: { fetch: qboMockFetch() }, invoiceAlreadySent: false }),
      voidDelivery({ deliveryId: first.id, reason: "dup", store, http: { fetch: qboMockFetch() }, invoiceAlreadySent: false }),
    ]);
    expect((await store.getCapacity(engagement!.id))?.acceptedTotal).toBe(3);
  });

  it("rejects empty nonces, reused nonces with different content, and checks permit first", async () => {
    const store = makeStore();
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-NONCE",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    const other = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-OTHER",
      agentName: "Other Agent",
      agentEmail: "other@agent.example",
      store,
    });
    await expect(
      submitDelivery({
        email: "casey@agent.example",
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: "",
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
      }),
    ).rejects.toThrow(/nonce/i);
    await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "same-nonce",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    await expect(
      submitDelivery({
        email: "casey@agent.example",
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 2,
        juveniles: 0,
        submitNonce: "same-nonce",
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
      }),
    ).rejects.toThrow(/different/i);
    await expect(
      submitDelivery({
        email: "casey@agent.example",
        permitId: other.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: "same-nonce",
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
      }),
    ).rejects.toThrow(/Permit not found/);
  });

  it("rejects impossible, future, and unvalidated correction dates", async () => {
    const store = makeStore();
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-DATE",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    await expect(
      submitDelivery({
        email: "casey@agent.example",
        permitId: permit.id,
        deliveryDate: "2026-02-31",
        adults: 1,
        juveniles: 0,
        submitNonce: "bad-date",
        now: new Date("2026-03-01T15:00:00.000Z"),
        store,
      }),
    ).rejects.toThrow(/valid delivery date/);
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 1,
      submitNonce: "good-date",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    await expect(
      correctDelivery({
        deliveryId: delivery.id,
        adults: 1,
        juveniles: 1,
        deliveryDate: "2026-02-31",
        reason: "bad",
        store,
        invoiceAlreadySent: false,
      }),
    ).rejects.toThrow(/valid delivery date/);
  });

  it("keeps the snapshotted juvenile rate on correction", async () => {
    const store = makeStore();
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-RATE",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 0,
      juveniles: 1,
      submitNonce: "rate",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    await store.saveDelivery({ ...delivery, juvenileRate: 2500, juvenileAmount: 2500, totalAmount: 2500 });
    const corrected = await correctDelivery({
      deliveryId: delivery.id,
      adults: 0,
      juveniles: 2,
      deliveryDate: "2026-02-01",
      reason: "count",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(corrected.juvenileRate).toBe(2500);
    expect(corrected.totalAmount).toBe(5000);
  });

  it("does not create invoices when the portal flag is off", async () => {
    const store = makeStore();
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-FLAG",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    await connectMock(store);
    process.env.AGENT_PORTAL_ENABLED = "false";
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "flag-on-first",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
    }).catch(() => null);
    expect(delivery).toBeNull();
    process.env.AGENT_PORTAL_ENABLED = "true";
    const saved = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "flag-save",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    process.env.AGENT_PORTAL_ENABLED = "false";
    getQboMockState().invoices = [];
    const forced = await createInvoiceForDelivery(saved.id, {
      store,
      http: { fetch: qboMockFetch() },
      force: true,
    });
    expect(forced).toBeNull();
    expect(getQboMockState().invoices).toHaveLength(0);
  });

  it("deletes the refresh token on disconnect even if revoke fails", async () => {
    const store = makeStore();
    await connectMock(store);
    await disconnectQbo(store, {
      fetch: (async () => new Response("nope", { status: 500 })) as typeof fetch,
    });
    const connection = await store.getQboConnection();
    expect(connection?.status).toBe("disconnected");
    expect(connection?.refreshTokenEnc).toBe("");
    expect(connection?.lastError).toMatch(/revoke/i);
  });

  it("clears company-specific settings when the realm changes", async () => {
    const store = makeStore();
    await connectMock(store);
    const url = await startQboConnect(store, "admin-session");
    const state = new URL(url).searchParams.get("state")!;
    await finishQboConnect({
      code: "mock-code",
      state,
      realmId: "other-realm",
      store,
      adminSession: "admin-session",
    });
    const connection = await store.getQboConnection();
    expect(connection?.realmId).toBe("other-realm");
    expect(connection?.incomeItemId).toBeNull();
  });

  it("binds OAuth state to the admin session and consumes it once", async () => {
    const store = makeStore();
    const url = await startQboConnect(store, "session-a");
    const state = new URL(url).searchParams.get("state")!;
    await expect(
      finishQboConnect({
        code: "mock-code",
        state,
        realmId: "mock-realm",
        store,
        adminSession: "session-b",
      }),
    ).rejects.toThrow(/state/i);
    const url2 = await startQboConnect(store, "session-a");
    const state2 = new URL(url2).searchParams.get("state")!;
    await finishQboConnect({
      code: "mock-code",
      state: state2,
      realmId: "mock-realm",
      store,
      adminSession: "session-a",
    });
    await expect(
      finishQboConnect({
        code: "mock-code",
        state: state2,
        realmId: "mock-realm",
        store,
        adminSession: "session-a",
      }),
    ).rejects.toThrow(/state/i);
  });

  it("rejects expired and reused login links", async () => {
    const store = makeStore();
    const engagement = await seedExecuted();
    await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-LINK",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    const { hashToken } = await import("./agent/tokens");
    const expired = "expired-token-value";
    await store.saveLoginToken({
      id: "expired-id",
      tokenHash: await hashToken(expired),
      email: "casey@agent.example",
      expiresAt: Date.now() - 1,
      usedAt: null,
      createdAt: Date.now() - 1000,
    });
    expect(await peekLoginToken(expired, store)).toBeNull();
    const fresh = await requestAgentSignInLink("casey@agent.example", store);
    await consumeLoginToken(fresh.token!, store);
    await expect(consumeLoginToken(fresh.token!, store)).rejects.toThrow(/already been used/);
  });

  it("requires Van to say whether the invoice was already sent", async () => {
    const store = makeStore();
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-SENT",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    await connectMock(store);
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "sent",
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    await expect(
      correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "count",
        store,
      }),
    ).rejects.toThrow(/already sent/i);
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "count",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: true,
    });
    expect(getQboMockState().invoices[0].TotalAmt).toBe(6000);
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("manual");
  });
});

describe("QC source and access checks", () => {
  it("keeps QuickBooks admin page behind the setup flag and labels correction fields", () => {
    const page = readFileSync("app/admin/quickbooks/page.tsx", "utf8");
    const panel = readFileSync("components/admin-permit-panel.tsx", "utf8");
    const actions = readFileSync("app/actions/qbo-admin.ts", "utf8");
    const form = readFileSync("components/agent-delivery-form.tsx", "utf8");
    expect(page.indexOf("qboSetupEnabled()")).toBeLessThan(page.indexOf("requireAdmin()"));
    expect(page).toContain("notFound()");
    expect(panel).toContain("Delivery date");
    expect(panel).toContain("Adults accepted");
    expect(panel).toContain("already sent");
    expect(panel).toContain("formatEastern");
    expect(readFileSync("lib/agent/dates.ts", "utf8")).toContain("America/New_York");
    expect(panel).not.toContain("1 juveniles");
    expect(actions).toContain("agentPortalEnabled");
    expect(actions).not.toContain("force: true");
    expect(form).toContain("setNonce");
  });

  it("does not treat an agent cookie as an admin session", async () => {
    const { verifyAdminSession } = await import("./auth");
    expect(await verifyAdminSession("agent-cookie-value")).toBe(false);
    expect(AGENT_COOKIE).not.toBe(ADMIN_COOKIE);
    const proxy = readFileSync("proxy.ts", "utf8");
    expect(proxy).toContain("ADMIN_COOKIE");
    expect(proxy).not.toContain("AGENT_COOKIE");
  });

  it("shows on-screen agent links only for preview mock, never production", async () => {
    const { canShowAgentDevLink } = await import("./agent/dev-link");
    expect(
      canShowAgentDevLink({
        AGENT_DEV_SHOW_LINK: "true",
        QBO_ENVIRONMENT: "mock",
        APP_URL: "https://canaanpreserve.com",
      }),
    ).toBe(false);
    expect(
      canShowAgentDevLink({
        AGENT_DEV_SHOW_LINK: "true",
        QBO_ENVIRONMENT: "mock",
        APP_URL: "https://canaan-preserve-preview.workers.dev",
      }),
    ).toBe(true);
  });
});
