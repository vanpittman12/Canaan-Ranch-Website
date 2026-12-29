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
vi.mock("./agent/store", async () => {
  const actual = await vi.importActual<typeof import("./agent/store")>("./agent/store");
  return {
    ...actual,
    getAgentStore: async () => {
      if (!storeHolder.store) {
        throw new Error("D1 store is not ready");
      }
      return storeHolder.store;
    },
  };
});

const storeHolder: { store: AgentStore | null } = { store: null };

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { submitAgentDelivery } from "@/app/actions/agent";
import {
  assignEngagementPermit,
  confirmAdminNoInvoice,
  deactivateAdminAgent,
  inviteAdminAgent,
  reactivateAdminAgent,
} from "@/app/actions/qbo-admin";
import AgentPermitsPage from "@/app/agent/permits/page";
import AgentPermitPage from "@/app/agent/permits/[id]/page";
import { ADMIN_COOKIE, createAdminSession } from "./auth";
import { createD1AgentStore, type AgentStore } from "./agent/store";
import {
  AGENT_COOKIE,
  addAgent,
  addPermit,
  assignPermit,
  consumeLoginToken,
  deactivateAgent,
  reactivateAgent,
  requestAgentSignInLink,
  submitDelivery,
  updateAgent,
} from "./agent/service";
import { resetStoreCache } from "./storage/resolve";
import { saveEngagement } from "./store";
import type { IntakeFields } from "./types";

const intake = (buyer: string, email: string): IntakeFields => ({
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
  authorizedAgentCompany: "Buyer Permitting",
  donorCompanyAffiliation: "Lennar",
  donorSiteName: "Harbour test",
  donorSiteDescription: "Test",
  buyerWitnessName: "Lee Park",
  buyerWitnessEmail: "lee@ridge.example",
  sellerWitnessName: "Canaan Witness",
  sellerWitnessEmail: "vpittman@bourne-partners.com",
});

let store: AgentStore;
let dispose: (() => Promise<void>) | undefined;

beforeAll(async () => {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ ENGAGEMENTS: Parameters<typeof createD1AgentStore>[0] }>({
    configPath: path.join(process.cwd(), "wrangler.jsonc"),
    persist: false,
  });
  store = createD1AgentStore(proxy.env.ENGAGEMENTS);
  storeHolder.store = store;
  dispose = () => proxy.dispose();
});

afterAll(async () => {
  await dispose?.();
});

beforeEach(() => {
  cookieJar.clear();
  process.env.STORAGE_ADAPTER = "file";
  process.env.STORAGE_DATA_DIR = mkdtempSync(path.join(tmpdir(), "canaan-access-"));
  process.env.QBO_SETUP_ENABLED = "true";
  process.env.AGENT_PORTAL_ENABLED = "true";
  process.env.QBO_ENVIRONMENT = "mock";
  resetStoreCache();
});

async function seedBuyer(buyer: string, email: string) {
  const { createEngagementRecord } = await import("./store");
  const created = await createEngagementRecord(intake(buyer, email));
  await saveEngagement({
    ...created,
    status: "executed",
    effectiveDate: "2026-01-15",
    executedAt: "2026-01-20T00:00:00.000Z",
  });
  return (await import("./store")).getEngagement(created.id);
}

async function signIn(email: string) {
  const link = await requestAgentSignInLink(email, store, { send: false });
  const session = await consumeLoginToken(link.token!, store);
  cookieJar.set(AGENT_COOKIE, session.sessionToken);
  return session.sessionToken;
}

function deliveryForm(nonce: string) {
  const form = new FormData();
  form.set("deliveryDate", "2026-02-01");
  form.set("adults", "1");
  form.set("juveniles", "0");
  form.set("submitNonce", nonce);
  form.set("note", "");
  return form;
}

async function signInAdmin() {
  cookieJar.set(ADMIN_COOKIE, await createAdminSession());
}

