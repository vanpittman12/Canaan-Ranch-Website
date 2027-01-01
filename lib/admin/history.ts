import { getAgentStore } from "../agent/store";
import { getFwcStore } from "../fwc/store";
import { fwcMatchEnabled } from "../feature-flags";
import type { Engagement } from "../types";
import { getAdminStore } from "./store";
import type { HistoryItem } from "./types";

function item(
  id: string,
  at: string | null | undefined,
  kind: string,
  summary: string,
  actor: string,
  detail: string | null = null,
): HistoryItem | null {
  if (!at) {
    return null;
  }
  return { id, at, kind, summary, actor, detail };
}

export async function loadEngagementHistory(engagement: Engagement): Promise<HistoryItem[]> {
  const items: Array<HistoryItem | null> = [];

  for (const review of engagement.reviews) {
    items.push(
      item(
        `review-${review.reviewedAt}`,
        review.reviewedAt,
        "review",
        `Review: ${review.decision.replace("_", " ")}`,
        review.reviewer,
        review.note || null,
      ),
    );
  }

  items.push(
    item(
      `docusign-sent-${engagement.docusign.sentAt}`,
      engagement.docusign.sentAt,
      "docusign",
      "DocuSign envelope sent",
      "DocuSign",
      engagement.docusign.envelopeId,
    ),
  );
  items.push(
    item(
      `docusign-complete-${engagement.docusign.completedAt}`,
      engagement.docusign.completedAt,
      "docusign",
      "DocuSign envelope completed",
      "DocuSign",
    ),
  );

  items.push(
    item(
      `letter-generated-${engagement.reservationLetter.generatedAt}`,
      engagement.reservationLetter.generatedAt,
      "letter",
      "Reservation letter generated",
      "Admin",
    ),
  );
  items.push(
    item(
      `letter-approved-${engagement.reservationLetter.sendApprovedAt}`,
      engagement.reservationLetter.sendApprovedAt,
      "letter",
      "Reservation letter approved to send",
      "Van",
    ),
  );
  items.push(
    item(
      `letter-sent-${engagement.reservationLetter.sentAt}`,
      engagement.reservationLetter.sentAt,
      "letter",
      "Reservation letter issued",
      "Van",
    ),
  );

  items.push(
    item(
      `hide-${engagement.archivedAt}`,
      engagement.archivedAt,
      "hide",
      "Hidden from the review ledger",
      "Van",
    ),
  );

  try {
    const agents = await getAgentStore();
    const permits = await agents.listPermits(engagement.id);
    for (const permit of permits) {
      items.push(
        item(
          `permit-${permit.id}`,
          permit.createdAt,
          "permit",
          `Permit ${permit.permitNumber} added`,
          "Van",
          permit.agentName || null,
        ),
      );
      items.push(
        item(
          `permit-invite-${permit.id}`,
          permit.invitedAt,
          "permit",
          `Permit ${permit.permitNumber} assigned`,
          "Van",
          permit.agentName || null,
        ),
      );
      items.push(
        item(
          `permit-revoke-${permit.id}`,
          permit.revokedAt,
          "permit",
          `Permit ${permit.permitNumber} revoked`,
          "Van",
        ),
      );
    }
    const deliveries = await agents.listDeliveries(engagement.id);
    for (const delivery of deliveries) {
      items.push(
        item(
          `delivery-${delivery.id}`,
          delivery.submittedAt,
          "delivery",
          `Delivery submitted: ${delivery.adults + delivery.juveniles} tortoises`,
          delivery.submittedByName,
          delivery.permitNumber,
        ),
      );
      const audit = await agents.listAudit(delivery.id);
      for (const row of audit) {
        items.push(
          item(
            `audit-${row.id}`,
            row.at,
            row.action.includes("correct") ? "correction" : row.action.includes("void") ? "delivery" : "invoice",
            row.action.replace(/_/g, " "),
            row.actor,
            row.reason,
          ),
        );
      }
    }
    if (fwcMatchEnabled()) {
      const fwc = await getFwcStore();
      for (const permit of permits) {
        const check = await fwc.getCheck(permit.id);
        items.push(
          item(
            `fwc-${permit.id}`,
            check?.confirmedAt,
            "fwc",
            `FWC permit ${permit.permitNumber} confirmed`,
            "Van",
          ),
        );
      }
    }
  } catch (error) {
    console.error("[admin-oversight] history load failed", error);
  }

  const store = await getAdminStore();
  const [notes, events] = await Promise.all([
    store.listNotes(engagement.id),
    store.listEvents(engagement.id),
  ]);
  for (const note of notes) {
    items.push(item(`note-${note.id}`, note.createdAt, "note", "Internal note added", note.author, note.body));
  }
  for (const event of events) {
    items.push(item(`event-${event.id}`, event.at, event.kind, event.summary, event.actor, event.detail));
  }

  return items
    .filter((row): row is HistoryItem => Boolean(row))
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}
