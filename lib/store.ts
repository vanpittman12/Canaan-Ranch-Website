import "server-only";

import { engagementRevision } from "./storage/record";
import { getStore } from "./storage/resolve";
import type { Engagement, IntakeFields } from "./types";

export async function listEngagements() {
  return (await getStore()).listEngagements();
}

export async function getEngagement(id: string) {
  return (await getStore()).getEngagement(id);
}

export async function getEngagementByEnvelopeId(envelopeId: string) {
  if (!envelopeId) {
    return null;
  }
  const items = await listEngagements();
  return items.find((item) => item.docusign.envelopeId === envelopeId) ?? null;
}

export async function createEngagementRecord(intake: IntakeFields) {
  return (await getStore()).createEngagementRecord(intake);
}

export async function saveEngagement(next: Engagement) {
  return (await getStore()).saveEngagement(next);
}

/**
 * Re-read the current record, apply a change, and save only if nobody else
 * wrote in between. Retries so a DocuSign send and a rate change cannot
 * overwrite each other.
 */
export async function updateEngagement(
  id: string,
  mutator: (current: Engagement) => Engagement | Promise<Engagement>,
  attempts = 6,
) {
  const store = await getStore();
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const current = await store.getEngagement(id);
    if (!current) {
      throw new Error("Engagement not found.");
    }
    const next = await mutator(current);
    const saved = await store.saveEngagementIfUnchanged(
      { ...next, id: current.id },
      engagementRevision(current),
    );
    if (saved) {
      return saved;
    }
  }
  throw new Error("This engagement changed while saving. Try again.");
}

export async function putUpload(storedName: string, bytes: Uint8Array) {
  return (await getStore()).putUpload(storedName, bytes);
}

export async function getUpload(storedName: string) {
  return (await getStore()).getUpload(storedName);
}
