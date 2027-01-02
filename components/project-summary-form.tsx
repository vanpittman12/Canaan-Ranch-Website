"use client";

import { useActionState } from "react";
import { saveAdminSummary, type RecipientActionState } from "@/app/actions/recipient";
import type { ProjectSummaryView } from "@/lib/recipient/types";

function formatUsdCents(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

const initial: RecipientActionState = {};

export function ProjectSummaryForm({ summary, editable }: { summary: ProjectSummaryView; editable: boolean }) {
  const action = saveAdminSummary.bind(null, summary.permitId);
  const [state, formAction, pending] = useActionState(action, initial);
  return (
    <section className="surface-card mt-6">
      <h2 className="type-h2 text-forest">Project summary</h2>
      <p className="mt-2 text-sm text-muted">
        Adults Actually Relocated counts Male, Female, and SubAdult from the tortoise log. Capacity
        Released is the permitted number minus those adults, and only after Canaan Preserve marks the
        project closed. Deposit stays n/a because Canaan Preserve takes no deposits.
      </p>
      {editable ? (
        <form action={formAction} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field name="consultant" label="Consultant" defaultValue={summary.consultant} />
          <Field name="project" label="Project" defaultValue={summary.project} />
          <Field name="permittee" label="Permittee" defaultValue={summary.permittee} />
          <Field name="county" label="County" defaultValue={summary.county} />
          <Field name="permitted" label="Permitted number of GTs" defaultValue={String(summary.permittedNumber)} />
          <Field name="expirationDate" label="Expiration date" type="date" defaultValue={summary.expirationDate ?? ""} />
          <Field name="adults" label="Adults" defaultValue={String(summary.adults)} />
          <Field name="juveniles" label="Juveniles" defaultValue={String(summary.juveniles)} />
          <Field name="hatchlings" label="Hatchlings" defaultValue={String(summary.hatchlings)} />
          <Field name="nests" label="Nests" defaultValue={String(summary.nests)} />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="closed" defaultChecked={summary.closed} />
            Project closed
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="finalInvoiceSent" defaultChecked={summary.finalInvoiceSent} />
            Final permittee invoice sent
          </label>
          {state.error ? <p className="text-sm text-terracotta sm:col-span-2">{state.error}</p> : null}
          {state.message ? <p className="text-sm text-forest sm:col-span-2">{state.message}</p> : null}
          <button className="btn-primary" type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save summary"}
          </button>
        </form>
      ) : null}
      <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
        <Item label="Consultant" value={summary.consultant} />
        <Item label="Project" value={summary.project} />
        <Item label="Permittee" value={summary.permittee} />
        <Item label="County" value={summary.county} />
        <Item label="Permitted number of GTs" value={String(summary.permittedNumber)} />
        <Item label="Adults actually relocated" value={String(summary.adultsActuallyRelocated)} />
        <Item
          label="Capacity released"
          value={summary.capacityReleased == null ? "Shown after the project is closed" : String(summary.capacityReleased)}
        />
        <Item label="Deposit" value="n/a" />
        <Item label="Agreement" value={summary.agreement} />
        <Item label="Reservation letter" value={summary.reservationLetter} />
        <Item label="Permit No." value={summary.permitNo} />
        <Item label="Expiration date" value={summary.expirationDate ?? "—"} />
        <Item label="Adults" value={String(summary.adults)} />
        <Item label="Juveniles" value={String(summary.juveniles)} />
        <Item label="Hatchlings" value={String(summary.hatchlings)} />
        <Item label="Nests" value={String(summary.nests)} />
        <Item label="Final permittee invoice sent" value={summary.finalInvoiceSent ? "Y" : "N"} />
        <Item label="Habitat management endowment" value={formatUsdCents(summary.endowmentAmountCents)} />
        <Item label="Endowment payment date" value={summary.endowmentPaymentDate ?? "—"} />
      </dl>
    </section>
  );
}

function Field({
  name,
  label,
  defaultValue,
  type = "text",
}: {
  name: string;
  label: string;
  defaultValue?: string;
  type?: string;
}) {
  return (
    <label className="block">
      <span className="type-label">{label}</span>
      <input className="field-control" name={name} type={type} defaultValue={defaultValue} />
    </label>
  );
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
