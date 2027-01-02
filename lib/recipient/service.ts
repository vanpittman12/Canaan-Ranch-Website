import { adminOversightEnabled, recipientRecordsEnabled } from "../feature-flags";
import { isRealCalendarDate } from "../agent/dates";
import { engagementExpiration } from "../agent/dates";
import { requireFirmPermit } from "../agent/firms";
import { getFirmStore } from "../agent/firm-store";
import { getAgentStore } from "../agent/store";
import { getFwcStore } from "../fwc/store";
import { businessDateOnly } from "../money";
import { getEngagement, listEngagements } from "../store";
import { dealTitle } from "../types";
import type { DeliveryRecord, PermitRecord } from "../agent/types";
import { countAdultsRelocated, countJuvenilesRelocated } from "./adults";
import { parsedSex, type ImportPreviewRow, validateDraftRow, type ImportDraftRow } from "./import";
import { getRecipientStore, type RecipientStore } from "./store";
import {
  DEFAULT_ENDOWMENT_RATE_CENTS,
  TORTOISE_SEXES,
  type EndowmentPermitView,
  type ProjectSummaryRecord,
  type ProjectSummaryView,
  type RecipientActor,
  type RecipientWarning,
  type TortoiseLogRecord,
  type TransferRecord,
} from "./types";

export class RecipientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecipientError";
  }
}

export function requireRecipientRecords() {
  if (!recipientRecordsEnabled()) {
    throw new RecipientError("Recipient-site records are switched off.");
  }
}

function moneyToCents(raw: string) {
  const text = raw.trim().replace(/[$,]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new RecipientError("Enter a dollar amount with up to two decimals.");
  }
  return Math.round(Number(text) * 100);
}

export function formatUsdCents(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function optionalInt(value: string | null | undefined, label: string) {
  const text = String(value ?? "").trim();
  if (!text || text === "-" || text === "—") {
    return null;
  }
  if (!/^\d+$/.test(text)) {
    throw new RecipientError(`${label} must be a whole number.`);
  }
  return Number(text);
}

function optionalText(value: string | null | undefined) {
  const text = String(value ?? "").trim();
  return text ? text : null;
}

export async function requireRecipientPermitAccess(
  actor: RecipientActor,
  permitId: string,
): Promise<{ permit: PermitRecord; engagementId: string }> {
  requireRecipientRecords();
  const agents = await getAgentStore();
  const permit = await agents.getPermit(permitId);
  if (!permit || permit.status !== "active") {
    throw new RecipientError("Not found.");
  }
  if (actor.kind === "firm") {
    if (!actor.email) {
      throw new RecipientError("Not found.");
    }
    try {
      await requireFirmPermit(actor.email, permitId);
    } catch {
      throw new RecipientError("Not found.");
    }
  }
  return { permit, engagementId: permit.engagementId };
}

async function firmIdForEngagement(engagementId: string) {
  const assignment = await (await getFirmStore()).getAssignment(engagementId);
  return assignment?.firmId ?? null;
}

export async function rateOnDate(date: string, store?: RecipientStore) {
  const db = store ?? (await getRecipientStore());
  const history = await db.listRateHistory();
  let rate = DEFAULT_ENDOWMENT_RATE_CENTS;
  for (const row of history) {
    if (row.effectiveFrom <= date) {
      rate = row.rateCents;
    }
  }
  return rate;
}

export async function saveRecipientSettings(input: {
  rate: string;
  overdueDays: string;
  actor: string;
  store?: RecipientStore;
}) {
  requireRecipientRecords();
  const db = input.store ?? (await getRecipientStore());
  const cents = moneyToCents(input.rate);
  const days = Number(input.overdueDays);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new RecipientError("Enter the unpaid alert as a whole number of days.");
  }
  const current = await db.getSettings();
  const now = new Date().toISOString();
  const today = businessDateOnly(now);
  await db.saveSettings({
    endowmentRateCents: cents,
    overdueDays: days,
    updatedAt: now,
    updatedBy: input.actor,
  });
  if (cents !== current.endowmentRateCents) {
    await db.addRateHistory({
      id: crypto.randomUUID(),
      rateCents: cents,
      effectiveFrom: today,
      createdAt: now,
      createdBy: input.actor,
    });
  }
  if (adminOversightEnabled()) {
    const { getAdminSettingsStore } = await import("../admin/settings-store");
    const audit = await getAdminSettingsStore();
    if (cents !== current.endowmentRateCents) {
      await audit.addSettingsAudit({
        id: crypto.randomUUID(),
        settingKey: "endowment_rate",
        oldValue: (current.endowmentRateCents / 100).toFixed(2),
        newValue: (cents / 100).toFixed(2),
        actor: input.actor,
        at: now,
      });
    }
    if (days !== current.overdueDays) {
      await audit.addSettingsAudit({
        id: crypto.randomUUID(),
        settingKey: "endowment_overdue_days",
        oldValue: String(current.overdueDays),
        newValue: String(days),
        actor: input.actor,
        at: now,
      });
    }
  }
  return db.getSettings();
}

