import {
  assignAdminEngagementFirm,
  confirmAdminSuggestedFirm,
  retryAdminStuckLetter,
  saveAdminEngagementCommission,
} from "@/app/actions/firms-admin";
import { FirmAdminForm } from "@/components/firm-admin-form";
import { formatEastern } from "@/lib/agent/dates";
import { getFirmStore } from "@/lib/agent/firm-store";
import {
  effectiveCommissionRateForEngagement,
  letterIssuedCapacity,
  letterSendMayBeStuck,
  suggestFirmForEngagement,
} from "@/lib/agent/firms";
import { firmsEnabled } from "@/lib/feature-flags";
import type { Engagement } from "@/lib/types";

export async function AdminFirmAssignment({ engagement }: { engagement: Engagement }) {
  if (!firmsEnabled()) {
    return null;
  }
  const store = await getFirmStore();
  const firms = (await store.listFirms()).filter((firm) => firm.status === "active");
  const assignment = await store.getAssignment(engagement.id);
  const storedSuggestion = assignment?.firmId ? null : await store.getSuggestion(engagement.id);
  const liveSuggestion = assignment?.firmId || storedSuggestion ? null : await suggestFirmForEngagement(engagement, store);
  const suggestedFirm = storedSuggestion
    ? await store.getFirm(storedSuggestion.firmId)
    : liveSuggestion?.firm ?? null;
  const suggestionReason = storedSuggestion?.reason ?? liveSuggestion?.reason ?? null;
  const stuck = await letterSendMayBeStuck(engagement.id, store);
  const audit = await store.listAssignmentAudit(engagement.id);
  const override = await store.getOverride(engagement.id);
  const effective = await effectiveCommissionRateForEngagement(engagement.id, store);
  const issue = await store.getLetterIssue(engagement.id);
  const issuedCapacity = await letterIssuedCapacity(store);

  return (
    <section className="surface-card">
      <h2 className="type-h2 text-forest">Agent firm</h2>
      <p className="mt-2 text-sm text-muted">
        Assign this engagement, and all of its permits, to one firm. A suggestion is only a hint.
        Nothing is linked until you save.
      </p>
      {suggestedFirm ? (
        <p className="mt-2 text-sm text-ink">
          Suggested firm: {suggestedFirm.name}. {suggestionReason}
        </p>
      ) : null}
      {suggestedFirm && !assignment?.firmId ? (
        <form action={confirmAdminSuggestedFirm.bind(null, engagement.id)} className="mt-3">
          <button className="btn-primary" type="submit">
            Confirm suggested firm
          </button>
        </form>
      ) : null}
      <FirmAdminForm action={assignAdminEngagementFirm.bind(null, engagement.id)} className="mt-4 space-y-3">
        <select className="field-control" name="firmId" defaultValue={assignment?.firmId ?? suggestedFirm?.id ?? ""}>
          <option value="">Unassigned</option>
          {firms.map((firm) => (
            <option key={firm.id} value={firm.id}>
              {firm.name}
            </option>
          ))}
        </select>
        <button className="btn-secondary" type="submit">
          Save firm assignment
        </button>
      </FirmAdminForm>
      {audit.length > 0 ? (
        <ul className="mt-4 space-y-1 text-sm text-muted">
          {audit.map((row) => (
            <li key={row.id}>
              {formatEastern(row.at)} · {row.actor} · {row.action}
            </li>
          ))}
        </ul>
      ) : null}

      <FirmAdminForm
        action={saveAdminEngagementCommission.bind(null, engagement.id)}
        className="mt-6 space-y-3 border-t border-line pt-5"
      >
        <p className="text-sm font-medium text-ink">Commission override</p>
        <p className="text-sm text-muted">
          Leave blank to use the firm rate. Effective rate now:{" "}
          {effective == null ? "not set" : `${effective}%`}.
        </p>
        <input
          className="field-control"
          name="commissionPercent"
          defaultValue={override ?? ""}
          placeholder="Use the firm rate"
        />
        <button className="btn-secondary" type="submit">
          Save override
        </button>
      </FirmAdminForm>

      <p className="mt-4 text-sm text-muted">
        Reservation letter issued:{" "}
        {issue?.issuedAt
          ? `${formatEastern(issue.issuedAt)} by ${issue.issuedByLabel ?? "Canaan Preserve"}`
          : engagement.reservationLetter.sentAt
            ? `Sent ${formatEastern(engagement.reservationLetter.sentAt)}`
            : "Not yet"}
      </p>
      <p className="mt-1 text-sm text-muted">
        Capacity counted from issued reservation letters: {issuedCapacity} tortoises.
      </p>
      {stuck ? (
        <div className="mt-4 rounded-[12px] border border-line p-4">
          <p className="text-sm text-terracotta">Letter send may be stuck.</p>
          <form action={retryAdminStuckLetter.bind(null, engagement.id)} className="mt-3">
            <button className="btn-secondary" type="submit">
              Check and retry
            </button>
          </form>
        </div>
      ) : null}
    </section>
  );
}
