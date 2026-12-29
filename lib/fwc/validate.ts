import {
  FWC_ERROR_RESULTS,
  FWC_LOOKUP_RESULTS,
  type FwcAmendment,
  type FwcErrorPayload,
  type FwcFamilyMember,
  type FwcGoodResult,
  type FwcPostedResult,
  type FwcReservation,
} from "./types";

export const FWC_RESULT_MAX_BYTES = 32_768;
const MAX_STRING = 300;
const MAX_DETAIL = 500;
const MAX_LIST = 20;
const MAX_ID = 80;

const ENVELOPE_KEYS = new Set(["permit_id", "check_version", "checked_at"]);
const GOOD_KEYS = new Set([
  "query",
  "result",
  "permit_number",
  "application_number",
  "status",
  "status_id",
  "permit_type",
  "county",
  "donor_project_name",
  "applicant_name",
  "tortoises_authorized",
  "adults_authorized",
  "juveniles_authorized",
  "agent_name",
  "agent_gta",
  "recipient_sites",
  "recipient_reservations",
  "issue_date",
  "expiration_date",
  "date_submitted",
  "amendment",
  "notes",
]);
const ERROR_KEYS = new Set(["query", "result", "detail"]);
const RESERVATION_KEYS = new Set([
  "site_name",
  "unit_name",
  "reserved_capacity",
  "reserved_date",
  "active",
  "tortoises_moved",
]);
const AMENDMENT_KEYS = new Set(["base_permit_number", "amendment_letter", "family", "family_complete"]);
const FAMILY_KEYS = new Set([
  "permit_or_application_number",
  "application_number",
  "status",
  "status_id",
  "permit_type",
  "county",
  "amendment_letter",
]);

export class FwcValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FwcValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function rejectUnknown(record: Record<string, unknown>, allowed: Set<string>, label: string) {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new FwcValidationError(`Unexpected field in ${label}.`);
    }
  }
}

function optionalString(value: unknown, label: string, max = MAX_STRING) {
  if (value == null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new FwcValidationError(`${label} must be text.`);
  }
  if (value.length > max) {
    throw new FwcValidationError(`${label} is too long.`);
  }
  return value;
}

function requiredString(value: unknown, label: string, max = MAX_STRING) {
  const text = optionalString(value, label, max);
  if (!text || !text.trim()) {
    throw new FwcValidationError(`${label} is required.`);
  }
  return text;
}

function optionalNumber(value: unknown, label: string) {
  if (value == null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new FwcValidationError(`${label} must be a whole number.`);
  }
  return value;
}

function optionalBoolean(value: unknown, label: string) {
  if (value == null) {
    return null;
  }
  if (typeof value !== "boolean") {
    throw new FwcValidationError(`${label} must be true or false.`);
  }
  return value;
}

function stringList(value: unknown, label: string) {
  if (value == null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new FwcValidationError(`${label} must be a list.`);
  }
  if (value.length > MAX_LIST) {
    throw new FwcValidationError(`${label} has too many items.`);
  }
  return value.map((item, index) => requiredString(item, `${label}[${index}]`));
}

function parseReservation(value: unknown, index: number): FwcReservation {
  if (!isRecord(value)) {
    throw new FwcValidationError(`recipient_reservations[${index}] must be an object.`);
  }
  rejectUnknown(value, RESERVATION_KEYS, `recipient_reservations[${index}]`);
  return {
    site_name: optionalString(value.site_name, "site_name"),
    unit_name: optionalString(value.unit_name, "unit_name"),
    reserved_capacity: optionalNumber(value.reserved_capacity, "reserved_capacity"),
    reserved_date: optionalString(value.reserved_date, "reserved_date"),
    active: optionalBoolean(value.active, "active"),
    tortoises_moved: optionalNumber(value.tortoises_moved, "tortoises_moved"),
  };
}

function parseFamilyMember(value: unknown, index: number): FwcFamilyMember {
  if (!isRecord(value)) {
    throw new FwcValidationError(`amendment.family[${index}] must be an object.`);
  }
  rejectUnknown(value, FAMILY_KEYS, `amendment.family[${index}]`);
  return {
    permit_or_application_number: optionalString(
      value.permit_or_application_number,
      "permit_or_application_number",
    ),
    application_number: optionalString(value.application_number, "application_number"),
    status: optionalString(value.status, "status"),
    status_id: optionalNumber(value.status_id, "status_id"),
    permit_type: optionalString(value.permit_type, "permit_type"),
    county: optionalString(value.county, "county"),
    amendment_letter: optionalString(value.amendment_letter, "amendment_letter"),
  };
}

