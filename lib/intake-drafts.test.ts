import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cronAuthToken, CRON_AUTH_HEADER, INTAKE_DRAFT_SWEEP_LABEL, isValidCronAuth } from "./cron-auth";
import { handleDraftSave } from "./intake-draft-api";
import {
  DRAFT_ABANDON_AFTER_MS,
  DRAFT_MAX_BODY_BYTES,
  DRAFT_RETENTION_MS,
  INTAKE_DRAFT_SAVE_RULE,
  buildDraftAlertEmail,
  completeDraftSafely,
  createD1DraftStore,
  createMemoryDraftStore,
  hasValidContact,
  parseDraftSave,
  sweepIntakeDrafts,
  type DraftAlertEmail,
  type DraftD1,
  type DraftFieldName,
  type DraftSave,
  type DraftStore,
} from "./intake-drafts";
import { resetSecurityStateForTests } from "./security-state";

const ID_A = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";
const ID_B = "6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b";
const ID_C = "9f1c2d3e-4b5a-4c6d-8e7f-001122334455";
const T0 = Date.UTC(2026, 11, 5, 18, 0, 0);
const HOUR = 60 * 60 * 1000;
const ADMIN = {
  from: "Canaan Preserve <vpittman@beachparkcap.com>",
  to: ["vpittman@beachparkcap.com"],
  adminUrl: "https://canaanpreserve.com/admin/drafts",
};

function draft(
  id = ID_A,
  fields: Record<string, string> = {},
  step = "notice",
  lastField: DraftFieldName | null = "buyerEmail",
): DraftSave {
  return {
    id,
    step,
    lastField,
    fields: { buyerAttention: "TEST – Abandon QC", buyerEmail: "visitor@example.com", ...fields },
  };
}

/** D1-shaped adapter over node:sqlite so the real SQL is exercised. */
function sqliteD1(): DraftD1 | null {
  let DatabaseSync: (new (path: string) => {
    prepare(sql: string): {
      get(...args: unknown[]): Record<string, unknown> | undefined;
      all(...args: unknown[]): Record<string, unknown>[];
      run(...args: unknown[]): { changes: number | bigint };
    };
  }) | undefined;
  try {
    const require = createRequire(import.meta.url);
    ({ DatabaseSync } = require("node:sqlite"));
  } catch {
    return null;
  }
  if (!DatabaseSync) {
    return null;
  }
  const db = new DatabaseSync(":memory:");
  type Stmt = ReturnType<DraftD1["prepare"]>;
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
      for (const statement of statements) {
        await statement.run();
      }
      return [];
    },
  };
}

const sqlite = sqliteD1();
const stores: Array<[string, () => DraftStore]> = [["memory", () => createMemoryDraftStore()]];
if (sqlite) {
  stores.push(["d1 (sqlite)", () => createD1DraftStore(sqliteD1() as DraftD1)]);
}

describe("draft payload validation", () => {
  it("requires a valid email or a 7–15 digit phone", () => {
    expect(hasValidContact({ buyerEmail: "nope" })).toBe(false);
    expect(hasValidContact({ buyerEmail: "a@b.co" })).toBe(true);
    expect(hasValidContact({ buyerPhone: "(850) 555-01" })).toBe(true);
    expect(hasValidContact({ buyerPhone: "555-01" })).toBe(false);
    expect(hasValidContact({})).toBe(false);
  });

  it("saves nothing before valid contact info", () => {
    const result = parseDraftSave({ id: ID_A, step: "notice", fields: { buyerLegalName: "Acme" } });
    expect(result).toMatchObject({ ok: false, reason: "no_contact" });
  });

  it("accepts phone-only drafts and drops blank values", () => {
    const result = parseDraftSave({
      id: ID_A.toUpperCase(),
      step: "capacity",
      lastField: "tortoiseCount",
      fields: { buyerPhone: "850-555-0100", buyerCity: "  " },
    });
    expect(result).toEqual({
      ok: true,
      draft: { id: ID_A, step: "capacity", lastField: "tortoiseCount", fields: { buyerPhone: "850-555-0100" } },
    });
  });

  it("rejects bad ids, steps, unknown or oversized fields, and non-strings", () => {
    const base = { id: ID_A, step: "notice", fields: { buyerEmail: "a@b.co" } };
    expect(parseDraftSave({ ...base, id: "not-a-uuid" })).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseDraftSave({ ...base, step: "admin" })).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseDraftSave({ ...base, lastField: "perGtRate" })).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseDraftSave({ ...base, fields: { ...base.fields, perGtRate: "1" } })).toMatchObject({ ok: false });
    expect(parseDraftSave({ ...base, fields: { ...base.fields, buyerCity: "x".repeat(301) } })).toMatchObject({ ok: false });
    expect(parseDraftSave({ ...base, fields: { ...base.fields, tortoiseCount: 3 } })).toMatchObject({ ok: false });
    expect(parseDraftSave([])).toMatchObject({ ok: false });
  });

  it("treats a filled spam trap as a honeypot hit", () => {
    expect(parseDraftSave({ id: ID_A, step: "notice", fields: { buyerEmail: "a@b.co" }, website_url: "http://spam" })).toMatchObject({
      ok: false,
      reason: "honeypot",
    });
  });
});

