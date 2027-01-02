import { vi } from "vitest";

const cookieJar = new Map<string, string>();
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value ? { name, value } : undefined;
    },
    set: (name: string, value: string) => {
      cookieJar.set(name, value);
    },
  }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as exportCsv } from "@/app/api/admin/exports/[kind]/route";
import { GET as downloadDocument } from "@/app/api/admin/engagements/[id]/documents/[kind]/route";
import { POST as refreshPaymentsCron } from "@/app/api/admin/payments/refresh/route";
import { addAdminNote, deleteAdminNote, refreshPaymentsNow } from "@/app/actions/oversight";
import { ADMIN_COOKIE, createAdminSession } from "./auth";
import { CRON_AUTH_HEADER, ADMIN_PAYMENT_REFRESH_LABEL, cronAuthToken } from "./cron-auth";
import { capacityTotals, siteCapacityTotal } from "./admin/capacity";
import { getFirmStore, resetFirmStoreForTests } from "./agent/firm-store";
import { csvCell, toCsv } from "./admin/csv";
import { exportCommissionsCsv, exportEngagementsCsv, exportInvoicesCsv } from "./admin/exports";
import { loadEngagementHistory } from "./admin/history";
import {
  allocatePaymentCredit,
  classifyPaymentStatus,
  paymentLinesFromInvoice,
  paymentStatusLabel,
  paymentTotals,
  pretaxFromInvoice,
  refreshPaymentSnapshots,
  settleInvoiceLinks,
  unpaidInvoices,
} from "./admin/payments";
import { commissionCents } from "./admin/commission";
import { addFirm, addFirmUser, assignEngagementFirm, firmCommissionTotalsForUser } from "./agent/firms";
import { filterEngagements, parseEngagementFilters } from "./admin/search";
import { createD1AdminStore, getAdminStore, resetAdminStoreForTests } from "./admin/store";
import { createD1FirmStore } from "./agent/firm-store";
import { ADMIN_OVERSIGHT_SCHEMA } from "./admin/schema";
import { resetAgentStoreForTests, getAgentStore } from "./agent/store";
import type { DeliveryRecord } from "./agent/types";
import { encryptSecret } from "./qbo/crypto";
import { getQboMockState, recordMockCredit, recordMockDirectCredit, recordMockPayment, resetQboMockState } from "./qbo/mock";
import { resetStoreCache } from "./storage/resolve";
import { createEngagementRecord, saveEngagement } from "./store";
import { emptyReservationLetter, type IntakeFields } from "./types";
import { resetFwcStoreForTests } from "./fwc/store";
import { resetDraftStoreForTests } from "./intake-drafts";

const intake: IntakeFields = {
  buyerLegalName: "Sample Buyer LLC",
  buyerAttention: "Morgan Hale",
  buyerTitle: "President",
  buyerEmail: "morgan@buyer.example",
  buyerStreet: "100 Sample Street",
  buyerCity: "Tampa",
  buyerState: "FL",
  buyerPostalCode: "33602",
  buyerPhone: "813-555-0100",
  tortoiseCount: 8,
  perGtRate: 6000,
  relocationCounty: "Hillsborough",
  authorizedAgentName: "Buyer Agent",
  authorizedAgentCompany: "Buyer Permitting",
  donorCompanyAffiliation: "Sample Donor Co",
  donorSiteName: "Sample Donor Tract",
  donorSiteDescription: "Made-up tract",
  buyerWitnessName: "Lee Park",
  buyerWitnessEmail: "lee@ridge.example",
  sellerWitnessName: "Canaan Witness",
  sellerWitnessEmail: "vpittman@bourne-partners.com",
};

async function signIn() {
  cookieJar.set(ADMIN_COOKIE, await createAdminSession());
}

async function seedEngagement(overrides: Record<string, unknown> = {}) {
  const created = await createEngagementRecord(intake);
  const next = {
    ...created,
    status: "executed" as const,
    effectiveDate: "2026-01-15",
    submittedAt: "2026-01-15T15:00:00.000Z",
    executedAt: "2026-01-20T00:00:00.000Z",
    reservationLetter: {
      ...emptyReservationLetter(),
      status: "sent" as const,
      sentAt: "2026-01-21T15:00:00.000Z",
      generatedAt: "2026-01-20T15:00:00.000Z",
      storedName: `${created.id}-letter.pdf`,
      filename: `${created.reference}-letter.pdf`,
    },
    ...overrides,
  };
  await saveEngagement(next);
  if (next.reservationLetter.status === "sent" && next.reservationLetter.sentAt) {
    const firms = await getFirmStore();
    const owner = crypto.randomUUID();
    await firms.claimLetterIssue(next.id, owner, Date.now());
    await firms.completeLetterIssue(next.id, owner, {
      issuedAt: next.reservationLetter.sentAt,
      issuedByKind: "admin",
      issuedById: null,
      issuedByLabel: "Canaan Preserve",
    });
  }
  return next;
}

