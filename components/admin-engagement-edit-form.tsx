"use client";

import { useActionState } from "react";
import { editEngagementAction, type SettingsActionState } from "@/app/actions/settings";
import type { PermitRecord } from "@/lib/agent/types";
import type { Engagement } from "@/lib/types";

const initial: SettingsActionState = {};

export function AdminEngagementEditForm({
  engagement,
  permits,
  locked,
}: {
  engagement: Engagement;
  permits: PermitRecord[];
  locked: boolean;
}) {
  const action = editEngagementAction.bind(null, engagement.id);
  const [state, formAction, pending] = useActionState(action, initial);
  const intake = engagement.intake;

  if (locked) {
    return (
      <section className="surface-card">
        <h2 className="type-h2 text-forest">Edit engagement</h2>
        <p className="mt-2 text-sm text-muted">
          DocuSign has already been sent. Rates and terms cannot be edited. An amendment is needed.
        </p>
      </section>
    );
  }

  return (
    <section className="surface-card">
      <h2 className="type-h2 text-forest">Edit engagement</h2>
      <p className="mt-2 text-sm text-muted">
        You can change buyer details, contacts, county, permit numbers, reserved count, and rates
        until DocuSign is sent.
      </p>
      <form action={formAction} className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field name="buyerLegalName" label="Buyer legal name" defaultValue={intake.buyerLegalName} />
        <Field name="donorCompanyAffiliation" label="Company affiliation" defaultValue={intake.donorCompanyAffiliation} />
        <Field name="buyerAttention" label="Contact name" defaultValue={intake.buyerAttention} />
        <Field name="buyerTitle" label="Title" defaultValue={intake.buyerTitle} />
        <Field name="buyerEmail" label="Email" defaultValue={intake.buyerEmail} />
        <Field name="buyerPhone" label="Phone" defaultValue={intake.buyerPhone} />
        <Field name="buyerStreet" label="Street" defaultValue={intake.buyerStreet} />
        <Field name="buyerCity" label="City" defaultValue={intake.buyerCity} />
        <Field name="buyerState" label="State" defaultValue={intake.buyerState} />
        <Field name="buyerPostalCode" label="Postal code" defaultValue={intake.buyerPostalCode} />
        <Field name="relocationCounty" label="County" defaultValue={intake.relocationCounty} />
        <Field name="tortoiseCount" label="Reserved count" defaultValue={String(intake.tortoiseCount)} type="number" />
        <Field name="authorizedAgentName" label="Authorized agent" defaultValue={intake.authorizedAgentName} />
        <Field name="authorizedAgentCompany" label="Agent company" defaultValue={intake.authorizedAgentCompany} />
        <Field name="donorSiteName" label="Project name" defaultValue={intake.donorSiteName} />
        <Field name="buyerWitnessName" label="Buyer witness" defaultValue={intake.buyerWitnessName} />
        <Field name="buyerWitnessEmail" label="Witness email" defaultValue={intake.buyerWitnessEmail} />
        <Field name="adultRate" label="Adult rate" defaultValue={String(intake.perGtRate)} type="number" />
        <Field
          name="juvenileRate"
          label="Juvenile rate"
          defaultValue={String(intake.juvenileRate ?? 3000)}
          type="number"
        />
        <label className="block sm:col-span-2">
          <span className="type-label">Project description</span>
          <textarea
            className="field-control min-h-20"
            name="donorSiteDescription"
            defaultValue={intake.donorSiteDescription}
          />
        </label>
        {permits.map((permit) => (
          <Field
            key={permit.id}
            name={`permit-${permit.id}`}
            label={`Permit ${permit.permitNumber}`}
            defaultValue={permit.permitNumber}
          />
        ))}
        {state.error ? <p className="text-sm text-terracotta sm:col-span-2" role="alert">{state.error}</p> : null}
        {state.message ? <p className="text-sm text-forest sm:col-span-2" role="status">{state.message}</p> : null}
        <div className="sm:col-span-2">
          <button className="btn-secondary" type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save changes"}
          </button>
        </div>
      </form>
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
  defaultValue: string;
  type?: string;
}) {
  return (
    <label className="block">
      <span className="type-label">{label}</span>
      <input className="field-control" name={name} type={type} defaultValue={defaultValue} required />
    </label>
  );
}
