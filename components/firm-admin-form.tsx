"use client";

import { useActionState } from "react";
import type { FirmAdminState } from "@/app/actions/firms-admin";

const initial: FirmAdminState = {};

export function FirmAdminForm({
  action,
  className,
  children,
}: {
  action: (prev: FirmAdminState, formData: FormData) => Promise<FirmAdminState>;
  className?: string;
  children: React.ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, initial);
  return (
    <form action={formAction} className={className}>
      {state.error ? <p className="text-sm text-terracotta">{state.error}</p> : null}
      {state.message ? <p className="text-sm text-forest">{state.message}</p> : null}
      <fieldset disabled={pending} className="space-y-3">
        {children}
      </fieldset>
    </form>
  );
}
