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
      <fieldset disabled={pending} className="space-y-3">
        {children}
      </fieldset>
    </form>
  );
}
