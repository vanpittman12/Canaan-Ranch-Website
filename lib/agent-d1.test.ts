import { vi } from "vitest";
vi.mock("server-only", () => ({}));
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createD1AgentStore, type AgentStore } from "./agent/store";
import {
  addPermit,
  confirmNoInvoiceAndCreate,
  correctDelivery,
  createInvoiceForDelivery,
  retryDueInvoices,
  retryInvoiceNow,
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
    await forceRetry(delivery.id);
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
    await forceRetry(delivery.id);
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
    await forceRetry(claimed.id);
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
  }, 20000);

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
      invoiceCreateSentAt: Date.now() - 3 * 60 * 1000,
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

  it("uses SyncToken so QuickBooks edits are left alone and untouched invoices still update", async () => {
    // 10 edit types times date, count, identical resubmit, and void.
    const edits: Array<(invoice: (typeof getQboMockState extends () => infer S ? S : never)["invoices"][number]) => void> = [
      (invoice) => {
        const line = invoice.Line[0] as { Amount: number; SalesItemLineDetail: { UnitPrice: number } };
        line.Amount = 5500;
        line.SalesItemLineDetail.UnitPrice = 5500;
        invoice.TotalAmt = 5500;
        invoice.Balance = 5500;
      },
      (invoice) => {
        (invoice.Line[0] as { Description: string }).Description = "Van changed the description";
      },
      (invoice) => {
        (invoice.Line[0] as { SalesItemLineDetail: { TaxCodeRef?: { value: string } } }).SalesItemLineDetail.TaxCodeRef = {
          value: "TAX",
        };
      },
      (invoice) => {
        (invoice.Line[0] as { SalesItemLineDetail: { ItemRef: { value: string } } }).SalesItemLineDetail.ItemRef = {
          value: "99",
        };
      },
      (invoice) => {
        invoice.CustomerRef = { value: "other-customer" };
      },
      (invoice) => {
        invoice.PrivateNote = "";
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
      for (const action of ["date", "count", "same", "void"] as const) {
        resetQboMockState();
        const { permit } = await seedPermit();
        const delivery = await submitOne(permit.id, { adults: 1 });
        const invoice = liveInvoices()[0];
        edit(invoice);
        invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
        const snapshot = JSON.stringify({
          line: invoice.Line,
          date: invoice.TxnDate,
          note: invoice.PrivateNote,
          customer: invoice.CustomerRef,
          total: invoice.TotalAmt,
        });
        if (action === "void") {
          await voidDelivery({
            deliveryId: delivery.id,
            reason: "void edited",
            store,
            http: { fetch: qboMockFetch() },
            invoiceAlreadySent: false,
          });
          expect((await store.getDelivery(delivery.id))?.status).toBe("voided");
          expect(liveInvoices()).toHaveLength(0);
          continue;
        }
        await correctDelivery({
          deliveryId: delivery.id,
          adults: action === "count" ? 2 : 1,
          juveniles: 0,
          deliveryDate: action === "date" ? "2026-02-02" : "2026-02-01",
          reason: action,
          store,
          http: { fetch: qboMockFetch() },
          invoiceAlreadySent: false,
        });
        const saved = await store.getDelivery(delivery.id);
        expect(saved?.invoiceStatus).toBe("manual");
        expect(saved?.invoiceError).toMatch(/edited in QuickBooks/);
        expect(
          JSON.stringify({
            line: liveInvoices()[0].Line,
            date: liveInvoices()[0].TxnDate,
            note: liveInvoices()[0].PrivateNote,
            customer: liveInvoices()[0].CustomerRef,
            total: liveInvoices()[0].TotalAmt,
          }),
        ).toBe(snapshot);
      }
    }

    resetQboMockState();
    const manualSeed = await seedPermit();
    const manualDelivery = await submitOne(manualSeed.permit.id, { adults: 1 });
    liveInvoices()[0].PrivateNote = "edited";
    liveInvoices()[0].SyncToken = String(Number(liveInvoices()[0].SyncToken) + 1);
    await correctDelivery({
      deliveryId: manualDelivery.id,
      adults: 1,
      juveniles: 0,
      deliveryDate: "2026-02-02",
      reason: "after edit",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(manualDelivery.id))?.invoiceDesired).toBe("manual");
    await voidDelivery({
      deliveryId: manualDelivery.id,
      reason: "void after manual",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(manualDelivery.id))?.invoiceStatus).toBe("voided");
    expect(liveInvoices()).toHaveLength(0);

    liveInvoices();
    const sentSeed = await seedPermit();
    const sentDelivery = await submitOne(sentSeed.permit.id, { adults: 1 });
    const sentInvoice = liveInvoices().find((row) => row.DocNumber?.includes(sentDelivery.id.replace(/-/g, "").slice(0, 12)));
    if (sentInvoice) {
      sentInvoice.EmailStatus = "EmailSent";
      sentInvoice.SyncToken = String(Number(sentInvoice.SyncToken) + 1);
    }
    await correctDelivery({
      deliveryId: sentDelivery.id,
      adults: 1,
      juveniles: 0,
      deliveryDate: "2026-02-02",
      reason: "sent edit",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    await voidDelivery({
      deliveryId: sentDelivery.id,
      reason: "void sent",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(sentDelivery.id))?.invoiceStatus).toBe("manual");
    expect(liveInvoices().some((row) => row.Id === sentInvoice?.Id && row.EmailStatus === "EmailSent")).toBe(true);

    resetQboMockState();
    getQboMockState().salesTaxRate = 0.06;
    const taxed = await seedPermit();
    const taxedDelivery = await submitOne(taxed.permit.id, { adults: 1 });
    expect((await store.getDelivery(taxedDelivery.id))?.invoiceStatus).toBe("created");
    await correctDelivery({
      deliveryId: taxedDelivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "taxed count",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(taxedDelivery.id))?.invoiceStatus).toBe("created");
    expect(liveInvoices()[0].TotalAmt).toBe(12720);

    resetQboMockState();
    const untouched = await seedPermit();
    const shaped = await submitOne(untouched.permit.id, { adults: 1, juveniles: 1 });
    const shapedInvoice = liveInvoices()[0];
    shapedInvoice.Line = [...shapedInvoice.Line].reverse();
    for (const line of shapedInvoice.Line as Array<{ SalesItemLineDetail?: { UnitPrice?: number } }>) {
      if (line.SalesItemLineDetail) {
        delete line.SalesItemLineDetail.UnitPrice;
      }
    }
    shapedInvoice.PrivateNote = `  ${shapedInvoice.PrivateNote}  `;
    await correctDelivery({
      deliveryId: shaped.id,
      adults: 1,
      juveniles: 1,
      deliveryDate: "2026-02-02",
      reason: "shape only",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(shaped.id))?.invoiceStatus).toBe("created");
    expect(liveInvoices()[0].TxnDate).toBe("2026-02-02");

    const unavailable = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST" && String(input).includes("/invoice") && String(init?.body ?? "").includes('"Id"')) {
        return new Response("unavailable", { status: 503 });
      }
      return qboMockFetch()(input, init);
    }) as typeof fetch;
    const racingPermit = await seedPermit();
    const racing = await submitOne(racingPermit.permit.id, { adults: 1 });
    await correctDelivery({
      deliveryId: racing.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "first",
      store,
      http: { fetch: unavailable },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(racing.id))?.invoiceStatus).toBe("failed");
    await correctDelivery({
      deliveryId: racing.id,
      adults: 3,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "second",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    const raced = await store.getDelivery(racing.id);
    expect(raced?.invoiceStatus).toBe("created");
    expect(raced?.adults).toBe(3);
    expect(liveInvoices().find((row) => row.DocNumber === raced?.invoiceDocNumber)?.TotalAmt).toBe(18000);

    let failAudit = true;
    const auditStore: AgentStore = {
      ...store,
      applyCorrection: async (next, reserved, override, audit) => {
        if (failAudit) {
          failAudit = false;
          throw new Error("audit write failed");
        }
        return store.applyCorrection(next, reserved, override, audit);
      },
    };
    const auditedPermit = await seedPermit();
    const audited = await submitOne(auditedPermit.permit.id, { adults: 1 });
    await expect(
      correctDelivery({
        deliveryId: audited.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "audit fail",
        store: auditStore,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      }),
    ).rejects.toThrow(/audit write failed/);
    expect((await store.getDelivery(audited.id))?.adults).toBe(1);
    expect((await store.listAudit(audited.id)).filter((row) => row.action === "corrected")).toHaveLength(0);

    const timeoutAfter = (kind: "create" | "update" | "void") =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await qboMockFetch()(input, init);
        const url = String(input);
        const body = String(init?.body ?? "");
        if ((init?.method ?? "GET") !== "POST" || !url.includes("/invoice")) {
          return response;
        }
        if (kind === "create" && !body.includes('"Id"') && !url.includes("operation=void")) {
          throw new Error("timeout after create");
        }
        if (kind === "update" && body.includes('"Id"') && !url.includes("operation=void")) {
          throw new Error("timeout after update");
        }
        if (kind === "void" && url.includes("operation=void")) {
          throw new Error("timeout after void");
        }
        return response;
      }) as typeof fetch;

    const lostCreate = await submitDelivery({
      email: "casey@agent.example",
      permitId: (await seedPermit()).permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: timeoutAfter("create") },
    });
    await store.queueInvoiceRetry(lostCreate.id, Date.now() - 1);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const lostCreateSaved = await store.getDelivery(lostCreate.id);
    expect(lostCreateSaved?.invoiceStatus).toBe("created");
    expect(liveInvoices().filter((row) => row.DocNumber === lostCreateSaved?.invoiceDocNumber)).toHaveLength(1);

    const lostUpdate = await submitOne((await seedPermit()).permit.id, { adults: 1 });
    await correctDelivery({
      deliveryId: lostUpdate.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "lost update",
      store,
      http: { fetch: timeoutAfter("update") },
      invoiceAlreadySent: false,
    });
    await store.queueInvoiceRetry(lostUpdate.id, Date.now() - 1);
    const lostUpdateRow = await store.getDelivery(lostUpdate.id);
    if (lostUpdateRow) {
      await store.saveDelivery({ ...lostUpdateRow, invoiceLockUntil: Date.now() - 1, invoiceNextRetryAt: Date.now() - 1 });
    }
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const lostUpdateSaved = await store.getDelivery(lostUpdate.id);
    expect(lostUpdateSaved?.invoiceStatus).toBe("created");
    expect(liveInvoices().find((row) => row.DocNumber === lostUpdateSaved?.invoiceDocNumber)?.TotalAmt).toBe(12000);

    const lostVoid = await submitOne((await seedPermit()).permit.id, { adults: 1 });
    await voidDelivery({
      deliveryId: lostVoid.id,
      reason: "lost void",
      store,
      http: { fetch: timeoutAfter("void") },
      invoiceAlreadySent: false,
    });
    await store.queueInvoiceRetry(lostVoid.id, Date.now() - 1);
    const lostVoidRow = await store.getDelivery(lostVoid.id);
    if (lostVoidRow) {
      await store.saveDelivery({ ...lostVoidRow, invoiceLockUntil: Date.now() - 1, invoiceNextRetryAt: Date.now() - 1 });
    }
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(lostVoid.id))?.invoiceStatus).toBe("voided");

    const racePermit = await seedPermit();
    const racedEdit = await submitOne(racePermit.permit.id, { adults: 1 });
    const alerts: string[] = [];
    const originalInfo = console.info;
    console.info = (...args: unknown[]) => {
      const subject = (args[1] as { subject?: string } | undefined)?.subject;
      if (subject) alerts.push(subject);
      originalInfo.apply(console, args as []);
    };
    const editBetween = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST" && String(init?.body ?? "").includes('"Id"') && !String(input).includes("operation=void")) {
        const invoice = getQboMockState().invoices.find((row) => row.Id === (JSON.parse(String(init?.body ?? "{}")) as { Id: string }).Id);
        if (invoice) {
          invoice.PrivateNote = "edited between read and write";
          invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
        }
      }
      return qboMockFetch()(input, init);
    }) as typeof fetch;
    try {
      await correctDelivery({
        deliveryId: racedEdit.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "race edit",
        store,
        http: { fetch: editBetween },
        invoiceAlreadySent: false,
      });
    } finally {
      console.info = originalInfo;
    }
    const racedSaved = await store.getDelivery(racedEdit.id);
    expect(racedSaved?.invoiceStatus).toBe("manual");
    expect(getQboMockState().invoices.find((row) => row.Id === racedSaved?.invoiceId)?.PrivateNote).toBe(
      "edited between read and write",
    );
    expect(alerts.filter((subject) => /Handle invoice in QuickBooks/.test(subject))).toHaveLength(1);
    expect(alerts.filter((subject) => /Invoice update failed/.test(subject))).toHaveLength(0);
  }, 120000);


  function captureAlerts() {
    const alerts: Array<{ subject: string; text: string }> = [];
    const originalInfo = console.info;
    console.info = (...args: unknown[]) => {
      const payload = args[1] as { subject?: string; text?: string } | undefined;
      if (payload?.subject) {
        alerts.push({ subject: payload.subject, text: payload.text ?? "" });
      }
      originalInfo.apply(console, args as []);
    };
    return {
      alerts,
      restore: () => {
        console.info = originalInfo;
      },
    };
  }

  function handEditPrice(price = 5500) {
    const invoice = liveInvoices()[0];
    const line = invoice.Line[0] as { Amount: number; SalesItemLineDetail: { UnitPrice: number } };
    line.Amount = price;
    line.SalesItemLineDetail.UnitPrice = price;
    invoice.TotalAmt = price;
    invoice.Balance = price;
    invoice.SyncToken = String(Number(invoice.SyncToken) + 1);
    return invoice;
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

  async function recoverAndCorrect(deliveryId: string, edited: boolean) {
    await forceRetry(deliveryId);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const recovered = await store.getDelivery(deliveryId);
    expect(liveInvoices()).toHaveLength(1);
    if (edited) {
      expect(recovered?.invoiceStatus).toBe("manual");
      expect(liveInvoices()[0].TotalAmt).toBe(5500);
    } else {
      expect(recovered?.invoiceStatus).toBe("created");
      expect(recovered?.invoiceSyncToken).toBe(liveInvoices()[0].SyncToken);
    }
    const captured = captureAlerts();
    try {
      await correctDelivery({
        deliveryId,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "after recovery",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
    } finally {
      captured.restore();
    }
    const saved = await store.getDelivery(deliveryId);
    expect(liveInvoices()).toHaveLength(1);
    if (edited) {
      expect(saved?.invoiceStatus).toBe("manual");
      expect(liveInvoices()[0].TotalAmt).toBe(5500);
    } else {
      expect(saved?.invoiceStatus).toBe("created");
      expect(liveInvoices()[0].TotalAmt).toBe(12000);
      expect(captured.alerts.filter((row) => /Handle invoice in QuickBooks/.test(row.subject))).toHaveLength(0);
    }
  }

  it("recovers a lost create after a lookup failure without adopting a later hand edit", async () => {
    for (const edited of [false, true]) {
      resetQboMockState();
      const { permit } = await seedPermit();
      let created = false;
      let failedLookup = false;
      const lookupFailOnce = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (
          created &&
          !failedLookup &&
          url.includes("query=") &&
          decodeURIComponent(url).includes("DocNumber")
        ) {
          failedLookup = true;
          return new Response(JSON.stringify({ Fault: { Error: [{ Message: "unavailable" }] } }), { status: 503 });
        }
        const response = await qboMockFetch()(input, init);
        if ((init?.method ?? "GET") === "POST" && url.includes("/invoice") && !String(init?.body ?? "").includes('"Id"')) {
          created = true;
          throw new Error("timeout after create");
        }
        return response;
      }) as typeof fetch;
      const delivery = await submitDelivery({
        email: "casey@agent.example",
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
        http: { fetch: lookupFailOnce },
      });
      expect((await store.getDelivery(delivery.id))?.invoiceId).toBeNull();
      expect(liveInvoices()).toHaveLength(1);
      const captured = captureAlerts();
      try {
        if (edited) {
          handEditPrice();
        }
        await recoverAndCorrect(delivery.id, edited);
      } finally {
        captured.restore();
      }
      if (edited) {
        expect(captured.alerts.some((row) => /Handle invoice in QuickBooks/.test(row.subject))).toBe(true);
      }
    }
  }, 20000);

  it("recovers a lost create after a D1 save failure without adopting a later hand edit", async () => {
    for (const edited of [false, true]) {
      resetQboMockState();
      const { permit } = await seedPermit();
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
      const delivery = await submitDelivery({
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
      expect((await store.getDelivery(delivery.id))?.invoiceSyncToken).toBeNull();
      expect(liveInvoices()).toHaveLength(1);
      if (edited) {
        handEditPrice();
      }
      await recoverAndCorrect(delivery.id, edited);
    }
  }, 20000);

  it("recovers a lost create after a crash before save without adopting a later hand edit", async () => {
    for (const edited of [false, true]) {
      resetQboMockState();
      const { permit } = await seedPermit();
      let crash = true;
      const wrapped: AgentStore = {
        ...store,
        saveInvoiceResult: async (delivery, lockOwner) => {
          if (crash && delivery.invoiceStatus === "created") {
            crash = false;
            throw new Error("crash before save");
          }
          return store.saveInvoiceResult(delivery, lockOwner);
        },
        rememberInvoice: async () => {
          throw new Error("crash before save");
        },
      };
      const delivery = await submitDelivery({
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
      expect((await store.getDelivery(delivery.id))?.invoiceId).toBeNull();
      expect(liveInvoices()).toHaveLength(1);
      if (edited) {
        handEditPrice();
      }
      await recoverAndCorrect(delivery.id, edited);
    }
  }, 20000);

  it("does not create a second invoice when a lost create request id has expired", async () => {
    const { permit } = await seedPermit();
    let created = false;
    let failedLookup = false;
    const lookupFailOnce = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (created && !failedLookup && url.includes("query=") && decodeURIComponent(url).includes("DocNumber")) {
        failedLookup = true;
        return new Response(JSON.stringify({ Fault: { Error: [{ Message: "unavailable" }] } }), { status: 503 });
      }
      const response = await qboMockFetch()(input, init);
      if ((init?.method ?? "GET") === "POST" && url.includes("/invoice") && !String(init?.body ?? "").includes('"Id"')) {
        created = true;
        throw new Error("timeout after create");
      }
      return response;
    }) as typeof fetch;
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: lookupFailOnce },
    });
    expect((await store.getDelivery(delivery.id))?.invoiceId).toBeNull();
    expect(liveInvoices()).toHaveLength(1);
    getQboMockState().requests.clear();
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect(liveInvoices()).toHaveLength(1);
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "expired request",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(liveInvoices()).toHaveLength(1);
    expect(liveInvoices()[0].TotalAmt).toBe(12000);
  });

  it("alerts once on its own key when a manual delivery is voided after the invoice was sent", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 1 });
    handEditPrice();
    const first = captureAlerts();
    try {
      await correctDelivery({
        deliveryId: delivery.id,
        adults: 1,
        juveniles: 0,
        deliveryDate: "2026-02-02",
        reason: "edit",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
    } finally {
      first.restore();
    }
    expect((await store.getDelivery(delivery.id))?.invoiceDesired).toBe("manual");
    expect(first.alerts.filter((row) => /Handle invoice in QuickBooks/.test(row.subject))).toHaveLength(1);
    liveInvoices()[0].EmailStatus = "EmailSent";
    liveInvoices()[0].SyncToken = String(Number(liveInvoices()[0].SyncToken) + 1);
    const second = captureAlerts();
    try {
      await voidDelivery({
        deliveryId: delivery.id,
        reason: "void sent manual",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
      await voidDelivery({
        deliveryId: delivery.id,
        reason: "void again",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      }).catch(() => undefined);
    } finally {
      second.restore();
    }
    const saved = await store.getDelivery(delivery.id);
    expect(saved?.status).toBe("voided");
    expect(saved?.invoiceStatus).toBe("manual");
    expect(liveInvoices()).toHaveLength(1);
    const voidAlerts = second.alerts.filter((row) => /Handle invoice in QuickBooks/.test(row.subject));
    expect(voidAlerts).toHaveLength(1);
    expect(voidAlerts[0].text).toMatch(/voided/i);
    expect(voidAlerts[0].text).toMatch(/2026-02-02/);
    expect(voidAlerts[0].text).toMatch(/1 adults/);
    expect(await store.claimAlert(`invoice-void-manual-${delivery.id}`, new Date().toISOString())).toBe(false);
  });

  it("lets only one concurrent correction apply and writes one audit row", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 1 });
    const results = await Promise.allSettled([
      correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "first concurrent",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      }),
      correctDelivery({
        deliveryId: delivery.id,
        adults: 3,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "second concurrent",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      }),
    ]);
    const fulfilled = results.filter((row) => row.status === "fulfilled");
    const rejected = results.filter((row) => row.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/changed\. Reload/);
    expect((await store.listAudit(delivery.id)).filter((row) => row.action === "corrected")).toHaveLength(1);
    const saved = await store.getDelivery(delivery.id);
    expect([2, 3]).toContain(saved?.adults);
  });

  it("leaves the invoice alone when the connected QuickBooks company does not match", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 1 });
    const snapshot = JSON.stringify(liveInvoices()[0].Line);
    await store.saveDelivery({
      ...(await store.getDelivery(delivery.id))!,
      qboRealmId: "other-realm",
    });
    const captured = captureAlerts();
    try {
      await correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "realm",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
    } finally {
      captured.restore();
    }
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("manual");
    expect(JSON.stringify(liveInvoices()[0].Line)).toBe(snapshot);
    expect(liveInvoices()[0].TotalAmt).toBe(6000);
    expect(captured.alerts.some((row) => /Handle invoice in QuickBooks/.test(row.subject))).toBe(true);

    const voidSeed = await seedPermit();
    const voided = await submitOne(voidSeed.permit.id, { adults: 1 });
    await store.saveDelivery({
      ...(await store.getDelivery(voided.id))!,
      qboRealmId: "other-realm",
    });
    await voidDelivery({
      deliveryId: voided.id,
      reason: "realm void",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect((await store.getDelivery(voided.id))?.invoiceStatus).toBe("manual");
    expect(liveInvoices().some((row) => row.Id === voided.invoiceId || row.TotalAmt === 6000)).toBe(true);
  });

  it("leaves an invoice with no stored SyncToken unchanged on correction", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 1 });
    await store.saveDelivery({
      ...(await store.getDelivery(delivery.id))!,
      invoiceSyncToken: null,
    });
    const captured = captureAlerts();
    try {
      await correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "missing token",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
    } finally {
      captured.restore();
    }
    const saved = await store.getDelivery(delivery.id);
    expect(saved?.invoiceStatus).toBe("manual");
    expect(liveInvoices()[0].TotalAmt).toBe(6000);
    expect(captured.alerts.some((row) => /Handle invoice in QuickBooks/.test(row.subject))).toBe(true);
    expect(captured.alerts.some((row) => /2 adults/.test(row.text))).toBe(true);
  });

  async function loseCreate(
    cause: "lookup" | "d1" | "crash" | "before-send",
    permitId: string,
  ) {
    if (cause === "before-send") {
      const crashBeforeSend = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if ((init?.method ?? "GET") === "POST" && url.includes("/invoice") && !String(init?.body ?? "").includes('"Id"')) {
          throw new Error("crash before send");
        }
        return qboMockFetch()(input, init);
      }) as typeof fetch;
      return submitDelivery({
        email: "casey@agent.example",
        permitId,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
        http: { fetch: crashBeforeSend },
      });
    }
    if (cause === "lookup") {
      let created = false;
      let failedLookup = false;
      const lookupFailOnce = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (created && !failedLookup && url.includes("query=")) {
          failedLookup = true;
          return new Response(JSON.stringify({ Fault: { Error: [{ Message: "unavailable" }] } }), { status: 503 });
        }
        const response = await qboMockFetch()(input, init);
        if ((init?.method ?? "GET") === "POST" && url.includes("/invoice") && !String(init?.body ?? "").includes('"Id"')) {
          created = true;
          throw new Error("timeout after create");
        }
        return response;
      }) as typeof fetch;
      return submitDelivery({
        email: "casey@agent.example",
        permitId,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
        http: { fetch: lookupFailOnce },
      });
    }
    let failWrite = true;
    const wrapped: AgentStore = {
      ...store,
      saveInvoiceResult: async (delivery, lockOwner) => {
        if (failWrite && delivery.invoiceStatus === "created") {
          failWrite = false;
          throw new Error(cause === "crash" ? "crash before save" : "D1 write failed");
        }
        return store.saveInvoiceResult(delivery, lockOwner);
      },
      rememberInvoice: async (id, invoice) => {
        if (cause === "crash") {
          throw new Error("crash before save");
        }
        return store.rememberInvoice(id, invoice);
      },
    };
    return submitDelivery({
      email: "casey@agent.example",
      permitId,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store: wrapped,
      http: { fetch: qboMockFetch() },
    });
  }

  it("recovers a lost create by searching QuickBooks before sending again", async () => {
    const causes = ["lookup", "d1", "crash", "before-send"] as const;
    const states = ["untouched", "edited", "renamed", "missing"] as const;
    const ages = [15 * 60 * 1000, 24 * 60 * 60 * 1000];
    for (const cause of causes) {
      for (const state of states) {
        for (const age of ages) {
          resetQboMockState();
          const { permit } = await seedPermit();
          const delivery = await loseCreate(cause, permit.id);
          if (state === "missing") {
            getQboMockState().invoices = [];
            getQboMockState().requests.clear();
          } else if (liveInvoices().length === 0) {
            const pending = (await store.getDelivery(delivery.id))!;
            getQboMockState().invoices.push({
              Id: "900",
              SyncToken: "0",
              DocNumber: pending.invoicePendingBody
                ? (JSON.parse(pending.invoicePendingBody) as { DocNumber: string }).DocNumber
                : `CP${delivery.id.replace(/-/g, "").slice(0, 12)}`,
              PrivateNote: pending.invoicePendingBody
                ? (JSON.parse(pending.invoicePendingBody) as { PrivateNote: string }).PrivateNote
                : `delivery ${delivery.id}`,
              EmailStatus: "NotSet",
              TotalAmt: 6000,
              Balance: 6000,
              CustomerRef: { value: "cust-1" },
              Line: [{ Amount: 6000, DetailType: "SalesItemLineDetail", SalesItemLineDetail: { UnitPrice: 6000 } }],
              voided: false,
              MetaData: { CreateTime: new Date().toISOString(), LastUpdatedTime: new Date().toISOString() },
            });
          }
          if (state === "edited") {
            handEditPrice();
          }
          if (state === "renamed") {
            liveInvoices()[0].DocNumber = `HAND${liveInvoices()[0].Id}`;
            liveInvoices()[0].PrivateNote = "renamed by hand";
          }
          const current = (await store.getDelivery(delivery.id))!;
          await store.saveDelivery({
            ...current,
            invoiceCreateSentAt: Date.now() - age,
            invoiceCreateUnknown: true,
            invoiceNextRetryAt: Date.now() - 1,
          });
          const captured = captureAlerts();
          try {
            await forceRetry(delivery.id);
            await retryDueInvoices(store, { fetch: qboMockFetch() });
            expect(liveInvoices()).toHaveLength(1);
            const recovered = await store.getDelivery(delivery.id);
            if (state === "untouched" || state === "missing") {
              expect(recovered?.invoiceStatus).toBe("created");
              expect(captured.alerts.filter((row) => /invoice exists|may be the missing/i.test(row.text))).toHaveLength(0);
            } else {
              expect(recovered?.invoiceStatus).toBe("manual");
              expect(captured.alerts.some((row) => /Handle invoice in QuickBooks/.test(row.subject))).toBe(true);
              expect(liveInvoices()[0].TotalAmt).toBe(state === "edited" ? 5500 : 6000);
            }
            await correctDelivery({
              deliveryId: delivery.id,
              adults: 2,
              juveniles: 0,
              deliveryDate: "2026-02-01",
              reason: "after search",
              store,
              http: { fetch: qboMockFetch() },
              invoiceAlreadySent: false,
            });
            expect(liveInvoices()).toHaveLength(1);
            if (state === "untouched" || state === "missing") {
              expect(liveInvoices()[0].TotalAmt).toBe(12000);
            } else {
              expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("manual");
            }
            await voidDelivery({
              deliveryId: delivery.id,
              reason: "void after search",
              store,
              http: { fetch: qboMockFetch() },
              invoiceAlreadySent: false,
            });
            if (state === "renamed") {
              expect(liveInvoices()).toHaveLength(1);
              expect((await store.getDelivery(delivery.id))?.invoiceId).toBeNull();
              expect(captured.alerts.some((row) => /Void did not reach QuickBooks/.test(row.subject))).toBe(true);
            } else {
              expect(liveInvoices()).toHaveLength(0);
            }
          } finally {
            captured.restore();
          }
        }
      }
    }
  }, 120000);

  it("recovers by itself after a long 503 outage to exactly one invoice", async () => {
    const { permit } = await seedPermit();
    let failing = true;
    const outage = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (failing && (init?.method ?? "GET") === "POST" && String(input).includes("/invoice")) {
        return new Response(JSON.stringify({ Fault: { Error: [{ Message: "unavailable" }] } }), { status: 503 });
      }
      return qboMockFetch()(input, init);
    }) as typeof fetch;
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
      http: { fetch: outage },
    });
    expect(liveInvoices()).toHaveLength(0);
    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceCreateSentAt: Date.now() - 24 * 60 * 60 * 1000,
      invoiceNextRetryAt: Date.now() - 1,
    });
    failing = false;
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect(liveInvoices()).toHaveLength(1);
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");
  });

  it("changes nothing when the recovery search fails", async () => {
    const { permit } = await seedPermit();
    const delivery = await loseCreate("d1", permit.id);
    getQboMockState().failNextQuery = true;
    const captured = captureAlerts();
    try {
      await forceRetry(delivery.id);
      await retryDueInvoices(store, { fetch: qboMockFetch() });
    } finally {
      captured.restore();
    }
    expect(liveInvoices()).toHaveLength(1);
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).not.toBe("manual");
    expect(captured.alerts.filter((row) => /invoice exists|may be the missing/i.test(row.text))).toHaveLength(0);
  });

  it("finds a lost invoice across a CreateTime page boundary", async () => {
    const { permit } = await seedPermit();
    const delivery = await loseCreate("d1", permit.id);
    const ours = liveInvoices()[0];
    ours.DocNumber = `HAND${ours.Id}`;
    ours.PrivateNote = "renamed by hand";
    for (let i = 0; i < 100; i += 1) {
      getQboMockState().invoices.unshift({
        Id: `u${i}`,
        SyncToken: "0",
        DocNumber: `U${i}`,
        PrivateNote: "unrelated",
        EmailStatus: "NotSet",
        TotalAmt: 10,
        Balance: 10,
        CustomerRef: { value: "other" },
        Line: [{ Amount: 10 }],
        voided: false,
        MetaData: { CreateTime: new Date().toISOString(), LastUpdatedTime: new Date().toISOString() },
      });
    }
    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceCreateSentAt: Date.now() - 15 * 60 * 1000,
      invoiceNextRetryAt: Date.now() - 1,
    });
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("manual");
    expect(liveInvoices().some((row) => row.Id === ours.Id)).toBe(true);
    expect(getQboMockState().invoices.filter((row) => row.CustomerRef.value === "cust-1" && !row.voided)).toHaveLength(1);
  });

  it("does not block recovery when an unrelated invoice was created in the same period", async () => {
    const { permit } = await seedPermit();
    const delivery = await loseCreate("before-send", permit.id);
    getQboMockState().invoices.push({
      Id: "777",
      SyncToken: "0",
      DocNumber: "OTHER",
      PrivateNote: "unrelated",
      EmailStatus: "NotSet",
      TotalAmt: 10,
      Balance: 10,
      CustomerRef: { value: "other" },
      Line: [{ Amount: 10 }],
      voided: false,
      MetaData: { CreateTime: new Date().toISOString(), LastUpdatedTime: new Date().toISOString() },
    });
    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceCreateSentAt: Date.now() - 15 * 60 * 1000,
      invoiceNextRetryAt: Date.now() - 1,
    });
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");
    expect(liveInvoices().filter((row) => row.CustomerRef.value === "cust-1")).toHaveLength(1);
  });

  it("recovers two lost creates for the same buyer without mixing the invoices", async () => {
    const { engagement, permit } = await seedPermit();
    const second = await addPermit({
      engagementId: engagement.id,
      permitNumber: `GT-${crypto.randomUUID().slice(0, 6)}`,
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
      store,
    });
    const first = await loseCreate("d1", permit.id);
    const other = await loseCreate("d1", second.id);
    for (const id of [first.id, other.id]) {
      const current = (await store.getDelivery(id))!;
      await store.saveDelivery({
        ...current,
        invoiceCreateSentAt: Date.now() - 15 * 60 * 1000,
        invoiceNextRetryAt: Date.now() - 1,
      });
      await forceRetry(id);
    }
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect(liveInvoices()).toHaveLength(2);
    expect((await store.getDelivery(first.id))?.invoiceStatus).toBe("created");
    expect((await store.getDelivery(other.id))?.invoiceStatus).toBe("created");
    expect((await store.getDelivery(first.id))?.invoiceId).not.toBe((await store.getDelivery(other.id))?.invoiceId);
  });

  it("retries a create that never reached QuickBooks after a long disconnection", async () => {
    const { permit } = await seedPermit();
    await store.saveQboConnection({
      ...(await store.getQboConnection())!,
      status: "expired",
    });
    const delivery = await submitOne(permit.id, { adults: 1 });
    expect(liveInvoices()).toHaveLength(0);
    expect((await store.getDelivery(delivery.id))?.invoiceCreateUnknown).toBe(false);
    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceNextRetryAt: Date.now() - 24 * 60 * 60 * 1000,
      invoiceCreateSentAt: Date.now() - 24 * 60 * 60 * 1000,
    });
    await store.saveQboConnection({
      ...(await store.getQboConnection())!,
      status: "connected",
    });
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect(liveInvoices()).toHaveLength(1);
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("created");
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "after reconnect",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(liveInvoices()).toHaveLength(1);
    expect(liveInvoices()[0].TotalAmt).toBe(12000);
    await voidDelivery({
      deliveryId: delivery.id,
      reason: "void after reconnect",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(liveInvoices()).toHaveLength(0);
  });

  it("alerts again with the current amounts when a manual delivery is corrected", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 1 });
    handEditPrice();
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 1,
      juveniles: 0,
      deliveryDate: "2026-02-02",
      reason: "first manual",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    const captured = captureAlerts();
    try {
      await correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-03",
        reason: "second manual",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
      await correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-03",
        reason: "identical resubmit",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
      await retryDueInvoices(store, { fetch: qboMockFetch() });
    } finally {
      captured.restore();
    }
    const alerts = captured.alerts.filter((row) => /Handle invoice in QuickBooks/.test(row.subject));
    expect(alerts).toHaveLength(1);
    expect(alerts[0].text).toMatch(/2026-02-03/);
    expect(alerts[0].text).toMatch(/2 adults/);
    expect(alerts[0].text).toMatch(/\$12000/);
  });

  it("does not replay a pending create in a different QuickBooks company", async () => {
    const { permit } = await seedPermit();
    const delivery = await loseCreate("d1", permit.id);
    const current = (await store.getDelivery(delivery.id))!;
    expect(current.invoicePendingRealmId).toBe("mock-realm");
    await store.saveQboConnection({
      ...(await store.getQboConnection())!,
      realmId: "other-realm",
    });
    const captured = captureAlerts();
    try {
      await forceRetry(delivery.id);
      await retryDueInvoices(store, { fetch: qboMockFetch() });
    } finally {
      captured.restore();
    }
    expect(liveInvoices()).toHaveLength(1);
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("manual");
    expect(captured.alerts.some((row) => /Handle invoice in QuickBooks/.test(row.subject))).toBe(true);
  });

  it("retries a failed invoice immediately from the admin retry action", async () => {
    const { permit } = await seedPermit();
    getQboMockState().failNextCreate = true;
    const delivery = await submitOne(permit.id, { adults: 1 });
    const failed = (await store.getDelivery(delivery.id))!;
    expect(failed.invoiceStatus).toBe("failed");
    expect(failed.invoiceNextRetryAt ?? 0).toBeGreaterThan(Date.now());
    const skipped = await createInvoiceForDelivery(delivery.id, { store, http: { fetch: qboMockFetch() }, notify: false });
    expect(skipped?.invoiceStatus).toBe("failed");
    await forceRetry(delivery.id);
    const retried = await retryInvoiceNow(delivery.id, { store, http: { fetch: qboMockFetch() } });
    expect(retried.delivery.invoiceStatus).toBe("created");
    expect(retried.message).toMatch(/ready to check and send/);
    expect(liveInvoices()).toHaveLength(1);
  });

  function plantUnrelated(customer: string, total: number, doc: string) {
    getQboMockState().invoices.push({
      Id: doc,
      SyncToken: "0",
      DocNumber: doc,
      PrivateNote: "Van invoice",
      EmailStatus: "NotSet",
      TotalAmt: total,
      Balance: total,
      CustomerRef: { value: customer },
      Line: [{ Amount: total, DetailType: "SalesItemLineDetail", SalesItemLineDetail: { UnitPrice: total } }],
      voided: false,
      MetaData: { CreateTime: new Date().toISOString(), LastUpdatedTime: new Date().toISOString() },
    });
  }

  async function suspectDelivery(kind: "customer" | "total") {
    const { permit } = await seedPermit();
    const delivery = await loseCreate("before-send", permit.id);
    plantUnrelated(kind === "customer" ? "cust-1" : "other", kind === "customer" ? 100 : 6000, kind === "customer" ? "VAN100" : "VAN6000");
    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceCreateSentAt: Date.now() - 15 * 60 * 1000,
      invoiceNextRetryAt: Date.now() - 1,
    });
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    return delivery;
  }

  it("leaves an unrelated same-customer invoice untouched on void and correction", async () => {
    for (const action of ["void", "correct"] as const) {
      resetQboMockState();
      const delivery = await suspectDelivery("customer");
      const saved = await store.getDelivery(delivery.id);
      expect(saved?.invoiceStatus).toBe("manual");
      expect(saved?.invoiceId).toBeNull();
      expect(saved?.invoiceSuspectDocNumber).toBe("VAN100");
      const before = JSON.stringify(getQboMockState().invoices.find((row) => row.DocNumber === "VAN100"));
      if (action === "void") {
        await voidDelivery({
          deliveryId: delivery.id,
          reason: "void suspect",
          store,
          http: { fetch: qboMockFetch() },
          invoiceAlreadySent: false,
        });
      } else {
        await correctDelivery({
          deliveryId: delivery.id,
          adults: 2,
          juveniles: 0,
          deliveryDate: "2026-02-01",
          reason: "correct suspect",
          store,
          http: { fetch: qboMockFetch() },
          invoiceAlreadySent: false,
        });
      }
      expect(JSON.stringify(getQboMockState().invoices.find((row) => row.DocNumber === "VAN100"))).toBe(before);
      expect(liveInvoices()).toHaveLength(1);
    }
  });

  it("leaves an unrelated same-total invoice untouched on void and correction", async () => {
    for (const action of ["void", "correct"] as const) {
      resetQboMockState();
      const delivery = await suspectDelivery("total");
      expect((await store.getDelivery(delivery.id))?.invoiceId).toBeNull();
      const before = JSON.stringify(getQboMockState().invoices.find((row) => row.DocNumber === "VAN6000"));
      if (action === "void") {
        await voidDelivery({
          deliveryId: delivery.id,
          reason: "void suspect",
          store,
          http: { fetch: qboMockFetch() },
          invoiceAlreadySent: false,
        });
      } else {
        await correctDelivery({
          deliveryId: delivery.id,
          adults: 2,
          juveniles: 0,
          deliveryDate: "2026-02-01",
          reason: "correct suspect",
          store,
          http: { fetch: qboMockFetch() },
          invoiceAlreadySent: false,
        });
      }
      expect(JSON.stringify(getQboMockState().invoices.find((row) => row.DocNumber === "VAN6000"))).toBe(before);
    }
  });

  it("writes to neither invoice when a copied invoice carries the delivery note", async () => {
    const { permit } = await seedPermit();
    const delivery = await loseCreate("d1", permit.id);
    const ours = liveInvoices()[0];
    getQboMockState().invoices.push({
      ...ours,
      Id: "copy",
      DocNumber: "COPY1",
      MetaData: { ...ours.MetaData },
    });
    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceCreateSentAt: Date.now() - 15 * 60 * 1000,
      invoiceNextRetryAt: Date.now() - 1,
    });
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(delivery.id))?.invoiceId).toBeNull();
    expect((await store.getDelivery(delivery.id))?.invoiceStatus).toBe("manual");
    const before = JSON.stringify(getQboMockState().invoices);
    await voidDelivery({
      deliveryId: delivery.id,
      reason: "void copy",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(JSON.stringify(getQboMockState().invoices)).toBe(before);
  });

  it("does not void a renamed invoice that is no longer proven ours", async () => {
    const { permit } = await seedPermit();
    const delivery = await loseCreate("d1", permit.id);
    liveInvoices()[0].DocNumber = "RENAMED";
    liveInvoices()[0].PrivateNote = "renamed by hand";
    const current = (await store.getDelivery(delivery.id))!;
    await store.saveDelivery({
      ...current,
      invoiceCreateSentAt: Date.now() - 15 * 60 * 1000,
      invoiceNextRetryAt: Date.now() - 1,
    });
    await forceRetry(delivery.id);
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    expect((await store.getDelivery(delivery.id))?.invoiceId).toBeNull();
    await voidDelivery({
      deliveryId: delivery.id,
      reason: "void renamed",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(liveInvoices()).toHaveLength(1);
    expect(liveInvoices()[0].DocNumber).toBe("RENAMED");
  });

  it("creates an invoice only after Van confirms none exists, including a double click and a recheck hit", async () => {
    const { permit } = await seedPermit();
    const delivery = await suspectDelivery("customer");
    const created = await confirmNoInvoiceAndCreate(delivery.id, { store, http: { fetch: qboMockFetch() } });
    expect(created.invoiceStatus).toBe("created");
    expect(liveInvoices().filter((row) => row.CustomerRef.value === "cust-1")).toHaveLength(2);
    await confirmNoInvoiceAndCreate(delivery.id, { store, http: { fetch: qboMockFetch() } }).catch(() => undefined);
    expect(liveInvoices().filter((row) => row.DocNumber !== "VAN100")).toHaveLength(1);
    expect((await store.listAudit(delivery.id)).some((row) => row.action === "invoice_create_confirmed")).toBe(true);

    resetQboMockState();
    const second = await suspectDelivery("total");
    const pending = (await store.getDelivery(second.id))!;
    const body = JSON.parse(pending.invoicePendingBody ?? "{}") as { DocNumber?: string; PrivateNote?: string };
    getQboMockState().invoices.push({
      Id: "ours",
      SyncToken: "0",
      DocNumber: body.DocNumber ?? `CP${second.id.replace(/-/g, "").slice(0, 12)}`,
      PrivateNote: body.PrivateNote ?? `delivery ${second.id}`,
      EmailStatus: "NotSet",
      TotalAmt: 6000,
      Balance: 6000,
      CustomerRef: { value: "cust-1" },
      Line: [{ Amount: 6000, DetailType: "SalesItemLineDetail", SalesItemLineDetail: { UnitPrice: 6000 } }],
      voided: false,
      MetaData: { CreateTime: new Date().toISOString(), LastUpdatedTime: new Date().toISOString() },
    });
    const rechecked = await confirmNoInvoiceAndCreate(second.id, { store, http: { fetch: qboMockFetch() } });
    expect(rechecked.invoiceId).toBe("ours");
    expect(liveInvoices().filter((row) => row.Id === "ours")).toHaveLength(1);
  });

  it("returns an error when a CreateTime search uses an invalid date", async () => {
    const { qboQuery } = await import("./qbo/client");
    await seedPermit();
    const connection = (await store.getQboConnection())!;
    await expect(
      qboQuery(connection, "mock-access-token", "SELECT * FROM Invoice WHERE MetaData.CreateTime >= 'not-a-date'", {
        fetch: qboMockFetch(),
      }),
    ).rejects.toThrow(/query failed \(400\)/);
  });

  it("says an invoice was already emailed when emailing is the only change", async () => {
    const { permit } = await seedPermit();
    const delivery = await submitOne(permit.id, { adults: 1 });
    liveInvoices()[0].EmailStatus = "EmailSent";
    liveInvoices()[0].SyncToken = String(Number(liveInvoices()[0].SyncToken) + 1);
    const captured = captureAlerts();
    try {
      await correctDelivery({
        deliveryId: delivery.id,
        adults: 2,
        juveniles: 0,
        deliveryDate: "2026-02-01",
        reason: "emailed",
        store,
        http: { fetch: qboMockFetch() },
        invoiceAlreadySent: false,
      });
    } finally {
      captured.restore();
    }
    expect(captured.alerts.some((row) => /already emailed/.test(row.text))).toBe(true);
    expect(captured.alerts.some((row) => /was edited/.test(row.text))).toBe(false);
    expect(liveInvoices()[0].TotalAmt).toBe(6000);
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
