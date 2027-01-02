"use client";

import { useActionState } from "react";
import { overridePerGtRate, type AdminActionState } from "@/app/actions/admin";
import { brand } from "@/lib/brand";
import type { Engagement } from "@/lib/types";

const initialState: AdminActionState = {};

export function RateOverrideForm({
  engagement,
  locked = false,
  showJuvenile = false,
}: {
  engagement: Engagement;
  locked?: boolean;
  showJuvenile?: boolean;
}) {
  const action = overridePerGtRate.bind(null, engagement.id);
  const [state, formAction, pending] = useActionState(action, initialState);

  if (locked) {
    return (
      <div className="mt-5 border-t border-line pt-5">
        <p className="text-sm font-medium text-ink">Rates</p>
        <p className="mt-1 text-sm text-muted">
          DocuSign has already been sent. Rates and terms cannot be edited. An amendment is needed.
        </p>
      </div>
    );
  }

  return (
    <form action={formAction} className="mt-5 border-t border-line pt-5">
      <p className="text-sm font-medium text-ink">Manager rate override</p>
      <p className="mt-1 text-sm text-muted">
        Adult rate defaults to {brand.defaultPerGtRate.toLocaleString("en-US")} USD. Use only for
        rare exceptions Van approves. Public intake cannot change this. A change here applies only
        to this contract.
      </p>
      {state.error ? <p className="mt-2 text-sm text-terracotta">{state.error}</p> : null}
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          className="field-control sm:max-w-40"
          type="number"
          name="perGtRate"
          min={1}
          step={1}
          defaultValue={engagement.intake.perGtRate}
          required
        />
        {showJuvenile ? (
          <input
            className="field-control sm:max-w-40"
            type="number"
            name="juvenileRate"
            min={1}
            step={1}
            defaultValue={engagement.intake.juvenileRate ?? brand.juvenileRate}
            required
          />
        ) : null}
        <button className="btn-secondary" type="submit" disabled={pending}>
          {pending ? "Saving…" : "Update rate"}
        </button>
      </div>
    </form>
  );
}
