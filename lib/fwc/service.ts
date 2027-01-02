import { getAgentStore, type AgentStore } from "../agent/store";
import { notifyVanProblem } from "../agent/notify";
import { fwcMatchEnabled } from "../feature-flags";
import { getEngagement } from "../store";
import { identifyingFingerprint, normalizePermitNumber } from "./normalize";
import { emptyCheck, getFwcStore, type CheckWriteGuard, type FwcStore } from "./store";
import type { FwcCheckRecord, FwcListedPermit, FwcPostedResult } from "./types";
import {
  FWC_STALE_MS,
  buildPermitView,
  deliveredOnPermit,
  mismatchFingerprint,
} from "./warnings";

export class FwcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FwcError";
  }
}

function isErrorResult(result: string) {
  return (
    result === "login_failed" ||
    result === "session_expired" ||
    result === "portal_outage" ||
    result === "stopped"
  );
}

async function stores(agentStore?: AgentStore, fwcStore?: FwcStore) {
  return {
    agents: agentStore ?? (await getAgentStore()),
    fwc: fwcStore ?? (await getFwcStore()),
  };
}

export async function ensureCheck(permitId: string, fwc?: FwcStore) {
  const store = fwc ?? (await getFwcStore());
  const existing = await store.getCheck(permitId);
  if (existing) {
    return existing;
  }
  const created = emptyCheck(permitId);
  await store.saveCheck(created);
  return created;
}

export const FWC_CLOCK_SKEW_MS = 5 * 60 * 1000;

function futureCutoffIso(now = new Date()) {
  return new Date(now.getTime() + FWC_CLOCK_SKEW_MS).toISOString();
}

async function engagementIsLookupEligible(engagementId: string) {
  const engagement = await getEngagement(engagementId);
  return Boolean(engagement && !engagement.archivedAt);
}

function needsLookup(permitNumber: string, check: FwcCheckRecord) {
  if (check.recheckRequested) {
    return true;
  }
  if (!check.lastSuccessAt) {
    return true;
  }
  if (normalizePermitNumber(check.lastSuccessPermitNumber) !== normalizePermitNumber(permitNumber)) {
    return true;
  }
  if (check.lastSuccessVersion !== check.checkVersion) {
    return true;
  }
  return false;
}

export async function listPermitsForLookup(options?: {
  refresh?: boolean;
  agentStore?: AgentStore;
  fwcStore?: FwcStore;
}): Promise<{ permits: FwcListedPermit[] }> {
  if (!fwcMatchEnabled()) {
    throw new FwcError("FWC matching is switched off.");
  }
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const permits = (await agents.listAllPermits()).filter((row) => row.status === "active");
  const listed: FwcListedPermit[] = [];
  for (const permit of permits) {
    if (!(await engagementIsLookupEligible(permit.engagementId))) {
      continue;
    }
    const check = await ensureCheck(permit.id, fwc);
    if (!options?.refresh && !needsLookup(permit.permitNumber, check)) {
      continue;
    }
    const next = {
      ...check,
      listedPermitNumber: permit.permitNumber,
      listedVersion: check.checkVersion,
    };
    const guard = { expectedCheckVersion: check.checkVersion, expectedPermitNumber: permit.permitNumber };
    let wrote = await fwc.saveCheckIfCurrent(next, guard);
    if (!wrote) {
      const permitAgain = await agents.getPermit(permit.id);
      const checkAgain = permitAgain ? await fwc.getCheck(permit.id) : null;
      if (
        permitAgain &&
        checkAgain &&
        permitAgain.status === "active" &&
        (options?.refresh || needsLookup(permitAgain.permitNumber, checkAgain))
      ) {
        wrote = await fwc.saveCheckIfCurrent(
          {
            ...checkAgain,
            listedPermitNumber: permitAgain.permitNumber,
            listedVersion: checkAgain.checkVersion,
          },
          {
            expectedCheckVersion: checkAgain.checkVersion,
            expectedPermitNumber: permitAgain.permitNumber,
          },
        );
        if (wrote) {
          listed.push({
            id: permitAgain.id,
            permit_number: permitAgain.permitNumber,
            check_version: checkAgain.checkVersion,
          });
        }
      }
      continue;
    }
    listed.push({
      id: permit.id,
      permit_number: permit.permitNumber,
      check_version: check.checkVersion,
    });
  }
  await maybeAlertLookupHealth({ agentStore: agents, fwcStore: fwc });
  return { permits: listed };
}

