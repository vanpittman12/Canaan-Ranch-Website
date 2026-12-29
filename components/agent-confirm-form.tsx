"use client";

import { useActionState } from "react";
import { confirmAgentLink, type AgentActionState } from "@/app/actions/agent";

const initial: AgentActionState = {};

export function AgentConfirmForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(confirmAgentLink, initial);
  return (
    <form action={action} className="mt-8 space-y-4">
      <input type="hidden" name="token" value={token} />
      {state.error ? (
        <p className="rounded-[12px] border border-terracotta/30 bg-white px-4 py-3 text-sm text-terracotta">
          {state.error}
        </p>
      ) : null}
      <button className="btn-primary w-full" type="submit" disabled={pending}>
        {pending ? "Signing in…" : "Confirm sign in"}
      </button>
    </form>
  );
}
