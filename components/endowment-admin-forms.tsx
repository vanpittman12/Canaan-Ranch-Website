"use client";

import { useActionState } from "react";
import {
  saveAdminDeposit,
  saveAdminRecipientSettings,
  type RecipientActionState,
} from "@/app/actions/recipient";
import type { EndowmentPermitView } from "@/lib/recipient/types";

const initial: RecipientActionState = {};

export function EndowmentSettingsForm({ rate, overdueDays }: { rate: string; overdueDays: number }) {
  const [state, action, pending] = useActionState(saveAdminRecipientSettings, initial);
  return (
    <form action={action} className="surface-card mt-6 grid gap-3 sm:grid-cols-2">
      <h2 className="type-h2 text-forest sm:col-span-2">Trust settings</h2>
      <p className="text-sm text-muted sm:col-span-2">
        The rate applies to tortoises received on or after the day you save a new rate. Earlier
        tortoises keep the rate that was in effect when they arrived. This money is Canaan Preserve’s
        own habitat trust. It is never added to a donor invoice.
      </p>
      <label className="block">
        <span className="type-label">Rate per tortoise received (USD)</span>
        <input className="field-control" name="rate" defaultValue={rate} required />
      </label>
      <label className="block">
        <span className="type-label">Alert if unpaid longer than (days)</span>
        <input className="field-control" name="overdueDays" type="number" min={1} defaultValue={overdueDays} required />
      </label>
      {state.error ? <p className="text-sm text-terracotta sm:col-span-2">{state.error}</p> : null}
      {state.message ? <p className="text-sm text-forest sm:col-span-2">{state.message}</p> : null}
      <button className="btn-primary" type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save settings"}
      </button>
    </form>
  );
}

export function EndowmentDepositForm({ permits }: { permits: EndowmentPermitView[] }) {
  const [state, action, pending] = useActionState(saveAdminDeposit, initial);
  return (
    <form action={action} className="surface-card mt-6 space-y-3">
      <h2 className="type-h2 text-forest">Record a trust deposit</h2>
      <p className="text-sm text-muted">
        Enter the deposit, then split it across one or more permits. The permit amounts must add up
        to the deposit.
      </p>
      <label className="block">
        <span className="type-label">Deposit date</span>
        <input className="field-control" type="date" name="depositDate" required />
      </label>
      <label className="block">
        <span className="type-label">Amount (USD)</span>
        <input className="field-control" name="amount" required />
      </label>
      <label className="block">
        <span className="type-label">Check number or reference</span>
        <input className="field-control" name="reference" required />
      </label>
      <label className="block">
        <span className="type-label">Note (optional)</span>
        <input className="field-control" name="note" />
      </label>
      <div className="space-y-2">
        {permits.map((permit) => (
          <label key={permit.permitId} className="grid gap-2 sm:grid-cols-[1fr_8rem] sm:items-center">
            <span className="text-sm">
              {permit.permitNumber} · {permit.project}
              <input type="hidden" name="permitId" value={permit.permitId} />
            </span>
            <input className="field-control" name="allocation" placeholder="0.00" />
          </label>
        ))}
      </div>
      {state.error ? <p className="text-sm text-terracotta">{state.error}</p> : null}
      {state.message ? <p className="text-sm text-forest">{state.message}</p> : null}
      <button className="btn-primary" type="submit" disabled={pending}>
        {pending ? "Saving…" : "Record deposit"}
      </button>
    </form>
  );
}
