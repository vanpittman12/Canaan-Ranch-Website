"use client";

import { useActionState, useState } from "react";
import { submitAgentDelivery, type AgentActionState } from "@/app/actions/agent";

const initial: AgentActionState = {};

export function AgentDeliveryForm({ permitId, open }: { permitId: string; open: boolean }) {
  const action = submitAgentDelivery.bind(null, permitId);
  const [state, formAction, pending] = useActionState(action, initial);
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [deliveryDate, setDeliveryDate] = useState("");
  const [adults, setAdults] = useState("0");
  const [juveniles, setJuveniles] = useState("0");
  const [note, setNote] = useState("");
  const [nonce, setNonce] = useState(() => crypto.randomUUID());

  if (!open) {
    return (
      <p className="text-sm text-muted">
        This engagement is not open for deliveries.
      </p>
    );
  }

  if (step === "confirm") {
    return (
      <form action={formAction} className="surface-card space-y-4">
        <h2 className="type-h2 text-forest">Confirm counts</h2>
        <p className="text-sm text-muted">
          Check the delivery date and counts. After you submit, only Canaan Preserve can correct
          or void the record.
        </p>
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="text-muted">Delivery date</dt>
            <dd>{deliveryDate}</dd>
          </div>
          <div>
            <dt className="text-muted">Adults accepted</dt>
            <dd>{adults}</dd>
          </div>
          <div>
            <dt className="text-muted">Juveniles accepted</dt>
            <dd>{juveniles}</dd>
          </div>
          {note ? (
            <div>
              <dt className="text-muted">Note</dt>
              <dd>{note}</dd>
            </div>
          ) : null}
        </dl>
        <input type="hidden" name="deliveryDate" value={deliveryDate} />
        <input type="hidden" name="adults" value={adults} />
        <input type="hidden" name="juveniles" value={juveniles} />
        <input type="hidden" name="note" value={note} />
        <input type="hidden" name="submitNonce" value={nonce} />
        {state.error ? <p className="text-sm text-terracotta">{state.error}</p> : null}
        <div className="flex flex-col gap-3 sm:flex-row">
          <button className="btn-primary" type="submit" disabled={pending}>
            {pending ? "Submitting…" : "Submit delivery"}
          </button>
          <button
            className="btn-secondary"
            type="button"
            onClick={() => {
              setNonce(crypto.randomUUID());
              setStep("form");
            }}
          >
            Back
          </button>
        </div>
      </form>
    );
  }

  return (
    <form
      className="surface-card space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        setStep("confirm");
      }}
    >
      <h2 className="type-h2 text-forest">Delivery</h2>
      <label className="block" htmlFor="deliveryDate">
        <span className="type-label">Delivery date</span>
        <input
          id="deliveryDate"
          className="field-control"
          type="date"
          required
          value={deliveryDate}
          onChange={(event) => setDeliveryDate(event.target.value)}
        />
      </label>
      <label className="block" htmlFor="adults">
        <span className="type-label">Adults accepted</span>
        <input
          id="adults"
          className="field-control"
          type="number"
          min={0}
          step={1}
          required
          value={adults}
          onChange={(event) => setAdults(event.target.value)}
        />
      </label>
      <label className="block" htmlFor="juveniles">
        <span className="type-label">Juveniles accepted</span>
        <input
          id="juveniles"
          className="field-control"
          type="number"
          min={0}
          step={1}
          required
          value={juveniles}
          onChange={(event) => setJuveniles(event.target.value)}
        />
      </label>
      <label className="block" htmlFor="note">
        <span className="type-label">Note (optional)</span>
        <textarea
          id="note"
          className="field-control"
          rows={3}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <button className="btn-primary" type="submit">
        Review counts
      </button>
    </form>
  );
}
