import { vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/app/actions/admin", () => ({
  requireAdmin: async () => undefined,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("next/cache", () => ({
  revalidatePath: () => undefined,
}));

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { confirmQboCustomer } from "@/app/actions/qbo-admin";
import { createD1AgentStore, type AgentStore } from "./agent/store";
import {
  addPermit,
  correctDelivery,
  createInvoiceForDelivery,
  lookupQboCustomer,
  retryDueInvoices,
  submitDelivery,
  voidDelivery,
} from "./agent/service";
import { encryptSecret } from "./qbo/crypto";
import { getQboMockState, qboMockFetch, resetQboMockState } from "./qbo/mock";
import { resetStoreCache } from "./storage/resolve";
import { saveEngagement } from "./store";
import type { IntakeFields } from "./types";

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
  tortoiseCount: 5,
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

let store: AgentStore;
let dispose: (() => Promise<void>) | undefined;

vi.mock("@/lib/agent/store", async () => {
  const actual = await vi.importActual<typeof import("./agent/store")>("./agent/store");
  return {
    ...actual,
    getAgentStore: async () => store,
  };
});

beforeAll(async () => {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ ENGAGEMENTS: Parameters<typeof createD1AgentStore>[0] }>({
    configPath: path.join(process.cwd(), "wrangler.jsonc"),
    persist: false,
  });
  store = createD1AgentStore(proxy.env.ENGAGEMENTS);
  dispose = () => proxy.dispose();
});

afterAll(async () => {
  await dispose?.();
});

async function seedPermit() {
  const { createEngagementRecord } = await import("./store");
  const created = await createEngagementRecord(intake);
  await saveEngagement({
    ...created,
    status: "executed",
    effectiveDate: "2026-01-15",
    executedAt: "2026-01-20T00:00:00.000Z",
  });
  const engagement = await (await import("./store")).getEngagement(created.id);
  const permit = await addPermit({
    engagementId: engagement!.id,
    permitNumber: `GT-${crypto.randomUUID().slice(0, 6)}`,
    agentName: "Casey Nguyen",
    agentEmail: "casey@agent.example",
    store,
  });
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
  return { engagement: engagement!, permit };
}

function liveInvoices() {
  return getQboMockState().invoices.filter((row) => !row.voided && row.TotalAmt > 0);
}

function qboCallKey(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  if (!url.includes("qbo.mock") && !url.includes("/v3/company/")) {
    return null;
  }
  return `${(init?.method ?? "GET").toUpperCase()} ${url} ${String(init?.body ?? "")}`;
}

type Fault = "503" | "timeout-before" | "timeout-after" | "401";

function faultFetch(targetIndex: number, fault: Fault) {
  let index = 0;
  const inner = qboMockFetch();
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = qboCallKey(input, init);
    if (!key) {
      return inner(input, init);
    }
    const current = index;
    index += 1;
    if (current !== targetIndex) {
      return inner(input, init);
    }
    if (fault === "503") {
      return new Response(JSON.stringify({ Fault: { Error: [{ Message: "unavailable" }] } }), { status: 503 });
    }
    if (fault === "401") {
      return new Response(JSON.stringify({ Fault: { Error: [{ Message: "unauthorized" }] } }), { status: 401 });
    }
    if (fault === "timeout-before") {
      throw new Error("network timeout before QuickBooks");
    }
    await inner(input, init);
    throw new Error("network timeout after QuickBooks");
  }) as typeof fetch;
}

async function collectCalls(run: (fetchImpl: typeof fetch) => Promise<void>) {
  const calls: string[] = [];
  const inner = qboMockFetch();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = qboCallKey(input, init);
    if (key) {
      calls.push(key);
    }
    return inner(input, init);
  }) as typeof fetch;
  await run(fetchImpl);
  return calls;
}

async function forceRetry(deliveryId: string) {
  await store.queueInvoiceRetry(deliveryId, Date.now() - 1);
  const current = await store.getDelivery(deliveryId);
  if (current) {
    await store.saveDelivery({
      ...current,
      invoiceLockUntil: Date.now() - 1,
      invoiceNextRetryAt: Date.now() - 1,
      invoiceCreateSentAt: current.invoiceCreateSentAt
        ? Math.min(current.invoiceCreateSentAt, Date.now() - 3 * 60 * 1000)
        : current.invoiceCreateSentAt,
    });
  }
}

