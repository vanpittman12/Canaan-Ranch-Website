"use client";

import { useActionState } from "react";
import { saveAdminTransfer, saveFirmTransfer, type RecipientActionState } from "@/app/actions/recipient";
import type { TransferRecord } from "@/lib/recipient/types";

const initial: RecipientActionState = {};

export function TransferRecordForm({
  record,
  mode,
}: {
  record: TransferRecord;
  mode: "admin" | "firm";
}) {
  const action = (mode === "admin" ? saveAdminTransfer : saveFirmTransfer).bind(null, record.id, record.permitId);
  const [state, formAction, pending] = useActionState(action, initial);
  if (record.voided) {
    return (
      <div className="mt-4 rounded-[12px] border border-line bg-cream px-4 py-3 text-sm text-muted">
        Voided delivery {record.transferDate}: {record.noTransferred} transferred, {record.noAccepted} accepted.
        This record is kept for history and is left out of totals and the export.
      </div>
    );
  }
  return (
    <form action={formAction} className="mt-4 grid gap-3 sm:grid-cols-2">
      <Field name="projectName" label="Project name" defaultValue={record.projectName} />
      <Field name="permitNo" label="Permit No." defaultValue={record.permitNo} />
      <Field name="numberPermitted" label="Number of tortoises permitted" defaultValue={String(record.numberPermitted)} />
      <Field name="consultant" label="Consultant" defaultValue={record.consultant} />
      <Field name="transferDate" label="Transfer date" type="date" defaultValue={record.transferDate} />
      <Field name="permitteeName" label="Permittee / transfer agent name" defaultValue={record.permitteeName} />
      <Field name="signatureName" label="Signature (typed name)" defaultValue={record.signatureName ?? ""} />
      <Field name="signatureDate" label="Signature date" type="date" defaultValue={record.signatureDate ?? ""} />
      <Field name="noTransferred" label="No. transferred" defaultValue={String(record.noTransferred)} />
      <Field name="noAccepted" label="No. accepted" defaultValue={String(record.noAccepted)} />
      <label className="block sm:col-span-2">
        <span className="type-label">Tortoise health notes</span>
        <textarea className="field-control" name="healthNotes" rows={3} defaultValue={record.healthNotes ?? ""} />
      </label>
      {record.resignNeeded ? (
        <p className="text-sm text-terracotta sm:col-span-2">Re-sign needed. The delivery counts changed after this record was signed.</p>
      ) : null}
      {record.signatureStampedBy ? (
        <p className="text-sm text-muted sm:col-span-2">
          Signed by {record.signatureName} on {record.signatureDate}. Recorded by {record.signatureStampedBy}
          {record.signatureStampedAt ? ` at ${record.signatureStampedAt}` : ""}.
        </p>
      ) : (
        <p className="text-sm text-muted sm:col-span-2">
          Type the name and date to sign. The site also records who saved the signature and when.
        </p>
      )}
      {state.error ? <p className="text-sm text-terracotta sm:col-span-2">{state.error}</p> : null}
      {state.message ? <p className="text-sm text-forest sm:col-span-2">{state.message}</p> : null}
      <button className="btn-primary" type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save transfer record"}
      </button>
    </form>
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
