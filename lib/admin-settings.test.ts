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
    delete: (name: string) => {
      cookieJar.delete(name);
    },
  }),
  headers: async () => ({
    get: (name: string) => {
      if (name === "user-agent") return "Mozilla/5.0 Chrome/120.0";
      if (name === "cf-ipcountry") return "US";
      return null;
    },
  }),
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
import { updateIntake } from "@/app/actions/engagements";
import AdminSettingsPage from "@/app/admin/settings/page";
import AdminSessionsPage from "@/app/admin/sessions/page";
import { logoutAdmin, overridePerGtRate } from "@/app/actions/admin";
import { ADMIN_COOKIE, createAdminSession, verifyAdminSession } from "./auth";
import { publicIntakeFields, intakeSchema } from "./validation";
import { applyEngagementRates } from "./admin/rate-snapshots";
import { saveEngagement as saveEngagementRecord, updateEngagement } from "./store";
import { currentAdminSessionVersion, resetSecurityStateForTests } from "./security-state";
import { engagementRates } from "./agent/rates";
import { addFirm, addFirmUser, assignEngagementFirm } from "./agent/firms";
import { addPermit, submitDelivery } from "./agent/service";
import { resetFirmStoreForTests } from "./agent/firm-store";
import { resetAgentStoreForTests, getAgentStore } from "./agent/store";
import { capacityTotals, siteCapacityTotal } from "./admin/capacity";
import { parseNotifyEmailList } from "./admin/emails";
import { editEngagementDetails } from "./admin/edit-engagement";
import { cancelOrCloseEngagement, unhideEngagement } from "./admin/lifecycle";
import { AMENDMENT_NEEDED, SEND_IN_PROGRESS, SEND_TAKEN_OVER, termsAreLocked } from "./admin/lock";
import { clearDocuSignSendClaim } from "./docusign-send";
import { persistDocuSignSendResult } from "./docusign-merge";
import {
  decideRateProposal,
  firmCanSeeProposal,
  loadFirmProposalView,
  proposeFirmRates,
} from "./admin/proposals";
import {
  backfillEngagementRateSnapshots,
  snapshotRatesAtIntake,
} from "./admin/rate-snapshots";
import {
  loadAdminSettings,
  loadDefaultRates,
  loadNotificationEmails,
  loadSiteCapacityTotal,
  saveCapacitySetting,
  saveDefaultRateSettings,
  saveNotificationEmailSetting,
} from "./admin/settings";
import {
  createD1AdminSettingsStore,
  getAdminSettingsStore,
  resetAdminSettingsStoreForTests,
} from "./admin/settings-store";
import { ADMIN_SETTINGS_SCHEMA } from "./admin/settings-schema";
import {
  listActiveAdminSessions,
  revokeAdminSession,
  revokeOtherAdminSessions,
} from "./admin/sessions";
import { resetAdminStoreForTests } from "./admin/store";
import {
  extractDocxPlainText,
  generatePopulatedAgreement,
} from "./agreement-populate";
import { resetStoreCache } from "./storage/resolve";
import { createEngagementRecord, getEngagement, saveEngagement } from "./store";
import { emptyReservationLetter, type IntakeFields } from "./types";
import { resetFwcStoreForTests } from "./fwc/store";
import { resetDraftStoreForTests } from "./intake-drafts";
import { resetQboMockState } from "./qbo/mock";
import { applyDocuSignSent } from "./engagement";
import { newEngagementRecipients, resolveNewEngagementRecipients } from "./notify";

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
  juvenileRate: 3000,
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

async function signIn() {
  cookieJar.set(ADMIN_COOKIE, await createAdminSession());
}

async function seedEngagement(overrides: Record<string, unknown> = {}) {
  const created = await createEngagementRecord(intake);
  await snapshotRatesAtIntake(created);
  const stored = (await getEngagement(created.id))!;
  const next = {
    ...stored,
    status: "pending_review" as const,
    submittedAt: "2026-01-15T15:00:00.000Z",
    effectiveDate: "2026-01-15",
    ...overrides,
  };
  await saveEngagement(next);
  return (await getEngagement(created.id))!;
}