const operations = ["create", "correct", "void"] as const;
const faults: Fault[] = ["503", "timeout-before", "timeout-after", "401"];

describe("QBO fault table on real local D1", () => {
  beforeEach(() => {
    process.env.STORAGE_ADAPTER = "file";
    process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-fault-"));
    process.env.QBO_SETUP_ENABLED = "true";
    process.env.AGENT_PORTAL_ENABLED = "true";
    process.env.QBO_ENVIRONMENT = "mock";
    resetStoreCache();
    resetQboMockState();
  });

  it.each(operations)("recovers %s after each QBO call fault", async (operation) => {
    // Table covers every recorded QBO call and four fault modes.
    const baseline = await seedPermit();
    const recorded = await collectCalls(async (fetchImpl) => {
      const delivery = await submitDelivery({
        email: "casey@agent.example",
        permitId: baseline.permit.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
        http: { fetch: fetchImpl },
      });
      if (operation === "correct") {
        await correctDelivery({
          deliveryId: delivery.id,
          adults: 2,
          juveniles: 0,
          deliveryDate: "2026-02-01",
          reason: "fault",
          store,
          http: { fetch: fetchImpl },
          invoiceAlreadySent: false,
        });
      }
      if (operation === "void") {
        await voidDelivery({
          deliveryId: delivery.id,
          reason: "fault",
          store,
          http: { fetch: fetchImpl },
          invoiceAlreadySent: false,
        });
      }
    });
    expect(recorded.length).toBeGreaterThan(0);

    for (const fault of faults) {
      for (let callIndex = 0; callIndex < recorded.length; callIndex += 1) {
        resetQboMockState();
        const { permit } = await seedPermit();
        const alerts: string[] = [];
        const originalInfo = console.info;
        console.info = (...args: unknown[]) => {
          const subject = (args[1] as { subject?: string } | undefined)?.subject;
          if (subject) {
            alerts.push(subject);
          }
          originalInfo.apply(console, args as []);
        };
        try {
          const faulty = faultFetch(callIndex, fault);
          const delivery = await submitDelivery({
            email: "casey@agent.example",
            permitId: permit.id,
            deliveryDate: "2026-02-01",
            adults: 1,
            juveniles: 0,
            submitNonce: crypto.randomUUID(),
            now: new Date("2026-02-01T15:00:00.000Z"),
            store,
            http: { fetch: faulty },
          });
          if (operation === "correct") {
            await correctDelivery({
              deliveryId: delivery.id,
              adults: 2,
              juveniles: 0,
              deliveryDate: "2026-02-01",
              reason: "fault",
              store,
              http: { fetch: faulty },
              invoiceAlreadySent: false,
            }).catch(() => undefined);
          }
          if (operation === "void") {
            await voidDelivery({
              deliveryId: delivery.id,
              reason: "fault",
              store,
              http: { fetch: faulty },
              invoiceAlreadySent: false,
            }).catch(() => undefined);
          }
          await forceRetry(delivery.id);
          await retryDueInvoices(store, { fetch: qboMockFetch() });
          await forceRetry(delivery.id);
          await retryDueInvoices(store, { fetch: qboMockFetch() });
          const final = await store.getDelivery(delivery.id);
          expect(final?.invoiceLockOwner).toBeNull();
          if (operation === "void") {
            expect(final?.status).toBe("voided");
            expect(liveInvoices()).toHaveLength(0);
            expect(["voided", "none", "manual"]).toContain(final?.invoiceDesired === "none" ? "none" : final?.invoiceStatus);
          } else {
            expect(liveInvoices()).toHaveLength(1);
            expect(liveInvoices()[0].TotalAmt).toBe(operation === "correct" ? 12000 : 6000);
            expect(final?.invoiceStatus).toBe("created");
            expect(final?.invoiceDesired).toBe("none");
          }
          const problemAlerts = alerts.filter((subject) => /failed|attention|QuickBooks/i.test(subject));
          expect(problemAlerts.length).toBeLessThanOrEqual(1);
        } finally {
          console.info = originalInfo;
        }
      }
    }
  }, 120000);

  it("does not treat a 503 invoice read during void as a missing invoice", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    const inner = qboMockFetch();
    const failingRead = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "GET" && /\/invoice\//.test(url)) {
        return new Response("unavailable", { status: 503 });
      }
      return inner(input, init);
    }) as typeof fetch;
    await voidDelivery({
      deliveryId: delivery.id,
      reason: "read-fail",
      store,
      http: { fetch: failingRead },
      invoiceAlreadySent: false,
    });
    const stuck = await store.getDelivery(delivery.id);
    expect(stuck?.invoiceStatus).not.toBe("voided");
    expect(stuck?.invoiceDesired).toBe("void");
    expect(liveInvoices()).toHaveLength(1);
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect(liveInvoices()).toHaveLength(0);
  });

  it("looks up a typed customer, creates new once, and retries the invoice", async () => {
    const { engagement, permit } = await seedPermit();
    getQboMockState().customers.push({
      Id: "77",
      DisplayName: intake.buyerLegalName,
    });
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("failed");

    const lookup = new FormData();
    lookup.set("customerChoice", "77");
    const preview = await confirmQboCustomer(engagement.id, {}, lookup);
    expect(preview.customerPreview).toEqual({ id: "77", name: intake.buyerLegalName });
    expect(await store.getCustomer(engagement.id, "mock-realm")).toBeNull();
    const confirm = new FormData();
    confirm.set("confirmCustomerId", "77");
    await expect(confirmQboCustomer(engagement.id, {}, confirm)).rejects.toThrow(/redirect:/);
    expect(await store.getCustomer(engagement.id, "mock-realm")).toMatchObject({
      customerId: "77",
      displayName: intake.buyerLegalName,
    });
    expect(liveInvoices()).toHaveLength(1);
  });

  it("creates a distinct QuickBooks customer once after admin chooses new", async () => {
    const { engagement, permit } = await seedPermit();
    getQboMockState().customers.push({
      Id: "77",
      DisplayName: intake.buyerLegalName,
    });
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("failed");
    const created = new FormData();
    created.set("customerChoice", "new");
    await expect(confirmQboCustomer(engagement.id, {}, created)).rejects.toThrow(/redirect:/);
    await expect(confirmQboCustomer(engagement.id, {}, created)).rejects.toThrow(/redirect:/);
    const mapped = await store.getCustomer(engagement.id, "mock-realm");
    expect(mapped?.customerId).toBeTruthy();
    expect(mapped?.displayName).toContain(engagement.reference);
    expect(getQboMockState().customers.filter((row) => row.DisplayName.includes(engagement.reference))).toHaveLength(1);
    expect(liveInvoices()).toHaveLength(1);
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");

    process.env.AGENT_PORTAL_ENABLED = "false";
    const blocked = new FormData();
    blocked.set("customerChoice", "new");
    const denied = await confirmQboCustomer(engagement.id, {}, blocked);
    expect(denied.error).toMatch(/switched off|portal/i);
  });

  it("alerts once when a correction finds the invoice already emailed", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    getQboMockState().invoices[0].EmailStatus = "EmailSent";
    const alerts: string[] = [];
    const originalInfo = console.info;
    console.info = (...args: unknown[]) => {
      const subject = (args[1] as { subject?: string } | undefined)?.subject;
      if (subject) {
        alerts.push(subject);
      }
      originalInfo.apply(console, args as []);
    };
    try {
      await correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "sent",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
      await createInvoiceForDelivery(delivery.id, { store, http: { fetch: qboMockFetch() }, notify: false });
      expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("manual");
      expect(alerts.filter((subject) => /Handle invoice in QuickBooks/.test(subject))).toHaveLength(1);
      expect(liveInvoices()[0].TotalAmt).toBe(6000);
    } finally {
      console.info = originalInfo;
    }
  });

  it("accepts a taxed QuickBooks total and updates a date-only correction", async () => {
    const { permit } = await seedPermit();
    getQboMockState().salesTaxRate = 0.06;
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    const created = await store.getDelivery(delivery.id);
    expect(created?.invoiceStatus).toBe("created");
    expect(created?.invoiceTotal).toBe(6360);
    expect(liveInvoices()[0].TotalAmt).toBe(6360);

    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "taxed",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");
    expect(liveInvoices()).toHaveLength(1);
    expect(liveInvoices()[0].TotalAmt).toBe(12720);

    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-02",
      reason: "date only",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(liveInvoices()[0].TxnDate).toBe("2026-02-02");
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");
  });

  it("rejects a non-digit QuickBooks customer id", async () => {
    await seedPermit();
    await expect(lookupQboCustomer("12ab", store, { fetch: qboMockFetch() })).rejects.toThrow(/digits/);
  });

  it("recovers from token refresh failure, 429, malformed JSON, DocNumber lookup faults, and a D1 write failure", async () => {
    const { permit } = await seedPermit();
    const connection = await store.getQboConnection();
    await store.saveQboConnection({ ...connection!, accessExpiresAt: Date.now() - 1 });
    const refreshFail = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("tokens/bearer") || String(input).includes("/oauth2/")) {
        return new Response("refresh failed", { status: 503 });
      }
      return qboMockFetch()(input, init);
    }) as typeof fetch;
    const refreshDelivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: refreshFail },
    });
    expect((await store.getDelivery(refreshDelivery.id))?.invoiceStatus).toBe("failed");
    expect((await store.getQboConnection())?.status).toBe("connected");
    await forceRetry(refreshDelivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(refreshDelivery.id))?.invoiceStatus).toBe("created");
    expect((await store.getQboConnection())?.status).toBe("connected");

    const rateLimited = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/invoice") && (init?.method ?? "GET") === "POST") {
        return new Response("slow down", { status: 429 });
      }
      return qboMockFetch()(input, init);
    }) as typeof fetch;
    const limited = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: rateLimited },
    });
    expect((await store.getDelivery(limited.id))?.invoiceStatus).toBe("failed");
    await forceRetry(limited.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(limited.id))?.invoiceStatus).toBe("created");

    const malformed = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/invoice") && (init?.method ?? "GET") === "POST") {
        return new Response("{not-json", { status: 200 });
      }
      return qboMockFetch()(input, init);
    }) as typeof fetch;
    const broken = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: malformed },
    });
    expect((await store.getDelivery(broken.id))?.invoiceStatus).toBe("failed");
    await forceRetry(broken.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const recovered = await store.getDelivery(broken.id);
    const recoveredInvoices = liveInvoices().filter((row) => row.DocNumber === recovered?.invoiceDocNumber);
    expect(recovered?.invoiceStatus).toBe("created");
    expect(recoveredInvoices).toHaveLength(1);
    expect(recoveredInvoices[0].TotalAmt).toBe(6000);

    const lookupFail = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/query") && String(input).includes("DocNumber")) {
        return new Response("unavailable", { status: 503 });
      }
      return qboMockFetch()(input, init);
    }) as typeof fetch;
    const created = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    await store.saveDelivery({
      ...(await store.getDelivery(created.id))!,
      invoiceId: null,
    });
    await correctDelivery({
      deliveryId: created.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "lookup fault",
      store,
      http: { fetch: lookupFail },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(created.id))?.invoiceDesired).toBe("update");
    await forceRetry(created.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const corrected = await store.getDelivery(created.id);
    expect(liveInvoices().find((row) => row.Id === corrected?.invoiceId)?.TotalAmt).toBe(12000);

    await store.saveDelivery({
      ...(await store.getDelivery(created.id))!,
      invoiceId: null,
      status: "voided",
      invoiceDesired: "void",
      invoiceStatus: "pending",
      invoiceNextRetryAt: Date.now() - 1,
    });
    await createInvoiceForDelivery(created.id, { store, http: { fetch: lookupFail }, notify: false });
    expect((await store.getDelivery(created.id))?.invoiceDesired).toBe("void");
    await forceRetry(created.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(created.id))?.invoiceStatus).toBe("voided");

    let failWrite = true;
    const wrapped: AgentStore = {
      ...store,
      saveInvoiceResult: async (delivery, lockOwner) => {
        if (failWrite && delivery.invoiceStatus === "created") {
          failWrite = false;
          throw new Error("D1 write failed");
        }
        return store.saveInvoiceResult(delivery, lockOwner);
      },
    };
    const written = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store: wrapped,
      http: { fetch: qboMockFetch() },
    });
    await forceRetry(written.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const final = await store.getDelivery(written.id);
    expect(final?.invoiceStatus).toBe("created");
    expect(liveInvoices().filter((row) => row.DocNumber === final?.invoiceDocNumber)).toHaveLength(1);
  }, 20000);
});
