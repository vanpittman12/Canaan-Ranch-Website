import { adminOversightEnabled } from "../feature-flags";
import { getAdminStore } from "./store";
import type { AdminEvent } from "./types";

export async function recordAdminEvent(input: {
  engagementId: string;
  kind: string;
  summary: string;
  actor?: string;
  detail?: string | null;
  at?: string;
}) {
  if (!adminOversightEnabled()) {
    return;
  }
  try {
    const store = await getAdminStore();
    const event: AdminEvent = {
      id: crypto.randomUUID(),
      engagementId: input.engagementId,
      kind: input.kind,
      summary: input.summary,
      actor: input.actor ?? "Van",
      at: input.at ?? new Date().toISOString(),
      detail: input.detail ?? null,
    };
    await store.addEvent(event);
  } catch (error) {
    console.error("[admin-oversight] event record failed", error);
  }
}