function nextRowNo(rows: TortoiseLogRecord[]) {
  return rows.reduce((max, row) => Math.max(max, row.rowNo), 0) + 1;
}

function logFromDraft(
  draft: ImportDraftRow,
  base: Pick<TortoiseLogRecord, "id" | "permitId" | "engagementId" | "rowNo" | "createdAt" | "createdBy">,
  actor: string,
  now: string,
): TortoiseLogRecord {
  const preview = validateDraftRow(draft, 1);
  if (preview.errors.length > 0) {
    throw new RecipientError(preview.errors[0]);
  }
  return {
    ...base,
    dateReceived: preview.dateReceived,
    tortoiseId: preview.tortoiseId.trim(),
    sex: parsedSex(preview.sex),
    sizeMm: optionalInt(preview.sizeMm, "Size"),
    weightG: optionalInt(preview.weightG, "Weight"),
    health: optionalText(preview.health),
    releaseDate: preview.releaseDate.trim() ? preview.releaseDate : null,
    markingType: optionalText(preview.markingType),
    markedBy: optionalText(preview.markedBy),
    releasedBy: optionalText(preview.releasedBy),
    onMap: optionalText(preview.onMap),
    onTable: optionalText(preview.onTable),
    deletedAt: null,
    updatedAt: now,
    updatedBy: actor,
  };
}

export async function saveTortoiseRow(input: {
  actor: RecipientActor;
  permitId: string;
  id?: string;
  draft: ImportDraftRow;
  store?: RecipientStore;
}) {
  const { permit } = await requireRecipientPermitAccess(input.actor, input.permitId);
  const db = input.store ?? (await getRecipientStore());
  const now = new Date().toISOString();
  const existingRows = await db.listLog(permit.id, true);
  if (input.id) {
    const current = await db.getLog(input.id);
    if (!current || current.permitId !== permit.id || current.deletedAt) {
      throw new RecipientError("Not found.");
    }
    const next = logFromDraft(
      input.draft,
      {
        id: current.id,
        permitId: current.permitId,
        engagementId: current.engagementId,
        rowNo: current.rowNo,
        createdAt: current.createdAt,
        createdBy: current.createdBy,
      },
      input.actor.label,
      now,
    );
    await db.saveLog(next);
    await db.addLogAudit({
      id: crypto.randomUUID(),
      recordId: next.id,
      permitId: permit.id,
      action: "edit",
      actor: input.actor.label,
      at: now,
      beforeJson: JSON.stringify(current),
      afterJson: JSON.stringify(next),
    });
    await refreshPermitAccruals(permit.id, db);
    return next;
  }
  const created = logFromDraft(
    input.draft,
    {
      id: crypto.randomUUID(),
      permitId: permit.id,
      engagementId: permit.engagementId,
      rowNo: nextRowNo(existingRows.filter((row) => !row.deletedAt)),
      createdAt: now,
      createdBy: input.actor.label,
    },
    input.actor.label,
    now,
  );
  await db.saveLog(created);
  await db.addLogAudit({
    id: crypto.randomUUID(),
    recordId: created.id,
    permitId: permit.id,
    action: "create",
    actor: input.actor.label,
    at: now,
    beforeJson: null,
    afterJson: JSON.stringify(created),
  });
  await refreshPermitAccruals(permit.id, db);
  return created;
}

export async function deleteTortoiseRow(input: {
  actor: RecipientActor;
  permitId: string;
  id: string;
  store?: RecipientStore;
}) {
  const { permit } = await requireRecipientPermitAccess(input.actor, input.permitId);
  const db = input.store ?? (await getRecipientStore());
  const current = await db.getLog(input.id);
  if (!current || current.permitId !== permit.id || current.deletedAt) {
    throw new RecipientError("Not found.");
  }
  const now = new Date().toISOString();
  const next = { ...current, deletedAt: now, updatedAt: now, updatedBy: input.actor.label };
  await db.saveLog(next);
  await db.addLogAudit({
    id: crypto.randomUUID(),
    recordId: current.id,
    permitId: permit.id,
    action: "delete",
    actor: input.actor.label,
    at: now,
    beforeJson: JSON.stringify(current),
    afterJson: JSON.stringify(next),
  });
  await refreshPermitAccruals(permit.id, db);
}

