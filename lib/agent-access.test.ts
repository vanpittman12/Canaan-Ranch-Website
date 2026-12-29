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
import AgentPermitsPage from "@/app/agent/permits/page";
import AgentPermitPage from "@/app/agent/permits/[id]/page";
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

describe("Canaan agent access on real local D1", () => {
  it("keeps each agent on their own permits and hides buyer contact and prices", async () => {
    const shared = await seedBuyer("Shared Buyer LLC", "shared@buyer.example");
    const other = await seedBuyer("Other Buyer LLC", "other@buyer.example");
    const agentA = await addAgent({ name: "Agent A", email: "a@agent.example", store });
    const agentB = await addAgent({ name: "Agent B", email: "b@agent.example", store });
    const permitA = await addPermit({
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
    const permitA2 = await addPermit({
      engagementId: other!.id,
      permitNumber: "GT-A2",
      agentId: agentA.id,
      store,
    });

    await signIn("a@agent.example");
    const listHtml = renderToStaticMarkup(await AgentPermitsPage());
    expect(listHtml).toContain("GT-A");
    expect(listHtml).toContain("GT-A2");
    expect(listHtml).toContain("Shared Buyer LLC");
    expect(listHtml).toContain("Other Buyer LLC");
    expect(listHtml).toContain("Delivered on this permit");
    expect(listHtml).toContain("Remaining on the whole reservation");
    expect(listHtml).not.toContain("GT-B");
    expect(listHtml).not.toContain("Agent B");
    expect(listHtml).not.toContain("shared@buyer.example");
    expect(listHtml).not.toContain("813-555-0190");
    expect(listHtml).not.toContain("6000");
    expect(listHtml).not.toContain("per adult");

    await expect(AgentPermitPage({ params: Promise.resolve({ id: permitB.id }) })).rejects.toThrow("notFound");
    const ownHtml = renderToStaticMarkup(await AgentPermitPage({ params: Promise.resolve({ id: permitA.id }) }));
    expect(ownHtml).toContain("GT-A");
    expect(ownHtml).not.toContain("GT-B");
    expect(ownHtml).not.toContain("shared@buyer.example");
    expect(ownHtml).not.toContain("6000");

    const blocked = await submitAgentDelivery(permitB.id, {}, deliveryForm(crypto.randomUUID()));
    expect(blocked.error).toMatch(/Permit not found/);

    const first = await submitDelivery({
      email: "a@agent.example",
      permitId: permitA.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
    });
    const second = await submitDelivery({
      email: "b@agent.example",
      permitId: permitB.id,
      deliveryDate: "2026-02-01",
      adults: 1,
      juveniles: 0,
      submitNonce: crypto.randomUUID(),
      now: new Date("2026-02-01T15:00:00.000Z"),
      store,
    });
    expect(first.submittedByEmail).toBe("a@agent.example");
    expect(second.submittedByEmail).toBe("b@agent.example");
    await expect(
      submitDelivery({
        email: "a@agent.example",
        permitId: permitA.id,
        deliveryDate: "2026-02-01",
        adults: 3,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
      }),
    ).rejects.toThrow(/capacity/);

    const nonce = crypto.randomUUID();
    await assignPermit(permitA.id, agentB.id, store);
    await expect(
      submitDelivery({
        email: "a@agent.example",
        permitId: permitA.id,
        deliveryDate: "2026-02-02",
        adults: 1,
        juveniles: 0,
        submitNonce: nonce,
        now: new Date("2026-02-02T15:00:00.000Z"),
        store,
      }),
    ).rejects.toThrow(/Permit not found/);
    await signIn("a@agent.example");
    await expect(AgentPermitPage({ params: Promise.resolve({ id: permitA.id }) })).rejects.toThrow("notFound");

    await signIn("b@agent.example");
    const history = renderToStaticMarkup(await AgentPermitPage({ params: Promise.resolve({ id: permitA.id }) }));
    expect(history).toContain("2026-02-01");
    const continued = await submitAgentDelivery(permitA.id, {}, deliveryForm(crypto.randomUUID()));
    expect(continued.error).toBeUndefined();
    expect((await store.listDeliveriesForPermit(permitA.id)).some((row) => row.submittedByEmail === "a@agent.example")).toBe(
      true,
    );

    const racePermit = await addPermit({
      engagementId: other!.id,
      permitNumber: "GT-RACE",
      agentId: agentA.id,
      store,
    });
    const raced = await Promise.allSettled([
      submitDelivery({
        email: "a@agent.example",
        permitId: racePermit.id,
        deliveryDate: "2026-02-01",
        adults: 1,
        juveniles: 0,
        submitNonce: crypto.randomUUID(),
        now: new Date("2026-02-01T15:00:00.000Z"),
        store,
      }),
      assignPermit(racePermit.id, agentB.id, store),
    ]);
    const stored = await store.listDeliveriesForPermit(racePermit.id);
    if (raced[0].status === "fulfilled") {
      expect(stored[0]?.submittedByEmail).toBe("a@agent.example");
    } else {
      expect(stored).toHaveLength(0);
    }

    const live = await signIn("b@agent.example");
    const unused = await requestAgentSignInLink("b@agent.example", store, { send: false });
    await deactivateAgent(agentB.id, store);
    const { readAgentSession } = await import("./agent/service");
    expect(await readAgentSession(live, store)).toBeNull();
    await expect(consumeLoginToken(unused.token!, store)).rejects.toThrow(/invalid|expired|already been used/);
    await reactivateAgent(agentB.id, store);
    expect(await readAgentSession(live, store)).toBeNull();
    await expect(consumeLoginToken(unused.token!, store)).rejects.toThrow(/already been used|invalid|expired/);

    await updateAgent({ agentId: agentA.id, name: "Agent A", email: "a2@agent.example", store });
    const oldLink = await requestAgentSignInLink("a@agent.example", store, { send: false });
    expect(oldLink.token).toBeNull();
    const newLink = await requestAgentSignInLink("a2@agent.example", store, { send: false });
    expect(newLink.token).toBeTruthy();

    await expect(addAgent({ name: "Copy", email: "A2@agent.example", store })).rejects.toThrow(/already used/);
    expect(permitA2.agentId).toBe(agentA.id);
  });
});
