"use client";

import { useActionState } from "react";
import { requestAgentLink, type AgentActionState } from "@/app/actions/agent";

const initial: AgentActionState = {};

export function AgentSignInForm() {
  const [state, action, pending] = useActionState(requestAgentLink, initial);
  return (
    <form action={action} className="mt-8 space-y-4">
      {state.error ? (
        <p className="rounded-[12px] border border-terracotta/30 bg-white px-4 py-3 text-sm text-terracotta">
          {state.error}
        </p>
      ) : null}
      {state.message ? (
        <p className="rounded-[12px] border border-line bg-cream px-4 py-3 text-sm text-ink">{state.message}</p>
      ) : null}
      {state.testLink ? (
        <p className="rounded-[12px] border border-line bg-cream px-4 py-3 text-sm text-ink">
          Local test link:{" "}
          <a className="break-all text-forest underline" href={state.testLink}>
            {state.testLink}
          </a>
        </p>
      ) : null}
      <label className="block" htmlFor="email">
        <span className="type-label">Email</span>
        <input
          id="email"
          className="field-control"
          type="email"
          name="email"
          autoComplete="email"
          required
        />
      </label>
      <button className="btn-primary w-full" type="submit" disabled={pending}>
        {pending ? "Sending…" : "Email me a sign-in link"}
      </button>
    </form>
  );
}
