/** Compare permit numbers without changing how they are stored. */
export function normalizePermitNumber(value: string | null | undefined) {
  return (value ?? "").trim().toUpperCase().replace(/\s+/g, "");
}

/**
 * GTA numbers: ignore case and spaces, and drop the ending letter.
 * The letter changes on renewal, so GTA-99-90001A and GTA-99-90001B are the
 * same agent. Display the number as given.
 */
export function normalizeGta(value: string | null | undefined) {
  const compact = (value ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!compact) {
    return null;
  }
  const withoutLetter = compact.replace(/[A-Z]$/, "");
  return withoutLetter || compact;
}

export function permitBaseAndLetter(value: string | null | undefined) {
  const normalized = normalizePermitNumber(value);
  const match = /^(.*\d)([A-Z])$/.exec(normalized);
  if (!match) {
    return { base: normalized, letter: "" };
  }
  return { base: match[1], letter: match[2] };
}

export function identifyingFingerprint(input: {
  permitNumber: string;
  result: string | null;
  fwcPermitNumber: string | null;
  applicationNumber: string | null;
  status: string | null;
  statusId: number | null;
  county: string | null;
  donorProjectName: string | null;
  applicantName: string | null;
  tortoisesAuthorized: number | null;
  agentName: string | null;
  agentGta: string | null;
  recipientSites: string[];
}) {
  return JSON.stringify({
    permitNumber: normalizePermitNumber(input.permitNumber),
    result: input.result,
    fwcPermitNumber: normalizePermitNumber(input.fwcPermitNumber),
    applicationNumber: input.applicationNumber ?? "",
    status: input.status ?? "",
    statusId: input.statusId,
    county: input.county ?? "",
    donorProjectName: input.donorProjectName ?? "",
    applicantName: input.applicantName ?? "",
    tortoisesAuthorized: input.tortoisesAuthorized,
    agentName: input.agentName ?? "",
    agentGta: normalizeGta(input.agentGta) ?? "",
    recipientSites: [...input.recipientSites].map((site) => site.trim()).sort(),
  });
}
