import { vi } from "vitest";
vi.mock("server-only", () => ({}));
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createD1AgentStore, type AgentStore } from "./agent/store";
import {
  addPermit,
  correctDelivery,
  createInvoiceForDelivery,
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

async function seedExecuted() {
  const { createEngagementRecord } = await import("./store");
  const created = await createEngagementRecord(intake);
  await saveEngagement({
    ...created,
    status: "executed",
    effectiveDate: "2026-01-15",
    executedAt: "2026-01-20T00:00:00.000Z",
  });
  return (await import("./store")).getEngagement(created.id);
}

async function connectMock() {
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

async function seedPermit() {
  const engagement = await seedExecuted();
  const permit = await addPermit({
    engagementId: engagement!.id,
    permitNumber: `GT-${crypto.randomUUID().slice(0, 6)}`,
    agentName: "Casey Nguyen",
    agentEmail: "casey@agent.example",
    store,
  });
  await connectMock();
  await store.saveCustomer({
    engagementId: engagement!.id,
    realmId: "mock-realm",
    customerId: "cust-1",
    displayName: intake.buyerLegalName,
  });
  return { engagement: engagement!, permit };
}

function liveInvoices() {
  return getQboMockState().invoices.filter((row) => !row.voided && row.TotalAmt > 0);
}

async function waitForDelivery(engagementId: string) {
  let delivery = (await store.listDeliveries(engagementId))[0];
  for (let i = 0; i < 40 && !delivery; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    delivery = (await store.listDeliveries(engagementId))[0];
  }
  expect(delivery).toBeTruthy();
  return delivery!;
}

function pausedInvoiceFetch() {
  let release: () => void = () => undefined;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const inner = qboMockFetch();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET") === "POST" && url.includes("/invoice") && !url.includes("operation=void")) {
      const body = String(init?.body ?? "");
      if (!body.includes('"Id"')) {
        await paused;
      }
    }
    return inner(input, init);
  }) as typeof fetch;
  return { fetchImpl, release: () => release() };
}

async function submitOne(
  permitId: string,
  counts: { adults: number; juveniles?: number; note?: string },
  http = qboMockFetch(),
) {
  return submitDelivery({
    email: "casey@agent.example",
    permitId,
    deliveryDate: "2026-02-01",
    adults: counts.adults,
    juveniles: counts.juveniles ?? 0,
    note: counts.note,
    submitNonce: crypto.randomUUID(),
    now: new Date("2026-02-01T15:00:00.000Z"),
    store,
    http: { fetch: http },
  });
}