beforeEach(() => {
  cookieJar.clear();
  process.env.STORAGE_ADAPTER = "file";
  process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-settings-"));
  process.env.QBO_SETUP_ENABLED = "true";
  process.env.AGENT_PORTAL_ENABLED = "true";
  process.env.FIRMS_ENABLED = "true";
  process.env.ADMIN_OVERSIGHT_ENABLED = "true";
  process.env.QBO_ENVIRONMENT = "mock";
  process.env.ADMIN_SESSION_SECRET = "canaan-preserve-dev-session-secret";
  resetStoreCache();
  resetAgentStoreForTests();
  resetFwcStoreForTests();
  resetAdminStoreForTests();
  resetAdminSettingsStoreForTests();
  resetDraftStoreForTests();
  resetFirmStoreForTests();
  resetQboMockState();
});

afterEach(() => {
  cookieJar.clear();
});

describe("admin settings and changes", () => {
  it("does not apply a default rate change to existing engagements", async () => {
    const existing = await seedEngagement();
    await saveDefaultRateSettings({ adultRate: 5500, juvenileRate: 2500 });
    const unchanged = await getEngagement(existing.id);
    expect(engagementRates(unchanged!)).toEqual({ adultRate: 6000, juvenileRate: 3000 });
    const created = await createEngagementRecord({
      ...intake,
      perGtRate: (await loadDefaultRates()).adultRate,
      juvenileRate: (await loadDefaultRates()).juvenileRate,
    });
    await snapshotRatesAtIntake(created);
    expect(engagementRates((await getEngagement(created.id))!)).toEqual({
      adultRate: 5500,
      juvenileRate: 2500,
    });
  });

  it("snapshots rates at intake, backfills older records, and keeps rates on a buyer edit", async () => {
    const created = await createEngagementRecord({ ...intake, juvenileRate: undefined });
    await saveEngagement({
      ...created,
      status: "changes_requested",
      intake: { ...created.intake, perGtRate: 6200, juvenileRate: undefined },
    });
    await backfillEngagementRateSnapshots();
    const backfilled = await getEngagement(created.id);
    expect(backfilled?.intake.perGtRate).toBe(6200);
    expect(backfilled?.intake.juvenileRate).toBe(3000);
    expect((await (await getAdminSettingsStore()).getRateSnapshot(created.id))?.adultRate).toBe(6200);

    const form = new FormData();
    for (const [key, value] of Object.entries({
      buyerLegalName: "Edited Buyer LLC",
      buyerAttention: intake.buyerAttention,
      buyerTitle: intake.buyerTitle,
      buyerEmail: intake.buyerEmail,
      buyerStreet: intake.buyerStreet,
      buyerCity: intake.buyerCity,
      buyerState: intake.buyerState,
      buyerPostalCode: intake.buyerPostalCode,
      buyerPhone: intake.buyerPhone,
      tortoiseCount: String(intake.tortoiseCount),
      relocationCounty: intake.relocationCounty,
      authorizedAgentName: intake.authorizedAgentName,
      authorizedAgentCompany: intake.authorizedAgentCompany,
      donorCompanyAffiliation: intake.donorCompanyAffiliation,
      donorSiteName: intake.donorSiteName,
      donorSiteDescription: intake.donorSiteDescription,
      buyerWitnessName: intake.buyerWitnessName,
      buyerWitnessEmail: intake.buyerWitnessEmail,
    })) {
      form.set(key, value);
    }
    await expect(updateIntake(created.id, {}, form)).rejects.toThrow(/redirect:/);
    const edited = await getEngagement(created.id);
    expect(edited?.intake.buyerLegalName).toBe("Edited Buyer LLC");
    expect(edited?.intake.perGtRate).toBe(6200);
    expect(edited?.intake.juvenileRate).toBe(3000);
  });

  it("uses the juvenile snapshot at delivery", async () => {
    const engagement = await seedEngagement({
      status: "executed",
      executedAt: "2026-01-20T00:00:00.000Z",
      intake: { ...intake, juvenileRate: 2800, perGtRate: 6100 },
    });
    await snapshotRatesAtIntake(engagement);
    await saveDefaultRateSettings({ adultRate: 7000, juvenileRate: 4000 });
    const firm = await addFirm({ name: "Delivery Firm" });
    const user = await addFirmUser({
      firmId: firm.id,
      name: "Dana Agent",
      email: "dana@delivery.example",
    });
    await assignEngagementFirm({ engagementId: engagement.id, firmId: firm.id });
    const permit = await addPermit({
      engagementId: engagement.id,
      permitNumber: "GT-DEL-1",
    });
    const delivery = await submitDelivery({
      email: user.email,
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 2,
      submitNonce: "nonce-juvenile-snap",
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    expect(delivery.adultRate).toBe(6100);
    expect(delivery.juvenileRate).toBe(2800);
  });

  it("keeps adult and total amounts when the juvenile fee changes", async () => {
    const cases = [
      { count: 1, adult: 3000, juvenile: 3000, adultPhrase: "three thousand dollars ($3,000.00)", totalPhrase: "three thousand dollars ($3,000.00)" },
      { count: 3, adult: 1000, juvenile: 3000, adultPhrase: "one thousand dollars ($1,000.00)", totalPhrase: "three thousand dollars ($3,000.00)" },
      { count: 5, adult: 600, juvenile: 3000, adultPhrase: "six hundred dollars ($600.00)", totalPhrase: "three thousand dollars ($3,000.00)" },
      { count: 1, adult: 3000, juvenile: 3500, adultPhrase: "three thousand dollars ($3,000.00)", totalPhrase: "three thousand dollars ($3,000.00)" },
      { count: 1, adult: 3000, juvenile: 2500, adultPhrase: "three thousand dollars ($3,000.00)", totalPhrase: "three thousand dollars ($3,000.00)" },
    ];
    for (const row of cases) {
      const engagement = await seedEngagement({
        intake: { ...intake, tortoiseCount: row.count, perGtRate: row.adult, juvenileRate: row.juvenile },
      });
      const text = extractDocxPlainText((await generatePopulatedAgreement(engagement)).bytes);
      expect(text).toContain(row.adultPhrase);
      expect(text).toContain(row.totalPhrase);
      expect(text).toContain(`$${row.juvenile.toLocaleString("en-US")} for each Juvenile`);
      expect(text).not.toContain("three thousand dollars ($2,500.00)");
      expect(text).not.toContain("three thousand dollars ($3,500.00)");
    }
  });

  it("writes override adult and juvenile rates into the Word agreement body", async () => {
    const engagement = await seedEngagement({
      intake: { ...intake, perGtRate: 5500, juvenileRate: 2500, tortoiseCount: 10 },
    });
    const populated = await generatePopulatedAgreement(engagement);
    const text = extractDocxPlainText(populated.bytes);
    expect(text).toContain("five thousand five hundred dollars ($5,500.00)");
    expect(text).toContain("$2,500");
    expect(text).not.toContain("six thousand dollars ($6,000.00)");
    expect(text).not.toContain("$3,000");
    expect(text).toContain("fifty-five thousand dollars ($55,000.00)");
  });

  it("keeps an approved rate when a DocuSign send finishes from a stale copy", async () => {
    const engagement = await seedEngagement();
    const stale = { ...engagement };
    await applyEngagementRates(engagement.id, { adultRate: 5400, juvenileRate: 2700 }, "proposal");
    const sent = applyDocuSignSent(stale, "env-race-rate", "sent", "stub");
    await updateEngagement(engagement.id, (current) => ({
      ...current,
      docusign: sent.docusign,
    }));
    const after = await getEngagement(engagement.id);
    expect(after?.intake.perGtRate).toBe(5400);
    expect(after?.intake.juvenileRate).toBe(2700);
    expect(after?.docusign.envelopeId).toBe("env-race-rate");
    const text = extractDocxPlainText((await generatePopulatedAgreement(after!)).bytes);
    expect(text).toContain("five thousand four hundred dollars ($5,400.00)");
    expect(text).not.toContain("six thousand dollars ($6,000.00)");
  });

  it("keeps the envelope when two saves share a frozen clock", async () => {
    const engagement = await seedEngagement();
    const store = await (await import("./storage/resolve")).getStore();
    const first = await getEngagement(engagement.id);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    const sent = applyDocuSignSent(first!, "env-frozen", "sent", "stub");
    const savedSend = await store.saveEngagementIfUnchanged(sent, first!.revision ?? 0);
    expect(savedSend?.docusign.envelopeId).toBe("env-frozen");
    const staleRateWrite = await store.saveEngagementIfUnchanged(
      {
        ...first!,
        intake: { ...first!.intake, perGtRate: 5000, juvenileRate: 2500 },
      },
      first!.revision ?? 0,
    );
    vi.useRealTimers();
    expect(staleRateWrite).toBeNull();
    const after = await getEngagement(engagement.id);
    expect(after?.docusign.envelopeId).toBe("env-frozen");
    expect(after?.intake.perGtRate).toBe(6000);
    expect(after?.revision).toBe((first!.revision ?? 0) + 1);
    const again = await getEngagement(engagement.id);
    await saveEngagement({ ...again!, intake: { ...again!.intake, buyerPhone: "813-555-0199" } });
    const bumped = await getEngagement(engagement.id);
    expect(bumped?.revision).toBe((after?.revision ?? 0) + 1);
  });

  it("refuses a rate change while DocuSign send is in progress", async () => {
    const engagement = await seedEngagement();
    await saveEngagement({
      ...engagement,
      docusignSendStartedAt: new Date().toISOString(),
    });
    await expect(
      applyEngagementRates(engagement.id, { adultRate: 5000, juvenileRate: 2500 }, "proposal"),
    ).rejects.toThrow("DocuSign send in progress, try again in a minute");
    const after = await getEngagement(engagement.id);
    expect(after?.intake.perGtRate).toBe(6000);
    expect(after?.intake.juvenileRate).toBe(3000);
  });

  it("allows a rate change after a stale send marker", async () => {
    const engagement = await seedEngagement();
    await saveEngagement({
      ...engagement,
      docusignSendStartedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString(),
    });
    await applyEngagementRates(engagement.id, { adultRate: 5000, juvenileRate: 2500 }, "proposal");
    const after = await getEngagement(engagement.id);
    expect(after?.intake.perGtRate).toBe(5000);
    expect(after?.intake.juvenileRate).toBe(2500);
  });

  it("does not let backfill revert an approved rate", async () => {
    const engagement = await seedEngagement();
    await applyEngagementRates(engagement.id, { adultRate: 5400, juvenileRate: 2700 }, "proposal");
    const { backfillEngagementRateSnapshots } = await import("./admin/rate-snapshots");
    await backfillEngagementRateSnapshots();
    const after = await getEngagement(engagement.id);
    expect(after?.intake.perGtRate).toBe(5400);
    expect(after?.intake.juvenileRate).toBe(2700);
  });

  it("does not write a snapshot when a rate approval is refused", async () => {
    const engagement = await seedEngagement();
    const before = await (await getAdminSettingsStore()).getRateSnapshot(engagement.id);
    await saveEngagement(applyDocuSignSent(engagement, "env-refuse", "sent", "stub"));
    await expect(
      applyEngagementRates(engagement.id, { adultRate: 5000, juvenileRate: 2500 }, "proposal"),
    ).rejects.toThrow(AMENDMENT_NEEDED);
    const after = await (await getAdminSettingsStore()).getRateSnapshot(engagement.id);
    expect(after?.adultRate).toBe(before?.adultRate);
    expect(after?.juvenileRate).toBe(before?.juvenileRate);
    expect((await getEngagement(engagement.id))?.intake.perGtRate).toBe(6000);
  });

  it("lets only the send owner clear the marker and warns if a later send took over", async () => {
    const engagement = await seedEngagement();
    await saveEngagement({
      ...engagement,
      docusignSendStartedAt: new Date().toISOString(),
      docusignSendToken: "owner-token",
    });
    await clearDocuSignSendClaim(engagement.id, "other-token");
    expect((await getEngagement(engagement.id))?.docusignSendToken).toBe("owner-token");
    await clearDocuSignSendClaim(engagement.id, "owner-token");
    expect((await getEngagement(engagement.id))?.docusignSendToken).toBeNull();
    expect((await getEngagement(engagement.id))?.docusignSendStartedAt).toBeNull();

    await saveEngagement({
      ...(await getEngagement(engagement.id))!,
      docusignSendStartedAt: new Date().toISOString(),
      docusignSendToken: "new-token",
    });
    const late = applyDocuSignSent(engagement, "env-late", "sent", "stub");
    await persistDocuSignSendResult(engagement.id, {
      ...late,
      docusignSendToken: "old-token",
    });
    const after = await getEngagement(engagement.id);
    expect(after?.docusign.envelopeId).toBe("env-late");
    expect(after?.adminSendFlag).toBe(SEND_TAKEN_OVER);
    expect(after?.docusignSendToken).toBe("new-token");
  });

  it("tells admin to try again while a DocuSign send is in progress", async () => {
    await signIn();
    const engagement = await seedEngagement();
    const firm = await addFirm({ name: "Send Lock Firm" });
    const user = await addFirmUser({ firmId: firm.id, email: "sendlock@firm.example", name: "Lee" });
    await assignEngagementFirm({ engagementId: engagement.id, firmId: firm.id });
    const proposal = await proposeFirmRates({
      email: user.email,
      engagementId: engagement.id,
      adultRate: 5400,
      note: "Hold for send",
    });
    await saveEngagement({
      ...(await getEngagement(engagement.id))!,
      docusignSendStartedAt: new Date().toISOString(),
      docusignSendToken: "send-token",
    });
    await expect(
      decideRateProposal({
        proposalId: proposal.id,
        decision: "approved",
        reason: "Approve during send",
      }),
    ).rejects.toThrow(SEND_IN_PROGRESS);
    const form = new FormData();
    form.set("perGtRate", "5100");
    const override = await overridePerGtRate(engagement.id, {}, form);
    expect(override.error).toBe(SEND_IN_PROGRESS);
    expect((await getEngagement(engagement.id))?.intake.perGtRate).toBe(6000);
  });

  it("blocks a buyer edit while a DocuSign send is in progress", async () => {
    const created = await createEngagementRecord(intake);
    await saveEngagement({
      ...created,
      docusignSendStartedAt: new Date().toISOString(),
      docusignSendToken: "buyer-send",
    });
    const form = new FormData();
    for (const [key, value] of Object.entries({
      buyerLegalName: "Blocked Buyer LLC",
      buyerAttention: intake.buyerAttention,
      buyerTitle: intake.buyerTitle,
      buyerEmail: intake.buyerEmail,
      buyerStreet: intake.buyerStreet,
      buyerCity: intake.buyerCity,
      buyerState: intake.buyerState,
      buyerPostalCode: intake.buyerPostalCode,
      buyerPhone: intake.buyerPhone,
      tortoiseCount: String(intake.tortoiseCount),
      relocationCounty: intake.relocationCounty,
      authorizedAgentName: intake.authorizedAgentName,
      authorizedAgentCompany: intake.authorizedAgentCompany,
      donorCompanyAffiliation: intake.donorCompanyAffiliation,
      donorSiteName: intake.donorSiteName,
      donorSiteDescription: intake.donorSiteDescription,
      buyerWitnessName: intake.buyerWitnessName,
      buyerWitnessEmail: intake.buyerWitnessEmail,
    })) {
      form.set(key, value);
    }
    const result = await updateIntake(created.id, {}, form);
    expect(result.error).toBe(SEND_IN_PROGRESS);
    expect((await getEngagement(created.id))?.intake.buyerLegalName).toBe(intake.buyerLegalName);
  });

  it("does not unlock a sent deal when a stale rate write races the envelope save", async () => {
    const engagement = await seedEngagement();
    const stale = { ...engagement };
    const sent = applyDocuSignSent(engagement, "env-race-lock", "sent", "stub");
    await saveEngagementRecord(sent);
    await expect(
      applyEngagementRates(stale.id, { adultRate: 5100, juvenileRate: 2600 }, "proposal"),
    ).rejects.toThrow(AMENDMENT_NEEDED);
    const after = await getEngagement(engagement.id);
    expect(after?.docusign.envelopeId).toBe("env-race-lock");
    expect(after?.intake.perGtRate).toBe(6000);
  });

  it("locks rates and terms after DocuSign is sent", async () => {
    const engagement = await seedEngagement();
    const sent = applyDocuSignSent(engagement, "env-1", "sent", "stub");
    await saveEngagement(sent);
    expect(termsAreLocked(sent)).toBe(true);
    await expect(
      editEngagementDetails(sent.id, {
        ...intake,
        adultRate: 5000,
        juvenileRate: 2000,
      }),
    ).rejects.toThrow(AMENDMENT_NEEDED);
  });

  it("lets a firm propose rates only for its own engagements before DocuSign, with one open proposal", async () => {
    const engagement = await seedEngagement();
    const firmA = await addFirm({ name: "Alpha Firm" });
    const firmB = await addFirm({ name: "Beta Firm" });
    const userA = await addFirmUser({ firmId: firmA.id, name: "Ann Agent", email: "ann@alpha.example" });
    const userB = await addFirmUser({ firmId: firmB.id, name: "Bea Agent", email: "bea@beta.example" });
    await assignEngagementFirm({ engagementId: engagement.id, firmId: firmA.id });

    await expect(
      proposeFirmRates({
        email: userB.email,
        engagementId: engagement.id,
        adultRate: 5000,
        note: "Need a lower adult rate",
      }),
    ).rejects.toThrow(/Not found/);

    const proposal = await proposeFirmRates({
      email: userA.email,
      engagementId: engagement.id,
      adultRate: 5400,
      juvenileRate: 2700,
      note: "Buyer asked for a small reduction",
    });
    expect(proposal.status).toBe("open");
    await expect(
      proposeFirmRates({
        email: userA.email,
        engagementId: engagement.id,
        adultRate: 5300,
        note: "Second try",
      }),
    ).rejects.toThrow(/already has a rate proposal/);

    await expect(firmCanSeeProposal(userB.email, proposal.id)).rejects.toThrow(/Not found/);
    const view = await loadFirmProposalView(userA.email, engagement.id);
    expect(view.open?.id).toBe(proposal.id);

    const approved = await decideRateProposal({
      proposalId: proposal.id,
      decision: "approved",
      reason: "Approved for this contract only",
    });
    expect(approved.status).toBe("approved");
    expect(engagementRates((await getEngagement(engagement.id))!)).toEqual({
      adultRate: 5400,
      juvenileRate: 2700,
    });

    const other = await seedEngagement({ intake: { ...intake, buyerLegalName: "Other Buyer LLC" } });
    await assignEngagementFirm({ engagementId: other.id, firmId: firmA.id });
    const second = await proposeFirmRates({
      email: userA.email,
      engagementId: other.id,
      juvenileRate: 2600,
      note: "Juvenile only",
    });
    const rejected = await decideRateProposal({
      proposalId: second.id,
      decision: "rejected",
      reason: "Keep the current juvenile rate",
    });
    expect(rejected.status).toBe("rejected");
    expect(engagementRates((await getEngagement(other.id))!).juvenileRate).toBe(3000);

    const locked = await seedEngagement();
    await assignEngagementFirm({ engagementId: locked.id, firmId: firmA.id });
    await saveEngagement(applyDocuSignSent(locked, "env-2", "sent", "stub"));
    await expect(
      proposeFirmRates({
        email: userA.email,
        engagementId: locked.id,
        adultRate: 5000,
        note: "Too late",
      }),
    ).rejects.toThrow(AMENDMENT_NEEDED);
  });

  it("frees undelivered capacity when an engagement is cancelled", async () => {
    const engagement = await seedEngagement({
      status: "executed",
      reservationLetter: {
        ...emptyReservationLetter(),
        status: "sent",
        sentAt: "2026-01-21T15:00:00.000Z",
      },
    });
    const { getFirmStore } = await import("./agent/firm-store");
    const owner = crypto.randomUUID();
    await (await getFirmStore()).claimLetterIssue(engagement.id, owner, Date.now());
    await (await getFirmStore()).completeLetterIssue(engagement.id, owner, {
      issuedAt: "2026-01-21T15:00:00.000Z",
      issuedByKind: "admin",
      issuedById: null,
      issuedByLabel: "Canaan Preserve",
    });
    const store = await getAgentStore();
    await store.insertDelivery({
      id: "del-cancel",
      engagementId: engagement.id,
      permitId: "permit-1",
      permitNumber: "GT-1",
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
      submitNonce: "del-cancel",
      invoiceRequestId: "del-cancel",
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
    });
    const before = capacityTotals({
      engagements: [engagement],
      deliveries: await store.listAllDeliveries(),
      issuedIds: [engagement.id],
    });
    expect(before.reserved).toBe(8);
    await cancelOrCloseEngagement({
      engagementId: engagement.id,
      kind: "cancelled",
      reason: "Buyer withdrew",
    });
    const after = capacityTotals({
      engagements: [(await getEngagement(engagement.id))!],
      deliveries: await store.listAllDeliveries(),
      issuedIds: [engagement.id],
      cancelledIds: [engagement.id],
    });
    expect(after.reserved).toBe(0);
    expect(after.delivered).toBe(3);
    expect(after.remaining).toBe(siteCapacityTotal() - 3);
  });

  it("unhides a hidden engagement", async () => {
    const engagement = await seedEngagement({ archivedAt: "2026-02-01T00:00:00.000Z" });
    await unhideEngagement(engagement.id);
    expect((await getEngagement(engagement.id))?.archivedAt).toBeNull();
  });

  it("uses the capacity setting and never blocks when over capacity", async () => {
    await saveCapacitySetting(5);
    expect(await loadSiteCapacityTotal()).toBe(5);
    const engagement = await seedEngagement({
      status: "executed",
      intake: { ...intake, tortoiseCount: 8 },
    });
    const totals = capacityTotals({
      engagements: [engagement],
      deliveries: [],
      issuedIds: [engagement.id],
      totalCapacity: await loadSiteCapacityTotal(),
    });
    expect(totals.overCapacity).toBe(true);
    expect(totals.remainingNote).toMatch(/informational only/);
    const stillThere = await getEngagement(engagement.id);
    expect(stillThere?.status).toBe("executed");
  });

  it("validates notification emails and keeps the default mailbox", async () => {
    expect(parseNotifyEmailList("not-an-email").invalid).toEqual(["not-an-email"]);
    expect(parseNotifyEmailList("bad\u0000@example.test").invalid.length).toBe(1);
    expect(parseNotifyEmailList("ops@example.com").emails).toEqual(["ops@example.com"]);
    await expect(saveNotificationEmailSetting("bad-address")).rejects.toThrow(/not valid/);
    await expect(
      saveNotificationEmailSetting(
        Array.from({ length: 11 }, (_, index) => `person${index}@example.test`).join("\n"),
      ),
    ).rejects.toThrow(/10/);
    await saveNotificationEmailSetting("vpittman@beachparkcap.com\nmadeup@example.test");
    expect(await loadNotificationEmails()).toEqual([
      "vpittman@beachparkcap.com",
      "madeup@example.test",
    ]);
    expect(await resolveNewEngagementRecipients()).toEqual([
      "vpittman@beachparkcap.com",
      "madeup@example.test",
    ]);
  });

  it("rejects an old admin cookie while oversight is on and logout bumps the version", async () => {
    resetSecurityStateForTests();
    process.env.ADMIN_OVERSIGHT_ENABLED = "false";
    const oldCookie = await createAdminSession();
    expect(oldCookie.split(".")).toHaveLength(3);
    process.env.ADMIN_OVERSIGHT_ENABLED = "true";
    expect(await verifyAdminSession(oldCookie)).toBe(false);
    const before = await currentAdminSessionVersion();
    cookieJar.set(ADMIN_COOKIE, oldCookie);
    await expect(logoutAdmin()).rejects.toThrow(/redirect:\/admin\/login/);
    expect(await currentAdminSessionVersion()).toBe(before);
    expect(await verifyAdminSession(oldCookie)).toBe(false);
  });

  it("rejects rates above the per-tortoise limit", async () => {
    await expect(saveDefaultRateSettings({ adultRate: 100_001, juvenileRate: 3000 })).rejects.toThrow(/100,000/);
    const engagement = await seedEngagement();
    await expect(
      editEngagementDetails(engagement.id, { ...intake, adultRate: 100_001, juvenileRate: 3000 }),
    ).rejects.toThrow(/100,000/);
  });

  it("signs out one admin session and everywhere else", async () => {
    const first = await createAdminSession(undefined, {
      userAgent: "Mozilla/5.0 Chrome/120.0",
      ipRegion: "US",
    });
    const second = await createAdminSession(undefined, {
      userAgent: "Mozilla/5.0 Firefox/120.0",
      ipRegion: "US",
    });
    expect(await verifyAdminSession(first)).toBe(true);
    expect(await verifyAdminSession(second)).toBe(true);
    const sessions = await listActiveAdminSessions();
    expect(sessions.length).toBe(2);
    await revokeAdminSession(sessions.find((row) => row.userAgent?.includes("Firefox"))!.id);
    expect(await verifyAdminSession(second)).toBe(false);
    expect(await verifyAdminSession(first)).toBe(true);
    const third = await createAdminSession();
    const current = (await listActiveAdminSessions()).find((row) =>
      first.includes(row.id),
    );
    await revokeOtherAdminSessions(current!.id);
    expect(await verifyAdminSession(first)).toBe(true);
    expect(await verifyAdminSession(third)).toBe(false);
  });

  it("behaves like #83 when the oversight flag is off", async () => {
    process.env.ADMIN_OVERSIGHT_ENABLED = "false";
    expect(await loadAdminSettings()).toEqual({
      totalCapacity: 3000,
      defaultAdultRate: 6000,
      defaultJuvenileRate: 3000,
      notificationEmails: ["vpittman@beachparkcap.com"],
    });
    expect(await loadSiteCapacityTotal()).toBe(3000);
    expect(siteCapacityTotal()).toBe(3000);
    expect(newEngagementRecipients()).toEqual(["vpittman@beachparkcap.com"]);
    expect(await resolveNewEngagementRecipients()).toEqual(["vpittman@beachparkcap.com"]);
    const token = await createAdminSession();
    expect(token.split(".")).toHaveLength(3);
    const parsed = intakeSchema.safeParse({
      buyerLegalName: intake.buyerLegalName,
      buyerAttention: intake.buyerAttention,
      buyerTitle: intake.buyerTitle,
      buyerEmail: intake.buyerEmail,
      buyerStreet: intake.buyerStreet,
      buyerCity: intake.buyerCity,
      buyerState: intake.buyerState,
      buyerPostalCode: intake.buyerPostalCode,
      buyerPhone: intake.buyerPhone,
      tortoiseCount: String(intake.tortoiseCount),
      relocationCounty: intake.relocationCounty,
      authorizedAgentName: intake.authorizedAgentName,
      authorizedAgentCompany: intake.authorizedAgentCompany,
      donorCompanyAffiliation: intake.donorCompanyAffiliation,
      donorSiteName: intake.donorSiteName,
      donorSiteDescription: intake.donorSiteDescription,
      buyerWitnessName: intake.buyerWitnessName,
      buyerWitnessEmail: intake.buyerWitnessEmail,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(publicIntakeFields(parsed.data)).not.toHaveProperty("juvenileRate");
    }
    const source = readFileSync("app/actions/engagements.ts", "utf8");
    expect(source).toContain("if (!adminOversightEnabled())");
    expect(source).toContain("return createEngagementRecord(publicIntakeFields(parsed.data));");
    await signIn();
    await expect(AdminSettingsPage()).rejects.toThrow(/notFound/);
    await expect(AdminSessionsPage()).rejects.toThrow(/notFound/);
    await expect(saveCapacitySetting(10)).rejects.toThrow(/off/);
  });

  it("applies migration 0010 on fresh, main, and #83 databases, after runtime schema, and on re-run", async () => {
    const migration = readFileSync("migrations/0010_admin_settings.sql", "utf8");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS admin_settings");
    expect(migration).not.toMatch(/ALTER TABLE \w+ ADD COLUMN/);
    for (const sql of ADMIN_SETTINGS_SCHEMA) {
      expect(sql).toContain("IF NOT EXISTS");
    }

    async function apply(db: ReturnType<typeof sqliteD1>, files: string[]) {
      for (const file of files) {
        const sql = readFileSync(file, "utf8");
        for (const statement of sql
          .split(";")
          .map((part) => part.replace(/--.*$/gm, "").trim())
          .filter(Boolean)) {
          await db.prepare(statement).run();
        }
      }
    }

    const fresh = sqliteD1();
    await apply(fresh, ["migrations/0010_admin_settings.sql"]);
    const freshStore = createD1AdminSettingsStore(fresh);
    await freshStore.saveSetting({
      key: "total_capacity",
      value: "3000",
      updatedAt: "2026-01-01T00:00:00.000Z",
      updatedBy: "Van",
    });
    expect((await freshStore.getSetting("total_capacity"))?.value).toBe("3000");

    const mainDb = sqliteD1();
    await apply(mainDb, [
      "migrations/0001_create_engagements.sql",
      "migrations/0002_security_state.sql",
      "migrations/0003_intake_drafts.sql",
      "migrations/0004_docusign_missing_envelopes.sql",
    ]);
    await apply(mainDb, ["migrations/0010_admin_settings.sql"]);
    expect(await createD1AdminSettingsStore(mainDb).listSettings()).toEqual([
      expect.objectContaining({ key: "total_capacity" }),
    ].slice(0, 0));

    const pr83 = sqliteD1();
    for (const sql of ADMIN_SETTINGS_SCHEMA) {
      await pr83.prepare(sql).run();
    }
    await apply(pr83, [
      "migrations/0001_create_engagements.sql",
      "migrations/0002_security_state.sql",
      "migrations/0003_intake_drafts.sql",
      "migrations/0004_docusign_missing_envelopes.sql",
      "migrations/0005_agent_portal.sql",
      "migrations/0006_fwc_match.sql",
      "migrations/0007_agent_firms.sql",
      "migrations/0008_admin_oversight.sql",
      "migrations/0009_recipient_records.sql",
      "migrations/0010_admin_settings.sql",
    ]);
    await apply(pr83, ["migrations/0010_admin_settings.sql"]);
    const pr83Store = createD1AdminSettingsStore(pr83);
    await pr83Store.saveRateSnapshot({
      engagementId: "e1",
      adultRate: 6000,
      juvenileRate: 3000,
      snapshottedAt: "2026-01-01T00:00:00.000Z",
      source: "backfill",
    });
    expect((await pr83Store.getRateSnapshot("e1"))?.juvenileRate).toBe(3000);
  });
});