function parseAmendment(value: unknown): FwcAmendment | null {
  if (value == null) {
    return null;
  }
  if (!isRecord(value)) {
    throw new FwcValidationError("amendment must be an object.");
  }
  rejectUnknown(value, AMENDMENT_KEYS, "amendment");
  const familyRaw = value.family;
  if (familyRaw != null && !Array.isArray(familyRaw)) {
    throw new FwcValidationError("amendment.family must be a list.");
  }
  const family = Array.isArray(familyRaw) ? familyRaw : [];
  if (family.length > MAX_LIST) {
    throw new FwcValidationError("amendment.family has too many items.");
  }
  return {
    base_permit_number: optionalString(value.base_permit_number, "base_permit_number"),
    amendment_letter: optionalString(value.amendment_letter, "amendment_letter"),
    family: family.map(parseFamilyMember),
    family_complete: optionalBoolean(value.family_complete, "family_complete"),
  };
}

function parseGood(record: Record<string, unknown>): FwcGoodResult {
  rejectUnknown(record, new Set([...ENVELOPE_KEYS, ...GOOD_KEYS]), "result");
  const result = requiredString(record.result, "result");
  if (result !== "found" && result !== "not_found" && result !== "no_exact_match") {
    throw new FwcValidationError("result is not allowed.");
  }
  const reservationsRaw = record.recipient_reservations;
  if (reservationsRaw != null && !Array.isArray(reservationsRaw)) {
    throw new FwcValidationError("recipient_reservations must be a list.");
  }
  const reservations = Array.isArray(reservationsRaw) ? reservationsRaw : [];
  if (reservations.length > MAX_LIST) {
    throw new FwcValidationError("recipient_reservations has too many items.");
  }
  return {
    query: requiredString(record.query, "query"),
    result,
    permit_number: optionalString(record.permit_number, "permit_number"),
    application_number: optionalString(record.application_number, "application_number"),
    status: optionalString(record.status, "status"),
    status_id: optionalNumber(record.status_id, "status_id"),
    permit_type: optionalString(record.permit_type, "permit_type"),
    county: optionalString(record.county, "county"),
    donor_project_name: optionalString(record.donor_project_name, "donor_project_name"),
    applicant_name: optionalString(record.applicant_name, "applicant_name"),
    tortoises_authorized: optionalNumber(record.tortoises_authorized, "tortoises_authorized"),
    adults_authorized: optionalNumber(record.adults_authorized, "adults_authorized"),
    juveniles_authorized: optionalNumber(record.juveniles_authorized, "juveniles_authorized"),
    agent_name: optionalString(record.agent_name, "agent_name"),
    agent_gta: optionalString(record.agent_gta, "agent_gta"),
    recipient_sites: stringList(record.recipient_sites, "recipient_sites"),
    recipient_reservations: reservations.map(parseReservation),
    issue_date: optionalString(record.issue_date, "issue_date"),
    expiration_date: optionalString(record.expiration_date, "expiration_date"),
    date_submitted: optionalString(record.date_submitted, "date_submitted"),
    amendment: parseAmendment(record.amendment),
    notes: stringList(record.notes, "notes"),
  };
}

function parseError(record: Record<string, unknown>): FwcErrorPayload {
  rejectUnknown(record, new Set([...ENVELOPE_KEYS, ...ERROR_KEYS]), "result");
  const result = requiredString(record.result, "result");
  if (!FWC_ERROR_RESULTS.includes(result as (typeof FWC_ERROR_RESULTS)[number])) {
    throw new FwcValidationError("result is not allowed.");
  }
  return {
    query: requiredString(record.query, "query"),
    result: result as FwcErrorPayload["result"],
    detail: optionalString(record.detail, "detail", MAX_DETAIL),
  };
}

export function parseFwcPostedResult(raw: unknown): FwcPostedResult {
  if (!isRecord(raw)) {
    throw new FwcValidationError("Result must be an object.");
  }
  const permitId = requiredString(raw.permit_id, "permit_id", MAX_ID);
  if (typeof raw.check_version !== "number" || !Number.isInteger(raw.check_version) || raw.check_version < 1) {
    throw new FwcValidationError("check_version must be a whole number.");
  }
  const checkedAt =
    raw.checked_at == null ? new Date().toISOString() : requiredString(raw.checked_at, "checked_at", 40);
  if (Number.isNaN(Date.parse(checkedAt))) {
    throw new FwcValidationError("checked_at must be a date.");
  }
  const result = requiredString(raw.result, "result");
  if (!FWC_LOOKUP_RESULTS.includes(result as (typeof FWC_LOOKUP_RESULTS)[number])) {
    throw new FwcValidationError("result is not allowed.");
  }
  const payload =
    result === "found" || result === "not_found" || result === "no_exact_match"
      ? parseGood(raw)
      : parseError(raw);
  return {
    permit_id: permitId,
    check_version: raw.check_version,
    checked_at: new Date(checkedAt).toISOString(),
    payload,
  };
}

export async function readFwcResultBody(request: Request) {
  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader && Number(lengthHeader) > FWC_RESULT_MAX_BYTES) {
    throw new FwcValidationError("Result is too large.");
  }
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > FWC_RESULT_MAX_BYTES) {
    throw new FwcValidationError("Result is too large.");
  }
  const text = new TextDecoder().decode(buffer);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new FwcValidationError("Result must be JSON.");
  }
}
