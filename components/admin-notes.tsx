"use client";

import { useActionState } from "react";
import { addAdminNote, deleteAdminNote, type OversightActionState } from "@/app/actions/oversight";
import { formatEastern } from "@/lib/agent/dates";
import type { AdminNote } from "@/lib/admin/types";

const initial: OversightActionState = {};

export function AdminNotes({
  engagementId,
  notes,
}: {
  engagementId: string;
  notes: AdminNote[];
}) {
  const [state, action, pending] = useActionState(addAdminNote.bind(null, engagementId), initial);
  return (
    <section className="surface-card">
      <h2 className="type-h2 text-forest">Internal notes</h2>
      <p className="mt-2 text-sm text-muted">
        These notes stay in admin. They are not shown to buyers or agents, and they are not included
        in accountant files.
      </p>
      <form action={action} className="mt-4 space-y-3">
        <label className="block" htmlFor="admin-note">
          <span className="type-label">Add a note</span>
          <textarea id="admin-note" name="note" className="field-control min-h-24" required />
        </label>
        <button className="btn-secondary" type="submit" disabled={pending}>
          Save note
        </button>
        {state.error ? <p className="text-sm text-terracotta">{state.error}</p> : null}
        {state.message ? <p className="text-sm text-forest">{state.message}</p> : null}
      </form>
      {notes.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No notes yet.</p>
      ) : (
        <ul className="mt-4 space-y-4">
          {notes.map((note) => (
            <li key={note.id} className="rounded-[12px] border border-line p-3 text-sm">
              <p className="whitespace-pre-wrap text-ink">{note.body}</p>
              <p className="mt-2 text-muted">
                {note.author} · {formatEastern(note.createdAt)}
              </p>
              <DeleteNote engagementId={engagementId} noteId={note.id} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DeleteNote({ engagementId, noteId }: { engagementId: string; noteId: string }) {
  const [state, action, pending] = useActionState(
    deleteAdminNote.bind(null, engagementId, noteId),
    initial,
  );
  return (
    <form action={action} className="mt-2">
      <button className="text-sm text-terracotta underline" type="submit" disabled={pending}>
        Delete note
      </button>
      {state.error ? <p className="text-sm text-terracotta">{state.error}</p> : null}
    </form>
  );
}