describe("real local D1 via wrangler getPlatformProxy", () => {
  beforeEach(() => {
    process.env.STORAGE_ADAPTER = "file";
    process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-d1-"));
    process.env.QBO_SETUP_ENABLED = "true";
    process.env.AGENT_PORTAL_ENABLED = "true";
    process.env.QBO_ENVIRONMENT = "mock";
    resetStoreCache();
    resetQboMockState();
  });

  it("voids before invoice creation and leaves no live invoice", async () => {
    const { permit } = await seedPermit();
    getQboMockState().failNextCreate = true;
    const delivery = await submitOne(permit.id, { adults: 1 });
    await voidDelivery({
      deliveryId: delivery.id,
      reason: "before",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(delivery.id))?.status).toBe("voided");
    expect(liveInvoices()).toHaveLength(0);
  });

  it("void during invoice creation leaves no live unsent invoice", async () => {
    const { engagement, permit } = await seedPermit();
    const paused = pausedInvoiceFetch();
    const submitting = submitOne(permit.id, { adults: 1 }, paused.fetchImpl);
    const delivery = await waitForDelivery(engagement.id);
    await voidDelivery({
      deliveryId: delivery.id,
      reason: "race",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    paused.release();
    await submitting;
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const final = await store.getDelivery(delivery.id);
    expect(final?.status).toBe("voided");
    expect(liveInvoices()).toHaveLength(0);
  });

  it("voids after invoice creation and leaves no live unsent invoice", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 1 });
    expect(liveInvoices()).toHaveLength(1);
    await voidDelivery({
      deliveryId: delivery.id,
      reason: "after",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(delivery.id))?.status).toBe("voided");
    expect(liveInvoices()).toHaveLength(0);
  });

  it("corrects before invoice creation to one invoice with the corrected amounts", async () => {
    const { permit } = await seedPermit();
    getQboMockState().failNextCreate = true;
    const delivery = await submitOne(permit.id, { adults: 1 });
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "before",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect(liveInvoices()).toHaveLength(1);
    expect(liveInvoices()[0].TotalAmt).toBe(12000);
  });

  it("corrects during invoice creation to one invoice with the corrected amounts", async () => {
    const { engagement, permit } = await seedPermit();
    const paused = pausedInvoiceFetch();
    const submitting = submitOne(permit.id, { adults: 1 }, paused.fetchImpl);
    const delivery = await waitForDelivery(engagement.id);
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "during",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    paused.release();
    await submitting;
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const saved = await store.getDelivery(delivery.id);
    expect(saved?.adults).toBe(2);
    expect(liveInvoices()).toHaveLength(1);
    expect(liveInvoices()[0].TotalAmt).toBe(12000);
  });

  it("corrects after invoice creation to one invoice with the corrected amounts", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 1 });
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 1,
      juveniles: 1,
      deliveryDate: "2026-02-01",
      reason: "after",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    const saved = await store.getDelivery(delivery.id);
    const invoice = liveInvoices().find((row) => row.Id === saved?.invoiceId);
    expect(liveInvoices()).toHaveLength(1);
    expect(invoice?.TotalAmt).toBe(9000);
  });

  it("cron finishes invoice work after a crash at claim, create, and void", async () => {
    const { permit } = await seedPermit();
    getQboMockState().failNextCreate = true;
    const claimed = await submitOne(permit.id, { adults: 1 });
    const owner = "crash-owner";
    await store.claimInvoiceWork(claimed.id, Date.now(), owner, 1);
    await store.saveDelivery({
      ...(await store.getDelivery(claimed.id))!,
      invoiceStatus: "creating",
      invoiceLockOwner: owner,
      invoiceLockUntil: Date.now() - 1,
      invoiceDesired: "create",
    });
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(claimed.id))?.invoiceStatus).toBe("created");
    expect(liveInvoices()).toHaveLength(1);

    const created = (await store.getDelivery(claimed.id))!;
    const invoice = liveInvoices()[0];
    await store.saveDelivery({
      ...created,
      invoiceId: null,
      invoiceStatus: "creating",
      invoiceDesired: "create",
      invoiceLockOwner: "stale",
      invoiceLockUntil: Date.now() - 1,
    });
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect(liveInvoices()).toHaveLength(1);
    expect((await store.getDelivery(claimed.id))?.invoiceId).toBe(invoice.Id);

    await store.markVoided(claimed.id);
    await store.saveDelivery({
      ...(await store.getDelivery(claimed.id))!,
      invoiceDesired: "void",
      invoiceStatus: "creating",
      invoiceLockUntil: Date.now() - 1,
    });
    expect(liveInvoices()).toHaveLength(1);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(claimed.id))?.status).toBe("voided");
    expect(liveInvoices()).toHaveLength(0);
  });

  it("parallel corrections cannot exceed reserved capacity", async () => {
    const { engagement, permit } = await seedPermit();
    const first = await submitOne(permit.id, { adults: 2 });
    const second = await submitOne(permit.id, { adults: 2 });
    const results = await Promise.allSettled([
      correctDelivery({
        deliveryId: first.id,
        adults: 3,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "up",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      }),
      correctDelivery({
        deliveryId: second.id,
        adults: 3,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "up",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      }),
    ]);
    const total = (await store.getCapacity(engagement.id))?.acceptedTotal ?? 0;
    expect(total).toBeLessThanOrEqual(5);
    expect(results.some((row) => row.status === "rejected")).toBe(true);
  });

  it("does not let a correction overwrite a void", async () => {
    const { engagement, permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 2 });
    const results = await Promise.allSettled([
      voidDelivery({
        deliveryId: delivery.id,
        reason: "void-race",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      }),
      correctDelivery({
        deliveryId: delivery.id,
        adults: 3,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "correct-race",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      }),
    ]);
    const final = await store.getDelivery(delivery.id);
    if (final?.status === "voided") {
      expect(final.adults).toBe(2);
      expect((await store.getCapacity(engagement.id))?.acceptedTotal ?? 0).toBe(0);
      expect(liveInvoices()).toHaveLength(0);
    } else {
      expect(results.some((row) => row.status === "rejected")).toBe(true);
      expect(final?.status).toBe("corrected");
    }
  });

  it("lets only one concurrent over-capacity submission succeed and ignores a duplicate nonce", async () => {
    const { engagement, permit } = await seedPermit();
    const nonce = crypto.randomUUID();
    const first = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: nonce,
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    const again = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: nonce,
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: qboMockFetch() },
    });
    expect(again.id).toBe(first.id);
    const raced = await Promise.allSettled([
      submitOne(permit.id, { adults: 3 }),
      submitOne(permit.id, { adults: 3 }),
    ]);
    expect(raced.filter((row) => row.status === "fulfilled")).toHaveLength(1);
    expect((await store.getCapacity(engagement.id))?.acceptedTotal ?? 0).toBeLessThanOrEqual(5);
  });

  it("lets only the invoice lock holder create and recovers an expired lock", async () => {
    const { permit } = await seedPermit();
    getQboMockState().failNextCreate = true;
    const delivery = await submitOne(permit.id, { adults: 1 });
    await store.saveDelivery({
      ...(await store.getDelivery(delivery.id))!,
      invoiceStatus: "pending",
      invoiceDesired: "create",
      invoiceNextRetryAt: Date.now(),
    });
    let creates = 0;
    const inner = qboMockFetch();
    const counted = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "POST" && url.includes("/invoice") && !String(init?.body ?? "").includes('"Id"')) {
        creates += 1;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return inner(input, init);
    }) as typeof fetch;
    await Promise.all([
      createInvoiceForDelivery(delivery.id, { store, http: { fetch: counted }, notify: false }),
      createInvoiceForDelivery(delivery.id, { store, http: { fetch: counted }, notify: false }),
    ]);
    expect(creates).toBe(1);
    expect(liveInvoices()).toHaveLength(1);

    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceStatus: "creating",
      invoiceDesired: "create",
      invoiceId: null,
      invoiceLockUntil: Date.now() - 1,
    });
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");
    expect(liveInvoices()).toHaveLength(1);
  });

  it("leaves a QuickBooks invoice alone after Van edits it, and still recovers a lost write", async () => {
    const edits: Array<(invoice: (typeof getQboMockState extends () => infer S ? S : never)["invoices"][number]) => void> = [
      (invoice) => {
        const line = invoice.Line[0] as { Amount: number; SalesItemLineDetail: { UnitPrice: number } };
        line.Amount = 5500;
        line.SalesItemLineDetail.UnitPrice = 5500;
        invoice.TotalAmt = 5500;
        invoice.Balance = 5500;
      },
      (invoice) => {
        invoice.Line.push({ DetailType: "DiscountLineDetail", Amount: 500 });
        invoice.TotalAmt = 5500;
        invoice.Balance = 5500;
      },
      (invoice) => {
        invoice.Line.push({
          DetailType: "SalesItemLineDetail",
          Amount: 250,
          Description: "Transport",
          SalesItemLineDetail: { Qty: 1, UnitPrice: 250 },
        });
        invoice.TotalAmt = 6250;
        invoice.Balance = 6250;
      },
      (invoice) => {
        invoice.TxnDate = "2026-02-03";
      },
      (invoice) => {
        invoice.PrivateNote = "Van checked this invoice";
      },
    ];

    for (const edit of edits) {
      resetQboMockState();
      const { permit } = await seedPermit();
      const delivery = await submitOne(permit.id, { adults: 1 });
      const invoice = liveInvoices()[0];
      const before = JSON.stringify(invoice.Line);
      edit(invoice);
      invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
      const editedLines = JSON.stringify(invoice.Line);
      const editedDate = invoice.TxnDate;
      const editedNote = invoice.PrivateNote;
      const editedTotal = invoice.TotalAmt;

      await correctDelivery({
        deliveryId: delivery.id,
        adults: 1,
        juveniles: 0,
        deliveryDate: "2026-02-02",
        reason: "date only",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
      expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("manual");
      expect(JSON.stringify(liveInvoices()[0].Line)).toBe(editedLines);
      expect(liveInvoices()[0].TxnDate).toBe(editedDate);
      expect(liveInvoices()[0].PrivateNote).toBe(editedNote);
      expect(liveInvoices()[0].TotalAmt).toBe(editedTotal);

      await correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-02",
        reason: "count",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
      expect(JSON.stringify(liveInvoices()[0].Line)).toBe(editedLines);
      expect(liveInvoices()[0].TotalAmt).toBe(editedTotal);
      expect(before).not.toBe("");
    }

    resetQboMockState();
    const { permit } = await seedPermit();
    const identical = await submitOne(permit.id, { adults: 1 });
    const token = liveInvoices()[0].SyncToken;
    await correctDelivery({
      deliveryId: identical.id,
      adults: 1,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "same details",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(liveInvoices()[0].SyncToken).toBe(token);
    expect((await store.getDelivery(identical.id))?.invoiceStatus).toBe("created");

    const edited = liveInvoices()[0];
    (edited.Line[0] as { Amount: number }).Amount = 5500;
    edited.TotalAmt = 5500;
    edited.SyncToken = String(Number(edited.SyncToken) + 1);
    await voidDelivery({
      deliveryId: identical.id,
      reason: "cancel edited",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(identical.id))?.invoiceStatus).toBe("voided");
    expect(liveInvoices()).toHaveLength(0);

    const lost = await submitOne(permit.id, { adults: 1 });
    const timeoutAfterUpdate = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await qboMockFetch()(input, init);
      if ((init?.method ?? "GET") === "POST" && String(init?.body ?? "").includes('"Id"')) {
        throw new Error("network timeout after QuickBooks");
      }
      return response;
    }) as typeof fetch;
    await correctDelivery({
      deliveryId: lost.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "lost update",
      store,
      http: { fetch: timeoutAfterUpdate },
      invoiceAlreadySent: false,
    });
    await store.queueInvoiceRetry(lost.id, Date.now() - 1);
    const current = await store.getDelivery(lost.id);
    if (current) {
      await store.saveDelivery({ ...current, invoiceLockUntil: Date.now() - 1, invoiceNextRetryAt: Date.now() - 1 });
    }
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const lostSaved = await store.getDelivery(lost.id);
    expect(lostSaved?.invoiceStatus).toBe("created");
    expect(liveInvoices().find((row) => row.DocNumber === lostSaved?.invoiceDocNumber)?.TotalAmt).toBe(12000);

    let failWrite = true;
    const wrapped: AgentStore = {
      ...store,
      saveInvoiceResult: async (row, lockOwner) => {
        if (failWrite && row.invoiceStatus === "created" && row.adults === 2) {
          failWrite = false;
          throw new Error("D1 write failed");
        }
        return store.saveInvoiceResult(row, lockOwner);
      },
    };
    const unsaved = await submitOne(permit.id, { adults: 1 });
    await correctDelivery({
      deliveryId: unsaved.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "unsaved update",
      store: wrapped,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    await store.queueInvoiceRetry(unsaved.id, Date.now() - 1);
    const pending = await store.getDelivery(unsaved.id);
    if (pending) {
      await store.saveDelivery({ ...pending, invoiceLockUntil: Date.now() - 1, invoiceNextRetryAt: Date.now() - 1 });
    }
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const unsavedSaved = await store.getDelivery(unsaved.id);
    expect(unsavedSaved?.invoiceStatus).toBe("created");
    expect(liveInvoices().filter((row) => row.DocNumber === unsavedSaved?.invoiceDocNumber)).toHaveLength(1);
    expect(liveInvoices().find((row) => row.DocNumber === unsavedSaved?.invoiceDocNumber)?.TotalAmt).toBe(12000);
  });

  it("requires a new nonce for a second partial delivery at the form level", () => {
    const page = readFileSync("app/agent/permits/[id]/page.tsx", "utf8");
    const form = readFileSync("components/agent-delivery-form.tsx", "utf8");
    const action = readFileSync("app/actions/agent.ts", "utf8");
    expect(page).not.toContain("saved=1");
    expect(page).toContain("row.note");
    expect(form).toContain("crypto.randomUUID()");
    expect(form).toContain("setNonce(crypto.randomUUID())");
    expect(form).toContain("state.saved");
    expect(form).toContain("Saved {savedNotice.deliveryDate}");
    expect(action).not.toContain("?saved=1");
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    expect(first).not.toBe(second);
  });
});
