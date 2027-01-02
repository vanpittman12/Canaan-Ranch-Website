"use client";

import { useActionState } from "react";
import {
  cancelEngagementAction,
  closeEngagementAction,
  unhideEngagementAction,
  type SettingsActionState,
} from "@/app/actions/settings";
import type { EngagementLifecycle } from "@/lib/admin/settings-types";

const initial: SettingsActionState = {};

export function AdminLifecycleForms({
  engagementId,
  archivedAt,
  lifecycle,
}: {
  engagementId: string;
  archivedAt: string | null;
  lifecycle: EngagementLifecycle | null;
}) {
  const [cancelState, cancelAction, cancelPending] = useActionState(
    cancelEngagementAction.bind(null, engagementId),
    initial,
  );
  const [closeState, closeAction, closePending] = useActionState(
    closeEngagementAction.bind(null, engagementId),
    initial,
  );
  const [unhideState, unhideAction, unhidePending] = useActionState(
    unhideEngagementAction.bind(null, engagementId),
    initial,
  );

  return (
    <section className="surface-card">
      <h2 className="type-h2 text-forest">Cancel, close, or unhide</h2>
      {lifecycle ? (
        <p className="mt-2 text-sm text-muted">
          This engagement is {lifecycle.kind}. Reason: {lifecycle.reason}
        </p>
      ) : (
        <p className="mt-2 text-sm text-muted">
          Cancelling frees reserved tortoises that have not been delivered. Closing keeps the
          capacity count as it is. Both need a reason.
        </p>
      )}
      {!lifecycle ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <form action={cancelAction} className="space-y-3">
            <label className="block">
              <span className="type-label">Cancel reason</span>
              <input className="field-control" name="reason" required />
            </label>
            {cancelState.error ? <p className="text-sm text-terracotta">{cancelState.error}</p> : null}
            <button className="btn-danger" type="submit" disabled={cancelPending}>
              {cancelPending ? "Cancelling…" : "Cancel engagement"}
            </button>
          </form>
          <form action={closeAction} className="space-y-3">
            <label className="block">
              <span className="type-label">Close reason</span>
              <input className="field-control" name="reason" required />
            </label>
            {closeState.error ? <p className="text-sm text-terracotta">{closeState.error}</p> : null}
            <button className="btn-secondary" type="submit" disabled={closePending}>
              {closePending ? "Closing…" : "Close engagement"}
            </button>
          </form>
        </div>
      ) : null}
      {archivedAt ? (
        <form action={unhideAction} className="mt-4">
          {unhideState.error ? <p className="text-sm text-terracotta">{unhideState.error}</p> : null}
          <button className="btn-secondary" type="submit" disabled={unhidePending}>
            {unhidePending ? "Unhiding…" : "Unhide engagement"}
          </button>
        </form>
      ) : null}
    </section>
  );
}