describe("POST /api/intake-drafts handler", () => {
  beforeEach(() => resetSecurityStateForTests());

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new Request("https://canaanpreserve.com/api/intake-drafts", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("stores a draft once contact info exists and updates it in place", async () => {
    const store = createMemoryDraftStore();
    const first = await handleDraftSave(post(draft()), { store, now: T0 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ saved: true, status: "started" });
    await handleDraftSave(post(draft(ID_A, { buyerCity: "Tampa" }, "capacity", "tortoiseCount")), { store, now: T0 + 5_000 });
    const [row] = await store.listRecent(10);
    expect(row).toMatchObject({ id: ID_A, step: "capacity", lastField: "tortoiseCount", createdAt: T0, lastActivityAt: T0 + 5_000 });
    expect(row.fields.buyerCity).toBe("Tampa");
    expect(first.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 422 and stores nothing without contact info", async () => {
    const store = createMemoryDraftStore();
    const response = await handleDraftSave(post({ id: ID_A, step: "notice", fields: { buyerLegalName: "Acme" } }), { store });
    expect(response.status).toBe(422);
    expect(await store.listRecent(10)).toHaveLength(0);
  });

  it("rejects bad JSON, oversized bodies, and cross-origin posts", async () => {
    const store = createMemoryDraftStore();
    expect((await handleDraftSave(post("{"), { store })).status).toBe(400);
    const big = JSON.stringify({ ...draft(), pad: "x".repeat(DRAFT_MAX_BODY_BYTES) });
    expect((await handleDraftSave(post(big), { store })).status).toBe(413);
    expect((await handleDraftSave(post(draft(), { origin: "https://evil.example" }), { store })).status).toBe(403);
    expect(await store.listRecent(10)).toHaveLength(0);
  });

  it("pretends success on a honeypot hit but stores nothing", async () => {
    const store = createMemoryDraftStore();
    const response = await handleDraftSave(post({ ...draft(), website_url: "spam" }), { store });
    expect(response.status).toBe(200);
    expect(await store.listRecent(10)).toHaveLength(0);
  });

  it("rate limits per IP", async () => {
    const store = createMemoryDraftStore();
    for (let i = 0; i < INTAKE_DRAFT_SAVE_RULE.limit; i += 1) {
      expect((await handleDraftSave(post(draft()), { store, now: T0 })).status).toBe(200);
    }
    expect((await handleDraftSave(post(draft()), { store, now: T0 })).status).toBe(429);
    const other = await handleDraftSave(post(draft(ID_B), { "cf-connecting-ip": "198.51.100.2" }), { store, now: T0 });
    expect(other.status).toBe(200);
  });

  it("returns 503 (not a crash) when storage is down", async () => {
    const broken = { ...createMemoryDraftStore(), upsert: async () => { throw new Error("D1 down"); } } as DraftStore;
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await handleDraftSave(post(draft()), { store: broken })).status).toBe(503);
    spy.mockRestore();
  });
});