function fingerprintFor(permitNumber: string, check: FwcCheckRecord) {
  const good = check.lastGood;
  return identifyingFingerprint({
    permitNumber,
    result: good?.result ?? null,
    fwcPermitNumber: good?.permit_number ?? null,
    applicationNumber: good?.application_number ?? null,
    status: good?.status ?? null,
    statusId: good?.status_id ?? null,
    county: good?.county ?? null,
    donorProjectName: good?.donor_project_name ?? null,
    applicantName: good?.applicant_name ?? null,
    tortoisesAuthorized: good?.tortoises_authorized ?? null,
    agentName: good?.agent_name ?? null,
    agentGta: good?.agent_gta ?? null,
    recipientSites: good?.recipient_sites ?? [],
  });
}

function mismatchAlertKey(permitId: string, permitNumber: string, fingerprint: string) {
  return `fwc-mismatch-${permitId}-${normalizePermitNumber(permitNumber)}-${fingerprint}`;
}

function warningCodes(fingerprint: string | null) {
  return new Set((fingerprint ?? "").split(",").filter(Boolean));
}

async function alertMismatch(permitId: string, permitNumber: string, fingerprint: string, agents: AgentStore) {
  if (!fingerprint) {
    return;
  }
  const key = mismatchAlertKey(permitId, permitNumber, fingerprint);
  if (!(await agents.claimAlert(key, new Date().toISOString()))) {
    return;
  }
  await notifyVanProblem(
    "FWC permit check needs a look",
    `A permit check found a mismatch on permit ${permitNumber}. Open the engagement in admin to review it. Deliveries are not blocked.`,
  );
}

export async function refreshFwcAlertsForPermit(
  permitId: string,
  options?: { agentStore?: AgentStore; fwcStore?: FwcStore; now?: Date; retried?: boolean },
) {
  if (!fwcMatchEnabled()) {
    return;
  }
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const permit = await agents.getPermit(permitId);
  if (!permit || permit.status !== "active") {
    return;
  }
  const check = await ensureCheck(permitId, fwc);
  const assigned = permit.agentId ? await agents.getAgent(permit.agentId) : null;
  const deliveries = await agents.listDeliveriesForPermit(permitId);
  const view = buildPermitView({
    permit,
    check,
    agents: await agents.listAgents(),
    assignedAgent: assigned,
    delivered: deliveredOnPermit(deliveries),
    now: options?.now,
  });
  const fingerprint = mismatchFingerprint(view.warnings);
  const previous = warningCodes(check.lastMismatchFingerprint);
  const current = warningCodes(fingerprint);
  const added = [...current].filter((code) => !previous.has(code));
  if (check.lastMismatchFingerprint && check.lastMismatchFingerprint !== fingerprint) {
    await agents.clearAlert(mismatchAlertKey(permitId, permit.permitNumber, check.lastMismatchFingerprint));
  }
  if (added.length > 0) {
    await alertMismatch(permitId, permit.permitNumber, fingerprint, agents);
  }
  if (fingerprint !== check.lastMismatchFingerprint) {
    const wrote = await fwc.saveCheckIfCurrent(
      { ...check, lastMismatchFingerprint: fingerprint || null },
      { expectedCheckVersion: check.checkVersion, expectedPermitNumber: permit.permitNumber },
    );
    if (!wrote && !options?.retried) {
      await refreshFwcAlertsForPermit(permitId, { ...options, retried: true });
    }
  }
}

