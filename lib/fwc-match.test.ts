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
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as listPermits } from "@/app/api/fwc/permits/route";
import { POST as postResults } from "@/app/api/fwc/results/route";
import AgentPermitPage from "@/app/agent/permits/[id]/page";
import AgentPermitsPage from "@/app/agent/permits/page";
import { AdminPermitPanel } from "@/components/admin-permit-panel";
import { ADMIN_COOKIE, createAdminSession } from "./auth";
import { CRON_AUTH_HEADER, cronAuthToken } from "./cron-auth";
import { resetAgentStoreForTests, getAgentStore } from "./agent/store";
import {
  AGENT_COOKIE,
  addAgent,
  addPermit,
  assignPermit,
  consumeLoginToken,
  requestAgentSignInLink,
  submitDelivery,
  updateAgent,
} from "./agent/service";
import { resetFwcStoreForTests, getFwcStore } from "./fwc/store";
import {
  applyFwcResult,
  changePermitNumber,
  confirmFwcPermit,
  listPermitsForLookup,
  loadAdminFwcViews,
  requestFwcRecheck,
} from "./fwc/service";
import { parseFwcPostedResult } from "./fwc/validate";
import { buildPermitView } from "./fwc/warnings";
import { encryptSecret } from "./qbo/crypto";
import { getQboMockState, qboMockFetch, resetQboMockState } from "./qbo/mock";
import { resetStoreCache } from "./storage/resolve";
import { saveEngagement } from "./store";
import type { IntakeFields } from "./types";
import type { FwcGoodResult } from "./fwc/types";

const TOKEN = "fwc-test-sync-token";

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
  donorCompanyAffiliation: "Sample Donor",
  donorSiteName: "Sample Donor Tract",
  donorSiteDescription: "Made-up tract",
  buyerWitnessName: "Lee Park",
  buyerWitnessEmail: "lee@ridge.example",
  sellerWitnessName: "Canaan Witness",
  sellerWitnessEmail: "vpittman@bourne-partners.com",
};

function foundResult(overrides: Partial<FwcGoodResult> = {}): FwcGoodResult {
  return {
    query: "GTX-26-00123B",
    result: "found",
    permit_number: "GTX-26-00123B",
    application_number: "900123",
    status: "Permit Issued",
    status_id: 11,
    permit_type: "Gopher Tortoise Relocation Permit - Conservation",
    county: "POLK",
    donor_project_name: "Sample Donor Tract",
    applicant_name: "Sample Applicant LLC",
    tortoises_authorized: 6,
    adults_authorized: null,
    juveniles_authorized: null,
    agent_name: "Pat Example",
    agent_gta: "GTA-20-00001A",
    recipient_sites: ["Sample Recipient Ranch (Tier1)"],
    recipient_reservations: [
      {
        site_name: "Sample Recipient Ranch (Tier1)",
        unit_name: "Unit 4",
        reserved_capacity: 6,
        reserved_date: "2026-03-20",
        active: true,
        tortoises_moved: 0,
      },
    ],
    issue_date: null,
    expiration_date: null,
    date_submitted: "2026-03-04",
    amendment: {
      base_permit_number: "GTX-26-00123",
      amendment_letter: "B",
      family: [
        {
          permit_or_application_number: "GTX-26-00123A",
          application_number: "900100",
          status: "Renewed/Amended",
          status_id: 19,
          permit_type: "Gopher Tortoise Relocation Permit - Conservation",
          county: "POLK",
          amendment_letter: "A",
        },
      ],
      family_complete: true,
    },
    notes: [],
    ...overrides,
  };
}

function notFoundResult(query = "GTX-26-00123B"): FwcGoodResult {
  return {
    ...foundResult({ query, permit_number: null, result: "not_found" }),
    application_number: null,
    status: null,
    status_id: null,
    permit_type: null,
    county: null,
    donor_project_name: null,
    applicant_name: null,
    tortoises_authorized: null,
    agent_name: null,
    agent_gta: null,
    recipient_sites: [],
    recipient_reservations: [],
    date_submitted: null,
    amendment: null,
  };
}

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

function authHeaders(token = TOKEN) {
  return { Authorization: `Bearer ${token}` };
}