export async function saveTortoiseRows(input: {
  actor: RecipientActor;
  permitId: string;
  rows: ImportPreviewRow[];
  store?: RecipientStore;
}) {
  if (input.rows.length > 5000) {
    throw new RecipientError("This import has more than 5,000 rows.");
  }
  const bad = input.rows.filter((row) => row.errors.length > 0);
  if (bad.length > 0) {
    throw new RecipientError("Fix the highlighted rows before saving.");
  }
  const saved = [];
  for (const row of input.rows) {
    saved.push(
      await saveTortoiseRow({
        actor: input.actor,
        permitId: input.permitId,
        draft: row,
        store: input.store,
      }),
    );
  }
  return saved;
}

function projectNameFor(engagement: { intake: Parameters<typeof dealTitle>[0] }) {
  return dealTitle(engagement.intake);
}

export async function createTransferForDelivery(delivery: DeliveryRecord, store?: RecipientStore) {
  if (!recipientRecordsEnabled()) {
    return null;
  }
  const db = store ?? (await getRecipientStore());
  const existing = await db.getTransferByDelivery(delivery.id);
  if (existing) {
    return existing;
  }
  const engagement = await getEngagement(delivery.engagementId);
  if (!engagement) {
    return null;
  }
  const now = new Date().toISOString();
  const count = delivery.adults + delivery.juveniles;
  const row: TransferRecord = {
    id: crypto.randomUUID(),
    deliveryId: delivery.id,
    permitId: delivery.permitId,
    engagementId: delivery.engagementId,
    projectName: projectNameFor(engagement),
    permitNo: delivery.permitNumber,
    numberPermitted: engagement.intake.tortoiseCount,
    consultant: engagement.intake.authorizedAgentCompany || engagement.intake.authorizedAgentName,
    transferDate: delivery.deliveryDate,
    permitteeName: engagement.intake.buyerLegalName,
    signatureName: null,
    signatureDate: null,
    signatureStampedBy: null,
    signatureStampedAt: null,
    noTransferred: count,
    noAccepted: count,
    healthNotes: delivery.note,
    voided: delivery.status === "voided",
    resignNeeded: false,
    createdAt: now,
    updatedAt: now,
    updatedBy: delivery.submittedByName,
  };
  try {
    await db.saveTransfer(row);
  } catch {
    const again = await db.getTransferByDelivery(delivery.id);
    if (again) {
      return again;
    }
    throw new RecipientError("Unable to create the transfer record.");
  }
  await db.addTransferAudit({
    id: crypto.randomUUID(),
    recordId: row.id,
    permitId: row.permitId,
    action: "create",
    actor: delivery.submittedByName,
    at: now,
    beforeJson: null,
    afterJson: JSON.stringify(row),
  });
  await refreshPermitAccruals(delivery.permitId, db);
  return row;
}

export async function ensureTransfersForPermit(permitId: string, store?: RecipientStore) {
  if (!recipientRecordsEnabled()) {
    return;
  }
  const agents = await getAgentStore();
  const deliveries = await agents.listDeliveriesForPermit(permitId);
  for (const delivery of deliveries) {
    await createTransferForDelivery(delivery, store);
    if (delivery.status === "voided") {
      await markTransferVoided(delivery, store);
    }
  }
}

export async function syncTransferForDelivery(delivery: DeliveryRecord, store?: RecipientStore) {
  if (!recipientRecordsEnabled()) {
    return null;
  }
  const db = store ?? (await getRecipientStore());
  const current = (await db.getTransferByDelivery(delivery.id)) ?? (await createTransferForDelivery(delivery, db));
  if (!current) {
    return null;
  }
  const count = delivery.adults + delivery.juveniles;
  const countsChanged = current.noTransferred !== count || current.noAccepted !== count;
  const dateChanged = current.transferDate !== delivery.deliveryDate;
  if (!countsChanged && !dateChanged && current.voided === (delivery.status === "voided")) {
    return current;
  }
  const now = new Date().toISOString();
  const signed = Boolean(current.signatureName);
  const next: TransferRecord = {
    ...current,
    transferDate: delivery.deliveryDate,
    noTransferred: count,
    noAccepted: count,
    resignNeeded: current.resignNeeded || (signed && countsChanged),
    voided: delivery.status === "voided" ? true : current.voided,
    updatedAt: now,
    updatedBy: "Canaan Preserve",
  };
  await db.saveTransfer(next);
  await db.addTransferAudit({
    id: crypto.randomUUID(),
    recordId: next.id,
    permitId: next.permitId,
    action: delivery.status === "voided" ? "void" : "delivery_correction",
    actor: "Canaan Preserve",
    at: now,
    beforeJson: JSON.stringify(current),
    afterJson: JSON.stringify(next),
  });
  await refreshPermitAccruals(delivery.permitId, db);
  return next;
}

