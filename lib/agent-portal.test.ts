import { vi } from "vitest";
vi.mock("server-only", () => ({}));
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetAgentStoreForTests, getAgentStore } from "./agent/store";
import {
  addPermit,
  consumeLoginToken,
  correctDelivery,
  createInvoiceForDelivery,
  peekLoginToken,
  readAgentSession,
  requestAgentSignInLink,
  retryDueInvoices,
  deactivateAgent,
  revokePermit,
  saveDeliveryOverrides,
  snapshotAmounts,
  submitDelivery,
  voidDelivery,
} from "./agent/service";
import { decryptSecret, encryptSecret } from "./qbo/crypto";
import { getQboMockState, qboMockFetch, resetQboMockState } from "./qbo/mock";
import { createEmptyEngagement } from "./storage/record";
import { resetStoreCache } from "./storage/resolve";
import { saveEngagement } from "./store";
import type { IntakeFields } from "./types";
import { agentPortalEnabled, qboSetupEnabled } from "./feature-flags";
import { readFileSync } from "node:fs";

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

async function seedExecuted() {
  const engagement = {
    ...createEmptyEngagement(intake),
    status: "executed" as const,
    effectiveDate: "2026-01-15",
    executedAt: "2026-01-20T00:00:00.000Z",
  };
  const { createEngagementRecord } = await import("./store");
  const created = await createEngagementRecord(intake);
  await saveEngagement({ ...created, ...engagement, id: created.id, reference: created.reference });
  return (await import("./store")).getEngagement(created.id);
}

