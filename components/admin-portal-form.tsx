"use client";

import { useActionState } from "react";
import type { AdminPortalState } from "@/app/actions/qbo-admin";

const initial: AdminPortalState = {};

export function AdminPortalForm({
  action,
  className,
  children,
}: {
  action: (prev: AdminPortalState, formData: FormData) => Promise<AdminPortalState>;
  className?: string;
  children: React.ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, initial);
  return (
    <form action={formAction} className={className}>
      {state.error ? <p className="text-sm text-terracotta">{state.error}</p> : null}
      {state.message ? <p className="text-sm text-forest">{state.message}</p> : null}
      {state.customerPreview ? (
        <div className="space-y-2 text-sm">
          <p>
            QuickBooks customer {state.customerPreview.id}: {state.customerPreview.name}
          </p>
          <input type="hidden" name="confirmCustomerId" value={state.customerPreview.id} />
          <button className="btn-secondary" type="submit" disabled={pending}>
            Confirm this customer
          </button>
        </div>
      ) : null}
      <fieldset disabled={pending} className="space-y-3">
        {children}
      </fieldset>
    </form>
  );
}