export async function markTransferVoided(delivery: DeliveryRecord, store?: RecipientStore) {
  if (!recipientRecordsEnabled()) {
    return null;
  }
  const db = store ?? (await getRecipientStore());
  const current = (await db.getTransferByDelivery(delivery.id)) ?? (await createTransferForDelivery(delivery, db));
  if (!current || current.voided) {
    if (current?.voided) {
      await refreshPermitAccruals(delivery.permitId, db);
    }
    return current;
  }
  const now = new Date().toISOString();
  const next: TransferRecord = {
    ...current,
    voided: true,
    updatedAt: now,
    updatedBy: "Canaan Preserve",
  };
  await db.saveTransfer(next);
  await db.addTransferAudit({
    id: crypto.randomUUID(),
    recordId: next.id,
    permitId: next.permitId,
    action: "void",
    actor: "Canaan Preserve",
    at: now,
    beforeJson: JSON.stringify(current),
    afterJson: JSON.stringify(next),
  });
  await refreshPermitAccruals(delivery.permitId, db);
  return next;
}

export async function saveTransferRecord(input: {
  actor: RecipientActor;
  transferId: string;
  projectName: string;
  permitNo: string;
  numberPermitted: string;
  consultant: string;
  transferDate: string;
  permitteeName: string;
  signatureName: string;
  signatureDate: string;
  noTransferred: string;
  noAccepted: string;
  healthNotes: string;
  store?: RecipientStore;
}) {
  requireRecipientRecords();
  const db = input.store ?? (await getRecipientStore());
  const current = await db.getTransfer(input.transferId);
  if (!current) {
    throw new RecipientError("Not found.");
  }
  await requireRecipientPermitAccess(input.actor, current.permitId);
  if (current.voided) {
    throw new RecipientError("This transfer record is voided.");
  }
  if (!isRealCalendarDate(input.transferDate)) {
    throw new RecipientError("Enter a valid transfer date.");
  }
  const signatureName = optionalText(input.signatureName);
  const signatureDate = optionalText(input.signatureDate);
  if (signatureDate && !isRealCalendarDate(signatureDate)) {
    throw new RecipientError("Enter a valid signature date.");
  }
  const now = new Date().toISOString();
  const next: TransferRecord = {
    ...current,
    projectName: input.projectName.trim() || current.projectName,
    permitNo: input.permitNo.trim() || current.permitNo,
    numberPermitted: optionalInt(input.numberPermitted, "Number of tortoises permitted") ?? current.numberPermitted,
    consultant: input.consultant.trim() || current.consultant,
    transferDate: input.transferDate,
    permitteeName: input.permitteeName.trim() || current.permitteeName,
    signatureName,
    signatureDate,
    signatureStampedBy: signatureName ? input.actor.label : current.signatureStampedBy,
    signatureStampedAt: signatureName ? now : current.signatureStampedAt,
    resignNeeded: signatureName ? false : current.resignNeeded,
    noTransferred: optionalInt(input.noTransferred, "No. transferred") ?? current.noTransferred,
    noAccepted: optionalInt(input.noAccepted, "No. accepted") ?? current.noAccepted,
    healthNotes: optionalText(input.healthNotes),
    updatedAt: now,
    updatedBy: input.actor.label,
  };
  await db.saveTransfer(next);
  await db.addTransferAudit({
    id: crypto.randomUUID(),
    recordId: next.id,
    permitId: next.permitId,
    action: "edit",
    actor: input.actor.label,
    at: now,
    beforeJson: JSON.stringify(current),
    afterJson: JSON.stringify(next),
  });
  return next;
}

function emptySummary(permitId: string, engagementId: string): ProjectSummaryRecord {
  return {
    permitId,
    engagementId,
    closed: false,
    adultsCount: null,
    juvenilesCount: null,
    hatchlingsCount: null,
    nestsCount: null,
    finalInvoiceSent: false,
    consultantOverride: null,
    projectOverride: null,
    permitteeOverride: null,
    countyOverride: null,
    permittedOverride: null,
    expirationOverride: null,
    updatedAt: "",
    updatedBy: "",
  };
}

async function expirationForPermit(permit: PermitRecord, engagementExpirationDate: string | null, override: string | null) {
  if (override) {
    return override;
  }
  try {
    const check = await (await getFwcStore()).getCheck(permit.id);
    if (check?.lastGood?.expiration_date) {
      return check.lastGood.expiration_date;
    }
  } catch {
    /* FWC tables may be empty */
  }
  return engagementExpirationDate;
}