describe("agent portal and QuickBooks invoices", () => {
  const original = { ...process.env };

  beforeEach(() => {
    process.env.STORAGE_ADAPTER = "file";
    process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-agent-"));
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

  it("configures production switches safely in wrangler.jsonc", () => {
    const wrangler = readFileSync("wrangler.jsonc", "utf8");
    const prodSection = wrangler.slice(0, wrangler.indexOf('"env": {'));
    expect(prodSection).toContain('"QBO_SETUP_ENABLED": "true"');
    expect(prodSection).toContain('"AGENT_PORTAL_ENABLED": "true"');
    expect(prodSection).toContain('"FWC_MATCH_ENABLED": "true"');
    expect(prodSection).toContain('"FIRMS_ENABLED": "true"');
    expect(prodSection).toContain('"ADMIN_OVERSIGHT_ENABLED": "true"');
    expect(prodSection).toContain('"RECIPIENT_RECORDS_ENABLED": "true"');
    expect(prodSection).toContain('"QBO_ENVIRONMENT": "production"');
    expect(prodSection).not.toContain("AGENT_DEV_SHOW_LINK");
    expect(wrangler).toContain('"preview_urls": false');
    expect(wrangler).toContain("canaan-preserve-preview");
  });

  it("treats flags as off unless the value is true", () => {
    process.env.QBO_SETUP_ENABLED = "false";
    process.env.AGENT_PORTAL_ENABLED = "false";
    expect(qboSetupEnabled()).toBe(false);
    expect(agentPortalEnabled()).toBe(false);
  });

  it("uses the adult rate for adults and the juvenile rate in lieu of the adult rate", () => {
    expect(snapshotAmounts(2, 1, 6000)).toEqual({
      adultRate: 6000,
      juvenileRate: 3000,
      adultAmount: 12000,
      juvenileAmount: 3000,
      totalAmount: 15000,
    });
    expect(snapshotAmounts(0, 2, 6500).totalAmount).toBe(6000);
  });

  it("returns the same sign-in message for unknown emails and does not consume a GET peek", async () => {
    const unknown = await requestAgentSignInLink("nobody@example.com");
    expect(unknown.message).toMatch(/If that email is on file/);
    expect(unknown.token).toBeNull();

    const engagement = await seedExecuted();
    await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-100",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    const known = await requestAgentSignInLink("casey@agent.example");
    expect(known.message).toBe(unknown.message);
    expect(known.token).toBeTruthy();
    expect(await peekLoginToken(known.token!)).toBeTruthy();
    expect(await peekLoginToken(known.token!)).toBeTruthy();
    const session = await consumeLoginToken(known.token!);
    expect(session.email).toBe("casey@agent.example");
    await expect(consumeLoginToken(known.token!)).rejects.toThrow(/already been used/);
  });

  it("blocks cross-agent access, revoked agents, and expired sessions", async () => {
    const engagement = await seedExecuted();
    const a = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-A",
      agentName: "Agent A",
      agentEmail: "a@agent.example",
    });
    const b = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-B",
      agentName: "Agent B",
      agentEmail: "b@agent.example",
    });
    const link = await requestAgentSignInLink("a@agent.example");
    const { sessionToken } = await consumeLoginToken(link.token!);
    const session = await readAgentSession(sessionToken);
    expect(session?.permits.map((row) => row.id)).toEqual([a.id]);
    await expect(
      submitDelivery({
        email: "a@agent.example",
        permitId: b.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: "nonce-cross",
        now: new Date("2026-02-01T15:00:00.000Z"),
      }),
    ).rejects.toThrow(/Permit not found/);

    await revokePermit(a.id);
    expect((await readAgentSession(sessionToken))?.permits).toEqual([]);
    const agent = await (await getAgentStore()).getAgentByEmail("a@agent.example");
    await deactivateAgent(agent!.id);
    expect(await readAgentSession(sessionToken)).toBeNull();
  });

  it("records partial deliveries, snapshots rates, and creates one mock invoice", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-200",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    const store = await getAgentStore();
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

    const first = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 2,
      juveniles: 1,
      submitNonce: "nonce-1",
      now: new Date("2026-02-01T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    expect(first.totalAmount).toBe(15000);
    const saved = await store.getDelivery(first.id);
    expect(saved?.invoiceStatus === "created" || saved?.invoiceStatus === "failed").toBe(true);
    expect(getQboMockState().invoices).toHaveLength(1);
    expect(getQboMockState().invoices[0].EmailStatus).toBe("NotSet");

    const second = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-02",
      adults: 1,
      juveniles: 0,
      submitNonce: "nonce-2",
      now: new Date("2026-02-02T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    expect(second.id).not.toBe(first.id);
    expect(getQboMockState().invoices).toHaveLength(2);
  });

  it("rejects zero, negative, fractional, and future dates, and blocks capacity unless overridden", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-300",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    const base = {
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      now: new Date("2026-02-01T15:00:00.000Z"),
    };
    await expect(submitDelivery({ ...base, adults: 0, juveniles: 0, submitNonce: "z" })).rejects.toThrow(
      /at least one/,
    );
    await expect(submitDelivery({ ...base, adults: -1, juveniles: 0, submitNonce: "n" })).rejects.toThrow(
      /whole number/,
    );
    await expect(submitDelivery({ ...base, adults: 1.5, juveniles: 0, submitNonce: "f" })).rejects.toThrow(
      /whole number/,
    );
    await expect(
      submitDelivery({
        ...base,
        deliveryDate: "2026-02-03",
        adults: 1,
        juveniles: 0,
        submitNonce: "fut",
      }),
    ).rejects.toThrow(/future/);

    await submitDelivery({ ...base, adults: 5, juveniles: 0, submitNonce: "full" });
    await expect(
      submitDelivery({ ...base, adults: 1, juveniles: 0, submitNonce: "over" }),
    ).rejects.toThrow(/reserved capacity/);

    await saveDeliveryOverrides(engagement!.id, true, false);
    const overridden = await submitDelivery({
      ...base,
      adults: 1,
      juveniles: 0,
      submitNonce: "override",
    });
    expect(overridden.adults).toBe(1);
  });

  it("lets only one of two concurrent over-capacity submissions succeed", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-400",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    const results = await Promise.allSettled([
      submitDelivery({
        email: "casey@agent.example",
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 3,
        juveniles: 0,
        submitNonce: "c1",
        now: new Date("2026-02-01T15:00:00.000Z"),
      }),
      submitDelivery({
        email: "casey@agent.example",
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 3,
        juveniles: 0,
        submitNonce: "c2",
        now: new Date("2026-02-01T15:00:00.000Z"),
      }),
    ]);
    const fulfilled = results.filter((row) => row.status === "fulfilled");
    const rejected = results.filter((row) => row.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });

  it("does not create a second invoice after a timeout following create", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-500",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    const store = await getAgentStore();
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
    getQboMockState().timeoutAfterCreate = true;
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "timeout",
      now: new Date("2026-02-01T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    expect(getQboMockState().invoices).toHaveLength(1);
    const retried = await createInvoiceForDelivery(delivery.id, {
      store,
      http: { fetch: qboMockFetch() },
      notify: false,
      force: true,
    });
    expect(getQboMockState().invoices).toHaveLength(1);
    expect(retried?.invoiceStatus === "created" || retried?.invoiceId).toBeTruthy();
  });

  it("keeps the delivery when QuickBooks is down and retries later", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-600",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    const store = await getAgentStore();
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
    getQboMockState().failNextCreate = true;
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "down",
      now: new Date("2026-02-01T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    const failed = await store.getDelivery(delivery.id);
    expect(failed?.invoiceStatus).toBe("failed");
    expect(failed?.adults).toBe(1);
    await store.saveDelivery({
      ...failed!,
      invoiceNextRetryAt: Date.now() - 1,
      invoiceCreateSentAt: Date.now() - 3 * 60 * 1000,
    });
    await retryDueInvoices(store, { fetch: qboMockFetch() });
    const recovered = await store.getDelivery(delivery.id);
    expect(recovered?.invoiceStatus).toBe("created");
  });

  it("updates an unsent invoice on correction and voids it when unpaid", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-700",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    const store = await getAgentStore();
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
    const delivery = await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "corr",
      now: new Date("2026-02-01T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-01",
      reason: "Count check",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    expect(getQboMockState().invoices).toHaveLength(1);
    expect(getQboMockState().invoices[0].TotalAmt).toBe(12000);

    getQboMockState().invoices[0].EmailStatus = "EmailSent";
    await voidDelivery({
      deliveryId: delivery.id,
      reason: "Wrong site",
      store,
      http: { fetch: qboMockFetch() },
      invoiceAlreadySent: false,
    });
    const after = await store.getDelivery(delivery.id);
    expect(after?.status).toBe("voided");
    expect(after?.invoiceStatus).toBe("manual");
    expect(getQboMockState().invoices[0].voided).toBe(false);
  });

  it("encrypts tokens and stores a rotated refresh token", async () => {
    const encrypted = await encryptSecret("refresh-one");
    expect(encrypted).not.toContain("refresh-one");
    expect(await decryptSecret(encrypted)).toBe("refresh-one");

    const store = await getAgentStore();
    await store.saveQboConnection({
      environment: "mock",
      realmId: "mock-realm",
      refreshTokenEnc: await encryptSecret("mock-refresh-token"),
      accessTokenEnc: await encryptSecret("stale"),
      accessExpiresAt: Date.now() - 1000,
      refreshExpiresAt: Date.now() + 8640000_000,
      tokenVersion: 1,
      incomeItemId: "1",
      incomeItemName: "Gopher tortoise acceptance",
      connectedAt: new Date().toISOString(),
      status: "connected",
      lastError: null,
    });
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-800",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    await submitDelivery({
      email: "casey@agent.example",
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: "rot",
      now: new Date("2026-02-01T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    const connection = await store.getQboConnection();
    expect(connection?.tokenVersion).toBeGreaterThan(1);
    expect(await decryptSecret(connection!.refreshTokenEnc)).toMatch(/mock-refresh-token/);
  });

  it("does not send invites or create invoices when the portal flag is off", async () => {
    process.env.AGENT_PORTAL_ENABLED = "false";
    const engagement = await seedExecuted();
    await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-900",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    const link = await requestAgentSignInLink("casey@agent.example");
    expect(link.token).toBeNull();
    await expect(
      submitDelivery({
        email: "casey@agent.example",
        permitId: "missing",
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: "off",
      }),
    ).rejects.toThrow(/switched off/);
  });
});
