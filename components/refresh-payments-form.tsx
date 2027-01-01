"use client";

import { useActionState } from "react";
import { refreshPaymentsNow, type OversightActionState } from "@/app/actions/oversight";

const initial: OversightActionState = {};

export function RefreshPaymentsForm() {
  const [state, action, pending] = useActionState(refreshPaymentsNow, initial);
  return (
    <form action={action} className="mt-4">
      <button className="btn-secondary" type="submit" disabled={pending}>
        Refresh payments
      </button>
      {state.error ? <p className="mt-2 text-sm text-terracotta">{state.error}</p> : null}
      {state.message ? <p className="mt-2 text-sm text-forest">{state.message}</p> : null}
    </form>
  );
}