export async function loadProjectSummary(permitId: string, store?: RecipientStore): Promise<ProjectSummaryView> {
  const db = store ?? (await getRecipientStore());
  const agents = await getAgentStore();
  const permit = await agents.getPermit(permitId);
  if (!permit) {
    throw new RecipientError("Not found.");
  }
  const engagement = await getEngagement(permit.engagementId);
  if (!engagement) {
    throw new RecipientError("Not found.");
  }
  const saved = (await db.getSummary(permitId)) ?? emptySummary(permitId, permit.engagementId);
  const logs = await db.listLog(permitId);
  const adultsFromLog = countAdultsRelocated(logs);
  const juvenilesFromLog = countJuvenilesRelocated(logs);
  const firms = await getFirmStore();
  const firmId = await firmIdForEngagement(permit.engagementId);
  const firm = firmId ? await firms.getFirm(firmId) : null;
  const issue = await firms.getLetterIssue(permit.engagementId);
  const letterIssued = Boolean(issue?.issuedAt || engagement.reservationLetter.sentAt);
  const agreement = engagement.status === "executed" || engagement.docusign.status === "completed" ? "Y" : "N";
  const permitted = saved.permittedOverride ?? engagement.intake.tortoiseCount;
  const expiration = await expirationForPermit(
    permit,
    engagementExpiration(engagement.effectiveDate),
    saved.expirationOverride,
  );
  const endowment = await loadPermitEndowment(permitId, db);
  return {
    permitId,
    engagementId: permit.engagementId,
    firmId,
    firmName: firm?.name ?? null,
    consultant: saved.consultantOverride ?? (engagement.intake.authorizedAgentCompany || firm?.name || ""),
    project: saved.projectOverride ?? projectNameFor(engagement),
    permittee: saved.permitteeOverride ?? engagement.intake.buyerLegalName,
    county: saved.countyOverride ?? engagement.intake.relocationCounty,
    permittedNumber: permitted,
    adultsActuallyRelocated: adultsFromLog,
    capacityReleased: saved.closed ? Math.max(0, permitted - adultsFromLog) : null,
    closed: saved.closed,
    deposit: "n/a",
    agreement,
    reservationLetter: letterIssued ? "Y" : "N",
    permitNo: permit.permitNumber,
    expirationDate: expiration,
    adults: saved.adultsCount ?? adultsFromLog,
    juveniles: saved.juvenilesCount ?? juvenilesFromLog,
    hatchlings: saved.hatchlingsCount ?? 0,
    nests: saved.nestsCount ?? 0,
    finalInvoiceSent: saved.finalInvoiceSent,
    endowmentAmountCents: endowment.owedCents,
    endowmentPaymentDate: endowment.paymentDate,
  };
}

export async function saveProjectSummary(input: {
  actor: RecipientActor;
  permitId: string;
  closed?: boolean;
  adults?: string;
  juveniles?: string;
  hatchlings?: string;
  nests?: string;
  finalInvoiceSent?: boolean;
  consultant?: string;
  project?: string;
  permittee?: string;
  county?: string;
  permitted?: string;
  expirationDate?: string;
  store?: RecipientStore;
}) {
  if (input.actor.kind !== "admin") {
    throw new RecipientError("Not found.");
  }
  const { permit } = await requireRecipientPermitAccess(input.actor, input.permitId);
  const db = input.store ?? (await getRecipientStore());
  const current = (await db.getSummary(permit.id)) ?? emptySummary(permit.id, permit.engagementId);
  const expiration = optionalText(input.expirationDate);
  if (expiration && !isRealCalendarDate(expiration)) {
    throw new RecipientError("Enter a valid expiration date.");
  }
  const next: ProjectSummaryRecord = {
    ...current,
    closed: input.closed ?? current.closed,
    adultsCount: input.adults === undefined ? current.adultsCount : optionalInt(input.adults, "Adults"),
    juvenilesCount: input.juveniles === undefined ? current.juvenilesCount : optionalInt(input.juveniles, "Juveniles"),
    hatchlingsCount: input.hatchlings === undefined ? current.hatchlingsCount : optionalInt(input.hatchlings, "Hatchlings"),
    nestsCount: input.nests === undefined ? current.nestsCount : optionalInt(input.nests, "Nests"),
    finalInvoiceSent: input.finalInvoiceSent ?? current.finalInvoiceSent,
    consultantOverride: input.consultant === undefined ? current.consultantOverride : optionalText(input.consultant),
    projectOverride: input.project === undefined ? current.projectOverride : optionalText(input.project),
    permitteeOverride: input.permittee === undefined ? current.permitteeOverride : optionalText(input.permittee),
    countyOverride: input.county === undefined ? current.countyOverride : optionalText(input.county),
    permittedOverride: input.permitted === undefined ? current.permittedOverride : optionalInt(input.permitted, "Permitted number"),
    expirationOverride: input.expirationDate === undefined ? current.expirationOverride : expiration,
    updatedAt: new Date().toISOString(),
    updatedBy: input.actor.label,
  };
  await db.saveSummary(next);
  return loadProjectSummary(permit.id, db);
}

