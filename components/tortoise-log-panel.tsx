"use client";

import { useActionState, useState } from "react";
import {
  deleteAdminTortoise,
  deleteFirmTortoise,
  previewAdminImport,
  previewFirmImport,
  saveAdminImport,
  saveAdminTortoise,
  saveFirmImport,
  saveFirmTortoise,
  type RecipientActionState,
} from "@/app/actions/recipient";
import { TORTOISE_SEXES, type TortoiseLogRecord } from "@/lib/recipient/types";

const initial: RecipientActionState = {};

export function TortoiseLogPanel({
  permitId,
  rows,
  mode,
}: {
  permitId: string;
  rows: TortoiseLogRecord[];
  mode: "admin" | "firm";
}) {
  const saveAction = (mode === "admin" ? saveAdminTortoise : saveFirmTortoise).bind(null, permitId);
  const previewAction = (mode === "admin" ? previewAdminImport : previewFirmImport).bind(null, permitId);
  const importAction = (mode === "admin" ? saveAdminImport : saveFirmImport).bind(null, permitId);
  const [saveState, saveForm, savePending] = useActionState(saveAction, initial);
  const [previewState, previewForm, previewPending] = useActionState(previewAction, initial);
  const [importState, importForm, importPending] = useActionState(importAction, initial);
  const [editing, setEditing] = useState<TortoiseLogRecord | null>(null);

  return (
    <section className="surface-card mt-6">
      <h2 className="type-h2 text-forest">Tortoise log</h2>
      <p className="mt-2 text-sm text-muted">
        One row for each tortoise received on this permit. You can type a row, paste rows copied from
        Excel, or upload an .xlsx file. Check the preview before saving.
      </p>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[960px] text-left text-sm">
          <thead className="bg-cream text-[12px] uppercase tracking-[0.08em] text-muted">
            <tr>
              {[
                "No.",
                "Date received",
                "Gopher tortoise ID",
                "Sex",
                "Size (mm)",
                "Weight (g)",
                "Health",
                "Release date",
                "Marking type",
                "Marked by",
                "Released by",
                "On map",
                "On table",
                "",
              ].map((label) => (
                <th key={label} className="px-2 py-2 font-semibold">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-line">
                <td className="px-2 py-2">{row.rowNo}</td>
                <td className="px-2 py-2">{row.dateReceived}</td>
                <td className="px-2 py-2">{row.tortoiseId}</td>
                <td className="px-2 py-2">{row.sex}</td>
                <td className="px-2 py-2">{row.sizeMm ?? ""}</td>
                <td className="px-2 py-2">{row.weightG ?? "—"}</td>
                <td className="px-2 py-2">{row.health ?? ""}</td>
                <td className="px-2 py-2">{row.releaseDate ?? ""}</td>
                <td className="px-2 py-2">{row.markingType ?? ""}</td>
                <td className="px-2 py-2">{row.markedBy ?? ""}</td>
                <td className="px-2 py-2">{row.releasedBy ?? ""}</td>
                <td className="px-2 py-2">{row.onMap ?? ""}</td>
                <td className="px-2 py-2">{row.onTable ?? ""}</td>
                <td className="px-2 py-2">
                  <button className="text-forest underline" type="button" onClick={() => setEditing(row)}>
                    Edit
                  </button>
                  <form
                    action={mode === "admin" ? deleteAdminTortoise.bind(null, permitId) : deleteFirmTortoise.bind(null, permitId)}
                    className="inline"
                  >
                    <input type="hidden" name="id" value={row.id} />
                    <button className="ml-2 text-terracotta underline" type="submit">
                      Delete
                    </button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <form action={saveForm} className="mt-6 grid gap-3 sm:grid-cols-2">
        <h3 className="type-h2 text-forest sm:col-span-2">{editing ? `Edit row ${editing.rowNo}` : "Add a tortoise"}</h3>
        {editing ? <input type="hidden" name="id" value={editing.id} /> : null}
        <Field name="dateReceived" label="Date received" type="date" defaultValue={editing?.dateReceived} required />
        <Field name="tortoiseId" label="Gopher tortoise ID" defaultValue={editing?.tortoiseId} required />
        <label className="block">
          <span className="type-label">Sex</span>
          <select className="field-control" name="sex" defaultValue={editing?.sex ?? "Unknown"} required>
            {TORTOISE_SEXES.map((sex) => (
              <option key={sex} value={sex}>
                {sex}
              </option>
            ))}
          </select>
        </label>
        <Field name="sizeMm" label="Size (mm, carapace length)" defaultValue={editing?.sizeMm?.toString()} />
        <Field name="weightG" label="Weight (g, optional)" defaultValue={editing?.weightG?.toString()} />
        <Field name="health" label="Health" defaultValue={editing?.health ?? ""} />
        <Field name="releaseDate" label="Release date" type="date" defaultValue={editing?.releaseDate ?? ""} />
        <Field name="markingType" label="Marking type" defaultValue={editing?.markingType ?? ""} />
        <Field name="markedBy" label="Marked by" defaultValue={editing?.markedBy ?? ""} />
        <Field name="releasedBy" label="Released by" defaultValue={editing?.releasedBy ?? ""} />
        <Field name="onMap" label="On map" defaultValue={editing?.onMap ?? ""} />
        <Field name="onTable" label="On table (pen or enclosure)" defaultValue={editing?.onTable ?? ""} />
        {saveState.error ? <p className="text-sm text-terracotta sm:col-span-2">{saveState.error}</p> : null}
        {saveState.message ? <p className="text-sm text-forest sm:col-span-2">{saveState.message}</p> : null}
        <div className="flex gap-3 sm:col-span-2">
          <button className="btn-primary" type="submit" disabled={savePending}>
            {savePending ? "Saving…" : editing ? "Save changes" : "Add tortoise"}
          </button>
          {editing ? (
            <button className="btn-secondary" type="button" onClick={() => setEditing(null)}>
              Cancel edit
            </button>
          ) : null}
        </div>
      </form>

      <form action={previewForm} className="mt-8 space-y-3">
        <h3 className="type-h2 text-forest">Paste or upload rows</h3>
        <label className="block">
          <span className="type-label">Paste from Excel (CSV or tab-separated)</span>
          <textarea className="field-control" name="paste" rows={5} />
        </label>
        <label className="block">
          <span className="type-label">Or upload an .xlsx or .csv file (2 MB max)</span>
          <input
            className="field-control"
            type="file"
            name="file"
            accept=".xlsx,.csv,text/csv"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file && file.size > 2 * 1024 * 1024) {
                event.target.value = "";
                window.alert("Choose a file that is 2 MB or smaller.");
              }
            }}
          />
        </label>
        {previewState.error ? <p className="text-sm text-terracotta">{previewState.error}</p> : null}
        <button className="btn-secondary" type="submit" disabled={previewPending}>
          {previewPending ? "Reading…" : "Preview rows"}
        </button>
      </form>

      {previewState.preview ? (
        <form action={importForm} className="mt-4 space-y-3">
          <h3 className="type-h2 text-forest">Preview</h3>
          <input type="hidden" name="preview" value={JSON.stringify(previewState.preview)} />
          <ul className="space-y-2 text-sm">
            {previewState.preview.map((row) => (
              <li key={row.line} className={row.errors.length ? "text-terracotta" : ""}>
                Line {row.line}: {row.dateReceived} · {row.tortoiseId} · {row.sex}
                {row.errors.length ? ` — ${row.errors.join(" ")}` : ""}
              </li>
            ))}
          </ul>
          {importState.error ? <p className="text-sm text-terracotta">{importState.error}</p> : null}
          {importState.message ? <p className="text-sm text-forest">{importState.message}</p> : null}
          <button
            className="btn-primary"
            type="submit"
            disabled={importPending || previewState.preview.some((row) => row.errors.length > 0)}
          >
            {importPending ? "Saving…" : "Save previewed rows"}
          </button>
        </form>
      ) : null}
    </section>
  );
}

function Field({
  name,
  label,
  defaultValue,
  type = "text",
  required,
}: {
  name: string;
  label: string;
  defaultValue?: string;
  type?: string;
  required?: boolean;
}) {
  return (
    <label className="block">
      <span className="type-label">{label}</span>
      <input className="field-control" name={name} type={type} defaultValue={defaultValue} required={required} />
    </label>
  );
}