function deliveryStub(overrides: Partial<DeliveryRecord> & Pick<DeliveryRecord, "id" | "engagementId">): DeliveryRecord {
  return {
    permitId: "permit-1",
    permitNumber: "GTX-99-10001A",
    deliveryDate: "2026-02-02",
    adults: 3,
    juveniles: 0,
    note: null,
    submittedByEmail: "agent@example.test",
    submittedByName: "Pat Example",
    submittedAt: "2026-02-02T15:00:00.000Z",
    status: "submitted",
    adultRate: 6000,
    juvenileRate: 3000,
    adultAmount: 18000,
    juvenileAmount: 0,
    totalAmount: 18000,
    submitNonce: overrides.id,
    invoiceRequestId: overrides.id,
    invoiceStatus: "created",
    invoiceId: "1",
    invoiceDocNumber: "1001",
    invoiceSyncToken: "0",
    invoiceEmailStatus: "NotSet",
    invoiceBalance: 18000,
    invoiceTotal: 18000,
    invoiceUrl: null,
    invoiceError: null,
    invoiceAttempts: 1,
    invoiceNextRetryAt: null,
    invoiceAlerted: false,
    qboCustomerId: "1",
    invoiceLockOwner: null,
    invoiceLockUntil: null,
    qboRealmId: "mock-realm",
    invoiceDesired: "none",
    rowVersion: 1,
    invoicePendingRequestId: null,
    invoicePendingBody: null,
    invoicePendingSyncToken: null,
    invoicePendingKind: null,
    invoicePendingRealmId: null,
    invoiceCreateSentAt: null,
    invoiceCreateUnknown: false,
    invoiceSuspectId: null,
    invoiceSuspectDocNumber: null,
    ...overrides,
  };
}

async function connectMock() {
  const store = await getAgentStore();
  await store.saveQboConnection({
    environment: "mock",
    realmId: "mock-realm",
    refreshTokenEnc: await encryptSecret("mock-refresh-token"),
    accessTokenEnc: await encryptSecret("mock-access-token"),
    accessExpiresAt: Date.now() + 3_600_000,
    refreshExpiresAt: Date.now() + 8_640_000,
    tokenVersion: 1,
    incomeItemId: "1",
    incomeItemName: "Gopher tortoise acceptance",
    connectedAt: new Date().toISOString(),
    status: "connected",
    lastError: null,
  });
}

function sqliteD1() {
  const require = createRequire(import.meta.url);
  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (path: string) => {
      prepare(sql: string): {
        get(...args: unknown[]): Record<string, unknown> | undefined;
        all(...args: unknown[]): Record<string, unknown>[];
        run(...args: unknown[]): { changes: number | bigint };
      };
      exec(sql: string): void;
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
      db.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) {
          results.push(await statement.run());
        }
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    exec: (sql: string) => db.prepare(sql).run(),
  };
}

beforeEach(() => {
  cookieJar.clear();
  process.env.STORAGE_ADAPTER = "file";
  process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-oversight-"));
  process.env.QBO_SETUP_ENABLED = "true";
  process.env.AGENT_PORTAL_ENABLED = "true";
  process.env.FWC_MATCH_ENABLED = "true";
  process.env.ADMIN_OVERSIGHT_ENABLED = "true";
  process.env.QBO_ENVIRONMENT = "mock";
  process.env.ADMIN_SESSION_SECRET = "canaan-preserve-dev-session-secret";
  resetStoreCache();
  resetAgentStoreForTests();
  resetFwcStoreForTests();
  resetAdminStoreForTests();
  resetDraftStoreForTests();
  resetFirmStoreForTests();
  resetQboMockState();
});

afterEach(() => {
  cookieJar.clear();
});

describe("admin oversight capacity", () => {
  it("counts reserved only after the reservation letter is issued", async () => {
    const issued = await seedEngagement();
    const waiting = await seedEngagement({
      reservationLetter: { ...emptyReservationLetter(), status: "awaiting_send" },
      intake: { ...intake, tortoiseCount: 5, buyerLegalName: "Waiting Buyer LLC" },
    });
    const issuedIds = await (await getFirmStore()).listIssuedEngagementIds();
    expect(issuedIds).toContain(issued.id);
    expect(issuedIds).not.toContain(waiting.id);
    const totals = capacityTotals({ engagements: [issued, waiting], deliveries: [], issuedIds });
    expect(totals.reserved).toBe(8);
    expect(totals.openReservations).toBe(1);
  });

  it("excludes voids, counts hidden issued deals, and does not double-count delivered tortoises", async () => {
    const hidden = await seedEngagement({ archivedAt: "2026-02-01T00:00:00.000Z" });
    const store = await getAgentStore();
    await store.insertDelivery(deliveryStub({ id: "del-live", engagementId: hidden.id, adults: 3 }));
    await store.insertDelivery(
      deliveryStub({ id: "del-void", engagementId: hidden.id, adults: 2, status: "voided" }),
    );
    const totals = capacityTotals({
      engagements: [hidden],
      deliveries: await store.listAllDeliveries(),
      issuedIds: await (await getFirmStore()).listIssuedEngagementIds(),
    });
    expect(totals.reserved).toBe(8);
    expect(totals.delivered).toBe(3);
    expect(totals.remaining).toBe(siteCapacityTotal() - 8);
  });

  it("computes remaining from 3000 minus reserved without double counting delivered", async () => {
    const issued = await seedEngagement({ intake: { ...intake, tortoiseCount: 10 } });
    const totals = capacityTotals({
      engagements: [issued],
      deliveries: [
        {
          engagementId: issued.id,
          adults: 4,
          juveniles: 0,
          status: "submitted",
        } as never,
      ],
      issuedIds: [issued.id],
    });
    expect(totals.remaining).toBe(2990);
    expect(totals.overCapacity).toBe(false);
  });

  it("counts over-delivery on a reserved engagement", async () => {
    const issued = await seedEngagement({ intake: { ...intake, tortoiseCount: 2 } });
    const totals = capacityTotals({
      engagements: [issued],
      deliveries: [
        {
          engagementId: issued.id,
          adults: 3,
          juveniles: 0,
          status: "submitted",
        } as never,
      ],
      issuedIds: [issued.id],
    });
    expect(totals.remaining).toBe(2997);
  });

  it("marks over capacity as informational when remaining goes below zero", async () => {
    const issued = await seedEngagement({ intake: { ...intake, tortoiseCount: 3001 } });
    const totals = capacityTotals({ engagements: [issued], deliveries: [], issuedIds: [issued.id] });
    expect(totals.remaining).toBe(-1);
    expect(totals.overCapacity).toBe(true);
    expect(totals.remainingNote).toMatch(/does not block/i);
  });
});