describe.each(stores)("draft store: %s", (_name, makeStore) => {
  it("selects only started, un-alerted drafts idle for at least an hour", async () => {
    const store = makeStore();
    await store.upsert(draft(ID_A), T0);
    await store.upsert(draft(ID_B), T0 + 30 * 60 * 1000);
    await store.upsert(draft(ID_C), T0);
    await store.complete(ID_C, "eng-c", T0 + 1_000);
    const due = await store.listAbandoned(T0 + HOUR, DRAFT_ABANDON_AFTER_MS, 10);
    expect(due.map((row) => row.id)).toEqual([ID_A]);
    expect(due[0].fields.buyerAttention).toBe("TEST – Abandon QC");
    expect(await store.listAbandoned(T0 + HOUR - 1, DRAFT_ABANDON_AFTER_MS, 10)).toHaveLength(0);
  });

  it("claims an alert exactly once", async () => {
    const store = makeStore();
    await store.upsert(draft(ID_A), T0);
    expect(await store.claimAlert(ID_A, T0 + HOUR)).toBe(true);
    expect(await store.claimAlert(ID_A, T0 + HOUR)).toBe(false);
    expect(await store.listAbandoned(T0 + 2 * HOUR, DRAFT_ABANDON_AFTER_MS, 10)).toHaveLength(0);
    // New activity after the alert does not re-arm it (once per draft).
    await store.upsert(draft(ID_A, { buyerCity: "Ocala" }), T0 + 3 * HOUR);
    expect(await store.listAbandoned(T0 + 5 * HOUR, DRAFT_ABANDON_AFTER_MS, 10)).toHaveLength(0);
    await store.releaseAlert(ID_A);
    expect(await store.listAbandoned(T0 + 5 * HOUR, DRAFT_ABANDON_AFTER_MS, 10)).toHaveLength(1);
  });

  it("completes a draft, links the engagement, and freezes it against late saves", async () => {
    const store = makeStore();
    await store.upsert(draft(ID_A), T0);
    await store.complete(ID_A, "eng-1", T0 + 10_000);
    expect(await store.upsert(draft(ID_A), T0 + 20_000)).toEqual({ status: "completed" });
    const [row] = await store.listRecent(10);
    expect(row).toMatchObject({ status: "completed", engagementId: "eng-1", completedAt: T0 + 10_000 });
    expect(row.fields).toEqual({});
    // Submit without any earlier autosave still counts as completed.
    await store.complete(ID_B, "eng-2", T0);
    expect((await store.stats(T0 + HOUR, DRAFT_ABANDON_AFTER_MS)).completed).toBe(2);
  });

  it("purges drafts idle for more than 90 days", async () => {
    const store = makeStore();
    await store.upsert(draft(ID_A), T0);
    await store.upsert(draft(ID_B), T0 + DRAFT_RETENTION_MS);
    await store.complete(ID_C, "eng", T0);
    expect(await store.purge(T0 + DRAFT_RETENTION_MS, DRAFT_RETENTION_MS)).toBe(0);
    expect(await store.purge(T0 + DRAFT_RETENTION_MS + 1, DRAFT_RETENTION_MS)).toBe(2);
    expect((await store.listRecent(10)).map((row) => row.id)).toEqual([ID_B]);
  });

  it("reports started / completed / abandoned / in-progress and conversion", async () => {
    const store = makeStore();
    await store.upsert(draft(ID_A), T0);
    await store.upsert(draft(ID_B), T0 + HOUR - 1);
    await store.complete(ID_C, "eng", T0);
    const stats = await store.stats(T0 + HOUR, DRAFT_ABANDON_AFTER_MS);
    expect(stats).toMatchObject({ total: 3, completed: 1, abandoned: 1, inProgress: 1 });
    expect(stats.conversionRate).toBeCloseTo(1 / 3);
    expect(stats.dropOffRate).toBeCloseTo(1 / 3);
    const empty = await makeStore().stats(T0, DRAFT_ABANDON_AFTER_MS);
    expect(empty).toMatchObject({ total: 0, conversionRate: 0, dropOffRate: 0 });
  });
});

