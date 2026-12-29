import { normalizeGta, normalizePermitNumber, permitBaseAndLetter } from "./normalize";
import type { FwcCheckRecord, FwcGoodResult, FwcPermitView, FwcWarningCode } from "./types";
import type { AgentRecord, PermitRecord } from "../agent/types";

export const FWC_STALE_MS = 26 * 60 * 60 * 1000;
export const FWC_ISSUED_STATUS_ID = 11;
export const FWC_RENEWED_STATUS_ID = 19;

export function deliveredOnPermit(
  deliveries: Array<{ adults: number; juveniles: number; status: string }>,
) {
  return deliveries
    .filter((row) => row.status !== "voided")
    .reduce((sum, row) => sum + row.adults + row.juveniles, 0);
}

function familyNumbers(good: FwcGoodResult) {
  const numbers = new Set<string>();
  if (good.permit_number) {
    numbers.add(good.permit_number);
  }
  for (const member of good.amendment?.family ?? []) {
    if (member.permit_or_application_number) {
      numbers.add(member.permit_or_application_number);
    }
  }
  if (good.amendment?.base_permit_number) {
    numbers.add(good.amendment.base_permit_number);
  }
  return [...numbers];
}

export function amendmentChoicesFor(permitNumber: string, good: FwcGoodResult | null) {
  if (!good || good.result !== "found") {
    return [];
  }
  const current = permitBaseAndLetter(permitNumber);
  const familyBase = permitBaseAndLetter(good.amendment?.base_permit_number || good.permit_number || permitNumber);
  if (current.base && familyBase.base && current.base !== familyBase.base) {
    return [];
  }
  const renewed =
    good.status_id === FWC_RENEWED_STATUS_ID ||
    /renewed|amended/i.test(good.status ?? "");
  const letters = familyNumbers(good)
    .map((number) => ({ number, ...permitBaseAndLetter(number) }))
    .filter((row) => !current.base || row.base === current.base);
  const newer = letters.some((row) => row.letter > current.letter);
  if (!renewed && !newer) {
    return [];
  }
  const seen = new Set<string>();
  const choices: Array<{ permitNumber: string; status: string | null; amendmentLetter: string | null }> = [];
  for (const member of good.amendment?.family ?? []) {
    const number = member.permit_or_application_number;
    if (!number || seen.has(normalizePermitNumber(number))) {
      continue;
    }
    seen.add(normalizePermitNumber(number));
    choices.push({
      permitNumber: number,
      status: member.status,
      amendmentLetter: member.amendment_letter,
    });
  }
  if (good.permit_number && !seen.has(normalizePermitNumber(good.permit_number))) {
    choices.push({
      permitNumber: good.permit_number,
      status: good.status,
      amendmentLetter: good.amendment?.amendment_letter ?? null,
    });
  }
  return choices.filter(
    (choice) => normalizePermitNumber(choice.permitNumber) !== normalizePermitNumber(permitNumber),
  );
}

export function matchingAgents(agents: AgentRecord[], fwcGta: string | null) {
  const wanted = normalizeGta(fwcGta);
  if (!wanted) {
    return [];
  }
  return agents.filter(
    (agent) => agent.status === "active" && normalizeGta(agent.fwcAgentGta) === wanted,
  );
}