export async function applyFwcResult(
  posted: FwcPostedResult,
  options?: { agentStore?: AgentStore; fwcStore?: FwcStore; now?: Date; retried?: boolean },
) {
  if (!fwcMatchEnabled()) {
    throw new FwcError("FWC matching is switched off.");
  }
  const now = options?.now ?? new Date();
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const permit = await agents.getPermit(posted.permit_id);
  if (!permit || permit.status !== "active") {
    return { accepted: false, reason: "unknown_permit" as const };
  }
  if (!(await engagementIsLookupEligible(permit.engagementId))) {
    return { accepted: false, reason: "unknown_permit" as const };
  }
  const check = await ensureCheck(permit.id, fwc);
  if (posted.check_version > check.checkVersion) {
    return { accepted: false, reason: "permit_changed" as const };
  }
  if (
    check.listedPermitNumber &&
    normalizePermitNumber(check.listedPermitNumber) !== normalizePermitNumber(permit.permitNumber)
  ) {
    return { accepted: false, reason: "permit_changed" as const };
  }
  if (normalizePermitNumber(posted.payload.query) !== normalizePermitNumber(permit.permitNumber)) {
    return { accepted: false, reason: "permit_changed" as const };
  }
  if (Date.parse(posted.checked_at) > now.getTime() + FWC_CLOCK_SKEW_MS) {
    return { accepted: false, reason: "future_checked_at" as const };
  }
  const storedIsFuture = Boolean(check.lastResultAt && check.lastResultAt > futureCutoffIso(now));
  if (
    check.lastResultAt &&
    !storedIsFuture &&
    Date.parse(posted.checked_at) < Date.parse(check.lastResultAt)
  ) {
    return { accepted: false, reason: "older_result" as const };
  }

  const state = await fwc.getLookupState();
  await fwc.saveLookupState({ ...state, lastAttemptAt: posted.checked_at });
  const clearsListedRequest = posted.check_version === check.checkVersion;

  if (isErrorResult(posted.payload.result)) {
    const next: FwcCheckRecord = {
      ...check,
      lastResult: posted.payload.result,
      lastResultAt: posted.checked_at,
      lastErrorResult: posted.payload.result as FwcCheckRecord["lastErrorResult"],
      lastErrorDetail: "detail" in posted.payload ? posted.payload.detail : null,
      lastErrorAt: posted.checked_at,
    };
    const errorGuard: CheckWriteGuard = {
      expectedCheckVersion: check.checkVersion,
      expectedPermitNumber: permit.permitNumber,
      futureCutoffIso: futureCutoffIso(now),
    };
    if (!(await fwc.saveCheckResult(next, errorGuard))) {
      if (!options?.retried) {
        return applyFwcResult(posted, { ...options, retried: true });
      }
      return { accepted: false, reason: "older_result" as const };
    }
    if (posted.payload.result === "login_failed") {
      if (await agents.claimAlert("fwc-login-failed", posted.checked_at)) {
        await notifyVanProblem(
          "FWC permit lookup could not sign in",
          "The FWC permit lookup could not sign in. Permit checks will wait until that is fixed. Existing permit information is unchanged.",
        );
      }
    }
    await maybeAlertLookupHealth({ agentStore: agents, fwcStore: fwc });
    return { accepted: true, reason: "recorded_error" as const };
  }

  const good = posted.payload;
  if (good.result !== "found" && good.result !== "not_found" && good.result !== "no_exact_match") {
    return { accepted: false, reason: "unknown_permit" as const };
  }
  const previousFingerprint = check.lastGood ? fingerprintFor(permit.permitNumber, check) : null;
  const next: FwcCheckRecord = {
    ...check,
    lastSuccessPermitNumber: permit.permitNumber,
    lastSuccessVersion: posted.check_version,
    recheckRequested: clearsListedRequest ? false : check.recheckRequested,
    lastResult: good.result,
    lastSuccessAt: posted.checked_at,
    lastResultAt: posted.checked_at,
    lastGood: good,
    lastErrorResult: null,
    lastErrorDetail: null,
    lastErrorAt: null,
  };
  const nextFingerprint = fingerprintFor(permit.permitNumber, next);
  if (previousFingerprint && previousFingerprint !== nextFingerprint) {
    next.confirmedAt = null;
    next.confirmedFingerprint = null;
  }
  if (next.confirmedFingerprint && next.confirmedFingerprint !== nextFingerprint) {
    next.confirmedAt = null;
    next.confirmedFingerprint = null;
  }
  const resultGuard: CheckWriteGuard = {
    expectedCheckVersion: check.checkVersion,
    expectedPermitNumber: permit.permitNumber,
    futureCutoffIso: futureCutoffIso(now),
  };
  if (!(await fwc.saveCheckResult(next, resultGuard))) {
    if (!options?.retried) {
      return applyFwcResult(posted, { ...options, retried: true });
    }
    const permitAgain = await agents.getPermit(posted.permit_id);
    if (
      !permitAgain ||
      normalizePermitNumber(permitAgain.permitNumber) !== normalizePermitNumber(posted.payload.query)
    ) {
      return { accepted: false, reason: "permit_changed" as const };
    }
    return { accepted: false, reason: "older_result" as const };
  }
  await fwc.saveLookupState({ lastSuccessAt: posted.checked_at, lastAttemptAt: posted.checked_at });
  await agents.clearAlert("fwc-login-failed");
  await agents.clearAlert("fwc-lookup-stale");
  await refreshFwcAlertsForPermit(permit.id, { agentStore: agents, fwcStore: fwc });
  return { accepted: true, reason: "saved" as const };
}

