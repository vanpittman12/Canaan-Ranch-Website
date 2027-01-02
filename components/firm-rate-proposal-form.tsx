"use client";

import { useActionState } from "react";
import { proposeEngagementRates, type RateProposalState } from "@/app/actions/rate-proposal";
import type { RateProposal } from "@/lib/admin/settings-types";

const initial: RateProposalState = {};

export function FirmRateProposalForm({
  engagementId,
  open,
  history,
  canPropose,
}: {
  engagementId: string;
  open: RateProposal | null;
  history: RateProposal[];
  canPropose: boolean;
}) {
  const [state, action, pending] = useActionState(proposeEngagementRates.bind(null, engagementId), initial);

  return (
    <section className="surface-card mt-6">
      <h2 className="type-h2 text-forest">Rate proposal</h2>
      {open ? (
        <p className="mt-2 text-sm">
          Waiting for Van. Proposed adult {open.adultRate ?? "unchanged"}, juvenile{" "}
          {open.juvenileRate ?? "unchanged"}. Note: {open.note}
        </p>
      ) : history[0] ? (
        <p className="mt-2 text-sm">
          Last proposal: {history[0].status}
          {history[0].decisionReason ? ` · ${history[0].decisionReason}` : ""}
        </p>
      ) : (
        <p className="mt-2 text-sm text-muted">No rate proposal yet.</p>
      )}
      {canPropose && !open ? (
        <form action={action} className="mt-4 space-y-3">
          <label className="block">
            <span className="type-label">Proposed adult rate</span>
            <input className="field-control" type="number" name="adultRate" min={1} step={1} />
          </label>
          <label className="block">
            <span className="type-label">Proposed juvenile rate</span>
            <input className="field-control" type="number" name="juvenileRate" min={1} step={1} />
          </label>
          <label className="block">
            <span className="type-label">Note</span>
            <textarea className="field-control min-h-20" name="note" required />
          </label>
          {state.error ? <p className="text-sm text-terracotta">{state.error}</p> : null}
          {state.message ? <p className="text-sm text-forest">{state.message}</p> : null}
          <button className="btn-secondary" type="submit" disabled={pending}>
            {pending ? "Sending…" : "Send proposal"}
          </button>
        </form>
      ) : !canPropose ? (
        <p className="mt-2 text-sm text-muted">
          DocuSign has already been sent. A rate proposal is no longer available.
        </p>
      ) : null}
    </section>
  );
}