export function buildPermitView(input: {
  permit: PermitRecord;
  check: FwcCheckRecord | null;
  agents: AgentRecord[];
  assignedAgent: AgentRecord | null;
  delivered: number;
  now?: Date;
}): FwcPermitView {
  const now = input.now ?? new Date();
  const check = input.check;
  const lastGood = check?.lastGood ?? null;
  const lastSuccessAt = check?.lastSuccessAt ?? null;
  const missing = !lastGood || !lastSuccessAt;
  const stale = Boolean(lastSuccessAt && now.getTime() - Date.parse(lastSuccessAt) > FWC_STALE_MS);
  const warnings: Array<{ code: FwcWarningCode; message: string }> = [];
  const cannotCheck: string[] = [];

  if (!input.permit.permitNumber.trim()) {
    cannotCheck.push("This permit number is missing, so it can't be checked.");
  }

  if (lastGood?.result === "not_found") {
    warnings.push({
      code: "not_found",
      message: "FWC did not find this permit number.",
    });
  }
  if (lastGood?.result === "no_exact_match") {
    warnings.push({
      code: "no_exact_match",
      message: "FWC did not find an exact match for this permit number.",
    });
  }
  if (lastGood?.result === "found" && lastGood.status_id === FWC_RENEWED_STATUS_ID) {
    const issued = (lastGood.amendment?.family ?? []).find((member) => member.status_id === FWC_ISSUED_STATUS_ID);
    const issuedNumber = issued?.permit_or_application_number;
    warnings.push({
      code: "replaced",
      message: issuedNumber
        ? `This permit version was replaced. The issued version is ${issuedNumber}.`
        : "This permit version was replaced. No current issued version was found. Check with FWC.",
    });
  } else if (lastGood?.result === "found" && lastGood.status_id !== FWC_ISSUED_STATUS_ID) {
    const statusName = lastGood.status?.trim() || "unknown";
    warnings.push({
      code: "not_issued",
      message: `FWC found this permit, but it is not issued. FWC status: ${statusName}.`,
    });
  }

  const assignedGta = normalizeGta(input.assignedAgent?.fwcAgentGta);
  if (!input.permit.agentId) {
    cannotCheck.push("No Canaan agent is assigned, so the assigned agent number can't be checked.");
  } else if (!assignedGta) {
    cannotCheck.push("The assigned agent's FWC agent number is missing, so it can't be checked.");
  } else if (lastGood?.result === "found") {
    const fwcGta = normalizeGta(lastGood.agent_gta);
    if (!fwcGta) {
      cannotCheck.push("FWC did not list an agent number, so the agent can't be checked.");
    } else if (fwcGta !== assignedGta) {
      warnings.push({
        code: "agent_differs",
        message: "The FWC agent number does not match the assigned Canaan agent's number.",
      });
    }
  }

  if (lastGood?.result === "found") {
    if (lastGood.tortoises_authorized == null) {
      cannotCheck.push("FWC did not list how many tortoises are authorized, so the total can't be checked.");
    } else if (input.delivered > lastGood.tortoises_authorized) {
      warnings.push({
        code: "over_authorized",
        message: `Deliveries on this permit total ${input.delivered}, which is more than the ${lastGood.tortoises_authorized} tortoises FWC authorized.`,
      });
    }
  }

  const matches = matchingAgents(input.agents, lastGood?.agent_gta ?? null);
  let suggestedAgent: FwcPermitView["suggestedAgent"] = null;
  let suggestionNote: string | null = null;
  if (lastGood?.result === "found" && normalizeGta(lastGood.agent_gta)) {
    if (matches.length === 1 && matches[0].id !== input.permit.agentId) {
      suggestedAgent = { id: matches[0].id, name: matches[0].name };
    } else if (matches.length > 1) {
      suggestionNote = "More than one Canaan agent has this FWC agent number. No suggestion is shown.";
    }
  }

  return {
    permitId: input.permit.id,
    checkVersion: check?.checkVersion ?? 1,
    recheckRequested: Boolean(check?.recheckRequested),
    lastSuccessAt,
    lastErrorAt: check?.lastErrorAt ?? null,
    lastErrorResult: check?.lastErrorResult ?? null,
    lastGood,
    statusLabel:
      lastGood?.result === "found" && lastGood.status_id === FWC_RENEWED_STATUS_ID
        ? "Replaced by a newer version"
        : (lastGood?.status ?? null),
    confirmedAt: check?.confirmedAt ?? null,
    missing,
    stale,
    failedLookup: Boolean(check?.lastErrorAt),
    warnings,
    cannotCheck,
    amendmentChoices: amendmentChoicesFor(input.permit.permitNumber, lastGood),
    suggestedAgent,
    suggestionNote,
  };
}

export function mismatchFingerprint(warnings: Array<{ code: FwcWarningCode }>) {
  return warnings
    .map((row) => row.code)
    .sort()
    .join(",");
}
