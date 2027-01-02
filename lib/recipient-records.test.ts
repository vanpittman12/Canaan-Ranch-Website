import { vi } from "vitest";
import { strToU8, zipSync } from "fflate";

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
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  previewFirmImport,
  saveAdminDeposit,
  saveAdminRecipientSettings,
  saveAdminSummary,
  saveFirmImport,
  saveFirmTortoise,
} from "@/app/actions/recipient";
import AdminPage from "@/app/admin/page";
import AdminRecipientPage from "@/app/admin/recipient/page";
import { AdminNav } from "@/components/admin-nav";
import AdminRecipientPermitPage from "@/app/admin/recipient/permits/[id]/page";
import AdminEndowmentPage from "@/app/admin/recipient/endowment/page";
import AdminSettingsPage from "@/app/admin/settings/page";
import { saveEndowmentSettingsAction } from "@/app/actions/settings";
import { GET as adminExport } from "@/app/admin/recipient/export/route";
import { GET as adminCsv } from "@/app/admin/recipient/endowment/csv/route";
import FirmRecipientPage from "@/app/agent/recipient/page";
import { GET as firmExport } from "@/app/agent/recipient/export/route";
import AgentPermitPage from "@/app/agent/permits/[id]/page";
import { ADMIN_COOKIE, createAdminSession } from "./auth";
import { addFirm, addFirmUser, assignEngagementFirm } from "./agent/firms";
import { resetFirmStoreForTests } from "./agent/firm-store";
import { resetAgentStoreForTests, getAgentStore } from "./agent/store";
import {
  AGENT_COOKIE,
  addPermit,
  consumeLoginToken,
  correctDelivery,
  requestAgentSignInLink,
  submitDelivery,
  voidDelivery,
} from "./agent/service";
import { adminOversightEnabled, recipientRecordsEnabled } from "./feature-flags";
import { listSettingsHistory } from "./admin/settings";
import { resetAdminSettingsStoreForTests } from "./admin/settings-store";
import { countAdultsRelocated } from "./recipient/adults";
import { parseTabularText, parseXlsxBytes, recheckPreviewRows } from "./recipient/import";
import { buildRecipientWorkbook } from "./recipient/export";
import {
  collectWarnings,
  loadEndowmentOverview,
  loadProjectSummary,
  recordEndowmentDeposit,
  saveProjectSummary,
  saveRecipientSettings,
  saveTortoiseRow,
  saveTransferRecord,
  syncTransferForDelivery,
} from "./recipient/service";
import { resetAdminStoreForTests } from "./admin/store";
import { resetRecipientStoreForTests, getRecipientStore } from "./recipient/store";
import { ADMIN_OVERSIGHT_SCHEMA } from "./admin/schema";
import { RECIPIENT_RECORDS_SCHEMA } from "./recipient/schema";
import { escapeFormula, readXlsx, writeXlsx, XlsxReadError } from "./recipient/xlsx";
import { resetQboMockState } from "./qbo/mock";
import { encryptSecret } from "./qbo/crypto";
import { resetStoreCache } from "./storage/resolve";
import { saveEngagement } from "./store";
import type { IntakeFields } from "./types";
import { resetFwcStoreForTests } from "./fwc/store";

const intake = (buyer: string, email: string, extras?: Partial<IntakeFields>): IntakeFields => ({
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
  authorizedAgentCompany: "Ridge Permitting",
  donorCompanyAffiliation: "Sample Donor",
  donorSiteName: "Sample donor site",
  donorSiteDescription: "Test",
  buyerWitnessName: "Lee Park",
  buyerWitnessEmail: "lee@ridge.example",
  sellerWitnessName: "Canaan Witness",
  sellerWitnessEmail: "vpittman@bourne-partners.com",
  ...extras,
});

async function seedEngagement(buyer: string, email: string, extras?: Partial<IntakeFields>) {
  const { createEngagementRecord } = await import("./store");
  const created = await createEngagementRecord(intake(buyer, email, extras));
  await saveEngagement({
    ...created,
    status: "executed",
    effectiveDate: "2026-01-15",
    acceptedAt: "2026-01-18T00:00:00.000Z",
    executedAt: "2026-01-20T00:00:00.000Z",
    submittedAt: "2026-01-15T00:00:00.000Z",
    docusign: { ...created.docusign, status: "completed" },
  });
  return (await import("./store")).getEngagement(created.id);
}

async function signIn(email: string) {
  const link = await requestAgentSignInLink(email, undefined, { send: false });
  const session = await consumeLoginToken(link.token!);
  cookieJar.set(AGENT_COOKIE, session.sessionToken);
  return session.sessionToken;
}

function enableRecords() {
  process.env.QBO_SETUP_ENABLED = "true";
  process.env.AGENT_PORTAL_ENABLED = "true";
  process.env.FIRMS_ENABLED = "true";
  process.env.RECIPIENT_RECORDS_ENABLED = "true";
  process.env.QBO_ENVIRONMENT = "mock";
}

async function connectMock() {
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
}

const draft = (id: string, sex = "Male", received = "2026-02-01") => ({
  dateReceived: received,
  tortoiseId: id,
  sex,
  sizeMm: "220",
  weightG: "",
  health: "Good",
  releaseDate: "2026-02-02",
  markingType: "Drill",
  markedBy: "Site crew",
  releasedBy: "Site crew",
  onMap: "Yes",
  onTable: "Pen 1",
});

