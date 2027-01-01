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
import { createD1FwcStore, resetFwcStoreForTests, getFwcStore } from "./fwc/store";
import { createD1AgentStore } from "./agent/store";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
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
    query: "GTX-99-90001B",
    result: "found",
    permit_number: "GTX-99-90001B",
    application_number: "990001",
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
    agent_gta: "GTA-99-90001A",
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
      base_permit_number: "GTX-99-90001",
      amendment_letter: "B",
      family: [
        {
          permit_or_application_number: "GTX-99-90001A",
          application_number: "990002",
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

function notFoundResult(query = "GTX-99-90001B"): FwcGoodResult {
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
      fwcAgentGta: "GTA-99-90001A",
    });
    await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
      permitNumber: "GTX-99-90001B",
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
      permitNumber: "GTX-99-90001B",
    });
    const listed = await listPermitsForLookup();
    expect(listed.permits[0].check_version).toBe(1);
    await changePermitNumber(permit.id, "GTX-99-90001C");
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
    expect((await (await getAgentStore()).getPermit(permit.id))?.permitNumber).toBe("GTX-99-90001C");
  });

  it("treats repeated posts as harmless and never lets an older result overwrite a newer one", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
      fwcAgentGta: "GTA-99-90001A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
          agent_gta: "GTA-99-90002A",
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
      permitNumber: "GTX-99-90001B",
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
    await changePermitNumber(permit.id, "GTX-99-90001C");
    expect((await (await getFwcStore()).getCheck(permit.id))?.confirmedAt).toBeNull();
  });

  it("shows amendment versions and never switches the permit number by itself", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001A",
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({
          query: "GTX-99-90001A",
          permit_number: "GTX-99-90001A",
          status: "Renewed/Amended",
          status_id: 19,
          amendment: {
            base_permit_number: "GTX-99-90001",
            amendment_letter: "A",
            family: [
              {
                permit_or_application_number: "GTX-99-90001B",
                application_number: "990001",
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
    expect(views[0].amendmentChoices.map((row) => row.permitNumber)).toContain("GTX-99-90001B");
    expect((await (await getAgentStore()).getPermit(permit.id))?.permitNumber).toBe("GTX-99-90001A");
  });

  it("suggests one matching agent and suggests none when two agents share a number", async () => {
    const engagement = await seedExecuted();
    const first = await addAgent({
      name: "Pat Example",
      email: "pat@agent.example",
      fwcAgentGta: "gta-99-90001 a",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
      fwcAgentGta: "GTA-99-90001A",
    });
    views = await loadAdminFwcViews(engagement!.id);
    expect(views[0].suggestedAgent).toBeNull();
    expect(views[0].suggestionNote).toMatch(/More than one/);
  });

  it("keeps the last good data when a later lookup fails", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
        query: "GTX-99-90001B",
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
      fwcAgentGta: "GTA-99-90002A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
          agent_gta: "GTA-99-90001A",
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
      fwcAgentGta: "GTA-99-90001A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
      expect(html).not.toContain("GTA-99-90001A");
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
      permitNumber: "GTX-99-90001B",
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
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-not_found`, "later")).toBe(false);
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-22T15:00:00.000Z",
        ...notFoundResult(),
      }),
    );
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-not_found`, "again")).toBe(false);
  });

  it("hides the admin FWC panel when the flag is off and escapes FWC text when it is on", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
      permitNumber: "GTX-99-90001B",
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

  it("says a renewed permit version was replaced and points to the issued version", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001A",
    });
    const views = async () => (await loadAdminFwcViews(engagement!.id))[0];
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({
          query: "GTX-99-90001A",
          permit_number: "GTX-99-90001A",
          status: "Renewed/Amended",
          status_id: 19,
          amendment: {
            base_permit_number: "GTX-99-90001",
            amendment_letter: "A",
            family: [
              {
                permit_or_application_number: "GTX-99-90001B",
                application_number: "990001",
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
    const replaced = await views();
    expect(replaced.statusLabel).toBe("Replaced by a newer version");
    expect(replaced.warnings.map((row) => row.code)).toEqual(["replaced"]);
    expect(replaced.warnings[0].message).toContain("GTX-99-90001B");
    expect(replaced.warnings[0].message).not.toMatch(/not issued/);
    expect(replaced.amendmentChoices.map((row) => row.permitNumber)).toEqual(["GTX-99-90001B"]);

    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-22T15:00:00.000Z",
        ...foundResult({
          query: "GTX-99-90001A",
          permit_number: "GTX-99-90001A",
          status: "Renewed/Amended",
          status_id: 19,
          amendment: {
            base_permit_number: "GTX-99-90001",
            amendment_letter: "A",
            family: [],
            family_complete: true,
          },
        }),
      }),
    );
    const missingIssued = await views();
    expect(missingIssued.statusLabel).toBe("Replaced by a newer version");
    expect(missingIssued.warnings[0].message).toMatch(/No current issued version was found/);
    expect(missingIssued.warnings[0].message).toMatch(/Check with FWC/);
    expect(missingIssued.amendmentChoices).toEqual([]);

    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-23T15:00:00.000Z",
        ...foundResult({
          query: "GTX-99-90001A",
          permit_number: "GTX-99-90001A",
          status: "Pending",
          status_id: 3,
        }),
      }),
    );
    const pending = await views();
    expect(pending.warnings.map((row) => row.code)).toContain("not_issued");
    expect(pending.warnings.find((row) => row.code === "not_issued")?.message).toContain("Pending");
  });

  it("compares GTA numbers without the ending letter and displays them as given", async () => {
    const engagement = await seedExecuted();
    const agent = await addAgent({
      name: "Pat Example",
      email: "pat-gta@agent.example",
      fwcAgentGta: "GTA-99-90001A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
      agentId: agent.id,
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({ agent_gta: "GTA-99-90001B" }),
      }),
    );
    const view = (await loadAdminFwcViews(engagement!.id))[0];
    expect(view.warnings.some((row) => row.code === "agent_differs")).toBe(false);
    expect(view.lastGood?.agent_gta).toBe("GTA-99-90001B");
    expect((await (await getAgentStore()).getAgent(agent.id))?.fwcAgentGta).toBe("GTA-99-90001A");

    await addAgent({
      name: "Riley Example",
      email: "riley-gta@agent.example",
      fwcAgentGta: "GTA-99-90001C",
    });
    const two = (await loadAdminFwcViews(engagement!.id))[0];
    expect(two.suggestedAgent).toBeNull();
    expect(two.suggestionNote).toMatch(/More than one/);
  });

  it("keeps a Check again request made while a lookup is in flight", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
    });
    const listed = await listPermitsForLookup();
    expect(listed.permits[0].check_version).toBe(1);
    await requestFwcRecheck(permit.id);
    const inFlight = await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult(),
      }),
    );
    expect(inFlight.accepted).toBe(true);
    const afterInFlight = await (await getFwcStore()).getCheck(permit.id);
    expect(afterInFlight?.recheckRequested).toBe(true);
    expect(afterInFlight?.lastGood?.applicant_name).toBe("Sample Applicant LLC");
    expect((await listPermitsForLookup()).permits.map((row) => row.check_version)).toEqual([2]);

    const current = await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 2,
        checked_at: "2026-03-22T15:00:00.000Z",
        ...foundResult(),
      }),
    );
    expect(current.accepted).toBe(true);
    expect((await (await getFwcStore()).getCheck(permit.id))?.recheckRequested).toBe(false);
  });

  it("refuses a future checked_at and does not let a stored future time stick the permit", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
    });
    await listPermitsForLookup();
    const now = new Date("2026-03-21T15:00:00.000Z");
    const future = await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T16:00:00.000Z",
        ...foundResult(),
      }),
      { now },
    );
    expect(future).toEqual({ accepted: false, reason: "future_checked_at" });
    expect((await (await getFwcStore()).getCheck(permit.id))?.lastGood).toBeNull();

    const store = await getFwcStore();
    const check = await store.getCheck(permit.id);
    await store.saveCheck({
      ...check!,
      lastResultAt: "2026-03-22T15:00:00.000Z",
      lastSuccessAt: "2026-03-22T15:00:00.000Z",
      lastGood: foundResult({ county: "LEE" }),
    });
    const recovered = await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({ county: "POLK" }),
      }),
      { now },
    );
    expect(recovered.accepted).toBe(true);
    expect((await store.getCheck(permit.id))?.lastGood?.county).toBe("POLK");
  });

  it("alerts again when a mismatch clears and later comes back", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-not_found`, "later")).toBe(false);
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-22T15:00:00.000Z",
        ...foundResult(),
      }),
    );
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-not_found`, "cleared")).toBe(true);
    await store.clearAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-not_found`);
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-23T15:00:00.000Z",
        ...notFoundResult(),
      }),
    );
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-not_found`, "again")).toBe(false);
  });

  it("hides the assign suggestion when that agent is already assigned", async () => {
    const engagement = await seedExecuted();
    const agent = await addAgent({
      name: "Pat Example",
      email: "pat-assigned@agent.example",
      fwcAgentGta: "GTA-99-90001A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
      agentId: agent.id,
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
    const view = (await loadAdminFwcViews(engagement!.id))[0];
    expect(view.suggestedAgent).toBeNull();
    expect(permit.agentId).toBe(agent.id);
  });

  it("keeps the submitted permit number on deliveries and pending invoices after a number change", async () => {
    const engagement = await seedExecuted();
    const agent = await addAgent({
      name: "Pat Example",
      email: "pat-delivery@agent.example",
      fwcAgentGta: "GTA-99-90001A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
    const delivery = await submitDelivery({
      email: agent.email,
      permitId: permit.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      http: { fetch: qboMockFetch() },
    });
    await changePermitNumber(permit.id, "GTX-99-90001C");
    const saved = await store.getDelivery(delivery.id);
    expect(saved?.permitNumber).toBe("GTX-99-90001B");
    const invoice = getQboMockState().invoices[0];
    expect(JSON.stringify(invoice)).toContain("GTX-99-90001B");
    expect(JSON.stringify(invoice)).not.toContain("GTX-99-90001C");
    const html = renderToStaticMarkup(await AdminPermitPanel({ engagement: engagement! }));
    expect(html).toContain("Submitted under permit GTX-99-90001B");
    expect(html).toContain("Existing deliveries and invoices keep the permit number they were saved with.");
  });

  it("does not list permits on hidden engagements and lists them again after restore", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
    });
    await saveEngagement({ ...engagement!, archivedAt: new Date().toISOString() });
    expect((await listPermitsForLookup({ refresh: true })).permits).toHaveLength(0);
    await saveEngagement({ ...engagement!, archivedAt: null });
    expect((await listPermitsForLookup({ refresh: true })).permits.map((row) => row.id)).toEqual([permit.id]);
  });

  it("lets a newer result win when two saves race", async () => {
    const db = sqliteD1();
    const agents = createD1AgentStore(db);
    const fwc = createD1FwcStore(db);
    process.env.QBO_SETUP_ENABLED = "true";
    process.env.FWC_MATCH_ENABLED = "true";
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
      store: agents,
    });
    await listPermitsForLookup({ agentStore: agents, fwcStore: fwc });
    const newer = parseFwcPostedResult({
      permit_id: permit.id,
      check_version: 1,
      checked_at: "2026-03-22T15:00:00.000Z",
      ...foundResult({ county: "POLK" }),
    });
    const older = parseFwcPostedResult({
      permit_id: permit.id,
      check_version: 1,
      checked_at: "2026-03-21T15:00:00.000Z",
      ...foundResult({ county: "LEE" }),
    });
    await applyFwcResult(newer, { agentStore: agents, fwcStore: fwc });
    const lateOlder = await applyFwcResult(older, { agentStore: agents, fwcStore: fwc });
    expect(lateOlder.accepted).toBe(false);
    expect((await fwc.getCheck(permit.id))?.lastGood?.county).toBe("POLK");

    const check = await fwc.getCheck(permit.id);
    const olderWrite = await fwc.saveCheckResult(
      { ...check!, lastResultAt: "2026-03-20T15:00:00.000Z", lastGood: foundResult({ county: "LEE" }) },
      {
        expectedCheckVersion: check!.checkVersion,
        expectedPermitNumber: "GTX-99-90001B",
        futureCutoffIso: "2026-03-23T15:00:00.000Z",
      },
    );
    expect(olderWrite).toBe(false);
    expect((await fwc.getCheck(permit.id))?.lastGood?.county).toBe("POLK");
  });

  it("applies migration 0006 before or after the runtime schema", async () => {
    const migration = readFileSync("migrations/0006_fwc_match.sql", "utf8");
    const statements = migration
      .split(";")
      .map((part) => part.replace(/--.*$/gm, "").trim())
      .filter(Boolean);

    async function applyMigration(db: ReturnType<typeof sqliteD1>) {
      for (const sql of statements) {
        await db.prepare(sql).run();
      }
    }

    const runtimeFirst = sqliteD1();
    const runtimeAgents = createD1AgentStore(runtimeFirst);
    await runtimeAgents.saveAgent({
      id: "agent-runtime",
      name: "Pat Example",
      email: "runtime@agent.example",
      status: "active",
      invitedAt: null,
      deactivatedAt: null,
      createdAt: new Date().toISOString(),
      fwcAgentGta: "GTA-99-90001A",
      firmId: null,
    });
    await applyMigration(runtimeFirst);
    expect((await runtimeAgents.getAgent("agent-runtime"))?.fwcAgentGta).toBe("GTA-99-90001A");

    const migrationFirst = sqliteD1();
    await migrationFirst
      .prepare(
        `CREATE TABLE IF NOT EXISTS agents (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL,
          email_normalized TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL,
          invited_at TEXT,
          deactivated_at TEXT,
          created_at TEXT NOT NULL
        )`,
      )
      .run();
    await applyMigration(migrationFirst);
    const migratedAgents = createD1AgentStore(migrationFirst);
    await migratedAgents.saveAgent({
      id: "agent-migration",
      name: "Pat Example",
      email: "migration@agent.example",
      status: "active",
      invitedAt: null,
      deactivatedAt: null,
      createdAt: new Date().toISOString(),
      fwcAgentGta: "GTA-99-90001A",
      firmId: null,
    });
    expect((await migratedAgents.getAgent("agent-migration"))?.fwcAgentGta).toBe("GTA-99-90001A");
  });

  it("shows Last checked in Eastern time with its label", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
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
    const html = renderToStaticMarkup(await AdminPermitPanel({ engagement: engagement! }));
    expect(html).toContain("Last checked");
    expect(html).toContain("ET");
    expect(html).not.toContain(" MT");
  });

  it("alerts again when the permit number changes and the same mismatch remains", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
    });
    const store = await getAgentStore();
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...notFoundResult("GTX-99-90001B"),
      }),
    );
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-not_found`, "later")).toBe(false);
    await changePermitNumber(permit.id, "GTX-99-90001C");
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 2,
        checked_at: "2026-03-22T15:00:00.000Z",
        ...notFoundResult("GTX-99-90001C"),
      }),
    );
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001C-not_found`, "fresh")).toBe(false);
  });

  it("does not overwrite a Check again that lands between the result read and write", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
    });
    await listPermitsForLookup();
    const fwc = await getFwcStore();
    let injected = false;
    const racing = {
      ...fwc,
      saveCheckResult: async (...args: Parameters<typeof fwc.saveCheckResult>) => {
        if (!injected) {
          injected = true;
          await requestFwcRecheck(permit.id);
        }
        return fwc.saveCheckResult(...args);
      },
    };
    const outcome = await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult(),
      }),
      { fwcStore: racing },
    );
    expect(outcome.accepted).toBe(true);
    const check = await fwc.getCheck(permit.id);
    expect(check?.checkVersion).toBe(2);
    expect(check?.recheckRequested).toBe(true);
    expect(check?.lastGood?.applicant_name).toBe("Sample Applicant LLC");
  });

  it("does not email again when one of two warnings clears and the other remains", async () => {
    const engagement = await seedExecuted();
    const agent = await addAgent({
      name: "Pat Example",
      email: "pat-two-warnings@agent.example",
      fwcAgentGta: "GTA-99-90002A",
    });
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001B",
      agentId: agent.id,
    });
    const store = await getAgentStore();
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({
          status: "Pending",
          status_id: 3,
          agent_gta: "GTA-99-90001A",
        }),
      }),
    );
    expect(
      await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-agent_differs,not_issued`, "later"),
    ).toBe(false);
    await updateAgent({
      agentId: agent.id,
      name: agent.name,
      email: agent.email,
      fwcAgentGta: "GTA-99-90001A",
    });
    expect(await store.claimAlert(`fwc-mismatch-${permit.id}-GTX-99-90001B-not_issued`, "remain")).toBe(true);
    expect((await (await getFwcStore()).getCheck(permit.id))?.lastMismatchFingerprint).toBe("not_issued");
  });

  it("shows one replaced status and does not offer the same permit number", async () => {
    const engagement = await seedExecuted();
    const permit = await addPermit({
      engagementId: engagement!.id,
      permitNumber: "GTX-99-90001A",
    });
    await listPermitsForLookup();
    await applyFwcResult(
      parseFwcPostedResult({
        permit_id: permit.id,
        check_version: 1,
        checked_at: "2026-03-21T15:00:00.000Z",
        ...foundResult({
          query: "GTX-99-90001A",
          permit_number: "GTX-99-90001A",
          status: "Renewed/Amended",
          status_id: 19,
          amendment: {
            base_permit_number: "GTX-99-90001",
            amendment_letter: "A",
            family: [],
            family_complete: true,
          },
        }),
      }),
    );
    const html = renderToStaticMarkup(await AdminPermitPanel({ engagement: engagement! }));
    expect(html).toContain("Replaced by a newer version");
    expect(html).not.toContain("Renewed/Amended");
    expect(html).not.toContain("FWC shows more than one version");
    expect(html).not.toContain("Use GTX-99-90001A");
  });
});