describe("Canaan agent access on real local D1", () => {
  it("keeps each agent on their own permits and hides buyer contact and prices", async () => {
    const shared = await seedBuyer("Shared Buyer LLC", "shared@buyer.example");
    const other = await seedBuyer("Other Buyer LLC", "other@buyer.example");
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    const agentB = await addAgent({ name: "Agent B", email: `b-${suffix}@agent.example`, store });
    await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-A",
      agentId: agentA.id,
      store,
    });
    const permitB = await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-B",
      agentId: agentB.id,
      store,
    });
    await addPermit({
      engagementId: other!.id,
      permitNumber: "GT-A2",
      agentId: agentA.id,
      store,
    });

    await signIn(agentA.email);
    const listHtml = renderToStaticMarkup(await AgentPermitsPage());
    expect(listHtml).toContain("GT-A");
    expect(listHtml).toContain("GT-A2");
    expect(listHtml).toContain("Shared Buyer LLC");
    expect(listHtml).toContain("Other Buyer LLC");
    expect(listHtml).not.toContain("GT-B");
    expect(listHtml).not.toContain("Agent B");
    expect(listHtml).not.toContain("shared@buyer.example");
    expect(listHtml).not.toContain("813-555-0190");
    expect(listHtml).not.toContain("6000");

    await expect(AgentPermitPage({ params: Promise.resolve({ id: permitB.id }) })).rejects.toThrow("notFound");
    const blocked = await submitAgentDelivery(permitB.id, {}, deliveryForm(crypto.randomUUID()));
    expect(blocked.error).toMatch(/Permit not found/);
  });

  it("reassigns a permit and keeps the original submitter on past deliveries", async () => {
    const shared = await seedBuyer("Shared Buyer LLC", "shared@buyer.example");
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    const agentB = await addAgent({ name: "Agent B", email: `b-${suffix}@agent.example`, store });
    const permitA = await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-A",
      agentId: agentA.id,
      store,
    });
    await submitDelivery({
      email: agentA.email,
      permitId: permitA.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
    });
    await assignPermit(permitA.id, agentB.id, store);
    await expect(
      submitDelivery({
        email: agentA.email,
        permitId: permitA.id,
        deliveryDate: "2026-02-02",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-02T15:00:00.000Z"),
        store,
      }),
    ).rejects.toThrow(/Permit not found/);
    await signIn(agentB.email);
    const history = renderToStaticMarkup(await AgentPermitPage({ params: Promise.resolve({ id: permitA.id }) }));
    expect(history).toContain("2026-02-01");
    expect((await store.listDeliveriesForPermit(permitA.id)).some((row) => row.submittedByEmail === agentA.email)).toBe(
      true,
    );
  });

  it("rejects a delivery when reassignment happens between the permit check and the insert", async () => {
    const shared = await seedBuyer("Shared Buyer LLC", "shared@buyer.example");
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    const agentB = await addAgent({ name: "Agent B", email: `b-${suffix}@agent.example`, store });
    const permit = await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-RACE",
      agentId: agentA.id,
      store,
    });
    const wrapped: AgentStore = {
      ...store,
      recordDelivery: async (delivery, reserved, override, agentEmail) => {
        await assignPermit(permit.id, agentB.id, store);
        return store.recordDelivery(delivery, reserved, override, agentEmail);
      },
    };
    await expect(
      submitDelivery({
        email: agentA.email,
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store: wrapped,
      }),
    ).rejects.toThrow(/Permit not found/);
    expect(await store.listDeliveriesForPermit(permit.id)).toHaveLength(0);
  });

  it("rejects a delivery when deactivation happens between the permit check and the insert", async () => {
    const shared = await seedBuyer("Shared Buyer LLC", "shared@buyer.example");
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    const permit = await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-OFF",
      agentId: agentA.id,
      store,
    });
    const wrapped: AgentStore = {
      ...store,
      recordDelivery: async (delivery, reserved, override, agentEmail) => {
        await deactivateAgent(agentA.id, store);
        return store.recordDelivery(delivery, reserved, override, agentEmail);
      },
    };
    await expect(
      submitDelivery({
        email: agentA.email,
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store: wrapped,
      }),
    ).rejects.toThrow(/Permit not found/);
    expect(await store.listDeliveriesForPermit(permit.id)).toHaveLength(0);
  });

  it("rejects a delivery when the agent email changes between the permit check and the insert", async () => {
    const shared = await seedBuyer("Shared Buyer LLC", "shared@buyer.example");
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    const permit = await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-MAIL",
      agentId: agentA.id,
      store,
    });
    const wrapped: AgentStore = {
      ...store,
      recordDelivery: async (delivery, reserved, override, agentEmail) => {
        await updateAgent({ agentId: agentA.id, name: "Agent A", email: `a2-${suffix}@agent.example`, store });
        return store.recordDelivery(delivery, reserved, override, agentEmail);
      },
    };
    await expect(
      submitDelivery({
        email: agentA.email,
        permitId: permit.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store: wrapped,
      }),
    ).rejects.toThrow(/Permit not found/);
    expect(await store.listDeliveriesForPermit(permit.id)).toHaveLength(0);
  });

  it("ends sessions on deactivation and does not revive them on reactivation", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentB = await addAgent({ name: "Agent B", email: `b-${suffix}@agent.example`, store });
    const live = await signIn(agentB.email);
    const unused = await requestAgentSignInLink(agentB.email, store, { send: false });
    await deactivateAgent(agentB.id, store);
    const { readAgentSession } = await import("./agent/service");
    expect(await readAgentSession(live, store)).toBeNull();
    await expect(consumeLoginToken(unused.token!, store)).rejects.toThrow(/invalid|expired|already been used/);
    await reactivateAgent(agentB.id, store);
    expect(await readAgentSession(live, store)).toBeNull();
  });

  it("stops the old email from signing in after an email change", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    await updateAgent({ agentId: agentA.id, name: "Agent A", email: `a2-${suffix}@agent.example`, store });
    const oldLink = await requestAgentSignInLink(agentA.email, store, { send: false });
    expect(oldLink.token).toBeNull();
    const newLink = await requestAgentSignInLink(`a2-${suffix}@agent.example`, store, { send: false });
    expect(newLink.token).toBeTruthy();
  });

  it("treats emails that differ only by spaces or case as duplicates", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    await expect(addAgent({ name: "Copy", email: `  A-${suffix}@agent.example  `, store })).rejects.toThrow(/already used/);
  });

  it("rejects a delivery request that swaps in another agent's permit id", async () => {
    const shared = await seedBuyer("Shared Buyer LLC", "shared@buyer.example");
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    const agentB = await addAgent({ name: "Agent B", email: `b-${suffix}@agent.example`, store });
    await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-A",
      agentId: agentA.id,
      store,
    });
    const permitB = await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-B",
      agentId: agentB.id,
      store,
    });
    await signIn(agentA.email);
    const swapped = await submitAgentDelivery(permitB.id, {}, deliveryForm(crypto.randomUUID()));
    expect(swapped.error).toMatch(/Permit not found/);
    expect(await store.listDeliveriesForPermit(permitB.id)).toHaveLength(0);
  });

  it("rejects agent admin actions without admin sign-in and with only an agent session", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    await expect(deactivateAdminAgent(agentA.id)).rejects.toThrow(/redirect:\/admin\/login/);
    await signIn(agentA.email);
    await expect(inviteAdminAgent(agentA.id)).rejects.toThrow(/redirect:\/admin\/login/);
    await expect(reactivateAdminAgent(agentA.id)).rejects.toThrow(/redirect:\/admin\/login/);
    const form = new FormData();
    form.set("agentId", agentA.id);
    await expect(assignEngagementPermit("missing", "missing", {}, form)).rejects.toThrow(/redirect:\/admin\/login/);
  });

  it("returns the active-agent message when assigning a permit to a deactivated agent", async () => {
    await signInAdmin();
    const shared = await seedBuyer("Shared Buyer LLC", "shared@buyer.example");
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    const permit = await addPermit({
      engagementId: shared!.id,
      permitNumber: "GT-A",
      agentId: agentA.id,
      store,
    });
    await deactivateAgent(agentA.id, store);
    const form = new FormData();
    form.set("agentId", agentA.id);
    const result = await assignEngagementPermit(permit.id, shared!.id, {}, form);
    expect(result.error).toMatch(/Choose an active Canaan agent/);
  });

  it("requires admin sign-in and portal flags for the confirmed invoice create", async () => {
    await expect(confirmAdminNoInvoice("missing", "missing", {}, new FormData())).rejects.toThrow(/redirect:\/admin\/login/);
    await signInAdmin();
    process.env.AGENT_PORTAL_ENABLED = "false";
    await expect(confirmAdminNoInvoice("missing", "missing", {}, new FormData())).rejects.toThrow("notFound");
  });

  it("returns 404 for setup actions posted while setup is off", async () => {
    await signInAdmin();
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentA = await addAgent({ name: "Agent A", email: `a-${suffix}@agent.example`, store });
    process.env.QBO_SETUP_ENABLED = "false";
    await expect(deactivateAdminAgent(agentA.id)).rejects.toThrow("notFound");
    await expect(reactivateAdminAgent(agentA.id)).rejects.toThrow("notFound");
    await expect(inviteAdminAgent(agentA.id)).rejects.toThrow("notFound");
    const form = new FormData();
    form.set("agentId", agentA.id);
    await expect(assignEngagementPermit("permit", "engagement", {}, form)).rejects.toThrow("notFound");
  });
});
