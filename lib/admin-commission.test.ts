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

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import FirmEngagementPage from "@/app/agent/engagements/[id]/page";
import FirmEngagementsPage from "@/app/agent/engagements/page";
import { resetAdminStoreForTests, getAdminStore } from "./admin/store";
import {
  classifyCommission,
  commissionCents,
  loadCommissionRows,
} from "./admin/commission";
import { getFirmStore, resetFirmStoreForTests } from "./agent/firm-store";
import {
  addFirm,
  addFirmUser,
  assignEngagementFirm,
  loadFirmEngagementView,
  recordCommissionPayout,
  setEngagementCommissionOverride,
} from "./agent/firms";
import { resetAgentStoreForTests, getAgentStore } from "./agent/store";
import { resetStoreCache } from "./storage/resolve";
import { createEngagementRecord, saveEngagement } from "./store";
import type { DeliveryRecord } from "./agent/types";
import type { IntakeFields } from "./types";
import type { PaymentSnapshot } from "./admin/types";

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
  tortoiseCount: 4,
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

function deliveryStub(overrides: Partial<DeliveryRecord> & Pick<DeliveryRecord, "id" | "engagementId">): DeliveryRecord {
  return {
    permitId: "permit-1",
    permitNumber: "GTX-99-10001A",
    deliveryDate: "2026-02-02",
    adults: 1,
    juveniles: 0,
    note: null,
    submittedByEmail: "agent@example.test",
    submittedByName: "Pat Example",
    submittedAt: "2026-02-02T15:00:00.000Z",
    status: "submitted",
    adultRate: 6000,
    juvenileRate: 3000,
    adultAmount: 6000,
    juvenileAmount: 0,
    totalAmount: 6000,
    submitNonce: overrides.id,
    invoiceRequestId: overrides.id,
    invoiceStatus: "created",
    invoiceId: "11",
    invoiceDocNumber: "1001",
    invoiceSyncToken: "0",
    invoiceEmailStatus: "NotSet",
    invoiceBalance: 6000,
    invoiceTotal: 6000,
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

function snapshotStub(overrides: Partial<PaymentSnapshot> & Pick<PaymentSnapshot, "deliveryId" | "engagementId">): PaymentSnapshot {
  return {
    qboInvoiceId: "11",
    docNumber: "1001",
    status: "unpaid",
    amountPaid: 0,
    dateLastPaid: null,
    balance: 6000,
    totalAmt: 6000,
    totalTax: 0,
    pretaxAmt: 6000,
    creditedAmt: 0,
    pretaxNeedsCheck: false,
    dueDate: "2026-03-01",
    emailStatus: "NotSet",
    payments: [],
    lastRefreshed: "2026-03-01T15:00:00.000Z",
    lastError: null,
    ...overrides,
  };
}

async function seedFirmDeal(firmName: string, email: string) {
  const created = await createEngagementRecord(intake);
  await saveEngagement({
    ...created,
    status: "executed",
    effectiveDate: "2026-01-15",
    submittedAt: "2026-01-15T15:00:00.000Z",
  });
  const firm = await addFirm({ name: firmName });
  const user = await addFirmUser({ firmId: firm.id, name: firmName, email });
  await assignEngagementFirm({ engagementId: created.id, firmId: firm.id });
  return { engagement: created, firm, user };
}

beforeEach(() => {
  cookieJar.clear();
  process.env.STORAGE_ADAPTER = "file";
  process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-commission-"));
  process.env.QBO_SETUP_ENABLED = "true";
  process.env.AGENT_PORTAL_ENABLED = "true";
  process.env.FIRMS_ENABLED = "true";
  process.env.ADMIN_OVERSIGHT_ENABLED = "true";
  process.env.QBO_ENVIRONMENT = "mock";
  resetStoreCache();
  resetAgentStoreForTests();
  resetFirmStoreForTests();
  resetAdminStoreForTests();
});

describe("firm commission calculation", () => {
  it("rounds commission half-up to cents", () => {
    expect(commissionCents(10.005, 100)).toBe(1001);
    expect(commissionCents(6000, 7)).toBe(42000);
    expect(commissionCents(100, 7.25)).toBe(725);
  });

  it("covers every commission state, including partial, void, no rate, and override", async () => {
    const unpaid = deliveryStub({ id: "d1", engagementId: "e1" });
    expect(classifyCommission({ ratePercent: null, delivery: unpaid, snapshot: null, paidOut: false })).toBe("not_set");
    expect(
      classifyCommission({
        ratePercent: 7,
        delivery: unpaid,
        snapshot: snapshotStub({ deliveryId: "d1", engagementId: "e1", status: "partial", balance: 3000, amountPaid: 3000 }),
        paidOut: false,
      }),
    ).toBe("pending");
    expect(
      classifyCommission({
        ratePercent: 7,
        delivery: unpaid,
        snapshot: snapshotStub({ deliveryId: "d1", engagementId: "e1", status: "paid", balance: 0, amountPaid: 6000 }),
        paidOut: false,
      }),
    ).toBe("owed");
    expect(
      classifyCommission({
        ratePercent: 7,
        delivery: unpaid,
        snapshot: snapshotStub({ deliveryId: "d1", engagementId: "e1", status: "paid", balance: 0 }),
        paidOut: true,
      }),
    ).toBe("paid");
    expect(
      classifyCommission({
        ratePercent: 7,
        delivery: { ...unpaid, status: "voided", invoiceStatus: "voided" },
        snapshot: snapshotStub({ deliveryId: "d1", engagementId: "e1", status: "voided", balance: 0, totalAmt: 0 }),
        paidOut: false,
      }),
    ).toBe("cancelled");
    expect(
      classifyCommission({
        ratePercent: 7,
        delivery: { ...unpaid, status: "voided", invoiceStatus: "voided" },
        snapshot: snapshotStub({ deliveryId: "d1", engagementId: "e1", status: "voided", balance: 0, totalAmt: 0 }),
        paidOut: true,
      }),
    ).toBe("reversed");

    const deal = await seedFirmDeal("Alpha Firm", "alpha@firm.example");
    await setEngagementCommissionOverride({ engagementId: deal.engagement.id, commissionPercent: "10" });
    const store = await getAgentStore();
    await store.insertDelivery(deliveryStub({ id: "del-override", engagementId: deal.engagement.id, invoiceId: "21" }));
    await (await getAdminStore()).saveSnapshot(
      snapshotStub({
        deliveryId: "del-override",
        engagementId: deal.engagement.id,
        qboInvoiceId: "21",
        status: "paid",
        balance: 0,
        amountPaid: 6000,
      }),
    );
    const rows = await loadCommissionRows({ firmId: deal.firm.id });
    expect(rows[0]?.ratePercent).toBe(10);
    expect(rows[0]?.state).toBe("owed");
    expect(rows[0]?.commissionCents).toBe(60000);
  });

  it("keeps firm A from seeing firm B payments or commission and moves visibility after reassignment", async () => {
    const a = await seedFirmDeal("Alpha Firm", "alpha@firm.example");
    const b = await seedFirmDeal("Beta Firm", "beta@firm.example");
    const store = await getAgentStore();
    await store.insertDelivery(deliveryStub({ id: "del-a", engagementId: a.engagement.id, invoiceId: "31" }));
    await store.insertDelivery(deliveryStub({ id: "del-b", engagementId: b.engagement.id, invoiceId: "32" }));
    const admin = await getAdminStore();
    await admin.saveSnapshot(snapshotStub({ deliveryId: "del-a", engagementId: a.engagement.id, qboInvoiceId: "31", status: "paid", balance: 0, amountPaid: 6000 }));
    await admin.saveSnapshot(snapshotStub({ deliveryId: "del-b", engagementId: b.engagement.id, qboInvoiceId: "32", status: "partial", balance: 1000, amountPaid: 5000 }));

    const viewA = await loadFirmEngagementView(a.user.email, a.engagement.id);
    expect(viewA.payments?.invoices[0]?.paymentStatus).toBe("Paid");
    const { AGENT_COOKIE, consumeLoginToken, requestAgentSignInLink } = await import("./agent/service");
    const link = await requestAgentSignInLink(a.user.email, undefined, { send: false });
    const session = await consumeLoginToken(link.token!);
    cookieJar.set(AGENT_COOKIE, session.sessionToken);
    const listHtml = renderToStaticMarkup(await FirmEngagementsPage());
    expect(listHtml).toContain("Your commission: 7% · pending $0 · owed $420 · paid $0");
    expect(listHtml).toContain("Across your engagements: pending $0 · owed $420 · paid $0");
    expect(listHtml).not.toContain("Commission across your engagements");
    const detailHtml = renderToStaticMarkup(
      await FirmEngagementPage({ params: Promise.resolve({ id: a.engagement.id }) }),
    );
    expect(detailHtml).toContain("Your commission: 7% · pending $0 · owed $420 · paid $0");
    expect(detailHtml).not.toContain("Commission pending");
    expect(viewA.engagementId).toBe(a.engagement.id);
    expect(viewA.payments?.invoices.map((invoice) => invoice.invoiceId)).toEqual(["31"]);
    expect(viewA.deliveries.map((delivery) => delivery.id)).toEqual(["del-a"]);
    await expect(loadFirmEngagementView(a.user.email, b.engagement.id)).rejects.toThrow(/Not found/);

    await assignEngagementFirm({ engagementId: a.engagement.id, firmId: b.firm.id });
    await expect(loadFirmEngagementView(a.user.email, a.engagement.id)).rejects.toThrow(/Not found/);
    const viewB = await loadFirmEngagementView(b.user.email, a.engagement.id);
    expect(viewB.payments?.invoices[0]?.invoiceId).toBe("31");
    const rowsA = await loadCommissionRows({ firmId: a.firm.id });
    expect(rowsA.find((row) => row.invoiceId === "31")).toBeUndefined();
  });

  it("marks a paid commission reversed after a later void", async () => {
    const deal = await seedFirmDeal("Payout Firm", "payout@firm.example");
    const store = await getAgentStore();
    await store.insertDelivery(
      deliveryStub({
        id: "del-paid",
        engagementId: deal.engagement.id,
        invoiceId: "41",
        status: "voided",
        invoiceStatus: "voided",
      }),
    );
    await (await getAdminStore()).saveSnapshot(
      snapshotStub({
        deliveryId: "del-paid",
        engagementId: deal.engagement.id,
        qboInvoiceId: "41",
        status: "voided",
        balance: 0,
        totalAmt: 0,
      }),
    );
    await recordCommissionPayout({
      firmId: deal.firm.id,
      amount: "420",
      paidDate: "2026-03-02",
      invoiceIds: "41",
    });
    const rows = await loadCommissionRows({ firmId: deal.firm.id });
    expect(rows[0]?.state).toBe("reversed");
  });

  it("cancels commission on a full credit and keeps a partial credit pending on the remainder", async () => {
    const unpaid = deliveryStub({ id: "d1", engagementId: "e1" });
    expect(
      classifyCommission({
        ratePercent: 10,
        delivery: unpaid,
        snapshot: snapshotStub({
          deliveryId: "d1",
          engagementId: "e1",
          status: "unpaid",
          balance: 0,
          amountPaid: 0,
          creditedAmt: 6000,
        }),
        paidOut: false,
      }),
    ).toBe("cancelled");
    expect(
      classifyCommission({
        ratePercent: 10,
        delivery: unpaid,
        snapshot: snapshotStub({
          deliveryId: "d1",
          engagementId: "e1",
          status: "partial",
          balance: 3000,
          amountPaid: 0,
          creditedAmt: 3000,
        }),
        paidOut: false,
      }),
    ).toBe("pending");

    const deal = await seedFirmDeal("Credit Firm", "credit@firm.example");
    await setEngagementCommissionOverride({ engagementId: deal.engagement.id, commissionPercent: "10" });
    const store = await getAgentStore();
    await store.insertDelivery(deliveryStub({ id: "del-partial", engagementId: deal.engagement.id, invoiceId: "51" }));
    await (await getAdminStore()).saveSnapshot(
      snapshotStub({
        deliveryId: "del-partial",
        engagementId: deal.engagement.id,
        qboInvoiceId: "51",
        status: "partial",
        balance: 0,
        amountPaid: 3000,
        creditedAmt: 3000,
      }),
    );
    const rows = await loadCommissionRows({ firmId: deal.firm.id });
    expect(rows[0]?.commissionableAmt).toBe(3000);
    expect(rows[0]?.commissionCents).toBe(30000);
    expect(rows[0]?.state).toBe("owed");
  });

  it("cancels a full payment-linked credit and owes commission after cash plus credit", async () => {
    const unpaid = deliveryStub({ id: "d1", engagementId: "e1" });
    expect(
      classifyCommission({
        ratePercent: 10,
        delivery: unpaid,
        snapshot: snapshotStub({
          deliveryId: "d1",
          engagementId: "e1",
          balance: 0,
          amountPaid: 0,
          creditedAmt: 6000,
        }),
        paidOut: false,
      }),
    ).toBe("cancelled");
    expect(
      classifyCommission({
        ratePercent: 10,
        delivery: unpaid,
        snapshot: snapshotStub({
          deliveryId: "d1",
          engagementId: "e1",
          status: "unpaid",
          balance: 3000,
          amountPaid: 0,
          creditedAmt: 3000,
        }),
        paidOut: false,
      }),
    ).toBe("pending");
    expect(
      classifyCommission({
        ratePercent: 10,
        delivery: unpaid,
        snapshot: snapshotStub({
          deliveryId: "d1",
          engagementId: "e1",
          status: "paid",
          balance: 0,
          amountPaid: 3000,
          creditedAmt: 3000,
        }),
        paidOut: false,
      }),
    ).toBe("owed");
  });

  it("rejects a second payout and another firm's invoice", async () => {
    const a = await seedFirmDeal("Alpha Firm", "alpha-pay@firm.example");
    const b = await seedFirmDeal("Beta Firm", "beta-pay@firm.example");
    const store = await getAgentStore();
    await store.insertDelivery(deliveryStub({ id: "del-a", engagementId: a.engagement.id, invoiceId: "61", invoiceDocNumber: "9001" }));
    await store.insertDelivery(deliveryStub({ id: "del-b", engagementId: b.engagement.id, invoiceId: "62", invoiceDocNumber: "9001" }));
    await (await getAdminStore()).saveSnapshot(
      snapshotStub({ deliveryId: "del-a", engagementId: a.engagement.id, qboInvoiceId: "61", status: "paid", balance: 0, amountPaid: 6000 }),
    );
    await recordCommissionPayout({
      firmId: a.firm.id,
      amount: "420",
      paidDate: "2026-03-02",
      invoiceIds: "61",
    });
    await expect(
      recordCommissionPayout({
        firmId: a.firm.id,
        amount: "420",
        paidDate: "2026-03-03",
        invoiceIds: "61",
      }),
    ).rejects.toThrow(/already covered/);
    const byDoc = await recordCommissionPayout({
      firmId: b.firm.id,
      amount: "420",
      paidDate: "2026-03-03",
      invoiceIds: "9001",
    });
    expect(byDoc.invoiceIds).toEqual(["62"]);
    await store.insertDelivery(
      deliveryStub({ id: "del-a2", engagementId: a.engagement.id, invoiceId: "63", invoiceDocNumber: "9001" }),
    );
    await store.insertDelivery(
      deliveryStub({ id: "del-a3", engagementId: a.engagement.id, invoiceId: "64", invoiceDocNumber: "9001" }),
    );
    await expect(
      recordCommissionPayout({
        firmId: a.firm.id,
        amount: "420",
        paidDate: "2026-03-03",
        invoiceIds: "9001",
      }),
    ).rejects.toThrow(/more than one invoice/);
    await expect(
      recordCommissionPayout({
        firmId: a.firm.id,
        amount: "420",
        paidDate: "2026-03-03",
        invoiceIds: "62",
      }),
    ).rejects.toThrow(/currently assigned/);
    const rows = await loadCommissionRows({ firmId: b.firm.id });
    expect(rows.find((row) => row.invoiceId === "62")?.state).toBe("paid");
  });
});