/**
 * Endowment accrual rule:
 * Owed count is max(log rows, accepted non-voided delivered count).
 * The obligation arises when the tortoise is received, which is the delivery.
 * A log row that replaces a delivered unit keeps that delivery date’s rate.
 * Only extra log rows beyond the delivered count use their own Date Received
 * rate. Unlogged delivered tortoises use the delivery date. The covered count
 * never drops as the log fills in.
 */
export async function refreshPermitAccruals(permitId: string, store?: RecipientStore) {
  if (!recipientRecordsEnabled()) {
    return;
  }
  const db = store ?? (await getRecipientStore());
  const agents = await getAgentStore();
  const permit = await agents.getPermit(permitId);
  if (!permit) {
    return;
  }
  const existing = await db.listAccruals(permitId);
  const snapshot = new Map(existing.map((row) => [`${row.source}:${row.sourceId}`, row]));
  const logs = await db.listLog(permitId);
  const deliveries = (await agents.listDeliveriesForPermit(permitId))
    .filter((row) => row.status !== "voided")
    .sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate) || a.id.localeCompare(b.id));
  const now = new Date().toISOString();
  const units: Array<{ deliveryId: string; date: string; rateCents: number }> = [];
  for (const delivery of deliveries) {
    const prior = snapshot.get(`delivery:${delivery.id}`);
    const rateCents =
      prior && prior.receivedDate === delivery.deliveryDate
        ? prior.rateCents
        : await rateOnDate(delivery.deliveryDate, db);
    const count = delivery.adults + delivery.juveniles;
    for (let index = 0; index < count; index += 1) {
      units.push({ deliveryId: delivery.id, date: delivery.deliveryDate, rateCents });
    }
  }
  const next = [];
  for (const [index, log] of logs.entries()) {
    const prior = snapshot.get(`log:${log.id}`);
    const replaced = units[index];
    const receivedDate = replaced ? replaced.date : log.dateReceived;
    const rateCents = replaced
      ? replaced.rateCents
      : prior && prior.receivedDate === log.dateReceived
        ? prior.rateCents
        : await rateOnDate(log.dateReceived, db);
    next.push({
      id: prior?.id ?? crypto.randomUUID(),
      permitId,
      engagementId: permit.engagementId,
      source: "log" as const,
      sourceId: log.id,
      receivedDate,
      tortoiseCount: 1,
      rateCents,
      amountCents: rateCents,
      createdAt: prior?.createdAt ?? now,
    });
  }
  const leftover = new Map<string, { date: string; rateCents: number; count: number }>();
  for (const unit of units.slice(logs.length)) {
    const current = leftover.get(unit.deliveryId);
    if (current) {
      current.count += 1;
    } else {
      leftover.set(unit.deliveryId, { date: unit.date, rateCents: unit.rateCents, count: 1 });
    }
  }
  for (const [deliveryId, unit] of leftover) {
    const prior = snapshot.get(`delivery:${deliveryId}`);
    next.push({
      id: prior?.id ?? crypto.randomUUID(),
      permitId,
      engagementId: permit.engagementId,
      source: "delivery" as const,
      sourceId: deliveryId,
      receivedDate: unit.date,
      tortoiseCount: unit.count,
      rateCents: unit.rateCents,
      amountCents: unit.rateCents * unit.count,
      createdAt: prior?.createdAt ?? now,
    });
  }
  await db.replacePermitAccruals(permitId, next);
}

export async function refreshAllAccruals(store?: RecipientStore) {
  const agents = await getAgentStore();
  for (const permit of await agents.listAllPermits()) {
    if (permit.status === "active") {
      await ensureTransfersForPermit(permit.id, store);
      await refreshPermitAccruals(permit.id, store);
    }
  }
}