export async function requestFwcRecheck(permitId: string, options?: { agentStore?: AgentStore; fwcStore?: FwcStore }) {
  if (!fwcMatchEnabled()) {
    throw new FwcError("FWC matching is switched off.");
  }
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const permit = await agents.getPermit(permitId);
  if (!permit || permit.status !== "active") {
    throw new FwcError("Permit not found.");
  }
  const check = await ensureCheck(permitId, fwc);
  await fwc.saveCheck({
    ...check,
    checkVersion: check.checkVersion + 1,
    recheckRequested: true,
  });
}

export async function confirmFwcPermit(permitId: string, options?: { agentStore?: AgentStore; fwcStore?: FwcStore }) {
  if (!fwcMatchEnabled()) {
    throw new FwcError("FWC matching is switched off.");
  }
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const permit = await agents.getPermit(permitId);
  if (!permit || permit.status !== "active") {
    throw new FwcError("Permit not found.");
  }
  const check = await ensureCheck(permitId, fwc);
  if (!check.lastGood) {
    throw new FwcError("Wait until this permit has been checked before confirming it.");
  }
  await fwc.saveCheck({
    ...check,
    confirmedAt: new Date().toISOString(),
    confirmedFingerprint: fingerprintFor(permit.permitNumber, check),
  });
}

export async function changePermitNumber(
  permitId: string,
  permitNumber: string,
  options?: { agentStore?: AgentStore; fwcStore?: FwcStore },
) {
  if (!fwcMatchEnabled()) {
    throw new FwcError("FWC matching is switched off.");
  }
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const permit = await agents.getPermit(permitId);
  if (!permit || permit.status !== "active") {
    throw new FwcError("Permit not found.");
  }
  const nextNumber = permitNumber.trim();
  if (!nextNumber) {
    throw new FwcError("Enter a permit number.");
  }
  if (normalizePermitNumber(nextNumber) === normalizePermitNumber(permit.permitNumber)) {
    return permit;
  }
  const clash = (await agents.listPermits(permit.engagementId)).find(
    (row) =>
      row.id !== permit.id &&
      row.status === "active" &&
      normalizePermitNumber(row.permitNumber) === normalizePermitNumber(nextNumber),
  );
  if (clash) {
    throw new FwcError("That permit number is already on this engagement.");
  }
  await agents.upsertPermit({ ...permit, permitNumber: nextNumber });
  const check = await ensureCheck(permitId, fwc);
  if (check.lastMismatchFingerprint) {
    await agents.clearAlert(mismatchAlertKey(permitId, permit.permitNumber, check.lastMismatchFingerprint));
  }
  await fwc.saveCheck({
    ...check,
    checkVersion: check.checkVersion + 1,
    lastGood: null,
    lastSuccessAt: null,
    lastSuccessPermitNumber: null,
    lastSuccessVersion: null,
    lastResult: null,
    confirmedAt: null,
    confirmedFingerprint: null,
    lastMismatchFingerprint: null,
    recheckRequested: false,
  });
  return (await agents.getPermit(permitId))!;
}

