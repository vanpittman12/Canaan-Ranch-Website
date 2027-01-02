import { applyMarkDeclined, EngagementError } from "../engagement";
import { getEngagement, saveEngagement } from "../store";
import { recordAdminEvent } from "./events";
import { termsAreLocked, termsLockMessage } from "./lock";
import { getAdminSettingsStore } from "./settings-store";
import type { EngagementLifecycle, LifecycleKind } from "./settings-types";
import { adminOversightEnabled } from "../feature-flags";

export async function loadLifecycle(engagementId: string) {
  if (!adminOversightEnabled()) {
    return null;
  }
  return (await getAdminSettingsStore()).getLifecycle(engagementId);
}

export async function listCancelledEngagementIds() {
  if (!adminOversightEnabled()) {
    return [] as string[];
  }
  return (await getAdminSettingsStore())
    .listLifecycles()
    .then((rows) => rows.filter((row) => row.kind === "cancelled").map((row) => row.engagementId));
}

export async function cancelOrCloseEngagement(input: {
  engagementId: string;
  kind: LifecycleKind;
  reason: string;
  actor?: string;
}) {
  if (!adminOversightEnabled()) {
    throw new Error("Admin oversight is off.");
  }
  const reason = input.reason.trim();
  if (!reason) {
    throw new Error("Enter a reason.");
  }
  const engagement = await getEngagement(input.engagementId);
  if (!engagement) {
    throw new Error("Engagement not found.");
  }
  const store = await getAdminSettingsStore();
  const existing = await store.getLifecycle(engagement.id);
  if (existing) {
    throw new Error(
      existing.kind === "cancelled"
        ? "This engagement is already cancelled."
        : "This engagement is already closed.",
    );
  }
  const actor = input.actor ?? "Van";
  const now = new Date().toISOString();
  const row: EngagementLifecycle = {
    engagementId: engagement.id,
    kind: input.kind,
    reason,
    actor,
    at: now,
  };
  await store.saveLifecycle(row);
  if (input.kind === "cancelled" && engagement.status !== "declined") {
    try {
      await saveEngagement(applyMarkDeclined(engagement, actor));
    } catch (error) {
      if (!(error instanceof EngagementError)) {
        throw error;
      }
    }
  }
  await recordAdminEvent({
    engagementId: engagement.id,
    kind: input.kind,
    summary: input.kind === "cancelled" ? "Engagement cancelled" : "Engagement closed",
    actor,
    detail: reason,
  });
  return row;
}

export async function unhideEngagement(engagementId: string, actor = "Van") {
  if (!adminOversightEnabled()) {
    throw new Error("Admin oversight is off.");
  }
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    throw new Error("Engagement not found.");
  }
  if (!engagement.archivedAt) {
    throw new Error("This engagement is not hidden.");
  }
  await saveEngagement({
    ...engagement,
    archivedAt: null,
    updatedAt: new Date().toISOString(),
  });
  await recordAdminEvent({
    engagementId,
    kind: "unhide",
    summary: "Returned to the review ledger",
    actor,
  });
}

export function assertTermsEditable(engagement: Parameters<typeof termsAreLocked>[0]) {
  if (termsAreLocked(engagement)) {
    throw new Error(termsLockMessage(engagement));
  }
}
