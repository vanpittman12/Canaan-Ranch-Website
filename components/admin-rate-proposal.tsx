"use client";

import { useActionState } from "react";
import { decideRateProposalAction, type SettingsActionState } from "@/app/actions/settings";
import { formatEastern } from "@/lib/agent/dates";
import type { RateProposal } from "@/lib/admin/settings-types";

const initial: SettingsActionState = {};

export function AdminRateProposalPanel({ proposals }: { proposals: RateProposal[] }) {
  const open = proposals.find((row) => row.status === "open") ?? null;
  return (
    <section className="surface-card">
      <h2 className="type-h2 text-forest">Firm rate proposal</h2>
      {proposals.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No rate proposal on this engagement.</p>
      ) : (
        <ul className="mt-4 space-y-4">
          {proposals.map((proposal) => (
            <li key={proposal.id} className="rounded-[12px] border border-line p-3 text-sm">
              <p className="font-medium capitalize">{proposal.status}</p>
              <p className="text-muted">
                {proposal.adultRate != null ? `Adult ${proposal.adultRate}` : "Adult unchanged"}
                {" · "}
                {proposal.juvenileRate != null ? `Juvenile ${proposal.juvenileRate}` : "Juvenile unchanged"}
              </p>
              <p className="mt-1">{proposal.note}</p>
              <p className="text-muted">
                Proposed by {proposal.proposedBy} · {formatEastern(proposal.proposedAt)}
              </p>
              {proposal.decisionReason ? (
                <p className="text-muted">
                  Decision by {proposal.decidedBy} · {proposal.decidedAt ? formatEastern(proposal.decidedAt) : ""}: {proposal.decisionReason}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {open ? <DecisionForm proposalId={open.id} /> : null}
    </section>
  );
}

function DecisionForm({ proposalId }: { proposalId: string }) {
  const [state, action, pending] = useActionState(decideRateProposalAction.bind(null, proposalId), initial);
  return (
    <form action={action} className="mt-4 space-y-3">
      <label className="block">
        <span className="type-label">Reason</span>
        <input className="field-control" name="reason" required />
      </label>
      {state.error ? <p className="text-sm text-terracotta">{state.error}</p> : null}
      <div className="flex flex-wrap gap-3">
        <button className="btn-secondary" type="submit" name="decision" value="approved" disabled={pending}>
          Approve proposal
        </button>
        <button className="btn-danger" type="submit" name="decision" value="rejected" disabled={pending}>
          Reject proposal
        </button>
      </div>
    </form>
  );
}