describe("admin oversight payments", () => {
  async function seedInvoice(options?: { dueDate?: string; amount?: number }) {
    const engagement = await seedEngagement();
    await connectMock();
    const amount = options?.amount ?? 6000;
    const mock = getQboMockState();
    const invoice = {
      Id: "1",
      SyncToken: "0",
      DocNumber: "1001",
      PrivateNote: "made-up",
      EmailStatus: "NotSet",
      TotalAmt: amount,
      Balance: amount,
      DueDate: options?.dueDate ?? "2026-03-15",
      LinkedTxn: [],
      CustomerRef: { value: "1" },
      Line: [],
      voided: false,
      MetaData: { CreateTime: "2026-03-01T00:00:00.000Z", LastUpdatedTime: "2026-03-01T00:00:00.000Z" },
    };
    mock.invoices.push(invoice);
    const store = await getAgentStore();
    const delivery = deliveryStub({
      id: `del-${engagement.id}`,
      engagementId: engagement.id,
      adults: 1,
      invoiceId: invoice.Id,
      invoiceTotal: amount,
      invoiceBalance: amount,
    });
    await store.insertDelivery(delivery);
    return { engagement, delivery, invoice };
  }

  it("reads paid, partial, overdue, and voided states without writing to QuickBooks", async () => {
    const paid = await seedInvoice({ dueDate: "2026-03-15" });
    recordMockPayment(paid.invoice!.Id, paid.invoice!.TotalAmt, "2026-03-10");
    await refreshPaymentSnapshots({ force: true, now: new Date("2026-03-20T16:00:00.000Z") });
    let snapshot = await (await getAdminStore()).getSnapshot(paid.delivery.id);
    expect(snapshot?.status).toBe("paid");

    resetQboMockState();
    resetAgentStoreForTests();
    resetAdminStoreForTests();
    const partial = await seedInvoice({ dueDate: "2026-04-15" });
    recordMockPayment(partial.invoice!.Id, 1000, "2026-04-02");
    await refreshPaymentSnapshots({ force: true, now: new Date("2026-04-03T16:00:00.000Z") });
    snapshot = await (await getAdminStore()).getSnapshot(partial.delivery.id);
    expect(snapshot?.status).toBe("partial");

    resetQboMockState();
    resetAgentStoreForTests();
    resetAdminStoreForTests();
    const overdue = await seedInvoice({ dueDate: "2026-01-01" });
    await refreshPaymentSnapshots({ force: true, now: new Date("2026-02-15T16:00:00.000Z") });
    snapshot = await (await getAdminStore()).getSnapshot(overdue.delivery.id);
    expect(snapshot?.status).toBe("overdue");
    const totals = paymentTotals(await (await getAdminStore()).listSnapshots(), new Date("2026-02-15T16:00:00.000Z"));
    expect(totals.overdue31to60).toBeGreaterThan(0);

    expect(getQboMockState().writes).toEqual([]);
  });

  it("keeps working from the last refresh when QuickBooks is unavailable or the token expired", async () => {
    const seeded = await seedInvoice({ dueDate: "2026-03-15" });
    await refreshPaymentSnapshots({ force: true });
    const before = await (await getAdminStore()).getSnapshot(seeded.delivery.id);
    getQboMockState().failNextQuery = true;
    const failed = await refreshPaymentSnapshots({ force: true });
    expect(failed.error).toBeTruthy();
    const after = await (await getAdminStore()).getSnapshot(seeded.delivery.id);
    expect(after?.lastRefreshed).toBe(before?.lastRefreshed);

    const store = await getAgentStore();
    const connection = await store.getQboConnection();
    await store.saveQboConnection({ ...connection!, status: "expired", lastError: "expired" });
    const expired = await refreshPaymentSnapshots({ force: true });
    expect(expired.error).toMatch(/not connected|expired|QuickBooks/i);
    expect((await (await getAdminStore()).getRefreshState()).lastSuccessAt).toBeTruthy();
  });

  it("classifies unpaid and voided invoices", () => {
    expect(classifyPaymentStatus({ voided: false, totalAmt: 100, balance: 100, dueDate: "2099-01-01" })).toBe("unpaid");
    expect(classifyPaymentStatus({ voided: true, totalAmt: 0, balance: 0, dueDate: null })).toBe("voided");
    expect(
      classifyPaymentStatus({
        voided: false,
        totalAmt: 6000,
        balance: 0,
        dueDate: "2099-01-01",
        amountPaid: 0,
        pretaxAmt: 6000,
      }),
    ).toBe("unpaid");
  });

  it("uses only this invoice's payment line and ignores a $0 split line", () => {
    const invoice = { Id: "1", SyncToken: "0", LinkedTxn: [{ TxnId: "p1", TxnType: "Payment" }] };
    const lines = paymentLinesFromInvoice(invoice, [
      {
        Id: "p1",
        TotalAmt: 6000,
        TxnDate: "2026-03-10",
        Line: [
          { Amount: 0, LinkedTxn: [{ TxnId: "1", TxnType: "Invoice" }] },
          { Amount: 2500, LinkedTxn: [{ TxnId: "2", TxnType: "Invoice" }] },
        ],
      },
    ]);
    expect(lines).toEqual([]);
  });

  it("treats a full credit memo as credited rather than paid", async () => {
    const seeded = await seedInvoice({ amount: 6000 });
    recordMockCredit(seeded.invoice!.Id, 6000, "2026-03-11");
    await refreshPaymentSnapshots({ force: true, now: new Date("2026-03-20T16:00:00.000Z") });
    const snapshot = await (await getAdminStore()).getSnapshot(seeded.delivery.id);
    expect(snapshot?.amountPaid).toBe(0);
    expect(snapshot?.creditedAmt).toBe(6000);
    expect(snapshot?.status).not.toBe("paid");
    expect(snapshot?.balance).toBe(0);
    expect(paymentStatusLabel(snapshot!)).toBe("Credited");
  });

  it("still reads a credit memo linked directly on the invoice", async () => {
    const seeded = await seedInvoice({ amount: 6000 });
    recordMockDirectCredit(seeded.invoice!.Id, 6000, "2026-03-11");
    await refreshPaymentSnapshots({ force: true, now: new Date("2026-03-20T16:00:00.000Z") });
    const snapshot = await (await getAdminStore()).getSnapshot(seeded.delivery.id);
    expect(snapshot?.amountPaid).toBe(0);
    expect(snapshot?.creditedAmt).toBe(6000);
    expect(paymentStatusLabel(snapshot!)).toBe("Credited");
  });

  it("splits a payment that applies both a credit memo and cash", () => {
    const invoice = { Id: "1", SyncToken: "0", TotalAmt: 12000, Balance: 0, LinkedTxn: [{ TxnId: "p1", TxnType: "Payment" }] };
    const settled = settleInvoiceLinks(
      invoice,
      [
        {
          Id: "p1",
          TotalAmt: 6000,
          TxnDate: "2026-03-12",
          Line: [
            { Amount: 12000, LinkedTxn: [{ TxnId: "1", TxnType: "Invoice" }] },
            { Amount: 6000, LinkedTxn: [{ TxnId: "c1", TxnType: "CreditMemo" }] },
          ],
        },
      ],
      [],
    );
    expect(settled.creditedAmt).toBe(6000);
    expect(settled.amountPaid).toBe(6000);
  });

  it("splits one payment's credit across invoices in proportion to the amounts applied", () => {
    const payment = {
      Id: "p-split",
      TotalAmt: 1000,
      TxnDate: "2026-03-12",
      Line: [
        { Amount: 800, LinkedTxn: [{ TxnId: "A", TxnType: "Invoice" }] },
        { Amount: 700, LinkedTxn: [{ TxnId: "B", TxnType: "Invoice" }] },
        { Amount: 500, LinkedTxn: [{ TxnId: "C1", TxnType: "CreditMemo" }] },
      ],
    };
    const shares = allocatePaymentCredit(payment);
    expect(shares).toEqual([
      { invoiceId: "A", applied: 800, credited: 266.67, paid: 533.33, splitAcrossInvoices: true },
      { invoiceId: "B", applied: 700, credited: 233.33, paid: 466.67, splitAcrossInvoices: true },
    ]);
    expect(shares.reduce((sum, row) => sum + row.credited, 0)).toBe(500);
    expect(shares.reduce((sum, row) => sum + row.paid, 0)).toBe(1000);

    const even = allocatePaymentCredit({
      Id: "p-even",
      TotalAmt: 1500,
      TxnDate: "2026-03-12",
      Line: [
        { Amount: 1000, LinkedTxn: [{ TxnId: "A", TxnType: "Invoice" }] },
        { Amount: 1000, LinkedTxn: [{ TxnId: "B", TxnType: "Invoice" }] },
        { Amount: 500, LinkedTxn: [{ TxnId: "C1", TxnType: "CreditMemo" }] },
      ],
    });
    expect(even.map((row) => row.credited)).toEqual([250, 250]);
    expect(even.every((row) => row.splitAcrossInvoices)).toBe(true);
  });

  it("treats a refunded invoice as unpaid and not owed", async () => {
    expect(
      classifyPaymentStatus({
        voided: false,
        totalAmt: 1000,
        balance: 1000,
        dueDate: "2099-01-01",
        amountPaid: 1000,
        pretaxAmt: 1000,
      }),
    ).toBe("unpaid");
    expect(
      paymentStatusLabel({
        status: "unpaid",
        amountPaid: 1000,
        creditedAmt: 0,
        balance: 1000,
        totalAmt: 1000,
        dueDate: "2099-01-01",
      }),
    ).toBe("Unpaid");
    const refunded = {
      deliveryId: "del-refund",
      engagementId: "eng-refund",
      qboInvoiceId: "88",
      docNumber: "1088",
      status: "unpaid" as const,
      amountPaid: 1000,
      dateLastPaid: "2026-03-01",
      balance: 1000,
      totalAmt: 1000,
      totalTax: 0,
      pretaxAmt: 1000,
      creditedAmt: 0,
      pretaxNeedsCheck: false,
      dueDate: "2099-01-01",
      emailStatus: "NotSet",
      payments: [{ amount: 1000, date: "2026-03-01" }],
      lastRefreshed: "2026-03-02T15:00:00.000Z",
      lastError: null,
    };
    expect(unpaidInvoices([refunded]).map((row) => row.deliveryId)).toEqual(["del-refund"]);
    expect(paymentTotals([refunded], new Date("2026-03-02T15:00:00.000Z")).outstanding).toBe(1000);

    const { classifyCommission } = await import("./admin/commission");
    expect(
      classifyCommission({
        ratePercent: 10,
        delivery: {
          id: "del-refund",
          engagementId: "eng-refund",
          status: "submitted",
          invoiceStatus: "created",
        } as never,
        snapshot: refunded,
        paidOut: false,
      }),
    ).toBe("pending");
  });

  it("labels the six credit and payment combinations", () => {
    const base = {
      status: "unpaid" as const,
      totalAmt: 18000,
      dueDate: "2026-04-01",
    };
    expect(paymentStatusLabel({ ...base, creditedAmt: 6000, amountPaid: 0, balance: 12000 }, "2026-03-01")).toBe(
      "Unpaid · $6,000.00 credited",
    );
    expect(
      paymentStatusLabel({ ...base, totalAmt: 12000, creditedAmt: 12000, amountPaid: 0, balance: 0 }, "2026-03-01"),
    ).toBe("Credited");
    expect(
      paymentStatusLabel({ ...base, totalAmt: 12000, creditedAmt: 6000, amountPaid: 6000, balance: 0 }, "2026-03-01"),
    ).toBe("Paid · $6,000.00 credited");
    expect(
      paymentStatusLabel({ ...base, totalAmt: 12000, creditedAmt: 6000, amountPaid: 3000, balance: 3000 }, "2026-03-01"),
    ).toBe("Partly paid · $6,000.00 credited");
    expect(
      paymentStatusLabel(
        { ...base, totalAmt: 12000, creditedAmt: 6000, amountPaid: 0, balance: 6000, dueDate: "2026-01-01" },
        "2026-03-01",
      ),
    ).toBe("Overdue · $6,000.00 credited");
    expect(
      paymentStatusLabel(
        { ...base, totalAmt: 12000, creditedAmt: 6000, amountPaid: 3000, balance: 3000, dueDate: "2026-01-01" },
        "2026-03-01",
      ),
    ).toBe("Overdue · $6,000.00 credited");
  });

  it("keeps a partial credit unpaid until the rest is paid", async () => {
    const seeded = await seedInvoice({ amount: 6000 });
    recordMockCredit(seeded.invoice!.Id, 2000, "2026-03-11");
    await refreshPaymentSnapshots({ force: true, now: new Date("2026-03-12T16:00:00.000Z") });
    let snapshot = await (await getAdminStore()).getSnapshot(seeded.delivery.id);
    expect(snapshot?.creditedAmt).toBe(2000);
    expect(snapshot?.amountPaid).toBe(0);
    expect(snapshot?.status).toBe("unpaid");
    expect(paymentStatusLabel(snapshot!, "2026-03-12")).toBe("Unpaid · $2,000.00 credited");
    recordMockPayment(seeded.invoice!.Id, 4000, "2026-03-12");
    await refreshPaymentSnapshots({ force: true, now: new Date("2026-03-21T16:00:00.000Z") });
    snapshot = await (await getAdminStore()).getSnapshot(seeded.delivery.id);
    expect(snapshot?.amountPaid).toBe(4000);
    expect(snapshot?.creditedAmt).toBe(2000);
    expect(snapshot?.balance).toBe(0);
    expect(paymentStatusLabel(snapshot!)).toBe("Paid · $2,000.00 credited");
  });

  it("computes pre-tax from line amounts when TotalTax is missing", () => {
    const pretax = pretaxFromInvoice({
      Id: "9",
      SyncToken: "0",
      TotalAmt: 6420,
      Line: [{ Amount: 6000, DetailType: "SalesItemLineDetail", SalesItemLineDetail: { Qty: 1, UnitPrice: 6000 } }],
    });
    expect(pretax.pretaxAmt).toBe(6000);
    expect(pretax.needsCheck).toBe(false);
    expect(commissionCents(pretax.pretaxAmt!, 10)).toBe(60000);
    const fallback = pretaxFromInvoice({ Id: "10", SyncToken: "0", TotalAmt: 6420, Line: [] });
    expect(fallback.pretaxAmt).toBe(6420);
    expect(fallback.needsCheck).toBe(true);
  });
});

