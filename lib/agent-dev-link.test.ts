import { vi } from "vitest";

const requestHeaders = new Map<string, string>();
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => requestHeaders.get(name.toLowerCase()) ?? null,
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
vi.mock("next/server", () => ({ after: (fn: () => void) => fn() }));

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestAgentLink } from "@/app/actions/agent";
import { addPermit } from "./agent/service";
import { resetAgentStoreForTests } from "./agent/store";
import { agentDevConfirmUrl, canShowAgentDevLink, originFromRequestHeaders } from "./agent/dev-link";
import { resetStoreCache } from "./storage/resolve";
import { createEngagementRecord, saveEngagement } from "./store";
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

describe("agent local test links", () => {
  const original = { ...process.env };

  beforeEach(() => {
    requestHeaders.clear();
    process.env.STORAGE_ADAPTER = "file";
    process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-dev-link-"));
    process.env.QBO_SETUP_ENABLED = "true";
    process.env.AGENT_PORTAL_ENABLED = "true";
    process.env.QBO_ENVIRONMENT = "mock";
    process.env.AGENT_DEV_SHOW_LINK = "true";
    process.env.APP_URL = "https://canaan-preserve-preview.canaanpreserve.workers.dev";
    resetStoreCache();
    resetAgentStoreForTests();
  });

  afterEach(() => {
    process.env = { ...original };
    resetStoreCache();
    resetAgentStoreForTests();
  });

  it("builds a clickable absolute confirm URL from the request origin", async () => {
    const created = await createEngagementRecord(intake);
    await saveEngagement({
      ...created,
      status: "executed",
      effectiveDate: "2026-01-15",
      executedAt: "2026-01-20T00:00:00.000Z",
    });
    await addPermit({
      engagementId: created.id,
      permitNumber: "GT-LINK",
      agentName: "Casey Nguyen",
      agentEmail: "casey@agent.example",
    });
    requestHeaders.set("origin", "https://canaan-preserve-preview.canaanpreserve.workers.dev");
    const form = new FormData();
    form.set("email", "casey@agent.example");
    const state = await requestAgentLink({}, form);
    expect(state.testLink).toMatch(
      /^https:\/\/canaan-preserve-preview\.canaanpreserve\.workers\.dev\/agent\/confirm\?token=/,
    );
    expect(state.message).not.toContain("/agent/confirm");
    expect(state.testLink).not.toMatch(/^\/agent\/confirm/);
    const formSrc = readFileSync("components/agent-sign-in-form.tsx", "utf8");
    expect(formSrc).toContain("href={state.testLink}");
    expect(formSrc).toContain("{state.testLink}");
  });

  it("does not show a test link when production would hide it", async () => {
    process.env.APP_URL = "https://canaanpreserve.com";
    expect(
      canShowAgentDevLink({
        AGENT_DEV_SHOW_LINK: "true",
        QBO_ENVIRONMENT: "mock",
        APP_URL: "https://canaanpreserve.com",
      }),
    ).toBe(false);
    const form = new FormData();
    form.set("email", "casey@agent.example");
    requestHeaders.set("origin", "https://canaanpreserve.com");
    const state = await requestAgentLink({}, form);
    expect(state.testLink).toBeUndefined();
    expect(state.message ?? "").not.toContain("Local test link");
  });

  it("reads the request origin from Origin or the forwarded host", () => {
    expect(
      originFromRequestHeaders({
        get: (name) => (name === "origin" ? "https://canaan-preserve-preview.canaanpreserve.workers.dev" : null),
      }),
    ).toBe("https://canaan-preserve-preview.canaanpreserve.workers.dev");
    expect(
      originFromRequestHeaders({
        get: (name) =>
          name === "x-forwarded-host"
            ? "canaan-preserve-preview.canaanpreserve.workers.dev"
            : name === "x-forwarded-proto"
              ? "https"
              : null,
      }),
    ).toBe("https://canaan-preserve-preview.canaanpreserve.workers.dev");
    expect(agentDevConfirmUrl("https://canaan-preserve-preview.canaanpreserve.workers.dev", "tok en")).toBe(
      "https://canaan-preserve-preview.canaanpreserve.workers.dev/agent/confirm?token=tok%20en",
    );
  });
});