function addDays(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

export async function loadPermitEndowment(permitId: string, store?: RecipientStore): Promise<EndowmentPermitView> {
  const db = store ?? (await getRecipientStore());
  await refreshPermitAccruals(permitId, db);
  const agents = await getAgentStore();
  const permit = await agents.getPermit(permitId);
  const engagement = permit ? await getEngagement(permit.engagementId) : null;
  const accruals = (await db.listAccruals(permitId)).sort(
    (a, b) => a.receivedDate.localeCompare(b.receivedDate) || a.createdAt.localeCompare(b.createdAt),
  );
  const deposits = await db.listDeposits();
  const depositedCents = deposits.reduce((sum, deposit) => {
    const allocation = deposit.allocations.find((row) => row.permitId === permitId);
    return sum + (allocation?.amountCents ?? 0);
  }, 0);
  const owedCents = accruals.reduce((sum, row) => sum + row.amountCents, 0);
  const outstandingCents = Math.max(0, owedCents - depositedCents);
  const settings = await db.getSettings();
  const today = businessDateOnly(new Date().toISOString());
  let remainingPaid = depositedCents;
  let overdueCount = 0;
  for (const accrual of accruals) {
    const unpaidHere = Math.max(0, accrual.amountCents - remainingPaid);
    remainingPaid = Math.max(0, remainingPaid - accrual.amountCents);
    if (unpaidHere > 0 && addDays(accrual.receivedDate, settings.overdueDays) < today) {
      overdueCount += accrual.tortoiseCount;
    }
  }
  const covering = deposits
    .filter((deposit) => deposit.allocations.some((row) => row.permitId === permitId))
    .map((deposit) => deposit.depositDate)
    .sort();
  const firmId = permit ? await firmIdForEngagement(permit.engagementId) : null;
  const firm = firmId ? await (await getFirmStore()).getFirm(firmId) : null;
  return {
    permitId,
    engagementId: permit?.engagementId ?? "",
    permitNumber: permit?.permitNumber ?? "",
    project: engagement ? projectNameFor(engagement) : "",
    firmId,
    firmName: firm?.name ?? null,
    tortoiseCount: accruals.reduce((sum, row) => sum + row.tortoiseCount, 0),
    source:
      accruals.some((row) => row.source === "log") && accruals.some((row) => row.source === "delivery")
        ? "mixed"
        : (accruals[0]?.source ?? "none"),
    owedCents,
    depositedCents,
    outstandingCents,
    overdueCount,
    overdue: overdueCount > 0,
    overpaid: depositedCents > owedCents,
    paymentDate: outstandingCents === 0 && depositedCents > 0 ? covering[covering.length - 1] ?? null : null,
  };
}

export async function loadEndowmentOverview(options?: {
  firmId?: string | null;
  store?: RecipientStore;
}) {
  requireRecipientRecords();
  await refreshAllAccruals(options?.store);
  const agents = await getAgentStore();
  const permits = (await agents.listAllPermits()).filter((row) => row.status === "active");
  const views: EndowmentPermitView[] = [];
  for (const permit of permits) {
    const view = await loadPermitEndowment(permit.id, options?.store);
    if (options?.firmId && view.firmId !== options.firmId) {
      continue;
    }
    views.push(view);
  }
  const settings = await (options?.store ?? (await getRecipientStore())).getSettings();
  return {
    settings,
    permits: views,
    totals: {
      owedCents: views.reduce((sum, row) => sum + row.owedCents, 0),
      depositedCents: views.reduce((sum, row) => sum + row.depositedCents, 0),
      outstandingCents: views.reduce((sum, row) => sum + row.outstandingCents, 0),
      overdueCount: views.reduce((sum, row) => sum + row.overdueCount, 0),
    },
  };
}

export async function recordEndowmentDeposit(input: {
  actor: RecipientActor;
  depositDate: string;
  amount: string;
  reference: string;
  note?: string;
  allocations: Array<{ permitId: string; amount: string }>;
  store?: RecipientStore;
}) {
  requireRecipientRecords();
  if (input.actor.kind !== "admin") {
    throw new RecipientError("Not found.");
  }
  if (!isRealCalendarDate(input.depositDate)) {
    throw new RecipientError("Enter a valid deposit date.");
  }
  const amountCents = moneyToCents(input.amount);
  if (!input.reference.trim()) {
    throw new RecipientError("Enter the check number or reference.");
  }
  const allocations = input.allocations
    .map((row) => ({ permitId: row.permitId, amountCents: row.amount.trim() ? moneyToCents(row.amount) : 0 }))
    .filter((row) => row.amountCents > 0);
  const permitIds = allocations.map((row) => row.permitId);
  if (new Set(permitIds).size !== permitIds.length) {
    throw new RecipientError("Use each permit only once in a deposit.");
  }
  if (allocations.length === 0) {
    throw new RecipientError("Allocate the deposit across one or more permits.");
  }
  const allocated = allocations.reduce((sum, row) => sum + row.amountCents, 0);
  if (allocated !== amountCents) {
    throw new RecipientError("The permit amounts must add up to the deposit.");
  }
  const agents = await getAgentStore();
  for (const allocation of allocations) {
    const permit = await agents.getPermit(allocation.permitId);
    if (!permit) {
      throw new RecipientError("Choose permits that are on file.");
    }
  }
  const db = input.store ?? (await getRecipientStore());
  const row = {
    id: crypto.randomUUID(),
    depositDate: input.depositDate,
    amountCents,
    reference: input.reference.trim(),
    note: optionalText(input.note),
    createdBy: input.actor.label,
    createdAt: new Date().toISOString(),
    allocations,
  };
  await db.saveDeposit(row);
  return row;
}

export async function collectWarnings(options?: {
  permitId?: string;
  firmId?: string | null;
}): Promise<RecipientWarning[]> {
  requireRecipientRecords();
  const db = await getRecipientStore();
  const agents = await getAgentStore();
  const permits = (await agents.listAllPermits()).filter((row) => row.status === "active");
  const scoped = [];
  for (const permit of permits) {
    if (options?.permitId && permit.id !== options.permitId) {
      continue;
    }
    if (options?.firmId) {
      const firmId = await firmIdForEngagement(permit.engagementId);
      if (firmId !== options.firmId) {
        continue;
      }
    }
    scoped.push(permit);
  }
  const allLogs = await db.listAllLog();
  const warnings: RecipientWarning[] = [];
  const today = businessDateOnly(new Date().toISOString());
  for (const permit of scoped) {
    const logs = allLogs.filter((row) => row.permitId === permit.id);
    const deliveries = (await agents.listDeliveriesForPermit(permit.id)).filter((row) => row.status !== "voided");
    const delivered = deliveries.reduce((sum, row) => sum + row.adults + row.juveniles, 0);
    if (logs.length > 0 && delivered > 0 && logs.length !== delivered) {
      warnings.push({
        code: "count_mismatch",
        permitId: permit.id,
        permitNumber: permit.permitNumber,
        message: `Permit ${permit.permitNumber}: the tortoise log has ${logs.length} row${logs.length === 1 ? "" : "s"}, and deliveries accepted ${delivered}.`,
      });
    }
    for (const log of logs) {
      if (log.releaseDate && log.releaseDate < log.dateReceived) {
        warnings.push({
          code: "release_before_received",
          permitId: permit.id,
          permitNumber: permit.permitNumber,
          message: `Permit ${permit.permitNumber}: tortoise ${log.tortoiseId} has a release date before the date received.`,
        });
      }
      const duplicates = allLogs.filter(
        (row) => row.tortoiseId.trim().toLowerCase() === log.tortoiseId.trim().toLowerCase(),
      );
      if (duplicates.length > 1) {
        warnings.push({
          code: "duplicate_id",
          permitId: permit.id,
          permitNumber: permit.permitNumber,
          message: `Tortoise ID ${log.tortoiseId} is used more than once on this recipient site.`,
        });
      }
    }
    const summary = await loadProjectSummary(permit.id, db);
    if (summary.expirationDate && summary.expirationDate < today) {
      warnings.push({
        code: "permit_expired",
        permitId: permit.id,
        permitNumber: permit.permitNumber,
        message: `Permit ${permit.permitNumber} is past its expiration date (${summary.expirationDate}).`,
      });
    }
  }
  const seen = new Set<string>();
  return warnings.filter((warning) => {
    const key = `${warning.code}:${warning.permitId}:${warning.message}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export async function listRecipientProjects(options?: { firmId?: string | null }) {
  requireRecipientRecords();
  await refreshAllAccruals();
  const agents = await getAgentStore();
  const permits = (await agents.listAllPermits()).filter((row) => row.status === "active");
  const rows: ProjectSummaryView[] = [];
  for (const permit of permits) {
    const firmId = await firmIdForEngagement(permit.engagementId);
    if (options?.firmId && firmId !== options.firmId) {
      continue;
    }
    rows.push(await loadProjectSummary(permit.id));
  }
  return rows;
}

export async function loadPermitPage(actor: RecipientActor, permitId: string) {
  const { permit } = await requireRecipientPermitAccess(actor, permitId);
  await ensureTransfersForPermit(permit.id);
  await refreshPermitAccruals(permit.id);
  const db = await getRecipientStore();
  const engagement = await getEngagement(permit.engagementId);
  return {
    permit,
    engagement,
    logs: await db.listLog(permit.id),
    logAudit: await db.listLogAudit(permit.id),
    transfers: await db.listTransfers(permit.id),
    transferAudit: await db.listTransferAudit(permit.id),
    summary: await loadProjectSummary(permit.id),
    warnings: await collectWarnings({
      permitId: permit.id,
      firmId: actor.kind === "firm" ? (await requireFirmPermit(actor.email!, permit.id)).firm.id : null,
    }),
    endowment: actor.kind === "admin" || actor.kind === "firm" ? await loadPermitEndowment(permit.id) : null,
  };
}

export { TORTOISE_SEXES, listEngagements };
