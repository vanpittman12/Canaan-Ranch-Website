/**
 * Client-safe pieces of the abandoned-intake drafts feature: constants, field
 * labels and autosave validation. Server storage and the cron sweep live in
 * lib/intake-drafts.ts.
 */
import { INTAKE_STEP_IDS, REVIEW_STEP_ID, isEmailValue } from "./intake-steps";
import { INTAKE_HONEYPOT_FIELD } from "./intake-spam";

export const INTAKE_DRAFT_API_PATH = "/api/intake-drafts";
export const INTAKE_DRAFT_STORAGE_KEY = "canaan-intake-draft-id";
export const INTAKE_DRAFT_FORM_FIELD = "intakeDraftId";
export const DRAFT_SAVE_DEBOUNCE_MS = 2_000;
export const DRAFT_ABANDON_AFTER_MS = 60 * 60 * 1000;
export const DRAFT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const DRAFT_MAX_BODY_BYTES = 16 * 1024;
export const DRAFT_ALERT_BATCH = 20;
/** Debounced saves: generous, but bounded per IP like intake submit. */
export const INTAKE_DRAFT_SAVE_RULE = { limit: 300, windowMs: 60 * 60 * 1000 };

export type DraftStatus = "started" | "completed";

/** Public intake fields a draft may hold, with the label shown on the form. */
export const DRAFT_FIELD_LABELS = {
  buyerLegalName: "Buyer legal name",
  buyerAttention: "Buyer signatory",
  buyerTitle: "Title",
  buyerEmail: "Buyer signatory email",
  buyerStreet: "Street address",
  buyerCity: "City",
  buyerState: "State",
  buyerPostalCode: "Postal code",
  buyerPhone: "Phone",
  tortoiseCount: "Reserved capacity (gopher tortoise count)",
  relocationCounty: "County of relocation",
  authorizedAgentName: "Buyer’s authorized agent name",
  authorizedAgentCompany: "Buyer’s authorized agent company",
  donorCompanyAffiliation: "Donor company affiliation",
  donorSiteName: "Project name",
  donorSiteDescription: "Project description",
  buyerWitnessName: "Buyer witness name",
  buyerWitnessEmail: "Buyer witness email",
} as const;

export type DraftFieldName = keyof typeof DRAFT_FIELD_LABELS;
export const DRAFT_FIELD_NAMES = Object.keys(DRAFT_FIELD_LABELS) as DraftFieldName[];
export type DraftFields = Partial<Record<DraftFieldName, string>>;

export const DRAFT_STEP_LABELS: Record<string, string> = {
  notice: "1 Notice",
  capacity: "2 Capacity",
  project: "3 Project",
  witness: "4 Witness",
  review: "Review",
};
const DRAFT_STEPS = new Set<string>([...INTAKE_STEP_IDS, REVIEW_STEP_ID]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FIELD_MAX: Partial<Record<DraftFieldName, number>> = {
  donorSiteDescription: 5000,
  buyerEmail: 254,
  buyerWitnessEmail: 254,
};
const DEFAULT_FIELD_MAX = 300;

export type DraftSave = {
  id: string;
  step: string;
  lastField: DraftFieldName | null;
  fields: DraftFields;
};

export type DraftRow = {
  id: string;
  status: DraftStatus;
  step: string;
  lastField: string | null;
  fields: DraftFields;
  createdAt: number;
  lastActivityAt: number;
  alertedAt: number | null;
  completedAt: number | null;
  engagementId: string | null;
};

export type DraftStats = {
  total: number;
  completed: number;
  abandoned: number;
  inProgress: number;
  /** completed / total, 0–1 (0 when there are no drafts). */
  conversionRate: number;
  /** abandoned / total, 0–1. */
  dropOffRate: number;
};

export function isValidDraftId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function phoneDigits(value: string) {
  return value.replace(/\D/g, "");
}

/** Valid email, or a phone number with 7–15 digits. */
export function hasValidContact(fields: Record<string, string | undefined>) {
  const email = (fields.buyerEmail ?? "").trim();
  if (email && isEmailValue(email)) {
    return true;
  }
  const digits = phoneDigits(fields.buyerPhone ?? "");
  return digits.length >= 7 && digits.length <= 15;
}

/** Keep only known, non-empty public fields (no rate, no Canaan witness). */
export function pickDraftFields(values: Record<string, unknown>): DraftFields {
  const fields: DraftFields = {};
  for (const name of DRAFT_FIELD_NAMES) {
    const raw = values[name];
    if (typeof raw !== "string") {
      continue;
    }
    const value = raw.trim();
    if (value) {
      fields[name] = value;
    }
  }
  return fields;
}

export type DraftParseResult =
  | { ok: true; draft: DraftSave }
  | { ok: false; reason: "honeypot" | "invalid" | "no_contact"; message: string };

/** Validate an autosave body. Never trusts the client for anything but strings. */
export function parseDraftSave(body: unknown): DraftParseResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, reason: "invalid", message: "Expected a JSON object." };
  }
  const input = body as Record<string, unknown>;
  const trap = input[INTAKE_HONEYPOT_FIELD];
  if (typeof trap === "string" && trap.trim()) {
    return { ok: false, reason: "honeypot", message: "Dropped." };
  }
  if (!isValidDraftId(input.id)) {
    return { ok: false, reason: "invalid", message: "Invalid draft id." };
  }
  const step = typeof input.step === "string" ? input.step : "";
  if (!DRAFT_STEPS.has(step)) {
    return { ok: false, reason: "invalid", message: "Invalid step." };
  }
  let lastField: DraftFieldName | null = null;
  if (input.lastField != null && input.lastField !== "") {
    if (typeof input.lastField !== "string" || !(input.lastField in DRAFT_FIELD_LABELS)) {
      return { ok: false, reason: "invalid", message: "Invalid field." };
    }
    lastField = input.lastField as DraftFieldName;
  }
  const rawFields = input.fields;
  if (!rawFields || typeof rawFields !== "object" || Array.isArray(rawFields)) {
    return { ok: false, reason: "invalid", message: "Invalid fields." };
  }
  for (const [key, value] of Object.entries(rawFields as Record<string, unknown>)) {
    if (!(key in DRAFT_FIELD_LABELS) || typeof value !== "string") {
      return { ok: false, reason: "invalid", message: "Invalid fields." };
    }
    const max = FIELD_MAX[key as DraftFieldName] ?? DEFAULT_FIELD_MAX;
    if (value.trim().length > max) {
      return { ok: false, reason: "invalid", message: "A field is too long." };
    }
  }
  const fields = pickDraftFields(rawFields as Record<string, unknown>);
  if (!hasValidContact(fields)) {
    return { ok: false, reason: "no_contact", message: "Contact info required." };
  }
  return { ok: true, draft: { id: input.id.toLowerCase(), step, lastField, fields } };
}

