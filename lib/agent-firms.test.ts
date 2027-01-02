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
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { submitAgentDelivery } from "@/app/actions/agent";
import {
  addAdminFirm,
  assignAdminEngagementFirm,
  recordAdminCommissionPayout,
  saveAdminEngagementCommission,
  updateAdminFirm,
} from "@/app/actions/firms-admin";
import FirmEngagementPage from "@/app/agent/engagements/[id]/page";
import FirmEngagementsPage from "@/app/agent/engagements/page";
import AdminFirmsPage from "@/app/admin/firms/page";
import AdminAgentsPage from "@/app/admin/agents/page";
import { GET as downloadLetter } from "@/app/api/engagements/[id]/letter/route";
import { ADMIN_COOKIE, createAdminSession } from "./auth";
import {
  parseCommissionPercent,
  parseFirmCommissionPercent,
  effectiveCommissionRate,
} from "./agent/commission";
import { getFirmStore, resetFirmStoreForTests } from "./agent/firm-store";
import {
  addFirm,
  addFirmUser,
  assignEngagementFirm,
  deactivateFirm,
  effectiveCommissionRateForEngagement,
  checkAndRetryLetterIssue,
  confirmSuggestedFirm,
  issueReservationLetter,
  letterIssuedCapacity,
  letterSendMayBeStuck,
  loadFirmEngagementView,
  migrateAgentsIntoFirms,
  recordCommissionPayout,
  requireFirmEngagement,
  setEngagementCommissionOverride,
  updateFirm,
} from "./agent/firms";
import { persistReservationLetter } from "./reservation-letter-persist";
import { createD1AgentStore } from "./agent/store";
import { AGENT_FIRMS_SCHEMA } from "./agent/schema";
import { resetAgentStoreForTests, getAgentStore } from "./agent/store";
import {
  AGENT_COOKIE,
  addAgent,
  addPermit,
  consumeLoginToken,
  deactivateAgent,
  readAgentSession,
  requestAgentSignInLink,
  submitDelivery,
} from "./agent/service";
import { encryptSecret } from "./qbo/crypto";
import { qboMockFetch, resetQboMockState } from "./qbo/mock";
import { resetStoreCache } from "./storage/resolve";
import { saveEngagement } from "./store";
import type { IntakeFields } from "./types";
import { firmsEnabled } from "./feature-flags";

const intake = (buyer: string, email: string, company = "Ridge Permitting"): IntakeFields => ({
  buyerLegalName: buyer,
  buyerAttention: "Morgan Hale",
  buyerTitle: "President",
  buyerEmail: email,
  buyerStreet: "400 Harbour Island Boulevard",
  buyerCity: "Tampa",
  buyerState: "FL",
  buyerPostalCode: "33602",
  buyerPhone: "813-555-0190",
  tortoiseCount: 4,
  perGtRate: 6000,
  relocationCounty: "Hillsborough",
  authorizedAgentName: "Buyer Agent",
  authorizedAgentCompany: company,
  donorCompanyAffiliation: "Lennar",
  donorSiteName: "Harbour test",
  donorSiteDescription: "Test",
  buyerWitnessName: "Lee Park",
  buyerWitnessEmail: "lee@ridge.example",
  sellerWitnessName: "Canaan Witness",
  sellerWitnessEmail: "vpittman@bourne-partners.com",
});

async function seedEngagement(buyer: string, email: string, status: "accepted" | "executed" = "executed") {
  const { createEngagementRecord } = await import("./store");
  const created = await createEngagementRecord(intake(buyer, email));
  await saveEngagement({
    ...created,
    status,
    effectiveDate: "2026-01-15",
    acceptedAt: "2026-01-18T00:00:00.000Z",
    executedAt: status === "executed" ? "2026-01-20T00:00:00.000Z" : null,
    submittedAt: "2026-01-15T00:00:00.000Z",
  });
  return (await import("./store")).getEngagement(created.id);
}

async function signIn(email: string) {
  const link = await requestAgentSignInLink(email, undefined, { send: false });
  const session = await consumeLoginToken(link.token!);
  cookieJar.set(AGENT_COOKIE, session.sessionToken);
  return session.sessionToken;
}

function enableFirms() {
  process.env.QBO_SETUP_ENABLED = "true";
  process.env.AGENT_PORTAL_ENABLED = "true";
  process.env.FIRMS_ENABLED = "true";
}

