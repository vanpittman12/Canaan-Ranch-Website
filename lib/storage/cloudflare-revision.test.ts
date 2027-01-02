import { createRequire } from "node:module";
import { vi } from "vitest";

type SqliteStatement = {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): { changes: number | bigint };
};
type SqliteDb = { prepare(query: string): SqliteStatement };

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDb;
};

const sqlite = { db: null as SqliteDb | null };

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: {
      ENGAGEMENTS: {
        prepare(query: string) {
          const db = sqlite.db!;
          let bound: unknown[] = [];
          const statement = {
            bind(...values: unknown[]) {
              bound = values;
              return statement;
            },
            async all<T>() {
              return { results: db.prepare(query).all(...bound) as T[] };
            },
            async first<T>() {
              return (db.prepare(query).get(...bound) as T | undefined) ?? null;
            },
            async run() {
              const result = db.prepare(query).run(...bound);
              return { success: true, meta: { changes: Number(result.changes) } };
            },
          };
          return statement;
        },
        async batch(statements: Array<{ run: () => Promise<unknown> }>) {
          const results = [];
          for (const statement of statements) {
            results.push(await statement.run());
          }
          return results;
        },
      },
      UPLOADS: {
        async put() {
          return undefined;
        },
        async get() {
          return null;
        },
      },
    },
  }),
}));

import { beforeEach, describe, expect, it } from "vitest";
import { cloudflareStore, resetCloudflareSchemaForTests } from "./cloudflare";

const intake = {
  buyerLegalName: "Suncoast Land Partners LLC",
  buyerAttention: "Morgan Hale",
  buyerTitle: "President",
  buyerEmail: "morgan@suncoast.example",
  buyerStreet: "400 Harbour Island Boulevard",
  buyerCity: "Tampa",
  buyerState: "FL",
  buyerPostalCode: "33602",
  buyerPhone: "813-555-0190",
  tortoiseCount: 10,
  perGtRate: 6000,
  relocationCounty: "Hillsborough",
  authorizedAgentName: "Casey Nguyen",
  authorizedAgentCompany: "Suncoast Permitting",
  donorCompanyAffiliation: "Lennar",
  donorSiteName: "Harbour tract",
  donorSiteDescription: "",
  buyerWitnessName: "Riley Chen",
  buyerWitnessEmail: "riley@suncoast.example",
  sellerWitnessName: "Andrew Fuddy",
  sellerWitnessEmail: "witness@canaanpreserve.com",
};

describe("cloudflare engagement revision", () => {
  beforeEach(() => {
    sqlite.db = new DatabaseSync(":memory:");
    resetCloudflareSchemaForTests();
  });

  it("increments revision inside the update so two saves cannot share one", async () => {
    const created = await cloudflareStore.createEngagementRecord(intake);
    expect(created.revision).toBe(1);

    const first = await cloudflareStore.saveEngagement({
      ...created,
      intake: { ...created.intake, buyerPhone: "813-555-0101" },
    });
    const second = await cloudflareStore.saveEngagement({
      ...created,
      docusign: { ...created.docusign, envelopeId: "env-sql", status: "sent", sentAt: "2026-06-01T12:00:00.000Z" },
    });
    expect(first.revision).toBe(2);
    expect(second.revision).toBe(3);
    expect(second.docusign.envelopeId).toBe("env-sql");

    const stale = await cloudflareStore.saveEngagementIfUnchanged(
      {
        ...created,
        intake: { ...created.intake, perGtRate: 5000 },
      },
      1,
    );
    expect(stale).toBeNull();
    const stored = await cloudflareStore.getEngagement(created.id);
    expect(stored?.revision).toBe(3);
    expect(stored?.docusign.envelopeId).toBe("env-sql");
    expect(stored?.intake.perGtRate).toBe(6000);
  });

  it("treats a missing revision as 0 and then increments it in SQL", async () => {
    const created = await cloudflareStore.createEngagementRecord(intake);
    const legacy = { ...created, revision: undefined };
    sqlite.db!
      .prepare(`UPDATE engagements SET payload = ? WHERE id = ?`)
      .run(JSON.stringify(legacy), created.id);

    const saved = await cloudflareStore.saveEngagementIfUnchanged(
      { ...created, intake: { ...created.intake, buyerCity: "Clearwater" } },
      0,
    );
    expect(saved?.revision).toBe(1);
    expect(saved?.intake.buyerCity).toBe("Clearwater");
  });
});