export async function chooseAmendmentVersion(
  permitId: string,
  permitNumber: string,
  options?: { agentStore?: AgentStore; fwcStore?: FwcStore },
) {
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const permit = await agents.getPermit(permitId);
  if (!permit) {
    throw new FwcError("Permit not found.");
  }
  const check = await ensureCheck(permitId, fwc);
  const view = buildPermitView({
    permit,
    check,
    agents: await agents.listAgents(),
    assignedAgent: permit.agentId ? await agents.getAgent(permit.agentId) : null,
    delivered: 0,
  });
  const allowed = view.amendmentChoices.some(
    (choice) => normalizePermitNumber(choice.permitNumber) === normalizePermitNumber(permitNumber),
  );
  if (!allowed) {
    throw new FwcError("Choose one of the permit versions shown.");
  }
  return changePermitNumber(permitId, permitNumber, { agentStore: agents, fwcStore: fwc });
}

export async function loadAdminFwcViews(
  engagementId: string,
  options?: { agentStore?: AgentStore; fwcStore?: FwcStore; now?: Date },
) {
  if (!fwcMatchEnabled()) {
    return [];
  }
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const permits = await agents.listPermits(engagementId);
  const allAgents = await agents.listAgents();
  const views = [];
  for (const permit of permits) {
    const check = await ensureCheck(permit.id, fwc);
    const assigned = permit.agentId ? await agents.getAgent(permit.agentId) : null;
    const deliveries = await agents.listDeliveriesForPermit(permit.id);
    views.push(
      buildPermitView({
        permit,
        check,
        agents: allAgents,
        assignedAgent: assigned,
        delivered: deliveredOnPermit(deliveries),
        now: options?.now,
      }),
    );
    await refreshFwcAlertsForPermit(permit.id, { agentStore: agents, fwcStore: fwc, now: options?.now });
  }
  await maybeAlertLookupHealth({ agentStore: agents, fwcStore: fwc, now: options?.now });
  return views;
}

export async function maybeAlertLookupHealth(options?: {
  agentStore?: AgentStore;
  fwcStore?: FwcStore;
  now?: Date;
}) {
  if (!fwcMatchEnabled()) {
    return;
  }
  const { agents, fwc } = await stores(options?.agentStore, options?.fwcStore);
  const now = options?.now ?? new Date();
  const permits = (await agents.listAllPermits()).filter((row) => row.status === "active");
  let waiting = false;
  for (const permit of permits) {
    if (!(await engagementIsLookupEligible(permit.engagementId))) {
      continue;
    }
    const check = await ensureCheck(permit.id, fwc);
    if (needsLookup(permit.permitNumber, check)) {
      waiting = true;
      break;
    }
  }
  if (!waiting) {
    return;
  }
  const state = await fwc.getLookupState();
  const lastSuccess = state.lastSuccessAt ? Date.parse(state.lastSuccessAt) : 0;
  if (lastSuccess && now.getTime() - lastSuccess < FWC_STALE_MS) {
    return;
  }
  if (!lastSuccess) {
    const oldest = permits
      .map((row) => Date.parse(row.createdAt))
      .filter((value) => Number.isFinite(value))
      .sort((a, b) => a - b)[0];
    if (oldest && now.getTime() - oldest < FWC_STALE_MS) {
      return;
    }
  }
  if (await agents.claimAlert("fwc-lookup-stale", now.toISOString())) {
    await notifyVanProblem(
      "FWC permit lookups have not succeeded",
      "No FWC permit lookup has succeeded for 26 hours, and permits are waiting to be checked. Existing site work is unchanged.",
    );
  }
}

export async function notePermitAdded(permitId: string, fwcStore?: FwcStore) {
  if (!fwcMatchEnabled()) {
    return;
  }
  await ensureCheck(permitId, fwcStore);
}