describe("agent firms", () => {
  const original = { ...process.env };

  beforeEach(() => {
    cookieJar.clear();
    process.env.STORAGE_ADAPTER = "file";
    process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-firms-"));
    process.env.QBO_ENVIRONMENT = "mock";
    enableFirms();
    resetStoreCache();
    resetAgentStoreForTests();
    resetFirmStoreForTests();
    resetQboMockState();
  });

  afterEach(() => {
    process.env = { ...original };
    resetStoreCache();
    resetAgentStoreForTests();
    resetFirmStoreForTests();
  });

  it("defaults new and migrated firms to 7 percent and keeps later edits", async () => {
    const created = await addFirm({ name: "Ridge Environmental" });
    expect(created.commissionPercent).toBe("7.00");
    expect(parseFirmCommissionPercent("")).toBe("7.00");
    const agent = await addAgent({ name: "Casey Nguyen", email: "casey@firm.example" });
    await migrateAgentsIntoFirms();
    const migrated = await (await getAgentStore()).getAgent(agent.id);
    const firm = await (await getFirmStore()).getFirm(migrated!.firmId!);
    expect(firm?.commissionPercent).toBe("7.00");
    expect(firm?.needsReview).toBe(true);
    await updateFirm({ firmId: created.id, name: created.name, commissionPercent: "8.5" });
    expect((await (await getFirmStore()).getFirm(created.id))?.commissionPercent).toBe("8.5");
    const audit = await (await getFirmStore()).listCommissionAudit({ firmId: created.id });
    expect(audit.some((row) => row.nextPercent === "8.5" && row.actor === "admin")).toBe(true);
  });

  it("validates commission rates and uses override before the firm rate", async () => {
    expect(parseCommissionPercent("")).toBeNull();
    expect(parseCommissionPercent("0")).toBe("0");
    expect(parseCommissionPercent("7.5")).toBe("7.5");
    expect(parseCommissionPercent("100")).toBe("100");
    expect(() => parseCommissionPercent("100.01")).toThrow(/0 to 100/);
    expect(() => parseCommissionPercent("7.555")).toThrow(/two decimal/);
    expect(() => parseCommissionPercent("-1")).toThrow(/0 to 100/);
    expect(effectiveCommissionRate({ overridePercent: "9", firmPercent: "7.00" })).toBe(9);
    expect(effectiveCommissionRate({ overridePercent: null, firmPercent: "7.00" })).toBe(7);
    expect(effectiveCommissionRate({ overridePercent: null, firmPercent: null })).toBeNull();

    const engagement = await seedEngagement("Rate Buyer LLC", "rate@buyer.example");
    expect(await effectiveCommissionRateForEngagement(engagement!.id)).toBeNull();
    const firm = await addFirm({ name: "Rate Firm" });
    await assignEngagementFirm({ engagementId: engagement!.id, firmId: firm.id });
    expect(await effectiveCommissionRateForEngagement(engagement!.id)).toBe(7);
    await setEngagementCommissionOverride({ engagementId: engagement!.id, commissionPercent: "4.25" });
    expect(await effectiveCommissionRateForEngagement(engagement!.id)).toBe(4.25);
    await setEngagementCommissionOverride({ engagementId: engagement!.id, commissionPercent: "" });
    expect(await effectiveCommissionRateForEngagement(engagement!.id)).toBe(7);
  });

  it("keeps firm A from reading or acting on firm B engagements, permits, deliveries, letters, or downloads", async () => {
    const engagementA = await seedEngagement("Alpha Buyer LLC", "alpha@buyer.example");
    const engagementB = await seedEngagement("Beta Buyer LLC", "beta@buyer.example");
    const firmA = await addFirm({ name: "Alpha Firm" });
    const firmB = await addFirm({ name: "Beta Firm" });
    const userA = await addFirmUser({ firmId: firmA.id, name: "Ann Agent", email: "ann@alpha.example" });
    const userB = await addFirmUser({ firmId: firmB.id, name: "Ben Agent", email: "ben@beta.example" });
    await assignEngagementFirm({ engagementId: engagementA!.id, firmId: firmA.id });
    await assignEngagementFirm({ engagementId: engagementB!.id, firmId: firmB.id });
    const permitA = await addPermit({ engagementId: engagementA!.id, permitNumber: "GT-A" });
    const permitB = await addPermit({ engagementId: engagementB!.id, permitNumber: "GT-B" });

    await signIn(userA.email);
    const listHtml = renderToStaticMarkup(await FirmEngagementsPage());
    expect(listHtml).toContain("Alpha Buyer LLC");
    expect(listHtml).toContain("Status: Executed");
    expect(listHtml).toContain("$6,000");
    expect(listHtml).toContain("$3,000");
    expect(listHtml).toContain("Reserved tortoises: 4");
    expect(listHtml).toContain("Your commission: 7%");
    expect(listHtml).not.toContain("Beta Buyer LLC");

    const own = renderToStaticMarkup(await FirmEngagementPage({ params: Promise.resolve({ id: engagementA!.id }) }));
    expect(own).toContain("Adult rate: $6,000");
    expect(own).toContain("Juvenile rate: $3,000");
    expect(own).toContain("Reserved tortoises: 4");
    expect(own).toContain("Estimated total: $24,000");
    expect(own).toContain("Your commission: 7%");
    expect(own).not.toContain("QuickBooks");
    expect(own).not.toContain("Open in QuickBooks");
    expect(own).not.toMatch(/\bpaid\b/);
    expect(own).not.toContain("Check again");

    await expect(FirmEngagementPage({ params: Promise.resolve({ id: engagementB!.id }) })).rejects.toThrow("notFound");
    await expect(requireFirmEngagement(userA.email, engagementB!.id)).rejects.toThrow(/Not found/);
    await expect(loadFirmEngagementView(userA.email, engagementB!.id)).rejects.toThrow(/Not found/);

    const blocked = await submitAgentDelivery(permitB.id, {}, (() => {
      const form = new FormData();
      form.set("deliveryDate", "2026-02-01");
      form.set("adults", "1");
      form.set("juveniles", "0");
      form.set("submitNonce", crypto.randomUUID());
      return form;
    })());
    expect(blocked.error).toMatch(/Permit not found/);

    await expect(
      issueReservationLetter({
        engagementId: engagementB!.id,
        actorKind: "firm",
        actorLabel: userA.name,
        firmEmail: userA.email,
      }),
    ).rejects.toThrow(/Not found/);

    const letterB = await downloadLetter(new Request(`http://localhost/api/engagements/${engagementB!.id}/letter`), {
      params: Promise.resolve({ id: engagementB!.id }),
    });
    expect([403, 404]).toContain(letterB.status);

    const viewA = await loadFirmEngagementView(userA.email, engagementA!.id);
    expect(viewA.adultRate).toBe(6000);
    expect(viewA.juvenileRate).toBe(3000);
    expect(viewA.reservedCapacity).toBe(4);
    expect(viewA.estimatedTotal).toBe(24000);
    const viewBForA = loadFirmEngagementView(userA.email, engagementB!.id);
    await expect(viewBForA).rejects.toThrow(/Not found/);
    expect(userB.email).toBe("ben@beta.example");
    expect(permitA.permitNumber).toBe("GT-A");
  });

  it("shows own invoice amounts and created or sent or voided state, never payment status", async () => {
    const engagement = await seedEngagement("Invoice Buyer LLC", "invoice@buyer.example");
    const firm = await addFirm({ name: "Invoice Firm" });
    const user = await addFirmUser({ firmId: firm.id, name: "Ivy Agent", email: "ivy@invoice.example" });
    await assignEngagementFirm({ engagementId: engagement!.id, firmId: firm.id });
    const permit = await addPermit({ engagementId: engagement!.id, permitNumber: "GT-INV" });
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
      email: user.email,
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    const view = await loadFirmEngagementView(user.email, engagement!.id);
    expect(view.deliveries[0]?.invoiceAmount).toBe(6000);
    expect(["created", "sent"]).toContain(view.deliveries[0]?.invoiceState);
    expect(JSON.stringify(view)).not.toMatch(/paid|partial|overdue|invoiceUrl|balance/i);
    expect(delivery.totalAmount).toBe(6000);
  });

  it("cuts firm A off immediately after reassignment, including mid-session", async () => {
    const engagement = await seedEngagement("Move Buyer LLC", "move@buyer.example");
    const firmA = await addFirm({ name: "Move A" });
    const firmB = await addFirm({ name: "Move B" });
    const userA = await addFirmUser({ firmId: firmA.id, name: "Ann", email: "ann-move@example.com" });
    await addFirmUser({ firmId: firmB.id, name: "Ben", email: "ben-move@example.com" });
    await assignEngagementFirm({ engagementId: engagement!.id, firmId: firmA.id });
    const permit = await addPermit({ engagementId: engagement!.id, permitNumber: "GT-MOVE" });
    const session = await signIn(userA.email);
    expect(await readAgentSession(session)).toBeTruthy();
    await assignEngagementFirm({ engagementId: engagement!.id, firmId: firmB.id });
    await expect(loadFirmEngagementView(userA.email, engagement!.id)).rejects.toThrow(/Not found/);
    await expect(
      submitDelivery({
        email: userA.email,
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
      }),
    ).rejects.toThrow(/Permit not found/);
    const after = await loadFirmEngagementView("ben-move@example.com", engagement!.id);
    expect(after.buyerName).toBe("Move Buyer LLC");
    expect(after.adultRate).toBe(6000);
  });

  it("ends access at once when a firm or user is deactivated", async () => {
    const firm = await addFirm({ name: "Off Firm" });
    const user = await addFirmUser({ firmId: firm.id, name: "Off User", email: "off@firm.example" });
    const session = await signIn(user.email);
    await deactivateFirm(firm.id);
    expect(await readAgentSession(session)).toBeNull();
    const firm2 = await addFirm({ name: "User Off Firm" });
    const user2 = await addFirmUser({ firmId: firm2.id, name: "Gone", email: "gone@firm.example" });
    const session2 = await signIn(user2.email);
    await deactivateAgent(user2.id);
    expect(await readAgentSession(session2)).toBeNull();
  });

  it("lets a firm user or admin issue a letter once, and blocks a second issue or an early issue", async () => {
    const ready = await seedEngagement("Letter Buyer LLC", "letter@buyer.example", "accepted");
    const early = await seedEngagement("Early Buyer LLC", "early@buyer.example", "accepted");
    await saveEngagement({ ...(await (await import("./store")).getEngagement(early!.id))!, status: "pending_review" });
    const firmA = await addFirm({ name: "Letter Firm" });
    const firmB = await addFirm({ name: "Other Letter Firm" });
    const userA = await addFirmUser({ firmId: firmA.id, name: "Lee", email: "lee-letter@example.com" });
    await addFirmUser({ firmId: firmB.id, name: "Other", email: "other-letter@example.com" });
    await assignEngagementFirm({ engagementId: ready!.id, firmId: firmA.id });
    await assignEngagementFirm({ engagementId: early!.id, firmId: firmA.id });

    await expect(
      issueReservationLetter({
        engagementId: early!.id,
        actorKind: "firm",
        actorLabel: userA.name,
        firmEmail: userA.email,
      }),
    ).rejects.toThrow(/Accept or seller signature/);

    await expect(
      issueReservationLetter({
        engagementId: ready!.id,
        actorKind: "firm",
        actorLabel: "Other",
        firmEmail: "other-letter@example.com",
      }),
    ).rejects.toThrow(/Not found/);

    const issued = await issueReservationLetter({
      engagementId: ready!.id,
      actorKind: "firm",
      actorId: userA.id,
      actorLabel: userA.name,
      firmEmail: userA.email,
    });
    expect(issued.issuedAt).toBeTruthy();
    const issue = await (await getFirmStore()).getLetterIssue(ready!.id);
    expect(issue?.issuedByKind).toBe("firm");
    expect(issue?.issuedByLabel).toBe("Lee");

    await expect(
      issueReservationLetter({
        engagementId: ready!.id,
        actorKind: "admin",
        actorLabel: "Canaan Preserve",
      }),
    ).rejects.toThrow(/already/);

    const adminReady = await seedEngagement("Admin Letter LLC", "admin-letter@buyer.example", "executed");
    await assignEngagementFirm({ engagementId: adminReady!.id, firmId: firmA.id });
    const adminIssued = await issueReservationLetter({
      engagementId: adminReady!.id,
      actorKind: "admin",
      actorLabel: "Canaan Preserve",
    });
    expect(adminIssued.engagement.reservationLetter.status).toBe("sent");

    const race = await seedEngagement("Race Letter LLC", "race-letter@buyer.example", "executed");
    await assignEngagementFirm({ engagementId: race!.id, firmId: firmA.id });
    const results = await Promise.allSettled([
      issueReservationLetter({
        engagementId: race!.id,
        actorKind: "firm",
        actorLabel: userA.name,
        firmEmail: userA.email,
      }),
      issueReservationLetter({
        engagementId: race!.id,
        actorKind: "admin",
        actorLabel: "Canaan Preserve",
      }),
    ]);
    expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((row) => row.status === "rejected")).toHaveLength(1);
  });

  it("counts only letter-issued engagements toward capacity", async () => {
    const issued = await seedEngagement("Issued Buyer LLC", "issued@buyer.example");
    const waiting = await seedEngagement("Waiting Buyer LLC", "waiting@buyer.example");
    const firm = await addFirm({ name: "Capacity Firm" });
    await assignEngagementFirm({ engagementId: issued!.id, firmId: firm.id });
    await assignEngagementFirm({ engagementId: waiting!.id, firmId: firm.id });
    expect(await letterIssuedCapacity()).toBe(0);
    await issueReservationLetter({
      engagementId: issued!.id,
      actorKind: "admin",
      actorLabel: "Canaan Preserve",
    });
    expect(await letterIssuedCapacity()).toBe(4);
  });

  it("migrates #82 agents into review firms without guessing across firms", async () => {
    process.env.FIRMS_ENABLED = "false";
    const engagement = await seedEngagement("Shared Buyer LLC", "shared@buyer.example");
    const agentA = await addAgent({ name: "Agent A", email: "a-migrate@example.com" });
    const agentB = await addAgent({ name: "Agent B", email: "b-migrate@example.com" });
    await addPermit({ engagementId: engagement!.id, permitNumber: "GT-A", agentId: agentA.id });
    await addPermit({ engagementId: engagement!.id, permitNumber: "GT-B", agentId: agentB.id });
    process.env.FIRMS_ENABLED = "true";
    await migrateAgentsIntoFirms();
    const store = await getAgentStore();
    const firms = await getFirmStore();
    const movedA = await store.getAgent(agentA.id);
    const movedB = await store.getAgent(agentB.id);
    expect(movedA?.firmId).toBeTruthy();
    expect(movedB?.firmId).toBeTruthy();
    expect(movedA?.firmId).not.toBe(movedB?.firmId);
    expect((await firms.getFirm(movedA!.firmId!))?.needsReview).toBe(true);
    expect((await firms.getAssignment(engagement!.id))?.firmId ?? null).toBeNull();
    expect(await firms.listAssignmentAudit(engagement!.id)).toEqual([]);
  });

  it("records a suggestion for a one-firm engagement and never assigns it during migration", async () => {
    process.env.FIRMS_ENABLED = "false";
    const engagement = await seedEngagement("Solo Buyer LLC", "solo@buyer.example");
    const agent = await addAgent({ name: "Solo Agent", email: "solo-migrate@example.com" });
    await addPermit({ engagementId: engagement!.id, permitNumber: "GT-SOLO", agentId: agent.id });
    process.env.FIRMS_ENABLED = "true";
    await migrateAgentsIntoFirms();
    const firms = await getFirmStore();
    expect((await firms.getAssignment(engagement!.id))?.firmId ?? null).toBeNull();
    const suggestion = await firms.getSuggestion(engagement!.id);
    expect(suggestion?.firmId).toBe((await (await getAgentStore()).getAgent(agent.id))?.firmId);
    expect(suggestion?.reason).toMatch(/login now in this firm/);
    await confirmSuggestedFirm(engagement!.id, suggestion!.firmId);
    expect((await firms.getAssignment(engagement!.id))?.firmId).toBe(suggestion?.firmId);
  });

  it("confirms a live company-name suggestion and refuses a stale or already assigned confirm", async () => {
    await migrateAgentsIntoFirms();
    const firm = await addFirm({ name: "Ridge Permitting" });
    const engagement = await seedEngagement("Live Suggest LLC", "live-suggest@buyer.example");
    expect(await (await getFirmStore()).getSuggestion(engagement!.id)).toBeNull();
    await confirmSuggestedFirm(engagement!.id, firm.id);
    expect((await (await getFirmStore()).getAssignment(engagement!.id))?.firmId).toBe(firm.id);
    await expect(confirmSuggestedFirm(engagement!.id, firm.id)).rejects.toThrow(/already has a firm/);
    const other = await seedEngagement("Wrong Suggest LLC", "wrong-suggest@buyer.example");
    await expect(confirmSuggestedFirm(other!.id, "not-the-suggestion")).rejects.toThrow(/suggested firm changed/);
  });

  it("backfills an issue row for a letter sent before tracking and lets the firm download it", async () => {
    const engagement = await seedEngagement("Old Letter LLC", "old-letter@buyer.example", "executed");
    const firm = await addFirm({ name: "Old Letter Firm" });
    const user = await addFirmUser({ firmId: firm.id, name: "Ora", email: "ora-letter@example.com" });
    await assignEngagementFirm({ engagementId: engagement!.id, firmId: firm.id });
    const drafted = await persistReservationLetter(engagement!, "seller_sign");
    await saveEngagement({
      ...drafted,
      reservationLetter: {
        ...drafted.reservationLetter,
        status: "sent",
        sentAt: "2026-12-01T15:00:00.000Z",
      },
    });
    expect(await (await getFirmStore()).getLetterIssue(engagement!.id)).toBeNull();
    await signIn(user.email);
    const allowed = await downloadLetter(new Request(`http://localhost/api/engagements/${engagement!.id}/letter`), {
      params: Promise.resolve({ id: engagement!.id }),
    });
    expect(allowed.status).toBe(200);
    const issue = await (await getFirmStore()).getLetterIssue(engagement!.id);
    expect(issue?.issuedAt).toBe("2026-12-01T15:00:00.000Z");
    expect(issue?.issuedByKind).toBe("before_tracking");
    expect(issue?.issuedByLabel).toBe("before tracking");
    const page = renderToStaticMarkup(await FirmEngagementPage({ params: Promise.resolve({ id: engagement!.id }) }));
    expect(page).toContain("Download letter");
    expect(page).toContain("before tracking");
  });

  it("returns 401 for an agent letter download when firms are off", async () => {
    process.env.FIRMS_ENABLED = "false";
    const engagement = await seedEngagement("Flag Letter LLC", "flag-letter@buyer.example");
    const agent = await addAgent({ name: "Flag Agent", email: "flag-letter@agent.example" });
    await addPermit({ engagementId: engagement!.id, permitNumber: "GT-FLAG-L", agentId: agent.id });
    await signIn(agent.email);
    const response = await downloadLetter(new Request(`http://localhost/api/engagements/${engagement!.id}/letter`), {
      params: Promise.resolve({ id: engagement!.id }),
    });
    expect(response.status).toBe(401);
  });

  it("puts an agent added after the one-time move into a Needs review firm so they can sign in", async () => {
    await migrateAgentsIntoFirms();
    const agent = await addAgent({ name: "Riley Example", email: "riley-later@example.com" });
    expect(agent.firmId).toBeTruthy();
    const firm = await (await getFirmStore()).getFirm(agent.firmId!);
    expect(firm?.name).toBe("Riley Example");
    expect(firm?.needsReview).toBe(true);
    const link = await requestAgentSignInLink(agent.email, undefined, { send: false });
    expect(link.token).toBeTruthy();
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    await expect(AdminAgentsPage()).rejects.toThrow(/redirect:\/admin\/firms/);
    const firmsHtml = renderToStaticMarkup(await AdminFirmsPage());
    expect(firmsHtml).toContain("Riley Example · active · Needs review");
    expect(firmsHtml).not.toContain("Needs review: Riley Example");
    expect(firmsHtml).toContain("The firm&#x27;s FWC authorized-agent permit numbers (GTA-…). Not donor permits (GTC/GTL).");
  });

  it("lets a #82 agent sign in after firms turn on, before any admin page runs migration", async () => {
    process.env.FIRMS_ENABLED = "false";
    const agent = await addAgent({ name: "Casey Nguyen", email: "casey-signin@example.com" });
    expect(agent.firmId).toBeNull();
    process.env.FIRMS_ENABLED = "true";
    const link = await requestAgentSignInLink(agent.email, undefined, { send: false });
    expect(link.token).toBeTruthy();
    const session = await consumeLoginToken(link.token!);
    const live = await readAgentSession(session.sessionToken);
    expect(live?.email).toBe(agent.email);
    expect(live?.permits).toEqual([]);
    const moved = await (await getAgentStore()).getAgent(agent.id);
    expect(moved?.firmId).toBeTruthy();
    expect((await (await getFirmStore()).getFirm(moved!.firmId!))?.needsReview).toBe(true);
  });

  it("blocks a firm user from downloading an awaiting_send letter", async () => {
    const engagement = await seedEngagement("Draft Letter LLC", "draft-letter@buyer.example", "accepted");
    const firm = await addFirm({ name: "Draft Letter Firm" });
    const user = await addFirmUser({ firmId: firm.id, name: "Dana", email: "dana-letter@example.com" });
    await assignEngagementFirm({ engagementId: engagement!.id, firmId: firm.id });
    const drafted = await persistReservationLetter(engagement!, "accept");
    await saveEngagement(drafted);
    expect(drafted.reservationLetter.status).toBe("awaiting_send");
    expect(drafted.reservationLetter.storedName).toBeTruthy();
    await signIn(user.email);
    const blocked = await downloadLetter(new Request(`http://localhost/api/engagements/${engagement!.id}/letter`), {
      params: Promise.resolve({ id: engagement!.id }),
    });
    expect([403, 404]).toContain(blocked.status);
  });

  it("keeps a letter claim until send finishes and lets only admin check a stuck send", async () => {
    const engagement = await seedEngagement("Stuck Letter LLC", "stuck-letter@buyer.example", "executed");
    const firm = await addFirm({ name: "Stuck Firm" });
    const user = await addFirmUser({ firmId: firm.id, name: "Stu", email: "stu-letter@example.com" });
    await assignEngagementFirm({ engagementId: engagement!.id, firmId: firm.id });
    const store = await getFirmStore();
    const claimed = await store.claimLetterIssue(engagement!.id, "owner-1", Date.now() - 11 * 60 * 1000);
    expect(claimed).toBe("claimed");
    expect(await store.claimLetterIssue(engagement!.id, "owner-2", Date.now())).toBe("busy");
    expect(await letterSendMayBeStuck(engagement!.id, store)).toBe(true);
    await expect(
      issueReservationLetter({
        engagementId: engagement!.id,
        actorKind: "firm",
        actorLabel: user.name,
        firmEmail: user.email,
      }),
    ).rejects.toThrow(/already being issued/);
    const retried = await checkAndRetryLetterIssue({ engagementId: engagement!.id });
    expect(retried.retried).toBe(true);
    expect((await store.getLetterIssue(engagement!.id))?.issuedAt).toBeTruthy();
  });

  it("keeps commission, payouts, and firm admin pages closed to firm users", async () => {
    const firm = await addFirm({ name: "Admin Only Firm" });
    const user = await addFirmUser({ firmId: firm.id, name: "Pat", email: "pat@firm.example" });
    await signIn(user.email);
    await expect(AdminFirmsPage()).rejects.toThrow(/redirect:\/admin\/login/);
    const form = new FormData();
    form.set("name", "Nope");
    await expect(addAdminFirm({}, form)).rejects.toThrow(/redirect:\/admin\/login/);
    await expect(recordAdminCommissionPayout(firm.id, {}, form)).rejects.toThrow(/redirect:\/admin\/login/);
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const deal = await seedEngagement("Payout Buyer LLC", "payout-buyer@example.com");
    await assignEngagementFirm({ engagementId: deal!.id, firmId: firm.id });
    const deliveries = await getAgentStore();
    await deliveries.insertDelivery({
      id: "del-inv-1",
      engagementId: deal!.id,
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
      submitNonce: "del-inv-1",
      invoiceRequestId: "del-inv-1",
      invoiceStatus: "created",
      invoiceId: "INV-1",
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
    });
    await deliveries.insertDelivery({
      id: "del-inv-2",
      engagementId: deal!.id,
      permitId: "permit-1",
      permitNumber: "GTX-99-10001A",
      deliveryDate: "2026-02-03",
      adults: 1,
      juveniles: 0,
      note: null,
      submittedByEmail: "agent@example.test",
      submittedByName: "Pat Example",
      submittedAt: "2026-02-03T15:00:00.000Z",
      status: "submitted",
      adultRate: 6000,
      juvenileRate: 3000,
      adultAmount: 6000,
      juvenileAmount: 0,
      totalAmount: 6000,
      submitNonce: "del-inv-2",
      invoiceRequestId: "del-inv-2",
      invoiceStatus: "created",
      invoiceId: "INV-2",
      invoiceDocNumber: "1002",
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
    });
    const payout = await recordCommissionPayout({
      firmId: firm.id,
      amount: "125.50",
      paidDate: "2026-03-01",
      reference: "CHK-100",
      note: "March",
      invoiceIds: "INV-1, INV-2",
    });
    expect(payout.invoiceIds).toEqual(["INV-1", "INV-2"]);
    expect(payout.amountCents).toBe(12550);
    const listed = await (await getFirmStore()).listPayouts(firm.id);
    expect(listed[0]?.invoiceIds).toEqual(["INV-1", "INV-2"]);
  });

  it("records a payout only through admin and links the invoice ids", async () => {
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const firm = await addFirm({ name: "Payout Firm" });
    const deal = await seedEngagement("Admin Payout Buyer LLC", "admin-payout@example.com");
    await assignEngagementFirm({ engagementId: deal!.id, firmId: firm.id });
    await (await getAgentStore()).insertDelivery({
      id: "del-qb-9",
      engagementId: deal!.id,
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
      submitNonce: "del-qb-9",
      invoiceRequestId: "del-qb-9",
      invoiceStatus: "created",
      invoiceId: "QB-9",
      invoiceDocNumber: "1009",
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
    });
    const form = new FormData();
    form.set("amount", "80");
    form.set("paidDate", "2026-04-02");
    form.set("invoiceIds", "QB-9");
    form.set("reference", "REF-9");
    await expect(recordAdminCommissionPayout(firm.id, {}, form)).rejects.toThrow(/redirect:\/admin\/firms\//);
    const payouts = await (await getFirmStore()).listPayouts(firm.id);
    expect(payouts[0]?.invoiceIds).toEqual(["QB-9"]);
  });

  it("behaves like #82 when the firms flag is off", async () => {
    process.env.FIRMS_ENABLED = "false";
    expect(firmsEnabled()).toBe(false);
    await expect(FirmEngagementsPage()).rejects.toThrow("notFound");
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    await expect(AdminFirmsPage()).rejects.toThrow("notFound");
    const engagement = await seedEngagement("Flag Buyer LLC", "flag@buyer.example");
    const agent = await addAgent({ name: "Flag Agent", email: "flag@agent.example" });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GT-FLAG",
      agentId: agent.id,
    });
    const session = await signIn(agent.email);
    const live = await readAgentSession(session);
    expect(live?.permits.map((row) => row.id)).toEqual([permit.id]);
  });

  it("applies migration 0007 in every order and on a re-run", async () => {
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require("node:sqlite") as {
      DatabaseSync: new (path: string) => {
        exec(sql: string): void;
        prepare(sql: string): {
          get(...args: unknown[]): Record<string, unknown> | undefined;
          all(...args: unknown[]): Record<string, unknown>[];
          run(...args: unknown[]): { changes: number | bigint };
        };
      };
    };

    function applySqlFile(db: InstanceType<typeof DatabaseSync>, file: string) {
      const sql = readFileSync(file, "utf8");
      for (const statement of sql
        .split(";")
        .map((part) => part.replace(/--.*$/gm, "").trim())
        .filter(Boolean)) {
        db.prepare(statement).run();
      }
    }

    function sqliteD1(db: InstanceType<typeof DatabaseSync>) {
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

    function assertFirmsSchema(db: InstanceType<typeof DatabaseSync>) {
      const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>;
      const names = tables.map((row) => row.name);
      expect(names).toContain("firms");
      expect(names).toContain("agent_firm_memberships");
      expect(names).toContain("engagement_firm_suggestions");
      expect(names).toContain("firm_migration_state");
      const columns = db.prepare(`PRAGMA table_info(agents)`).all() as Array<{ name: string }>;
      expect(columns.some((column) => column.name === "firm_id")).toBe(false);
    }

    const files = [
      "migrations/0001_create_engagements.sql",
      "migrations/0002_security_state.sql",
      "migrations/0003_intake_drafts.sql",
      "migrations/0004_docusign_missing_envelopes.sql",
      "migrations/0005_agent_portal.sql",
      "migrations/0006_fwc_match.sql",
      "migrations/0007_agent_firms.sql",
    ];

    const fresh = new DatabaseSync(":memory:");
    for (const file of files) {
      applySqlFile(fresh, file);
    }
    applySqlFile(fresh, "migrations/0007_agent_firms.sql");
    assertFirmsSchema(fresh);

    const main = new DatabaseSync(":memory:");
    for (const file of files.slice(0, 4)) {
      applySqlFile(main, file);
    }
    applySqlFile(main, "migrations/0007_agent_firms.sql");
    applySqlFile(main, "migrations/0005_agent_portal.sql");
    applySqlFile(main, "migrations/0006_fwc_match.sql");
    applySqlFile(main, "migrations/0007_agent_firms.sql");
    assertFirmsSchema(main);

    const from82 = new DatabaseSync(":memory:");
    for (const file of files.slice(0, 6)) {
      applySqlFile(from82, file);
    }
    applySqlFile(from82, "migrations/0007_agent_firms.sql");
    applySqlFile(from82, "migrations/0007_agent_firms.sql");
    assertFirmsSchema(from82);

    process.env.FIRMS_ENABLED = "false";
    const runtimeFirst = new DatabaseSync(":memory:");
    for (const file of files.slice(0, 6)) {
      applySqlFile(runtimeFirst, file);
    }
    const runtimeStore = createD1AgentStore(sqliteD1(runtimeFirst));
    await runtimeStore.listAgents();
    const before = runtimeFirst.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'firms'`).get();
    expect(before).toBeUndefined();
    process.env.FIRMS_ENABLED = "true";
    process.env.QBO_SETUP_ENABLED = "true";
    process.env.AGENT_PORTAL_ENABLED = "true";
    await runtimeStore.listAgents();
    applySqlFile(runtimeFirst, "migrations/0007_agent_firms.sql");
    applySqlFile(runtimeFirst, "migrations/0007_agent_firms.sql");
    assertFirmsSchema(runtimeFirst);

    const runtimeOnly = new DatabaseSync(":memory:");
    applySqlFile(runtimeOnly, "migrations/0005_agent_portal.sql");
    for (const sql of AGENT_FIRMS_SCHEMA) {
      runtimeOnly.prepare(sql).run();
    }
    applySqlFile(runtimeOnly, "migrations/0007_agent_firms.sql");
    assertFirmsSchema(runtimeOnly);
  });
});