describe("recipient-site records", () => {
  const original = { ...process.env };

  beforeEach(() => {
    cookieJar.clear();
    process.env.STORAGE_ADAPTER = "file";
    process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-recipient-"));
    enableRecords();
    resetStoreCache();
    resetAgentStoreForTests();
    resetFirmStoreForTests();
    resetRecipientStoreForTests();
    resetAdminStoreForTests();
    resetAdminSettingsStoreForTests();
    resetFwcStoreForTests();
    resetQboMockState();
  });

  afterEach(() => {
    process.env = { ...original };
    resetStoreCache();
    resetAgentStoreForTests();
    resetFirmStoreForTests();
    resetRecipientStoreForTests();
    resetAdminStoreForTests();
  });

  async function twoFirms() {
    await connectMock();
    const engagementA = await seedEngagement("Alpha Buyer LLC", "alpha@buyer.example", {
      donorSiteName: "Alpha Ridge",
    });
    const engagementB = await seedEngagement("Beta Buyer LLC", "beta@buyer.example", {
      donorSiteName: "Beta Flatwoods",
    });
    const firmA = await addFirm({ name: "Alpha Firm" });
    const firmB = await addFirm({ name: "Beta Firm" });
    const userA = await addFirmUser({ firmId: firmA.id, name: "Ann Agent", email: "ann@alpha.example" });
    const userB = await addFirmUser({ firmId: firmB.id, name: "Ben Agent", email: "ben@beta.example" });
    await assignEngagementFirm({ engagementId: engagementA!.id, firmId: firmA.id });
    await assignEngagementFirm({ engagementId: engagementB!.id, firmId: firmB.id });
    const permitA = await addPermit({ engagementId: engagementA!.id, permitNumber: "GT-A" });
    const permitB = await addPermit({ engagementId: engagementB!.id, permitNumber: "GT-B" });
    return { engagementA: engagementA!, engagementB: engagementB!, firmA, firmB, userA, userB, permitA, permitB };
  }

  it("keeps firm A from reading or writing firm B recipient records on every route", async () => {
    const setup = await twoFirms();
    await signIn(setup.userA.email);
    const own = renderToStaticMarkup(await AgentPermitPage({ params: Promise.resolve({ id: setup.permitA.id }) }));
    expect(own).toContain("Tortoise log");
    await expect(AgentPermitPage({ params: Promise.resolve({ id: setup.permitB.id }) })).rejects.toThrow("notFound");
    const blocked = await saveFirmTortoise(setup.permitB.id, {}, (() => {
      const form = new FormData();
      form.set("dateReceived", "2026-02-01");
      form.set("tortoiseId", "GTID-B");
      form.set("sex", "Male");
      return form;
    })());
    expect(blocked.error).toMatch(/Not found/);
    const preview = await previewFirmImport(setup.permitB.id, {}, new FormData());
    expect(preview.error).toMatch(/Not found/);
    const firmPage = renderToStaticMarkup(await FirmRecipientPage());
    expect(firmPage).toContain("Alpha Ridge");
    expect(firmPage).not.toContain("Beta Flatwoods");
    expect(firmPage).not.toContain("567.39");
    const exportA = await firmExport(new Request("http://localhost/agent/recipient/export"));
    expect(exportA.status).toBe(200);
    const sheets = readXlsx(new Uint8Array(await exportA.arrayBuffer()));
    expect(JSON.stringify(sheets)).toContain("Alpha Ridge");
    expect(JSON.stringify(sheets)).not.toContain("Beta Flatwoods");
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const adminPage = renderToStaticMarkup(
      await AdminRecipientPage({ searchParams: Promise.resolve({}) }),
    );
    expect(adminPage).toContain("Alpha Ridge");
    expect(adminPage).toContain("Beta Flatwoods");
    await signIn(setup.userA.email);
    cookieJar.delete(ADMIN_COOKIE);
    await expect(AdminRecipientPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(/redirect:\/admin\/login/);
    await expect(AdminEndowmentPage()).rejects.toThrow(/redirect:\/admin\/login/);
    const csv = await adminCsv();
    expect(csv.status).toBe(401);
    const adminDl = await adminExport(new Request("http://localhost/admin/recipient/export"));
    expect(adminDl.status).toBe(401);
    const deposit = new FormData();
    deposit.set("amount", "10");
    await expect(saveAdminDeposit({}, deposit)).rejects.toThrow(/redirect:\/admin\/login/);
    await expect(saveAdminRecipientSettings({}, new FormData())).rejects.toThrow(/redirect:\/admin\/login/);
    expect(setup.userB.email).toBe("ben@beta.example");
  });

  it("previews paste and xlsx import, including bad rows, and saves good rows", async () => {
    const setup = await twoFirms();
    const paste = [
      "Date Received\tGopher Tortoise ID\tSex\tSize\tWeight\tHealth\tRelease Date\tMarking Type\tMarked By\tReleased By\tOn Map\tOn Table",
      "2026-02-01\tGTID-1\tMale\t230\t-\tGood\t2026-02-02\tDrill\tAnn\tAnn\tYes\tPen 1",
      "not-a-date\t\tNope\twide\tabc\tGood\tbad\tDrill\tAnn\tAnn\tYes\tPen 1",
    ].join("\n");
    const preview = parseTabularText(paste);
    expect(preview).toHaveLength(2);
    expect(preview[0]?.errors).toEqual([]);
    expect(preview[1]?.errors.length).toBeGreaterThan(0);
    const bytes = writeXlsx([
      {
        name: "Log",
        rows: [
          ["Date Received", "Gopher Tortoise ID", "Sex", "Size", "Weight"],
          ["2026-03-01", "GTID-2", "Female", 210, ""],
          ["2026-03-01", "", "Unknown", 200, ""],
        ],
      },
    ]);
    const xlsxPreview = parseXlsxBytes(bytes);
    expect(xlsxPreview[0]?.tortoiseId).toBe("GTID-2");
    expect(xlsxPreview[1]?.errors.length).toBeGreaterThan(0);
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: preview[0]!,
    });
    const saved = await (await getRecipientStore()).listLog(setup.permitA.id);
    expect(saved[0]?.weightG).toBeNull();
    expect(saved[0]?.rowNo).toBe(1);
    await signIn(setup.userA.email);
    const form = new FormData();
    form.set("preview", JSON.stringify(preview));
    const blocked = await saveFirmImport(setup.permitA.id, {}, form);
    expect(blocked.error).toMatch(/highlighted/);
  });

  it("creates a transfer record when a delivery is recorded", async () => {
    const setup = await twoFirms();
    const delivery = await submitDelivery({
      email: setup.userA.email,
      permitId: setup.permitA.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 1,
      note: "Calm",
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    const transfer = await (await getRecipientStore()).getTransferByDelivery(delivery.id);
    expect(transfer?.projectName).toBe("Alpha Ridge");
    expect(transfer?.permitNo).toBe("GT-A");
    expect(transfer?.noTransferred).toBe(2);
    expect(transfer?.noAccepted).toBe(2);
    expect(transfer?.healthNotes).toBe("Calm");
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const html = renderToStaticMarkup(
      await AdminRecipientPermitPage({ params: Promise.resolve({ id: setup.permitA.id }) }),
    );
    expect(html).toContain("Transfer and acceptance");
    expect(html).toContain("Alpha Ridge");
  });

  it("calculates summary counts, closed capacity, and keeps adult mapping in one place", async () => {
    expect(countAdultsRelocated([{ sex: "Male" }, { sex: "Female" }, { sex: "SubAdult" }, { sex: "Juvenile" }, { sex: "Unknown" }])).toBe(3);
    const setup = await twoFirms();
    for (const [id, sex] of [
      ["A1", "Male"],
      ["A2", "Female"],
      ["A3", "SubAdult"],
      ["A4", "Juvenile"],
    ] as const) {
      await saveTortoiseRow({
        actor: { kind: "admin", label: "Canaan Preserve" },
        permitId: setup.permitA.id,
        draft: draft(id, sex),
      });
    }
    let summary = await loadProjectSummary(setup.permitA.id);
    expect(summary.adultsActuallyRelocated).toBe(3);
    expect(summary.capacityReleased).toBeNull();
    expect(summary.deposit).toBe("n/a");
    expect(summary.agreement).toBe("Y");
    await saveProjectSummary({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      closed: true,
      hatchlings: "1",
      nests: "2",
    });
    summary = await loadProjectSummary(setup.permitA.id);
    expect(summary.closed).toBe(true);
    expect(summary.capacityReleased).toBe(1);
    expect(summary.hatchlings).toBe(1);
    expect(summary.nests).toBe(2);
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const form = new FormData();
    form.set("closed", "on");
    form.set("adults", "3");
    await saveAdminSummary(setup.permitA.id, {}, form);
    const html = renderToStaticMarkup(
      await AdminRecipientPermitPage({ params: Promise.resolve({ id: setup.permitA.id }) }),
    );
    expect(html).toContain("Adults actually relocated");
    expect(html).toContain("Capacity released");
  });

  it("snapshots endowment rates, allocates deposits, and alerts on overdue unpaid tortoises", async () => {
    const setup = await twoFirms();
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: draft("R1", "Male", "2026-01-01"),
    });
    await saveRecipientSettings({ rate: "600.00", overdueDays: "30", actor: "Canaan Preserve" });
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: draft("R2", "Female", "2027-01-01"),
    });
    let overview = await loadEndowmentOverview();
    const permitA = overview.permits.find((row) => row.permitId === setup.permitA.id)!;
    expect(permitA.owedCents).toBe(56739 + 60000);
    expect(permitA.source).toBe("log");
    await recordEndowmentDeposit({
      actor: { kind: "admin", label: "Canaan Preserve" },
      depositDate: "2027-01-01",
      amount: "567.39",
      reference: "CHK-100",
      allocations: [{ permitId: setup.permitA.id, amount: "567.39" }],
    });
    overview = await loadEndowmentOverview();
    const after = overview.permits.find((row) => row.permitId === setup.permitA.id)!;
    expect(after.depositedCents).toBe(56739);
    expect(after.outstandingCents).toBe(60000);
    expect(after.overdue).toBe(false);
    await expect(
      recordEndowmentDeposit({
        actor: { kind: "admin", label: "Canaan Preserve" },
        depositDate: "2027-01-01",
        amount: "10.00",
        reference: "CHK-101",
        allocations: [{ permitId: setup.permitA.id, amount: "9.00" }],
      }),
    ).rejects.toThrow(/add up/);
    await submitDelivery({
      email: setup.userB.email,
      permitId: setup.permitB.id,
      deliveryDate: "2026-01-02",
      adults: 2,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-01-02T15:00:00.000Z"),
    });
    overview = await loadEndowmentOverview();
    const permitB = overview.permits.find((row) => row.permitId === setup.permitB.id)!;
    expect(permitB.source).toBe("delivery");
    expect(permitB.tortoiseCount).toBe(2);
    expect(permitB.overdue).toBe(true);
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const html = renderToStaticMarkup(await AdminEndowmentPage());
    expect(html).toContain("Habitat management endowment trust");
    expect(html).toContain("still unpaid");
    const csv = await adminCsv();
    expect(csv.status).toBe(200);
    expect(await csv.text()).toContain("GT-A");
  });

  it("writes the master workbook with sheet names, headers, merged titles, and Excel dates", async () => {
    const setup = await twoFirms();
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: { ...draft("=CMD"), tortoiseId: "=CMD" },
    });
    await submitDelivery({
      email: setup.userA.email,
      permitId: setup.permitA.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    const bytes = await buildRecipientWorkbook();
    const sheets = readXlsx(bytes);
    expect(sheets[0]?.name).toBe("Summary");
    expect(sheets[0]?.rows[0]).toEqual([
      "Consultant",
      "Project",
      "Permittee",
      "County",
      "Permitted Number of GTs",
      "Adults Actually Relocated",
      "Capacity Released",
      "Deposit (N/Y)",
      "Agreement (N/Y)",
      "Reservation Letter",
      "Permit No.",
      "Expiration Date",
      "Number of Adults Relocated",
      "Juveniles",
      "Hatchlings",
      "Nests",
      "Final Permittee Invoice Sent",
      "Habitat Management Endowment (567.39)",
      "Habitat Management Endowment Payment Date",
    ]);
    const log = sheets.find((sheet) => sheet.name !== "Summary" && sheet.name !== "Transfer");
    expect(log?.rows[0]?.[0]).toBe("Canaan Preserve Recipient Site - Gopher Tortoise Relocation Data");
    expect(log?.merges).toContain("A1:L1");
    expect(log?.rows[2]).toEqual([
      "No.",
      "Project",
      "Date Received",
      "Gopher Tortoise ID",
      "Sex",
      "Size",
      "Weight",
      "Health",
      "Release Date",
      "Marking Type",
      "Mark By",
      "Release By",
      "On Map",
      "On Table",
    ]);
    expect(log?.rows[3]?.[2]).toBe("2026-02-01");
    expect(String(log?.rows[3]?.[3])).toMatch(/^'/);
    const transfer = sheets.find((sheet) => sheet.name === "Transfer");
    expect(transfer?.rows[0]?.[0]).toBe("Canaan Preserve Recipient Site");
    expect(transfer?.merges).toContain("A1:B1");
    expect(transfer?.rows[1]?.[0]).toBe("Project Name");
    expect(sheets.every((sheet) => sheet.name.length <= 31)).toBe(true);
  });

  it("filters the export by date range and firm", async () => {
    const setup = await twoFirms();
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: draft("F1", "Male", "2026-02-01"),
    });
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitB.id,
      draft: draft("F2", "Female", "2026-04-01"),
    });
    const firmOnly = readXlsx(await buildRecipientWorkbook({ firmId: setup.firmA.id }));
    expect(JSON.stringify(firmOnly)).toContain("Alpha Ridge");
    expect(JSON.stringify(firmOnly)).not.toContain("Beta Flatwoods");
    const dated = readXlsx(await buildRecipientWorkbook({ from: "2026-03-01", to: "2026-05-01" }));
    expect(JSON.stringify(dated)).toContain("Beta Flatwoods");
    expect(JSON.stringify(dated)).not.toContain("GTID-F1");
    expect(JSON.stringify(dated)).toContain("F2");
  });

  it("shows each warning without blocking a save", async () => {
    const setup = await twoFirms();
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: { ...draft("DUP"), releaseDate: "2026-01-01", dateReceived: "2026-02-01" },
    });
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitB.id,
      draft: draft("DUP"),
    });
    await submitDelivery({
      email: setup.userA.email,
      permitId: setup.permitA.id,
      deliveryDate: "2026-02-01",
      adults: 2,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    await saveProjectSummary({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      expirationDate: "2020-01-01",
    });
    const warnings = await collectWarnings();
    expect(warnings.some((row) => row.code === "duplicate_id")).toBe(true);
    expect(warnings.some((row) => row.code === "count_mismatch")).toBe(true);
    expect(warnings.some((row) => row.code === "release_before_received")).toBe(true);
    expect(warnings.some((row) => row.code === "permit_expired")).toBe(true);
    const stillSaved = await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: draft("OK-1"),
    });
    expect(stillSaved.tortoiseId).toBe("OK-1");
  });

  it("behaves like #84 when the recipient-records flag is off", async () => {
    process.env.RECIPIENT_RECORDS_ENABLED = "false";
    expect(recipientRecordsEnabled()).toBe(false);
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    await expect(AdminRecipientPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("notFound");
    await expect(AdminEndowmentPage()).rejects.toThrow("notFound");
    const setup = await twoFirms();
    await signIn(setup.userA.email);
    await expect(FirmRecipientPage()).rejects.toThrow("notFound");
    const html = renderToStaticMarkup(await AgentPermitPage({ params: Promise.resolve({ id: setup.permitA.id }) }));
    expect(html).not.toContain("Tortoise log");
    const delivery = await submitDelivery({
      email: setup.userA.email,
      permitId: setup.permitA.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    expect(delivery.id).toBeTruthy();
    expect(await (await getRecipientStore()).getTransferByDelivery(delivery.id)).toBeNull();
  });

  it("keeps oversight and recipient records working together and separately", async () => {
    process.env.ADMIN_OVERSIGHT_ENABLED = "true";
    process.env.ADMIN_SESSION_SECRET = "canaan-preserve-dev-session-secret";
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    process.env.RECIPIENT_RECORDS_ENABLED = "false";
    expect(adminOversightEnabled()).toBe(true);
    expect(recipientRecordsEnabled()).toBe(false);
    await expect(AdminRecipientPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("notFound");
    const oversightOnly = renderToStaticMarkup(createElement(AdminNav, { current: "/admin" }));
    expect(oversightOnly).toContain("Overview");
    expect(oversightOnly).not.toContain("Recipient records");

    process.env.ADMIN_OVERSIGHT_ENABLED = "false";
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    process.env.RECIPIENT_RECORDS_ENABLED = "true";
    expect(adminOversightEnabled()).toBe(false);
    expect(recipientRecordsEnabled()).toBe(true);
    const recipientOnly = renderToStaticMarkup(
      await AdminPage({ searchParams: Promise.resolve({}) }),
    );
    expect(recipientOnly).toContain("Review ledger");
    expect(recipientOnly).toContain("Recipient records");
    expect(renderToStaticMarkup(createElement(AdminNav, { current: "/admin" }))).toBe("");

    process.env.ADMIN_OVERSIGHT_ENABLED = "true";
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const both = renderToStaticMarkup(createElement(AdminNav, { current: "/admin" }));
    expect(both).toContain("Overview");
    expect(both).toContain("Recipient records");
    const recipientPage = renderToStaticMarkup(
      await AdminRecipientPage({ searchParams: Promise.resolve({}) }),
    );
    expect(recipientPage).toContain("Recipient-site records");
    expect(both).toContain("Settings");
  });

  it("puts the endowment rate on Settings and keeps the arrival-date rate", async () => {
    process.env.ADMIN_OVERSIGHT_ENABLED = "true";
    process.env.ADMIN_SESSION_SECRET = "canaan-preserve-dev-session-secret";
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const setup = await twoFirms();
    const settingsHtml = renderToStaticMarkup(await AdminSettingsPage());
    expect(settingsHtml).toContain("Habitat endowment rate");
    expect(settingsHtml).toContain("567.39");

    await submitDelivery({
      email: setup.userA.email,
      permitId: setup.permitA.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    const form = new FormData();
    form.set("rate", "100.00");
    form.set("overdueDays", "30");
    const saved = await saveEndowmentSettingsAction({}, form);
    expect(saved.message).toMatch(/arrived/);
    const history = await listSettingsHistory();
    expect(history.some((row) => row.settingKey === "endowment_rate" && row.oldValue === "567.39" && row.newValue === "100.00")).toBe(true);

    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: draft("SET-1", "Male", "2027-01-01"),
    });
    const after = (await loadEndowmentOverview()).permits.find((row) => row.permitId === setup.permitA.id)!;
    expect(after.owedCents).toBe(56739);

    process.env.RECIPIENT_RECORDS_ENABLED = "false";
    const oversightOnly = renderToStaticMarkup(await AdminSettingsPage());
    expect(oversightOnly).toContain("Total capacity");
    expect(oversightOnly).not.toContain("Save endowment rate");
  });

  it("applies migration 0009 on a fresh database and after 0008", async () => {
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
    const apply = (db: InstanceType<typeof DatabaseSync>, file: string) => {
      const sql = readFileSync(file, "utf8");
      for (const part of sql
        .split(";")
        .map((item) => item.replace(/--.*$/gm, "").trim())
        .filter(Boolean)) {
        db.prepare(part).run();
      }
    };
    const fresh = new DatabaseSync(":memory:");
    apply(fresh, "migrations/0009_recipient_records.sql");
    expect(fresh.prepare(`SELECT name FROM sqlite_master WHERE name = 'tortoise_log'`).get()).toBeTruthy();
    const from84 = new DatabaseSync(":memory:");
    from84.prepare(
      `CREATE TABLE agents (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, email_normalized TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL, invited_at TEXT, deactivated_at TEXT, created_at TEXT NOT NULL
      )`,
    ).run();
    apply(from84, "migrations/0007_agent_firms.sql");
    apply(from84, "migrations/0008_admin_oversight.sql");
    apply(from84, "migrations/0009_recipient_records.sql");
    expect(from84.prepare(`SELECT name FROM sqlite_master WHERE name = 'admin_notes'`).get()).toBeTruthy();
    expect(from84.prepare(`SELECT name FROM sqlite_master WHERE name = 'endowment_deposits'`).get()).toBeTruthy();
    const runtime = new DatabaseSync(":memory:");
    for (const sql of ADMIN_OVERSIGHT_SCHEMA) {
      runtime.prepare(sql).run();
    }
    for (const sql of RECIPIENT_RECORDS_SCHEMA) {
      runtime.prepare(sql).run();
    }
    apply(runtime, "migrations/0008_admin_oversight.sql");
    apply(runtime, "migrations/0009_recipient_records.sql");
    expect(runtime.prepare(`SELECT name FROM sqlite_master WHERE name = 'transfer_records'`).get()).toBeTruthy();
    expect(runtime.prepare(`SELECT name FROM sqlite_master WHERE name = 'admin_notes'`).get()).toBeTruthy();
  });

  it("covers max of log rows and delivered count as the log fills in", async () => {
    const setup = await twoFirms();
    await submitDelivery({
      email: setup.userA.email,
      permitId: setup.permitA.id,
      deliveryDate: "2026-02-01",
      adults: 3,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    let overview = await loadEndowmentOverview();
    let permitA = overview.permits.find((row) => row.permitId === setup.permitA.id)!;
    expect(permitA.tortoiseCount).toBe(3);
    expect(permitA.owedCents).toBe(3 * 56739);
    await saveRecipientSettings({ rate: "600.00", overdueDays: "30", actor: "Canaan Preserve" });
    for (const [index, id] of ["L1", "L2", "L3", "L4"].entries()) {
      await saveTortoiseRow({
        actor: { kind: "admin", label: "Canaan Preserve" },
        permitId: setup.permitA.id,
        draft: draft(id, "Male", "2027-01-01"),
      });
      overview = await loadEndowmentOverview();
      permitA = overview.permits.find((row) => row.permitId === setup.permitA.id)!;
      const logged = index + 1;
      expect(permitA.tortoiseCount).toBe(Math.max(logged, 3));
      if (logged < 3) {
        expect(permitA.source).toBe("mixed");
        expect(permitA.owedCents).toBe(3 * 56739);
      } else if (logged === 3) {
        expect(permitA.source).toBe("log");
        expect(permitA.owedCents).toBe(3 * 56739);
      } else {
        expect(permitA.tortoiseCount).toBe(4);
        expect(permitA.owedCents).toBe(3 * 56739 + 60000);
      }
    }
    const warnings = await collectWarnings({ permitId: setup.permitA.id });
    expect(warnings.some((row) => row.code === "count_mismatch")).toBe(true);
  });

  it("rejects oversized, bomb, huge-column, and over-cap imports quickly", async () => {
    const started = Date.now();
    const bomb = zipSync({
      "xl/workbook.xml": strToU8("<workbook/>"),
      "xl/worksheets/sheet1.xml": new Uint8Array(21 * 1024 * 1024),
    });
    expect(() => readXlsx(bomb)).toThrow(XlsxReadError);
    const hugeCol = zipSync({
      "xl/workbook.xml": strToU8(
        `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Log" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="XFE1" t="inlineStr"><is><t>too far</t></is></c></row></sheetData></worksheet>`,
      ),
    });
    expect(() => readXlsx(hugeCol)).toThrow(/XFD/);
    expect(() => readXlsx(strToU8("not a zip"))).toThrow(/readable spreadsheet/);
    const many = Array.from({ length: 5001 }, (_, index) => `2026-02-01,GT-${index},Male`).join("\n");
    expect(() => parseTabularText(many)).toThrow(/5,000/);
    expect(() => recheckPreviewRows(Array.from({ length: 5001 }, () => ({ line: 1, errors: [] })) as never)).toThrow(/5,000/);
    expect(Date.now() - started).toBeLessThan(1000);
    const csv = parseTabularText("Date Received,Gopher Tortoise ID,Sex\n2026-02-01,CSV-1,Female");
    expect(csv[0]?.tortoiseId).toBe("CSV-1");
    const setup = await twoFirms();
    await signIn(setup.userA.email);
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 10)], "big.xlsx");
    const form = new FormData();
    form.set("file", big);
    const preview = await previewFirmImport(setup.permitA.id, {}, form);
    expect(preview.error).toMatch(/2 MB/);
    const tampered = new FormData();
    tampered.set(
      "preview",
      JSON.stringify([{ dateReceived: "bad", tortoiseId: "", sex: "Nope", line: 1, errors: [] }]),
    );
    const saved = await saveFirmImport(setup.permitA.id, {}, tampered);
    expect(saved.error).toMatch(/highlighted|valid|Sex|ID/i);
  });

  it("updates transfer counts on correction, flags re-sign, and voids without exporting", async () => {
    const setup = await twoFirms();
    const delivery = await submitDelivery({
      email: setup.userA.email,
      permitId: setup.permitA.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    const store = await getRecipientStore();
    const created = await store.getTransferByDelivery(delivery.id);
    expect(created).toBeTruthy();
    await saveTransferRecord({
      actor: { kind: "admin", label: "Canaan Preserve" },
      transferId: created!.id,
      projectName: created!.projectName,
      permitNo: created!.permitNo,
      numberPermitted: String(created!.numberPermitted),
      consultant: created!.consultant,
      transferDate: created!.transferDate,
      permitteeName: created!.permitteeName,
      signatureName: "Alex Sample",
      signatureDate: "2026-02-01",
      noTransferred: "1",
      noAccepted: "1",
      healthNotes: "",
    });
    await correctDelivery({
      deliveryId: delivery.id,
      adults: 2,
      juveniles: 0,
      deliveryDate: "2026-02-02",
      reason: "Count was short",
      invoiceAlreadySent: false,
    });
    const corrected = await store.getTransferByDelivery(delivery.id);
    expect(corrected?.noTransferred).toBe(2);
    expect(corrected?.noAccepted).toBe(2);
    expect(corrected?.transferDate).toBe("2026-02-02");
    expect(corrected?.signatureName).toBe("Alex Sample");
    expect(corrected?.resignNeeded).toBe(true);
    const again = await syncTransferForDelivery((await (await getAgentStore()).getDelivery(delivery.id))!);
    expect(again?.id).toBe(created!.id);
    await expect(
      store.saveTransfer({ ...corrected!, id: crypto.randomUUID() }),
    ).rejects.toThrow(/already exists/);
    await voidDelivery({ deliveryId: delivery.id, reason: "Wrong load", invoiceAlreadySent: false });
    const voided = await store.getTransferByDelivery(delivery.id);
    expect(voided?.voided).toBe(true);
    const sheets = readXlsx(await buildRecipientWorkbook());
    const transfer = sheets.find((sheet) => sheet.name === "Transfer");
    expect(JSON.stringify(transfer?.rows)).not.toContain("Alpha Ridge");
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const html = renderToStaticMarkup(
      await AdminRecipientPermitPage({ params: Promise.resolve({ id: setup.permitA.id }) }),
    );
    expect(html).toContain("voided");
    expect(html).toContain("opacity-50");
  });

  it("rejects a repeated permit in one deposit and notes when more was deposited than owed", async () => {
    const setup = await twoFirms();
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: draft("D1"),
    });
    await expect(
      recordEndowmentDeposit({
        actor: { kind: "admin", label: "Canaan Preserve" },
        depositDate: "2026-03-01",
        amount: "20.00",
        reference: "CHK-DUP",
        allocations: [
          { permitId: setup.permitA.id, amount: "10.00" },
          { permitId: setup.permitA.id, amount: "10.00" },
        ],
      }),
    ).rejects.toThrow(/only once/);
    await recordEndowmentDeposit({
      actor: { kind: "admin", label: "Canaan Preserve" },
      depositDate: "2026-03-01",
      amount: "600.00",
      reference: "CHK-OVER",
      allocations: [{ permitId: setup.permitA.id, amount: "600.00" }],
    });
    const overview = await loadEndowmentOverview();
    const permitA = overview.permits.find((row) => row.permitId === setup.permitA.id)!;
    expect(permitA.overpaid).toBe(true);
    cookieJar.set(ADMIN_COOKIE, await createAdminSession());
    const html = renderToStaticMarkup(await AdminEndowmentPage());
    expect(html).toContain("Deposited more than owed");
  });

  it("reserves Summary and Transfer sheet names and escapes spaced formulas", async () => {
    const setup = await twoFirms();
    await saveProjectSummary({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      project: "Summary",
    });
    await saveProjectSummary({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitB.id,
      project: "Transfer",
    });
    const sheets = readXlsx(await buildRecipientWorkbook());
    expect(sheets.map((sheet) => sheet.name)).toContain("Summary");
    expect(sheets.map((sheet) => sheet.name)).toContain("Transfer");
    expect(sheets.filter((sheet) => sheet.name === "Summary")).toHaveLength(1);
    expect(sheets.filter((sheet) => sheet.name === "Transfer")).toHaveLength(1);
    expect(sheets.some((sheet) => sheet.name.startsWith("Summary "))).toBe(true);
    expect(sheets.some((sheet) => sheet.name.startsWith("Transfer "))).toBe(true);
    expect(escapeFormula(" =1+1")).toBe("' =1+1");
    expect(escapeFormula("\t@SUM(A1)")).toBe("'\t@SUM(A1)");
    const bytes = writeXlsx([{ name: "Summary", rows: [["ok"]] }]);
    const xml = new TextDecoder().decode(
      (await import("fflate")).unzipSync(bytes)["xl/styles.xml"],
    );
    expect(xml).toContain('cellStyle name="Normal"');
  });

  it("keeps the delivery-date rate when a later log row replaces that tortoise", async () => {
    const setup = await twoFirms();
    await submitDelivery({
      email: setup.userA.email,
      permitId: setup.permitA.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
    });
    const before = (await loadEndowmentOverview()).permits.find((row) => row.permitId === setup.permitA.id)!;
    expect(before.owedCents).toBe(56739);
    await saveRecipientSettings({ rate: "100.00", overdueDays: "30", actor: "Canaan Preserve" });
    await saveTortoiseRow({
      actor: { kind: "admin", label: "Canaan Preserve" },
      permitId: setup.permitA.id,
      draft: draft("CUT-1", "Male", "2027-01-01"),
    });
    const after = (await loadEndowmentOverview()).permits.find((row) => row.permitId === setup.permitA.id)!;
    expect(after.tortoiseCount).toBe(1);
    expect(after.owedCents).toBe(56739);
  });

  it("ignores cells past the header and stays small for 5,000 XFD rows", async () => {
    const rows = [
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Date Received</t></is></c><c r="B1" t="inlineStr"><is><t>Gopher Tortoise ID</t></is></c><c r="C1" t="inlineStr"><is><t>Sex</t></is></c></row>`,
    ];
    for (let index = 0; index < 5000; index += 1) {
      rows.push(
        `<row r="${index + 2}"><c r="A${index + 2}" t="inlineStr"><is><t>2026-02-01</t></is></c><c r="B${index + 2}" t="inlineStr"><is><t>X-${index}</t></is></c><c r="C${index + 2}" t="inlineStr"><is><t>Male</t></is></c><c r="XFD${index + 2}" t="inlineStr"><is><t>wide</t></is></c></row>`,
      );
    }
    const bytes = zipSync({
      "xl/workbook.xml": strToU8(
        `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Log" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<?xml version="1.0"?><worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`,
      ),
    });
    const heapBefore = process.memoryUsage().heapUsed;
    const started = Date.now();
    const sheets = readXlsx(bytes);
    const elapsed = Date.now() - started;
    const storedCells = sheets.reduce((sum, sheet) => sum + sheet.rows.reduce((rowSum, row) => rowSum + row.length, 0), 0);
    const heapGrowth = process.memoryUsage().heapUsed - heapBefore;
    expect(sheets[0]?.rows).toHaveLength(5001);
    expect(sheets[0]?.rows.every((row) => row.length <= 3)).toBe(true);
    expect(storedCells).toBeLessThanOrEqual(5001 * 3);
    expect(elapsed).toBeLessThan(1000);
    expect(heapGrowth).toBeLessThan(80 * 1024 * 1024);
  });

  it("keeps later tortoise-log columns when the first rows have no header", async () => {
    const rows = [];
    for (let index = 0; index < 21; index += 1) {
      rows.push(
        `<row r="${index + 1}"><c r="A${index + 1}" t="inlineStr"><is><t>2026-02-01</t></is></c><c r="B${index + 1}" t="inlineStr"><is><t>EARLY-${index}</t></is></c><c r="C${index + 1}" t="inlineStr"><is><t>Male</t></is></c></row>`,
      );
    }
    rows.push(
      `<row r="22"><c r="A22" t="inlineStr"><is><t>2026-03-01</t></is></c><c r="B22" t="inlineStr"><is><t>LATE-1</t></is></c><c r="C22" t="inlineStr"><is><t>Female</t></is></c><c r="D22" t="inlineStr"><is><t>210</t></is></c><c r="E22" t="inlineStr"><is><t>1800</t></is></c><c r="F22" t="inlineStr"><is><t>Good</t></is></c><c r="G22" t="inlineStr"><is><t>2026-03-15</t></is></c><c r="H22" t="inlineStr"><is><t>Notch</t></is></c><c r="I22" t="inlineStr"><is><t>Alex</t></is></c><c r="J22" t="inlineStr"><is><t>Blair</t></is></c><c r="K22" t="inlineStr"><is><t>Y</t></is></c><c r="L22" t="inlineStr"><is><t>Pen 4</t></is></c></row>`,
    );
    const bytes = zipSync({
      "xl/workbook.xml": strToU8(
        `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Log" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<?xml version="1.0"?><worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`,
      ),
    });
    const sheets = readXlsx(bytes);
    expect(sheets[0]?.rows[21]).toEqual([
      "2026-03-01",
      "LATE-1",
      "Female",
      "210",
      "1800",
      "Good",
      "2026-03-15",
      "Notch",
      "Alex",
      "Blair",
      "Y",
      "Pen 4",
    ]);
    const preview = parseXlsxBytes(bytes);
    const later = preview.find((row) => row.tortoiseId === "LATE-1");
    expect(later?.sizeMm).toBe("210");
    expect(later?.weightG).toBe("1800");
    expect(later?.health).toBe("Good");
    expect(later?.releaseDate).toBe("2026-03-15");
    expect(later?.onTable).toBe("Pen 4");
  });

  it("does not keep a project in a date filter only because of a voided transfer", async () => {
    const setup = await twoFirms();
    const delivery = await submitDelivery({
      email: setup.userB.email,
      permitId: setup.permitB.id,
      deliveryDate: "2026-04-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-04-01T15:00:00.000Z"),
    });
    await voidDelivery({ deliveryId: delivery.id, reason: "Wrong load", invoiceAlreadySent: false });
    const dated = readXlsx(await buildRecipientWorkbook({ from: "2026-03-01", to: "2026-05-01" }));
    expect(JSON.stringify(dated)).not.toContain("Beta Flatwoods");
    expect(JSON.stringify(dated)).not.toContain("GT-B");
  });
});
