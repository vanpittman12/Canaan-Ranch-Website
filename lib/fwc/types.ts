export const FWC_LOOKUP_RESULTS = [
  "found",
  "not_found",
  "no_exact_match",
  "login_failed",
  "session_expired",
  "portal_outage",
  "stopped",
] as const;

export type FwcLookupResult = (typeof FWC_LOOKUP_RESULTS)[number];

export const FWC_ERROR_RESULTS = [
  "login_failed",
  "session_expired",
  "portal_outage",
  "stopped",
] as const;

export type FwcErrorResult = (typeof FWC_ERROR_RESULTS)[number];

export type FwcFamilyMember = {
  permit_or_application_number: string | null;
  application_number: string | null;
  status: string | null;
  status_id: number | null;
  permit_type: string | null;
  county: string | null;
  amendment_letter: string | null;
};

export type FwcReservation = {
  site_name: string | null;
  unit_name: string | null;
  reserved_capacity: number | null;
  reserved_date: string | null;
  active: boolean | null;
  tortoises_moved: number | null;
};

export type FwcAmendment = {
  base_permit_number: string | null;
  amendment_letter: string | null;
  family: FwcFamilyMember[];
  family_complete: boolean | null;
};

export type FwcGoodResult = {
  query: string;
  result: "found" | "not_found" | "no_exact_match";
  permit_number: string | null;
  application_number: string | null;
  status: string | null;
  status_id: number | null;
  permit_type: string | null;
  county: string | null;
  donor_project_name: string | null;
  applicant_name: string | null;
  tortoises_authorized: number | null;
  adults_authorized: number | null;
  juveniles_authorized: number | null;
  agent_name: string | null;
  agent_gta: string | null;
  recipient_sites: string[];
  recipient_reservations: FwcReservation[];
  issue_date: string | null;
  expiration_date: string | null;
  date_submitted: string | null;
  amendment: FwcAmendment | null;
  notes: string[];
};

export type FwcErrorPayload = {
  query: string;
  result: FwcErrorResult;
  detail: string | null;
};

export type FwcPostedResult = {
  permit_id: string;
  check_version: number;
  checked_at: string;
  payload: FwcGoodResult | FwcErrorPayload;
};

export type FwcCheckRecord = {
  permitId: string;
  checkVersion: number;
  listedPermitNumber: string | null;
  listedVersion: number | null;
  lastSuccessPermitNumber: string | null;
  lastSuccessVersion: number | null;
  recheckRequested: boolean;
  lastResult: FwcLookupResult | null;
  lastSuccessAt: string | null;
  lastResultAt: string | null;
  lastGood: FwcGoodResult | null;
  lastErrorResult: FwcErrorResult | null;
  lastErrorDetail: string | null;
  lastErrorAt: string | null;
  confirmedAt: string | null;
  confirmedFingerprint: string | null;
  lastMismatchFingerprint: string | null;
};

export type FwcLookupState = {
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
};

export type FwcListedPermit = {
  id: string;
  permit_number: string;
  check_version: number;
};

export type FwcWarningCode =
  | "not_found"
  | "no_exact_match"
  | "not_issued"
  | "replaced"
  | "agent_differs"
  | "over_authorized";

export type FwcPermitView = {
  permitId: string;
  checkVersion: number;
  recheckRequested: boolean;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastErrorResult: FwcErrorResult | null;
  lastGood: FwcGoodResult | null;
  statusLabel: string | null;
  confirmedAt: string | null;
  missing: boolean;
  stale: boolean;
  failedLookup: boolean;
  warnings: Array<{ code: FwcWarningCode; message: string }>;
  cannotCheck: string[];
  amendmentChoices: Array<{ permitNumber: string; status: string | null; amendmentLetter: string | null }>;
  suggestedAgent: { id: string; name: string } | null;
  suggestionNote: string | null;
};
