"use client";

import { useCallback, useEffect, useRef } from "react";
import { INTAKE_HONEYPOT_FIELD } from "@/lib/intake-spam";
import {
  DRAFT_FIELD_LABELS,
  DRAFT_SAVE_DEBOUNCE_MS,
  INTAKE_DRAFT_API_PATH,
  INTAKE_DRAFT_STORAGE_KEY,
  hasValidContact,
  isValidDraftId,
  pickDraftFields,
} from "@/lib/intake-draft-shared";

function newDraftId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // RFC 4122 v4 fallback for older browsers.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function postDraft(body: string): Promise<string | null> {
  try {
    const response = await fetch(INTAKE_DRAFT_API_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    });
    if (!response.ok) {
      return null;
    }
    const result = (await response.json().catch(() => ({}))) as { status?: string };
    return result.status ?? "started";
  } catch {
    return null;
  }
}

function readStoredId() {
  try {
    const stored = window.localStorage.getItem(INTAKE_DRAFT_STORAGE_KEY);
    return isValidDraftId(stored) ? stored : null;
  } catch {
    return null;
  }
}

function storeId(id: string) {
  try {
    window.localStorage.setItem(INTAKE_DRAFT_STORAGE_KEY, id);
  } catch {
    /* private mode: draft id lives for this page only */
  }
}

/**
 * Autosave a partially filled public intake once the visitor has entered a
 * valid email or phone. Debounced while typing, immediate on step change, and
 * flushed with sendBeacon when the page is hidden. Nothing is sent before
 * valid contact info exists. Failures are silent: autosave never blocks intake.
 */
export function useIntakeDraftAutosave({
  enabled,
  values,
  step,
  lastField,
  submitting,
}: {
  enabled: boolean;
  values: Record<string, string>;
  step: string;
  lastField: string | null;
  submitting: boolean;
}) {
  const draftIdRef = useRef<string | null>(null);
  const hiddenInputRef = useRef<HTMLInputElement | null>(null);
  const lastSentRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRef = useRef({ values, step, lastField, submitting });

  useEffect(() => {
    latestRef.current = { values, step, lastField, submitting };
  });

  const ensureId = useCallback(() => {
    if (!draftIdRef.current) {
      const id = readStoredId() ?? newDraftId();
      storeId(id);
      draftIdRef.current = id;
    }
    if (hiddenInputRef.current) {
      hiddenInputRef.current.value = draftIdRef.current;
    }
    return draftIdRef.current;
  }, []);

  const buildBody = useCallback(() => {
    const current = latestRef.current;
    const fields = pickDraftFields(current.values);
    if (!hasValidContact(fields)) {
      return null;
    }
    const trap = document.getElementById(INTAKE_HONEYPOT_FIELD);
    const body = {
      id: ensureId(),
      step: current.step,
      lastField:
        current.lastField && current.lastField in DRAFT_FIELD_LABELS ? current.lastField : null,
      fields,
      [INTAKE_HONEYPOT_FIELD]: trap instanceof HTMLInputElement ? trap.value : "",
    };
    return JSON.stringify(body);
  }, [ensureId]);

  const save = useCallback(
    async (mode: "fetch" | "beacon" = "fetch") => {
      if (!enabled || latestRef.current.submitting) {
        return;
      }
      const body = buildBody();
      if (!body || body === lastSentRef.current) {
        return;
      }
      lastSentRef.current = body;
      if (mode === "beacon" && typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon(INTAKE_DRAFT_API_PATH, new Blob([body], { type: "application/json" }));
        return;
      }
      const status = await postDraft(body);
      if (status === null) {
        // Let the next change retry.
        lastSentRef.current = "";
        return;
      }
      if (status === "completed") {
        // This browser already finished an intake with that id: start a new draft.
        const fresh = newDraftId();
        storeId(fresh);
        draftIdRef.current = fresh;
        const retry = buildBody();
        lastSentRef.current = retry ?? "";
        if (retry && (await postDraft(retry)) === null) {
          lastSentRef.current = "";
        }
      }
    },
    [buildBody, enabled],
  );

  // Assign (or reuse) the browser's draft id on mount so submit can link it.
  useEffect(() => {
    if (enabled) {
      ensureId();
    }
  }, [enabled, ensureId]);

  // Debounced save while typing.
  useEffect(() => {
    if (!enabled || submitting) {
      return;
    }
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      void save();
    }, DRAFT_SAVE_DEBOUNCE_MS);
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, [enabled, submitting, values, lastField, save]);

  // Immediate save on step change.
  useEffect(() => {
    if (enabled) {
      void save();
    }
  }, [enabled, step, save]);

  // Flush when the visitor leaves or switches tabs.
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const flush = () => {
      if (document.visibilityState === "hidden") {
        void save("beacon");
      }
    };
    const onPageHide = () => void save("beacon");
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [enabled, save]);

  // React resets uncontrolled inputs after a form action returns, so re-sync the
  // hidden draft id right before each submit.
  const syncDraftIdInput = useCallback(() => {
    if (enabled) {
      ensureId();
    }
  }, [enabled, ensureId]);

  return { hiddenInputRef, syncDraftIdInput };
}