describe("admin oversight attention, notes, search, history, documents, csv, access", () => {
  it("lists needs-attention items for review, letters, invoices, permits, and expiration", async () => {
    const pending = await seedEngagement({
      status: "pending_review",
      reservationLetter: emptyReservationLetter(),
    });
    const letter = await seedEngagement({
      reservationLetter: { ...emptyReservationLetter(), status: "awaiting_send", generatedAt: "2026-01-20T00:00:00.000Z" },
    });
    const { loadAdminOverview } = await import("./admin/overview");
    const overview = await loadAdminOverview(new Date("2026-12-20T16:00:00.000Z"));
    expect(overview.attention.some((item) => item.id === `review-${pending.id}`)).toBe(true);
    expect(overview.attention.some((item) => item.id === `letter-${letter.id}`)).toBe(true);
  });

  it("keeps notes off exports and requires admin for notes, exports, documents, and refresh", async () => {
    const engagement = await seedEngagement();
    await signIn();
    const form = new FormData();
    form.set("note", "Secret admin note");
    await addAdminNote(engagement.id, {}, form);
    const csv = await exportEngagementsCsv(null, null);
    expect(csv).not.toContain("Secret admin note");
    const invoices = await exportInvoicesCsv(null, null);
    expect(invoices).not.toContain("Secret admin note");

    cookieJar.clear();
    await expect(addAdminNote(engagement.id, {}, form)).rejects.toThrow(/redirect:\/admin\/login/);
    const exportDenied = await exportCsv(new Request("http://localhost/api/admin/exports/engagements"), {
      params: Promise.resolve({ kind: "engagements" }),
    });
    expect(exportDenied.status).toBe(401);
    const docDenied = await downloadDocument(
      new Request("http://localhost/api/admin/engagements/x/documents/letter"),
      { params: Promise.resolve({ id: engagement.id, kind: "letter" }) },
    );
    expect(docDenied.status).toBe(401);
    await expect(refreshPaymentsNow({}, new FormData())).rejects.toThrow(/redirect:\/admin\/login/);
  });

  it("escapes spreadsheet formulas and filters CSV rows by date", async () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("+2")).toBe("'+2");
    expect(csvCell("-3")).toBe("'-3");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell(" =1+1")).toBe("' =1+1");
    expect(csvCell("\tcmd")).toBe("'\tcmd");
    expect(csvCell("\rcmd")).toBe("\"'\rcmd\"");
    const csv = toCsv(["Name"], [["=SUM(A1)"]]);
    expect(csv.startsWith("Name")).toBe(true);
    expect(csv).toContain("'=SUM(A1)");
    await seedEngagement({ submittedAt: "2026-01-15T15:00:00.000Z" });
    await seedEngagement({
      submittedAt: "2026-06-01T15:00:00.000Z",
      intake: { ...intake, buyerLegalName: "Later Buyer LLC" },
    });
    const ranged = await exportEngagementsCsv("2026-05-01", "2026-06-30");
    expect(ranged).toContain("Later Buyer LLC");
    expect(ranged).not.toContain("Sample Buyer LLC");
  });

  it("filters the commission CSV by delivery date and totals firm commission across engagements", async () => {
    process.env.FIRMS_ENABLED = "true";
    const early = await seedEngagement();
    const late = await seedEngagement({ intake: { ...intake, buyerLegalName: "Later Buyer LLC" } });
    const firm = await addFirm({ name: "Portal Firm" });
    const user = await addFirmUser({ firmId: firm.id, name: "Pat", email: "portal@firm.example" });
    await assignEngagementFirm({ engagementId: early.id, firmId: firm.id });
    await assignEngagementFirm({ engagementId: late.id, firmId: firm.id });
    const store = await getAgentStore();
    await store.insertDelivery(deliveryStub({ id: "del-early", engagementId: early.id, invoiceId: "71", deliveryDate: "2026-02-02" }));
    await store.insertDelivery(deliveryStub({ id: "del-late", engagementId: late.id, invoiceId: "72", deliveryDate: "2026-06-02" }));
    const admin = await getAdminStore();
    await admin.saveSnapshot({
      deliveryId: "del-early",
      engagementId: early.id,
      qboInvoiceId: "71",
      docNumber: "1001",
      status: "paid",
      amountPaid: 6000,
      dateLastPaid: "2026-02-10",
      balance: 0,
      totalAmt: 6000,
      totalTax: 0,
      pretaxAmt: 6000,
      creditedAmt: 0,
      pretaxNeedsCheck: false,
      dueDate: "2026-03-01",
      emailStatus: "NotSet",
      payments: [{ amount: 6000, date: "2026-02-10" }],
      lastRefreshed: "2026-03-01T15:00:00.000Z",
      lastError: null,
    });
    await admin.saveSnapshot({
      deliveryId: "del-late",
      engagementId: late.id,
      qboInvoiceId: "72",
      docNumber: "1002",
      status: "unpaid",
      amountPaid: 0,
      dateLastPaid: null,
      balance: 6000,
      totalAmt: 6000,
      totalTax: 0,
      pretaxAmt: 6000,
      creditedAmt: 0,
      pretaxNeedsCheck: false,
      dueDate: "2026-07-01",
      emailStatus: "NotSet",
      payments: [],
      lastRefreshed: "2026-03-01T15:00:00.000Z",
      lastError: null,
    });
    const ranged = await exportCommissionsCsv("2026-05-01", "2026-06-30");
    expect(ranged).toContain(late.reference);
    expect(ranged).not.toContain(early.reference);
    const totals = await firmCommissionTotalsForUser(user.email);
    expect(totals?.owed).toBe(42000);
    expect(totals?.pending).toBe(42000);
  });

  it("searches and filters engagements on the server", async () => {
    const match = await seedEngagement();
    await seedEngagement({
      intake: { ...intake, buyerLegalName: "Other Buyer LLC", relocationCounty: "Polk", buyerEmail: "other@buyer.example" },
    });
    const permits = [{ engagementId: match.id, permitNumber: "GTX-99-30001A" } as never];
    const filters = parseEngagementFilters({ q: "GTX-99-30001A", hidden: "all" });
    const visible = filterEngagements({
      engagements: await (await import("./store")).listEngagements(),
      permits,
      snapshots: [],
      filters,
    });
    expect(visible.map((row) => row.id)).toEqual([match.id]);
  });

  it("orders history newest first from recorded events only", async () => {
    const engagement = await seedEngagement({
      reviews: [
        { decision: "accept", note: "ok", reviewedAt: "2026-01-16T12:00:00.000Z", reviewer: "Van" },
      ],
    });
    const store = await getAdminStore();
    await store.addEvent({
      id: "evt-new",
      engagementId: engagement.id,
      kind: "rate",
      summary: "Adult rate set",
      actor: "Van",
      at: "2026-01-22T12:00:00.000Z",
      detail: null,
    });
    const history = await loadEngagementHistory(engagement);
    expect(history[0]?.at >= history[1]?.at).toBe(true);
    expect(history.some((item) => item.summary.includes("Adult rate"))).toBe(true);
  });

  it("downloads stored documents for admin and labels regenerated Word copies", async () => {
    const engagement = await seedEngagement();
    await signIn();
    const { putUpload } = await import("./store");
    await putUpload(`${engagement.id}-executed-agreement.docx`, new Uint8Array([1, 2, 3]));
    await putUpload(engagement.reservationLetter.storedName!, new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]));
    const stored = await downloadDocument(
      new Request("http://localhost/doc"),
      { params: Promise.resolve({ id: engagement.id, kind: "word-stored" }) },
    );
    expect(stored.status).toBe(200);
    expect(stored.headers.get("X-Canaan-Document")).toBe("stored");
    const regenerated = await downloadDocument(
      new Request("http://localhost/doc"),
      { params: Promise.resolve({ id: engagement.id, kind: "word-regenerated" }) },
    );
    expect(regenerated.status).toBe(200);
    expect(regenerated.headers.get("X-Canaan-Document")).toBe("regenerated");
    expect(regenerated.headers.get("Content-Disposition")).toMatch(/regenerated/);
  });

  it("hides every new page, action, export, and job when the flag is off", async () => {
    process.env.ADMIN_OVERSIGHT_ENABLED = "false";
    const engagement = await seedEngagement();
    await signIn();
    await expect(refreshPaymentsNow({}, new FormData())).rejects.toThrow(/notFound/);
    const exportOff = await exportCsv(new Request("http://localhost/api/admin/exports/engagements"), {
      params: Promise.resolve({ kind: "engagements" }),
    });
    expect(exportOff.status).toBe(404);
    const cron = await refreshPaymentsCron(
      new Request("http://localhost/api/admin/payments/refresh", {
        method: "POST",
        headers: {
          [CRON_AUTH_HEADER]: await cronAuthToken(
            process.env.ADMIN_SESSION_SECRET!,
            ADMIN_PAYMENT_REFRESH_LABEL,
          ),
        },
      }),
    );
    expect(cron.status).toBe(404);
    const skipped = await refreshPaymentSnapshots({ force: true });
    expect(skipped.skipped).toBe(true);
    const notes = await (await getAdminStore()).listNotes(engagement.id);
    expect(notes).toEqual([]);
  });

  it("applies migration 0008 on fresh, main, #82, and #84 databases", async () => {
    const migration = readFileSync("migrations/0008_admin_oversight.sql", "utf8");
    const statements = migration
      .split(";")
      .map((part) => part.replace(/--.*$/gm, "").trim())
      .filter(Boolean);

    async function apply(db: ReturnType<typeof sqliteD1>, files: string[]) {
      for (const file of files) {
        const sql = readFileSync(file, "utf8");
        for (const statement of sql.split(";").map((part) => part.replace(/--.*$/gm, "").trim()).filter(Boolean)) {
          await db.prepare(statement).run();
        }
      }
    }

    const fresh = sqliteD1();
    await apply(fresh, ["migrations/0008_admin_oversight.sql"]);
    const freshStore = createD1AdminStore(fresh);
    await freshStore.addNote({
      id: "n1",
      engagementId: "e1",
      body: "Made-up note",
      author: "Van",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect((await freshStore.listNotes("e1"))[0]?.body).toBe("Made-up note");

    const mainDb = sqliteD1();
    await apply(mainDb, [
      "migrations/0001_create_engagements.sql",
      "migrations/0002_security_state.sql",
      "migrations/0003_intake_drafts.sql",
      "migrations/0004_docusign_missing_envelopes.sql",
    ]);
    await apply(mainDb, ["migrations/0008_admin_oversight.sql"]);
    const mainStore = createD1AdminStore(mainDb);
    expect(await mainStore.listSnapshots()).toEqual([]);

    const pr82 = sqliteD1();
    await apply(pr82, [
      "migrations/0001_create_engagements.sql",
      "migrations/0002_security_state.sql",
      "migrations/0003_intake_drafts.sql",
      "migrations/0004_docusign_missing_envelopes.sql",
      "migrations/0005_agent_portal.sql",
      "migrations/0006_fwc_match.sql",
    ]);
    for (const sql of ADMIN_OVERSIGHT_SCHEMA) {
      await pr82.prepare(sql).run();
    }
    await apply(pr82, ["migrations/0007_agent_firms.sql", "migrations/0008_admin_oversight.sql"]);

    const pr84 = sqliteD1();
    await apply(pr84, [
      "migrations/0001_create_engagements.sql",
      "migrations/0002_security_state.sql",
      "migrations/0003_intake_drafts.sql",
      "migrations/0004_docusign_missing_envelopes.sql",
      "migrations/0005_agent_portal.sql",
      "migrations/0006_fwc_match.sql",
      "migrations/0007_agent_firms.sql",
    ]);
    await apply(pr84, ["migrations/0008_admin_oversight.sql"]);
    const pr84Store = createD1AdminStore(pr84);
    expect(await pr84Store.listNotes("missing")).toEqual([]);
    const pr82Store = createD1AdminStore(pr82);
    await pr82Store.saveRefreshState({
      lastAttemptAt: "2026-01-01T00:00:00.000Z",
      lastSuccessAt: null,
      lastError: null,
    });
    expect((await pr82Store.getRefreshState()).lastAttemptAt).toBe("2026-01-01T00:00:00.000Z");
    expect(statements.length).toBeGreaterThan(0);

    const dupes = sqliteD1();
    await apply(dupes, ["migrations/0007_agent_firms.sql"]);
    await dupes
      .prepare(
        `INSERT INTO firm_commission_payouts (id, firm_id, amount_cents, paid_date, reference, note, created_by, created_at)
         VALUES ('p1', 'f1', 100, '2026-03-01', NULL, NULL, 'admin', '2026-03-01T00:00:00.000Z')`,
      )
      .run();
    await dupes
      .prepare(
        `INSERT INTO firm_commission_payouts (id, firm_id, amount_cents, paid_date, reference, note, created_by, created_at)
         VALUES ('p2', 'f1', 100, '2026-03-02', NULL, NULL, 'admin', '2026-03-02T00:00:00.000Z')`,
      )
      .run();
    await dupes.prepare(`INSERT INTO firm_commission_payout_invoices (payout_id, invoice_id) VALUES ('p1', 'dup-1')`).run();
    await dupes.prepare(`INSERT INTO firm_commission_payout_invoices (payout_id, invoice_id) VALUES ('p2', 'dup-1')`).run();
    await apply(dupes, ["migrations/0008_admin_oversight.sql"]);
    await apply(dupes, ["migrations/0008_admin_oversight.sql"]);
    const claims = await dupes.prepare(`SELECT invoice_id, payout_id FROM firm_commission_invoice_claims`).all();
    expect(claims.results).toHaveLength(1);
    const leftover = await dupes.prepare(`SELECT payout_id FROM firm_commission_payout_invoices WHERE invoice_id = 'dup-1'`).all();
    expect(leftover.results).toHaveLength(2);

    process.env.FIRMS_ENABLED = "true";
    const claimsDb = sqliteD1();
    await apply(claimsDb, ["migrations/0007_agent_firms.sql", "migrations/0008_admin_oversight.sql"]);
    const firmStore = createD1FirmStore(claimsDb);
    await firmStore.savePayout({
      id: "pay-1",
      firmId: "f1",
      amountCents: 100,
      paidDate: "2026-03-01",
      reference: null,
      note: null,
      invoiceIds: ["inv-claim"],
      createdBy: "admin",
      createdAt: "2026-03-01T00:00:00.000Z",
    });
    await expect(
      firmStore.savePayout({
        id: "pay-2",
        firmId: "f1",
        amountCents: 100,
        paidDate: "2026-03-02",
        reference: null,
        note: null,
        invoiceIds: ["inv-claim"],
        createdBy: "admin",
        createdAt: "2026-03-02T00:00:00.000Z",
      }),
    ).rejects.toThrow(/already covered/);
    expect(await firmStore.getPayout("pay-2")).toBeNull();
    const claim = await claimsDb
      .prepare(`SELECT payout_id FROM firm_commission_invoice_claims WHERE invoice_id = 'inv-claim'`)
      .first<{ payout_id: string }>();
    expect(claim?.payout_id).toBe("pay-1");
  });
});