async function postResult(body: Record<string, unknown>, token = TOKEN) {
  return postResults(
    new Request("http://localhost/api/fwc/results", {
      method: "POST",
      headers: { ...authHeaders(token), "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  cookieJar.clear();
  process.env.STORAGE_ADAPTER = "file";
  process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-fwc-"));
  process.env.QBO_SETUP_ENABLED = "true";
  process.env.AGENT_PORTAL_ENABLED = "true";
  process.env.FWC_MATCH_ENABLED = "true";
  process.env.FWC_SYNC_TOKEN = TOKEN;
  process.env.QBO_ENVIRONMENT = "mock";
  process.env.ADMIN_SESSION_SECRET = "canaan-preserve-dev-session-secret";
  resetStoreCache();
  resetAgentStoreForTests();
  resetFwcStoreForTests();
  resetQboMockState();
});

afterEach(() => {
  resetStoreCache();
  resetAgentStoreForTests();
  resetFwcStoreForTests();
});

describe("FWC permit matching", () => {
  it("closes both lookup endpoints when the token is missing, wrong, a cron secret, an admin session, or the flag is off", async () => {
    const list = (headers: HeadersInit = {}) =>
      listPermits(new Request("http://localhost/api/fwc/permits", { headers }));
    const post = (headers: HeadersInit = {}) =>
      postResults(
        new Request("http://localhost/api/fwc/results", {
          method: "POST",
          headers,
          body: "{}",
        }),
      );

    expect((await list()).status).toBe(404);
    expect((await post()).status).toBe(404);
    expect((await list(authHeaders("wrong-token"))).status).toBe(404);
    expect((await post(authHeaders("wrong-token"))).status).toBe(404);

    const cron = await cronAuthToken(process.env.ADMIN_SESSION_SECRET!);
    expect((await list({ [CRON_AUTH_HEADER]: cron })).status).toBe(404);
    expect((await post({ [CRON_AUTH_HEADER]: cron })).status).toBe(404);

    const admin = await createAdminSession();
    expect((await list({ cookie: `${ADMIN_COOKIE}=${admin}` })).status).toBe(404);
    expect((await post({ cookie: `${ADMIN_COOKIE}=${admin}` })).status).toBe(404);

    process.env.FWC_SYNC_TOKEN = "";
    expect((await list(authHeaders())).status).toBe(404);

    process.env.FWC_SYNC_TOKEN = TOKEN;
    process.env.FWC_MATCH_ENABLED = "false";
    expect((await list(authHeaders())).status).toBe(404);
    expect((await post(authHeaders())).status).toBe(404);

    process.env.FWC_MATCH_ENABLED = "true";
    process.env.QBO_SETUP_ENABLED = "false";
    expect((await list(authHeaders())).status).toBe(404);
  });

  it("lists only opaque permit id, permit number, and check version", async () => {
    const engagement = await seedExecuted();
    const agent = await addAgent({
      name: "Pat Example",
      email: "pat@agent.example",
      fwcAgentGta: "GTA-20-00001A",
    });
    await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
      agentId: agent.id,
    });
    const response = await listPermits(
      new Request("http://localhost/api/fwc/permits", { headers: authHeaders() }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { permits: Array<Record<string, unknown>> };
    expect(body.permits).toHaveLength(1);
    expect(Object.keys(body.permits[0]).sort()).toEqual(["check_version", "id", "permit_number"]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("Sample Buyer");
    expect(serialized).not.toContain("pat@agent.example");
    expect(serialized).not.toContain(engagement!.id);
    expect(serialized).not.toContain("morgan@buyer.example");
    expect(serialized).not.toContain("813-555-0100");
  });

  it("rejects extra fields including phone, email, and address", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    await listPermitsForLookup();
    const extra = await postResult({
      permit_id: permit.id,
      check_version: 1,
      checked_at: "2026-03-21T15:00:00.000Z",
      ...foundResult(),
      phone: "813-555-0199",
      email: "hidden@example.com",
      address: "1 Hidden Street",
    });
    expect(extra.status).toBe(400);
    const stored = await (await getFwcStore()).getCheck(permit.id);
    expect(stored?.lastGood).toBeNull();
  });

  it("ignores a result if the permit number changed mid-lookup", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    const listed = await listPermitsForLookup();
    expect(listed.permits[0].check_version).toBe(1);
    await changePermitNumber(permit.id, "GTX-26-00123C");
    const ignored = await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult(),
      }),
    );
    expect(ignored.accepted).toBe(false);
    expect(ignored.reason).toBe("permit_changed");
    const check = await (await getFwcStore()).getCheck(permit.id);
    expect(check?.lastGood).toBeNull();
    expect((await (await getAgentStore()).getPermit(permit.id))?.permitNumber).toBe("GTX-26-00123C");
  });

  it("treats repeated posts as harmless and never lets an older result overwrite a newer one", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    await listPermitsForLookup();
    const newer = {
      permit_id: permit.id,
      check_version: 1,
      checked_at: "2026-03-22T15:00:00.000Z",
      ...foundResult({ county: "POLK" }),
    };
    expect((await applyFwcResult(parseFwcPostedResult(newer))).accepted).toBe(true);
    expect((await applyFwcResult(parseFwcPostedResult(newer))).accepted).toBe(true);
    const older = await applyFwcResult(
      parseFwcPostedResult({
        ...newer,
        checked_at: "2026-03-21T15:00:00.000Z",
        county: "LEE",
      }),
    );
    expect(older.accepted).toBe(false);
    expect(older.reason).toBe("older_result");
    const check = await (await getFwcStore()).getCheck(permit.id);
    expect(check?.lastGood?.county).toBe("POLK");
  });

  it("shows each warning on and off, and says when a check cannot be done", async () => {
    const engagement = await seedExecuted();
    const agent = await addAgent({
      name: "Pat Example",
      email: "pat@agent.example",
      fwcAgentGta: "GTA-20-00001A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
      agentId: agent.id,
    });
    const store = await getAgentStore();
    const assigned = await store.getAgent(agent.id);

    const missingNumber = buildPermitView({
      permit: { ...permit, permitNumber: "" },
      check: null,
      agents: [assigned!],
      assignedAgent: assigned,
      delivered: 0,
    });
    expect(missingNumber.cannotCheck.join(" ")).toMatch(/can't be checked/);
    expect(missingNumber.warnings).toHaveLength(0);

    const missingGta = buildPermitView({
      permit,
      check: {
        permitId: permit.id,
        checkVersion: 1,
        listedPermitNumber: permit.permitNumber,
        listedVersion: 1,
        lastSuccessPermitNumber: permit.permitNumber,
        lastSuccessVersion: 1,
        recheckRequested: false,
        lastResult: "found",
        lastSuccessAt: "2026-03-21T15:00:00.000Z",
        lastResultAt: "2026-03-21T15:00:00.000Z",
        lastGood: foundResult(),
        lastErrorResult: null,
        lastErrorDetail: null,
        lastErrorAt: null,
        confirmedAt: null,
        confirmedFingerprint: null,
        lastMismatchFingerprint: null,
      },
      agents: [{ ...assigned!, fwcAgentGta: null }],
      assignedAgent: { ...assigned!, fwcAgentGta: null },
      delivered: 0,
    });
    expect(missingGta.cannotCheck.join(" ")).toMatch(/can't be checked/);
    expect(missingGta.warnings.some((row) => row.code === "agent_differs")).toBe(false);

    const ok = buildPermitView({
      permit,
      check: missingGta && {
        permitId: permit.id,
        checkVersion: 1,
        listedPermitNumber: permit.permitNumber,
        listedVersion: 1,
        lastSuccessPermitNumber: permit.permitNumber,
        lastSuccessVersion: 1,
        recheckRequested: false,
        lastResult: "found",
        lastSuccessAt: new Date().toISOString(),
        lastResultAt: new Date().toISOString(),
        lastGood: foundResult({ tortoises_authorized: 6 }),
        lastErrorResult: null,
        lastErrorDetail: null,
        lastErrorAt: null,
        confirmedAt: null,
        confirmedFingerprint: null,
        lastMismatchFingerprint: null,
      },
      agents: [assigned!],
      assignedAgent: assigned,
      delivered: 2,
    });
    expect(ok.warnings).toHaveLength(0);

    const warned = buildPermitView({
      permit,
      check: {
        permitId: permit.id,
        checkVersion: 1,
        listedPermitNumber: permit.permitNumber,
        listedVersion: 1,
        lastSuccessPermitNumber: permit.permitNumber,
        lastSuccessVersion: 1,
        recheckRequested: false,
        lastResult: "found",
        lastSuccessAt: new Date().toISOString(),
        lastResultAt: new Date().toISOString(),
        lastGood: foundResult({
          status: "Pending",
          status_id: 3,
          agent_gta: "GTA-20-00999A",
          tortoises_authorized: 1,
        }),
        lastErrorResult: null,
        lastErrorDetail: null,
        lastErrorAt: null,
        confirmedAt: null,
        confirmedFingerprint: null,
        lastMismatchFingerprint: null,
      },
      agents: [assigned!],
      assignedAgent: assigned,
      delivered: 4,
    });
    expect(warned.warnings.map((row) => row.code).sort()).toEqual([
      "agent_differs",
      "not_issued",
      "over_authorized",
    ]);

    const notFound = buildPermitView({
      permit,
      check: {
        permitId: permit.id,
        checkVersion: 1,
        listedPermitNumber: permit.permitNumber,
        listedVersion: 1,
        lastSuccessPermitNumber: permit.permitNumber,
        lastSuccessVersion: 1,
        recheckRequested: false,
        lastResult: "not_found",
        lastSuccessAt: new Date().toISOString(),
        lastResultAt: new Date().toISOString(),
        lastGood: notFoundResult(),
        lastErrorResult: null,
        lastErrorDetail: null,
        lastErrorAt: null,
        confirmedAt: null,
        confirmedFingerprint: null,
        lastMismatchFingerprint: null,
      },
      agents: [assigned!],
      assignedAgent: assigned,
      delivered: 0,
    });
    expect(notFound.warnings.map((row) => row.code)).toEqual(["not_found"]);
  });

  it("clears confirmation when the permit number or identifying FWC data changes", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult(),
      }),
    );
    await confirmFwcPermit(permit.id);
    expect((await (await getFwcStore()).getCheck(permit.id))?.confirmedAt).toBeTruthy();

    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-22T15:00:00.000Z",
        ...foundResult({ applicant_name: "Other Applicant LLC" }),
      }),
    );
    expect((await (await getFwcStore()).getCheck(permit.id))?.confirmedAt).toBeNull();

    await confirmFwcPermit(permit.id);
    await changePermitNumber(permit.id, "GTX-26-00123C");
    expect((await (await getFwcStore()).getCheck(permit.id))?.confirmedAt).toBeNull();
  });

  it("shows amendment versions and never switches the permit number by itself", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123A",
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({
          query: "GTX-26-00123A",
          permit_number: "GTX-26-00123A",
          status: "Renewed/Amended",
          status_id: 19,
          amendment: {
            base_permit_number: "GTX-26-00123",
            amendment_letter: "A",
            family: [
              {
                permit_or_application_number: "GTX-26-00123B",
                application_number: "900123",
                status: "Permit Issued",
                status_id: 11,
                permit_type: "Gopher Tortoise Relocation Permit - Conservation",
                county: "POLK",
                amendment_letter: "B",
              },
            ],
            family_complete: true,
          },
        }),
      }),
    );
    const views = await loadAdminFwcViews(engagement!.id);
    expect(views[0].amendmentChoices.map((row) => row.permitNumber)).toContain("GTX-26-00123B");
    expect((await (await getAgentStore()).getPermit(permit.id))?.permitNumber).toBe("GTX-26-00123A");
  });

  it("suggests one matching agent and suggests none when two agents share a number", async () => {
    const engagement = await seedExecuted();
    const first = await addAgent({
      name: "Pat Example",
      email: "pat@agent.example",
      fwcAgentGta: "gta-20-00001 a",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult(),
      }),
    );
    let views = await loadAdminFwcViews(engagement!.id);
    expect(views[0].suggestedAgent?.id).toBe(first.id);
    expect((await (await getAgentStore()).getPermit(permit.id))?.agentId).toBeNull();

    await addAgent({
      name: "Riley Example",
      email: "riley@agent.example",
      fwcAgentGta: "GTA-20-00001A",
    });
    views = await loadAdminFwcViews(engagement!.id);
    expect(views[0].suggestedAgent).toBeNull();
    expect(views[0].suggestionNote).toMatch(/More than one/);
  });

  it("keeps the last good data when a later lookup fails", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult(),
      }),
    );
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-22T15:00:00.000Z",
        query: "GTX-26-00123B",
        result: "portal_outage",
        detail: "lookup paused",
      }),
    );
    const check = await (await getFwcStore()).getCheck(permit.id);
    expect(check?.lastGood?.applicant_name).toBe("Sample Applicant LLC");
    expect(check?.lastErrorResult).toBe("portal_outage");
    const views = await loadAdminFwcViews(engagement!.id);
    expect(views[0].warnings).toHaveLength(0);
    expect(views[0].failedLookup).toBe(true);
  });

  it("lets a delivery and invoice go through when every warning is on", async () => {
    const engagement = await seedExecuted();
    const agent = await addAgent({
      name: "Pat Example",
      email: "pat@agent.example",
      fwcAgentGta: "GTA-20-00999A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
      agentId: agent.id,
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
    await store.saveCustomer({
      engagementId: engagement!.id,
      realmId: "mock-realm",
      customerId: "cust-1",
      displayName: intake.buyerLegalName,
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({
          status: "Pending",
          status_id: 3,
          tortoises_authorized: 1,
          agent_gta: "GTA-20-00001A",
        }),
      }),
    );
    const delivery = await submitDelivery({
      email: agent.email,
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 2,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    expect(delivery.status).toBe("submitted");
    expect(delivery.invoiceStatus).toBe("created");
    expect(getQboMockState().invoices.length).toBeGreaterThan(0);
    const capacity = await store.getCapacity(engagement!.id);
    expect(capacity?.acceptedTotal).toBe(2);
  });

  it("keeps FWC data and warnings off agent pages", async () => {
    const engagement = await seedExecuted();
    const agent = await addAgent({
      name: "Pat Example",
      email: "pat@agent.example",
      fwcAgentGta: "GTA-20-00001A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
      agentId: agent.id,
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({
          applicant_name: "<script>alert(1)</script>",
          status: "Pending",
          status_id: 3,
        }),
      }),
    );
    const link = await requestAgentSignInLink(agent.email, await getAgentStore(), { send: false });
    const session = await consumeLoginToken(link.token!);
    cookieJar.set(AGENT_COOKIE, session.sessionToken);
    const listHtml = renderToStaticMarkup(await AgentPermitsPage());
    const detailHtml = renderToStaticMarkup(
      await AgentPermitPage({ params: Promise.resolve({ id: permit.id }) }),
    );
    for (const html of [listHtml, detailHtml]) {
      expect(html).not.toContain("Sample Applicant");
      expect(html).not.toContain("POLK");
      expect(html).not.toContain("GTA-20-00001A");
      expect(html).not.toContain("FWC permit check");
      expect(html).not.toContain("not issued");
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).not.toContain("Sample Recipient Ranch");
    }
  });

  it("emails Van once when a new mismatch appears", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    const store = await getAgentStore();
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...notFoundResult(),
      }),
    );
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-not_found`, "later")).toBe(false);
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-22T15:00:00.000Z",
        ...notFoundResult(),
      }),
    );
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-not_found`, "again")).toBe(false);
  });

  it("hides the admin FWC panel when the flag is off and escapes FWC text when it is on", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({ applicant_name: "<b>Sample Applicant LLC</b>" }),
      }),
    );
    const onHtml = renderToStaticMarkup(await AdminPermitPanel({ engagement: engagement! }));
    expect(onHtml).toContain("FWC permit check");
    expect(onHtml).toContain("&lt;b&gt;Sample Applicant LLC&lt;/b&gt;");
    expect(onHtml).not.toContain("<b>Sample Applicant LLC</b>");
    expect(onHtml).not.toContain("adults authorized");
    expect(onHtml).not.toContain("Issue date");

    process.env.FWC_MATCH_ENABLED = "false";
    const offHtml = renderToStaticMarkup(await AdminPermitPanel({ engagement: engagement! }));
    expect(offHtml).not.toContain("FWC permit check");
    expect(offHtml).not.toContain("This is the right permit");
  });

  it("marks a permit for the next lookup when Van asks to check again", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-26-00123B",
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult(),
      }),
    );
    expect((await listPermitsForLookup()).permits).toHaveLength(0);
    await requestFwcRecheck(permit.id);
    expect((await listPermitsForLookup()).permits.map((row) => row.id)).toEqual([permit.id]);
    expect((await listPermitsForLookup({ refresh: true })).permits).toHaveLength(1);
  });
});
