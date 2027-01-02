import {
  assignSuggestedFwcAgent,
  chooseFwcAmendment,
  confirmFwcPermitMatch,
  requestFwcPermitCheck,
  saveFwcPermitNumber,
} from "@/app/actions/fwc-admin";
import { AdminPortalForm } from "@/components/admin-portal-form";
import { formatEastern } from "@/lib/agent/dates";
import type { FwcPermitView } from "@/lib/fwc/types";

function text(value: string | null | undefined) {
  return value?.trim() ? value : "—";
}

export function AdminFwcPermit({
  permitId,
  engagementId,
  permitNumber,
  view,
}: {
  permitId: string;
  engagementId: string;
  permitNumber: string;
  view: FwcPermitView;
}) {
  const good = view.lastGood;
  const sites = [
    ...(good?.recipient_sites ?? []),
    ...(good?.recipient_reservations ?? []).map((row) => row.site_name).filter(Boolean),
  ].filter((site, index, all) => site && all.indexOf(site) === index) as string[];

  return (
    <div className="mt-4 space-y-3 border-t border-line pt-4">
      <p className="font-medium text-ink">FWC permit check</p>
      {view.missing ? (
        <p className="text-sm text-muted">FWC information is missing. This permit has not been checked yet.</p>
      ) : null}
      {view.stale && view.lastSuccessAt ? (
        <p className="text-sm text-muted">
          FWC information was last checked on {formatEastern(view.lastSuccessAt)} and may be out of date.
        </p>
      ) : null}
      {view.failedLookup && view.lastErrorAt ? (
        <p className="text-sm text-muted">
          The last lookup did not succeed on {formatEastern(view.lastErrorAt)}. A failed lookup is not a
          mismatch. The last good information is still shown when it is on file.
        </p>
      ) : null}
      {view.recheckRequested ? (
        <p className="text-sm text-forest">This permit will be checked on the next lookup.</p>
      ) : null}

      {good ? (
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="text-muted">FWC status</dt>
            <dd>{text(view.statusLabel ?? good.status)}</dd>
          </div>
          <div>
            <dt className="text-muted">County</dt>
            <dd>{text(good.county)}</dd>
          </div>
          <div>
            <dt className="text-muted">Donor project</dt>
            <dd>{text(good.donor_project_name)}</dd>
          </div>
          <div>
            <dt className="text-muted">Applicant</dt>
            <dd>{text(good.applicant_name)}</dd>
          </div>
          <div>
            <dt className="text-muted">Tortoises authorized</dt>
            <dd>{good.tortoises_authorized == null ? "—" : good.tortoises_authorized}</dd>
          </div>
          <div>
            <dt className="text-muted">FWC agent</dt>
            <dd>
              {text(good.agent_name)}
              {good.agent_gta ? ` · ${good.agent_gta}` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Reserved recipient sites</dt>
            <dd>{sites.length > 0 ? sites.join(", ") : "—"}</dd>
          </div>
          <div>
            <dt className="text-muted">Last checked</dt>
            <dd>{view.lastSuccessAt ? formatEastern(view.lastSuccessAt) : "—"}</dd>
          </div>
        </dl>
      ) : null}

      {view.warnings.map((warning) => (
        <p key={warning.code} className="text-sm text-terracotta">
          {warning.message}
        </p>
      ))}
      {view.cannotCheck.map((note) => (
        <p key={note} className="text-sm text-muted">
          {note}
        </p>
      ))}

      {view.amendmentChoices.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm text-ink">
            FWC shows more than one version of this permit. Choose the version that belongs here. The
            number is not changed unless you choose.
          </p>
          <ul className="space-y-2">
            {view.amendmentChoices.map((choice) => (
              <li key={choice.permitNumber}>
                <AdminPortalForm action={chooseFwcAmendment.bind(null, permitId, engagementId, choice.permitNumber)}>
                  <button className="btn-secondary" type="submit">
                    Use {choice.permitNumber}
                    {choice.status ? ` · ${choice.status}` : ""}
                  </button>
                </AdminPortalForm>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {view.suggestedAgent ? (
        <AdminPortalForm action={assignSuggestedFwcAgent.bind(null, permitId, engagementId, view.suggestedAgent.id)}>
          <p className="text-sm text-ink">
            The FWC agent number matches {view.suggestedAgent.name}. Assign that agent only if you choose.
          </p>
          <button className="btn-secondary" type="submit">
            Assign {view.suggestedAgent.name}
          </button>
        </AdminPortalForm>
      ) : null}
      {view.suggestionNote ? <p className="text-sm text-muted">{view.suggestionNote}</p> : null}

      {view.confirmedAt ? (
        <p className="text-sm text-forest">You confirmed this is the right permit.</p>
      ) : good ? (
        <AdminPortalForm action={confirmFwcPermitMatch.bind(null, permitId, engagementId)}>
          <button className="btn-secondary" type="submit">
            This is the right permit
          </button>
        </AdminPortalForm>
      ) : null}

      <AdminPortalForm action={requestFwcPermitCheck.bind(null, permitId, engagementId)}>
        <button className="btn-secondary" type="submit">
          Check again
        </button>
      </AdminPortalForm>

      <AdminPortalForm
        action={saveFwcPermitNumber.bind(null, permitId, engagementId)}
        className="space-y-2"
      >
        <label className="block" htmlFor={`fwc-permit-number-${permitId}`}>
          <span className="type-label">Permit number</span>
          <input
            id={`fwc-permit-number-${permitId}`}
            className="field-control"
            name="permitNumber"
            defaultValue={permitNumber}
            required
          />
        </label>
        <p className="text-sm text-muted">
          Existing deliveries and invoices keep the permit number they were saved with.
        </p>
        <button className="btn-secondary" type="submit">
          Save permit number
        </button>
      </AdminPortalForm>
    </div>
  );
}