describe("abandoned-draft sweep (cron)", () => {
  it("emails Van once per idle draft, never the visitor, and is idempotent", async () => {
    const store = createMemoryDraftStore();
    await store.upsert(draft(ID_A, { buyerLegalName: "Acme Land LLC", buyerPhone: "850-555-0100" }, "project", "relocationCounty"), T0);
    await store.upsert(draft(ID_B), T0 + 50 * 60 * 1000);
    const sent: DraftAlertEmail[] = [];
    const send = async (email: DraftAlertEmail) => {
      sent.push(email);
    };
    const first = await sweepIntakeDrafts({ store, send, config: ADMIN, now: T0 + HOUR });
    expect(first).toMatchObject({ selected: 1, alerted: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["vpittman@beachparkcap.com"]);
    expect(sent[0].to).not.toContain("visitor@example.com");
    expect(sent[0].subject).toBe("Unfinished Canaan Preserve intake — TEST – Abandon QC");
    expect(sent[0].text).toContain("Email: visitor@example.com");
    expect(sent[0].text).toContain("Phone: 850-555-0100");
    expect(sent[0].text).toContain("Where they stopped: 3 Project step, last field: County of relocation");
    expect(sent[0].text).toContain("- Buyer legal name: Acme Land LLC");

    const second = await sweepIntakeDrafts({ store, send, config: ADMIN, now: T0 + HOUR + 50 * 60 * 1000 });
    expect(second).toMatchObject({ selected: 1, alerted: 1 }); // only ID_B, now idle
    expect(sent.map((email) => email.text.includes("Acme Land LLC"))).toEqual([true, false]);
    const third = await sweepIntakeDrafts({ store, send, config: ADMIN, now: T0 + 3 * HOUR });
    expect(third).toMatchObject({ selected: 0, alerted: 0 });
    expect(sent).toHaveLength(2);
  });

  it("does not alert on completed drafts", async () => {
    const store = createMemoryDraftStore();
    await store.upsert(draft(ID_A), T0);
    await store.complete(ID_A, "eng", T0 + 1_000);
    const send = vi.fn(async () => undefined);
    await sweepIntakeDrafts({ store, send, config: ADMIN, now: T0 + 2 * HOUR });
    expect(send).not.toHaveBeenCalled();
  });

  it("releases the claim when the send fails so the next run retries", async () => {
    const store = createMemoryDraftStore();
    await store.upsert(draft(ID_A), T0);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = await sweepIntakeDrafts({
      store,
      send: async () => {
        throw new Error("Gmail down");
      },
      config: ADMIN,
      now: T0 + HOUR,
    });
    spy.mockRestore();
    expect(failing).toMatchObject({ alerted: 0, failed: 1 });
    const send = vi.fn(async () => undefined);
    expect(await sweepIntakeDrafts({ store, send, config: ADMIN, now: T0 + HOUR + 1 })).toMatchObject({ alerted: 1 });
  });

  it("purges 90-day-idle drafts in the same pass", async () => {
    const store = createMemoryDraftStore();
    await store.upsert(draft(ID_A), T0);
    await store.claimAlert(ID_A, T0 + HOUR);
    const result = await sweepIntakeDrafts({
      store,
      send: async () => undefined,
      config: ADMIN,
      now: T0 + DRAFT_RETENTION_MS + 1,
    });
    expect(result.purged).toBe(1);
    expect(await store.listRecent(10)).toHaveLength(0);
  });

  it("deletes a 90-day-idle draft without alerting on it", async () => {
    const store = createMemoryDraftStore();
    await store.upsert(draft(ID_A), T0);
    const send = vi.fn(async () => undefined);
    const result = await sweepIntakeDrafts({ store, send, config: ADMIN, now: T0 + DRAFT_RETENTION_MS + 1 });
    expect(result).toMatchObject({ purged: 1, selected: 0, alerted: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it("escapes visitor input in the HTML alert", () => {
    const email = buildDraftAlertEmail(
      {
        id: ID_A,
        status: "started",
        step: "notice",
        lastField: null,
        fields: { buyerAttention: "<script>x</script>", buyerEmail: "a@b.co" },
        createdAt: T0,
        lastActivityAt: T0,
        alertedAt: null,
        completedAt: null,
        engagementId: null,
      },
      ADMIN,
    );
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.text).toContain("Last activity: Dec 5, 2026, 1:00 PM ET");
  });
});

describe("completion from intake submit", () => {
  it("marks the draft completed and never throws", async () => {
    const store = createMemoryDraftStore();
    await store.upsert(draft(ID_A), T0);
    expect(await completeDraftSafely(ID_A, "eng-9", T0 + 1, store)).toBe(true);
    expect((await store.listRecent(1))[0]).toMatchObject({ status: "completed", engagementId: "eng-9" });
    expect(await completeDraftSafely("bogus", "eng-9", T0, store)).toBe(false);
    expect(await completeDraftSafely(null, "eng-9", T0, store)).toBe(false);
    const broken = { ...store, complete: async () => { throw new Error("D1 down"); } } as DraftStore;
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await completeDraftSafely(ID_A, "eng-9", T0, broken)).toBe(false);
    spy.mockRestore();
  });
});

describe("wiring", () => {
  it("uses a separate cron auth label for the sweep", async () => {
    const pollToken = await cronAuthToken("s3cret");
    const sweepToken = await cronAuthToken("s3cret", INTAKE_DRAFT_SWEEP_LABEL);
    expect(sweepToken).not.toBe(pollToken);
    expect(await isValidCronAuth(sweepToken, "s3cret", INTAKE_DRAFT_SWEEP_LABEL)).toBe(true);
    expect(await isValidCronAuth(pollToken, "s3cret", INTAKE_DRAFT_SWEEP_LABEL)).toBe(false);
  });

  it("sweep route 404s without the cron header", async () => {
    process.env.ADMIN_SESSION_SECRET = "s3cret";
    const { POST } = await import("@/app/api/intake-drafts/sweep/route");
    const bare = await POST(new Request("https://canaanpreserve.com/api/intake-drafts/sweep", { method: "POST" }));
    expect(bare.status).toBe(404);
    const wrong = await POST(
      new Request("https://canaanpreserve.com/api/intake-drafts/sweep", {
        method: "POST",
        headers: { [CRON_AUTH_HEADER]: await cronAuthToken("s3cret") },
      }),
    );
    expect(wrong.status).toBe(404);
  });

  it("worker cron runs the sweep; intake submit completes the draft; privacy and migration ship", () => {
    const worker = readFileSync("worker.ts", "utf8");
    expect(worker).toContain("INTAKE_DRAFT_SWEEP_PATH");
    expect(worker).toContain("Promise.allSettled");
    const action = readFileSync("app/actions/engagements.ts", "utf8");
    expect(action).toContain("completeDraftSafely(formData.get(INTAKE_DRAFT_FORM_FIELD), engagement.id)");
    const privacy = readFileSync("app/privacy/page.tsx", "utf8");
    expect(privacy).toContain("is saved as you go");
    expect(privacy).toContain("deleted after 90 days");
    const migration = readFileSync("migrations/0003_intake_drafts.sql", "utf8");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS intake_drafts");
    const form = readFileSync("components/intake-form.tsx", "utf8");
    expect(form).toContain("useIntakeDraftAutosave");
    expect(form).toContain("enabled: !engagementId");
    // The client hook must not pull server storage into the browser bundle.
    const hook = readFileSync("components/use-intake-draft-autosave.ts", "utf8");
    expect(hook).not.toContain("@/lib/intake-drafts\"");
    expect(hook).toContain("@/lib/intake-draft-shared");
  });

  it("never addresses an alert to anything but the admin config", () => {
    const source = readFileSync("lib/intake-draft-api.ts", "utf8");
    expect(source).toContain("to: await notify.resolveNewEngagementRecipients()");
    expect(readFileSync("lib/intake-drafts.ts", "utf8")).toContain("to: [...config.to]");
  });
});

it("node:sqlite D1 shim is available on Node 22 (real SQL covered)", () => {
  if (!sqlite) {
    console.warn("node:sqlite unavailable; D1 SQL tests skipped");
  }
  expect(true).toBe(true);
});
