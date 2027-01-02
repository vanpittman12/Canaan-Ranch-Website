import { firmsEnabled } from "../feature-flags";
import { approveAndSendReservationLetter } from "../reservation-letter-persist";
import { getEngagement, listEngagements, saveEngagement } from "../store";
import type { Engagement } from "../types";
import {
  CommissionError,
  DEFAULT_FIRM_COMMISSION_PERCENT,
  effectiveCommissionRate,
  parseCommissionPercent,
  parseFirmCommissionPercent,
  parseInvoiceIds,
  parsePayoutAmountCents,
} from "./commission";
import { isRealCalendarDate } from "./dates";
import { getFirmStore, type FirmStore } from "./firm-store";
import { engagementPricing } from "./rates";
import { getAgentStore, type AgentStore } from "./store";
import { adminOversightEnabled } from "../feature-flags";
import { isPlausibleEmail, normalizeEmail } from "./tokens";
import type {
  CommissionPayoutRecord,
  DeliveryRecord,
  FirmRecord,
  LetterIssueRecord,
  PermitRecord,
} from "./types";
export const LETTER_STUCK_MS = 10 * 60 * 1000;

export class FirmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FirmError";
  }
}

function requireFirms() {
  if (!firmsEnabled()) {
    throw new FirmError("Firm access is switched off.");
  }
}

function parseGtas(raw: string | null | undefined) {
  return [
    ...new Set(
      String(raw ?? "")
        .split(/[\s,]+/)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

function normalizeName(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export async function migrateAgentsIntoFirms(options?: {
  agentStore?: AgentStore;
  firmStore?: FirmStore;
}) {
  if (!firmsEnabled()) {
    return;
  }
  const agents = options?.agentStore ?? (await getAgentStore());
  const firms = options?.firmStore ?? (await getFirmStore());
  if (await firms.getMigrationState()) {
    return;
  }
  const now = new Date().toISOString();
  for (const agent of await agents.listAgents()) {
    if (agent.firmId && (await firms.getFirm(agent.firmId))) {
      continue;
    }
    const firm: FirmRecord = {
      id: crypto.randomUUID(),
      name: agent.name,
      status: agent.status === "inactive" ? "deactivated" : "active",
      needsReview: true,
      commissionPercent: DEFAULT_FIRM_COMMISSION_PERCENT,
      gtaNumbers: agent.fwcAgentGta ? [agent.fwcAgentGta] : [],
      createdAt: now,
      updatedAt: now,
      deactivatedAt: agent.status === "inactive" ? now : null,
    };
    await firms.saveFirm(firm);
    await agents.saveAgent({ ...agent, firmId: firm.id });
  }

  const permits = await agents.listAllPermits();
  const byEngagement = new Map<string, typeof permits>();
  for (const permit of permits) {
    const list = byEngagement.get(permit.engagementId) ?? [];
    list.push(permit);
    byEngagement.set(permit.engagementId, list);
  }
  for (const [engagementId, rows] of byEngagement) {
    if (await firms.getAssignment(engagementId)) {
      continue;
    }
    const firmIds = new Set<string>();
    for (const permit of rows) {
      if (!permit.agentId) {
        continue;
      }
      const agent = await agents.getAgent(permit.agentId);
      if (agent?.firmId) {
        firmIds.add(agent.firmId);
      }
    }
    if (firmIds.size === 1) {
      const firmId = [...firmIds][0];
      await firms.saveSuggestion({
        engagementId,
        firmId,
        reason: "Every permit on this engagement was assigned to a login now in this firm.",
        createdAt: now,
      });
      continue;
    }
    const engagement = await getEngagement(engagementId);
    if (engagement) {
      const suggestion = await suggestFirmForEngagement(engagement, firms);
      if (suggestion) {
        await firms.saveSuggestion({
          engagementId,
          firmId: suggestion.firm.id,
          reason: suggestion.reason,
          createdAt: now,
        });
      }
    }
  }
  await backfillSentLetterIssues(firms);
  await firms.saveMigrationState(now);
}

export async function backfillSentLetterIssues(firmStore?: FirmStore) {
  const store = firmStore ?? (await getFirmStore());
  for (const engagement of await listEngagements()) {
    await ensureLetterIssueTracked(engagement, store);
  }
}

export async function ensureLetterIssueTracked(
  engagement: Engagement,
  firmStore?: FirmStore,
) {
  if (engagement.reservationLetter.status !== "sent" || !engagement.reservationLetter.sentAt) {
    return firmStore ? firmStore.getLetterIssue(engagement.id) : (await getFirmStore()).getLetterIssue(engagement.id);
  }
  const store = firmStore ?? (await getFirmStore());
  const existing = await store.getLetterIssue(engagement.id);
  if (existing?.issuedAt) {
    return existing;
  }
  await store.markLetterIssued(engagement.id, {
    issuedAt: engagement.reservationLetter.sentAt,
    issuedByKind: "before_tracking",
    issuedById: null,
    issuedByLabel: "before tracking",
  });
  return store.getLetterIssue(engagement.id);
}

export async function letterIsIssued(engagement: Engagement, firmStore?: FirmStore) {
  const issue = await ensureLetterIssueTracked(engagement, firmStore);
  return Boolean(issue?.issuedAt);
}

export async function ensureAgentsMigratedIntoFirms(options?: {
  agentStore?: AgentStore;
  firmStore?: FirmStore;
}) {
  await migrateAgentsIntoFirms(options);
}

export async function addFirm(input: {
  name: string;
  gtaNumbers?: string;
  commissionPercent?: string;
  firmStore?: FirmStore;
}) {
  requireFirms();
  const name = input.name.trim();
  if (!name) {
    throw new FirmError("Enter the firm name.");
  }
  const now = new Date().toISOString();
  const firm: FirmRecord = {
    id: crypto.randomUUID(),
    name,
    status: "active",
    needsReview: false,
    commissionPercent: parseFirmCommissionPercent(input.commissionPercent),
    gtaNumbers: parseGtas(input.gtaNumbers),
    createdAt: now,
    updatedAt: now,
    deactivatedAt: null,
  };
  const store = input.firmStore ?? (await getFirmStore());
  await store.saveFirm(firm);
  if (firm.commissionPercent !== DEFAULT_FIRM_COMMISSION_PERCENT) {
    await store.addCommissionAudit({
      id: crypto.randomUUID(),
      firmId: firm.id,
      engagementId: null,
      previousPercent: DEFAULT_FIRM_COMMISSION_PERCENT,
      nextPercent: firm.commissionPercent,
      actor: "admin",
      at: now,
    });
  }
  return firm;
}

export async function updateFirm(input: {
  firmId: string;
  name: string;
  gtaNumbers?: string;
  commissionPercent?: string;
  actor?: string;
  firmStore?: FirmStore;
}) {
  requireFirms();
  const store = input.firmStore ?? (await getFirmStore());
  const firm = await store.getFirm(input.firmId);
  if (!firm) {
    throw new FirmError("Firm not found.");
  }
  const name = input.name.trim();
  if (!name) {
    throw new FirmError("Enter the firm name.");
  }
  const nextPercent =
    input.commissionPercent === undefined
      ? firm.commissionPercent ?? DEFAULT_FIRM_COMMISSION_PERCENT
      : parseFirmCommissionPercent(input.commissionPercent);
  const now = new Date().toISOString();
  const next: FirmRecord = {
    ...firm,
    name,
    needsReview: false,
    commissionPercent: nextPercent,
    gtaNumbers: input.gtaNumbers === undefined ? firm.gtaNumbers : parseGtas(input.gtaNumbers),
    updatedAt: now,
  };
  await store.saveFirm(next);
  if ((firm.commissionPercent ?? DEFAULT_FIRM_COMMISSION_PERCENT) !== nextPercent) {
    await store.addCommissionAudit({
      id: crypto.randomUUID(),
      firmId: firm.id,
      engagementId: null,
      previousPercent: firm.commissionPercent,
      nextPercent,
      actor: input.actor ?? "admin",
      at: now,
    });
  }
  return next;
}

export async function deactivateFirm(firmId: string, options?: { agentStore?: AgentStore; firmStore?: FirmStore }) {
  requireFirms();
  const firms = options?.firmStore ?? (await getFirmStore());
  const agents = options?.agentStore ?? (await getAgentStore());
  const firm = await firms.getFirm(firmId);
  if (!firm) {
    throw new FirmError("Firm not found.");
  }
  const nowIso = new Date().toISOString();
  const now = Date.now();
  await firms.saveFirm({
    ...firm,
    status: "deactivated",
    deactivatedAt: nowIso,
    updatedAt: nowIso,
  });
  for (const user of await agents.listAgents()) {
    if (user.firmId === firmId) {
      await agents.revokeSessionsForEmail(user.email, now);
      await agents.expireLoginTokensForEmail(user.email, now);
    }
  }
}

export async function reactivateFirm(firmId: string, firmStore?: FirmStore) {
  requireFirms();
  const store = firmStore ?? (await getFirmStore());
  const firm = await store.getFirm(firmId);
  if (!firm) {
    throw new FirmError("Firm not found.");
  }
  await store.saveFirm({
    ...firm,
    status: "active",
    deactivatedAt: null,
    updatedAt: new Date().toISOString(),
  });
}

export async function addFirmUser(input: {
  firmId: string;
  name: string;
  email: string;
  agentStore?: AgentStore;
  firmStore?: FirmStore;
}) {
  requireFirms();
  const firms = input.firmStore ?? (await getFirmStore());
  const firm = await firms.getFirm(input.firmId);
  if (!firm || firm.status !== "active") {
    throw new FirmError("Choose an active firm.");
  }
  const name = input.name.trim();
  const email = normalizeEmail(input.email);
  if (!name || !isPlausibleEmail(email)) {
    throw new FirmError("Enter the user name and email.");
  }
  const agents = input.agentStore ?? (await getAgentStore());
  if (await agents.getAgentByEmail(email)) {
    throw new FirmError("That email is already used by another login.");
  }
  const user = {
    id: crypto.randomUUID(),
    name,
    email,
    status: "active" as const,
    invitedAt: null,
    deactivatedAt: null,
    createdAt: new Date().toISOString(),
    fwcAgentGta: null,
    firmId: firm.id,
  };
  await agents.saveAgent(user);
  return user;
}

export async function moveFirmUser(input: {
  userId: string;
  firmId: string;
  agentStore?: AgentStore;
  firmStore?: FirmStore;
}) {
  requireFirms();
  const agents = input.agentStore ?? (await getAgentStore());
  const firms = input.firmStore ?? (await getFirmStore());
  const user = await agents.getAgent(input.userId);
  const firm = await firms.getFirm(input.firmId);
  if (!user) {
    throw new FirmError("User not found.");
  }
  if (!firm || firm.status !== "active") {
    throw new FirmError("Choose an active firm.");
  }
  const now = Date.now();
  await agents.saveAgent({ ...user, firmId: firm.id });
  await agents.revokeSessionsForEmail(user.email, now);
  await agents.expireLoginTokensForEmail(user.email, now);
}

export async function assignEngagementFirm(input: {
  engagementId: string;
  firmId: string | null;
  actor?: string;
  firmStore?: FirmStore;
}) {
  requireFirms();
  const engagement = await getEngagement(input.engagementId);
  if (!engagement) {
    throw new FirmError("Engagement not found.");
  }
  const store = input.firmStore ?? (await getFirmStore());
  if (input.firmId) {
    const firm = await store.getFirm(input.firmId);
    if (!firm || firm.status !== "active") {
      throw new FirmError("Choose an active firm.");
    }
  }
  const current = await store.getAssignment(input.engagementId);
  const fromFirmId = current?.firmId ?? null;
  const toFirmId = input.firmId;
  if (fromFirmId === toFirmId) {
    return current;
  }
  const now = new Date().toISOString();
  const action = !fromFirmId && toFirmId ? "assign" : fromFirmId && !toFirmId ? "unassign" : "reassign";
  await store.saveAssignment({
    engagementId: input.engagementId,
    firmId: toFirmId,
    assignedAt: now,
    assignedBy: input.actor ?? "admin",
  });
  await store.addAssignmentAudit({
    id: crypto.randomUUID(),
    engagementId: input.engagementId,
    action,
    fromFirmId,
    toFirmId,
    actor: input.actor ?? "admin",
    at: now,
  });
  return store.getAssignment(input.engagementId);
}

export async function currentFirmSuggestion(engagementId: string, firmStore?: FirmStore) {
  const store = firmStore ?? (await getFirmStore());
  const stored = await store.getSuggestion(engagementId);
  if (stored) {
    const firm = await store.getFirm(stored.firmId);
    if (firm) {
      return { firm, reason: stored.reason };
    }
  }
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    return null;
  }
  return suggestFirmForEngagement(engagement, store);
}

export async function confirmSuggestedFirm(
  engagementId: string,
  suggestedFirmId: string,
  firmStore?: FirmStore,
) {
  requireFirms();
  const store = firmStore ?? (await getFirmStore());
  const current = await store.getAssignment(engagementId);
  if (current?.firmId) {
    throw new FirmError("This engagement already has a firm. Reload the page before changing it.");
  }
  const suggestion = await currentFirmSuggestion(engagementId, store);
  if (!suggestion || suggestion.firm.id !== suggestedFirmId) {
    throw new FirmError("The suggested firm changed. Reload the page and try again.");
  }
  const again = await store.getAssignment(engagementId);
  if (again?.firmId) {
    throw new FirmError("This engagement already has a firm. Reload the page before changing it.");
  }
  return assignEngagementFirm({ engagementId, firmId: suggestion.firm.id, firmStore: store });
}

export async function listEngagementsNeedingFirm(firmStore?: FirmStore) {
  const store = firmStore ?? (await getFirmStore());
  const assignments = new Map((await store.listAssignments()).map((row) => [row.engagementId, row.firmId]));
  const rows = [];
  for (const engagement of await listEngagements()) {
    if (assignments.get(engagement.id)) {
      continue;
    }
    const suggestion = await currentFirmSuggestion(engagement.id, store);
    rows.push({
      engagement,
      suggestion,
    });
  }
  return rows;
}

export async function suggestFirmForEngagement(engagement: Engagement, firmStore?: FirmStore) {
  const store = firmStore ?? (await getFirmStore());
  const firms = (await store.listFirms()).filter((firm) => firm.status === "active" && !firm.needsReview);
  const company = normalizeName(engagement.intake.authorizedAgentCompany);
  const companyMatches = company
    ? firms.filter((firm) => normalizeName(firm.name) === company)
    : [];
  if (companyMatches.length === 1) {
    return { firm: companyMatches[0], reason: "The intake company name matches this firm." };
  }
  return null;
}

export async function setEngagementCommissionOverride(input: {
  engagementId: string;
  commissionPercent: string;
  actor?: string;
  firmStore?: FirmStore;
}) {
  requireFirms();
  const store = input.firmStore ?? (await getFirmStore());
  const previous = await store.getOverride(input.engagementId);
  const next = parseCommissionPercent(input.commissionPercent);
  const now = new Date().toISOString();
  await store.saveOverride(input.engagementId, next, now);
  if (previous !== next) {
    await store.addCommissionAudit({
      id: crypto.randomUUID(),
      firmId: null,
      engagementId: input.engagementId,
      previousPercent: previous,
      nextPercent: next,
      actor: input.actor ?? "admin",
      at: now,
    });
  }
  return next;
}

export async function effectiveCommissionRateForEngagement(
  engagementId: string,
  firmStore?: FirmStore,
) {
  const store = firmStore ?? (await getFirmStore());
  const assignment = await store.getAssignment(engagementId);
  const firm = assignment?.firmId ? await store.getFirm(assignment.firmId) : null;
  return effectiveCommissionRate({
    overridePercent: await store.getOverride(engagementId),
    firmPercent: firm?.commissionPercent ?? null,
  });
}

export async function recordCommissionPayout(input: {
  firmId: string;
  amount: string;
  paidDate: string;
  reference?: string;
  note?: string;
  invoiceIds: string;
  createdBy?: string;
  firmStore?: FirmStore;
}) {
  requireFirms();
  const store = input.firmStore ?? (await getFirmStore());
  const firm = await store.getFirm(input.firmId);
  if (!firm) {
    throw new FirmError("Firm not found.");
  }
  if (!isRealCalendarDate(input.paidDate)) {
    throw new FirmError("Enter a valid paid date.");
  }
  const requested = parseInvoiceIds(input.invoiceIds);
  const agents = await getAgentStore();
  const deliveries = await agents.listAllDeliveries();
  const assignments = await store.listAssignments();
  const assignmentByEngagement = new Map(assignments.map((row) => [row.engagementId, row.firmId]));
  const firmDeliveries = deliveries.filter(
    (row) => row.invoiceId && assignmentByEngagement.get(row.engagementId) === firm.id,
  );
  const invoiceIds: string[] = [];
  for (const token of requested) {
    const byId = firmDeliveries.filter((row) => row.invoiceId === token);
    const byDoc = firmDeliveries.filter((row) => row.invoiceDocNumber === token);
    const matches = byId.length > 0 ? byId : byDoc;
    if (matches.length > 1) {
      throw new FirmError("That invoice number matches more than one invoice for this firm.");
    }
    if (matches.length === 0) {
      throw new FirmError("Each invoice must belong to an engagement currently assigned to this firm.");
    }
    invoiceIds.push(matches[0]!.invoiceId!);
  }
  const existing = new Set((await store.listPayouts()).flatMap((row) => row.invoiceIds));
  for (const invoiceId of invoiceIds) {
    if (existing.has(invoiceId)) {
      throw new FirmError("That invoice is already covered by a payout.");
    }
  }
  const row: CommissionPayoutRecord = {
    id: crypto.randomUUID(),
    firmId: firm.id,
    amountCents: parsePayoutAmountCents(input.amount),
    paidDate: input.paidDate,
    reference: input.reference?.trim() || null,
    note: input.note?.trim() || null,
    invoiceIds,
    createdBy: input.createdBy ?? "admin",
    createdAt: new Date().toISOString(),
  };
  await store.savePayout(row);
  return row;
}

export async function requireFirmUser(email: string, agentStore?: AgentStore, firmStore?: FirmStore) {
  requireFirms();
  const agents = agentStore ?? (await getAgentStore());
  const firms = firmStore ?? (await getFirmStore());
  await ensureAgentsMigratedIntoFirms({ agentStore: agents, firmStore: firms });
  const user = await agents.getAgentByEmail(email);
  if (!user || user.status !== "active" || !user.firmId) {
    throw new FirmError("Not found.");
  }
  const firm = await firms.getFirm(user.firmId);
  if (!firm || firm.status !== "active") {
    throw new FirmError("Not found.");
  }
  return { user, firm };
}

export async function requireFirmEngagement(
  email: string,
  engagementId: string,
  agentStore?: AgentStore,
  firmStore?: FirmStore,
) {
  const { user, firm } = await requireFirmUser(email, agentStore, firmStore);
  const firms = firmStore ?? (await getFirmStore());
  const assignment = await firms.getAssignment(engagementId);
  if (!assignment || assignment.firmId !== firm.id) {
    throw new FirmError("Not found.");
  }
  const engagement = await getEngagement(engagementId);
  if (!engagement) {
    throw new FirmError("Not found.");
  }
  return { user, firm, engagement, assignment };
}

export async function requireFirmPermit(
  email: string,
  permitId: string,
  agentStore?: AgentStore,
  firmStore?: FirmStore,
) {
  const agents = agentStore ?? (await getAgentStore());
  const permit = await agents.getPermit(permitId);
  if (!permit || permit.status !== "active") {
    throw new FirmError("Not found.");
  }
  const access = await requireFirmEngagement(email, permit.engagementId, agents, firmStore);
  return { ...access, permit };
}

export function firmInvoiceState(delivery: DeliveryRecord): "created" | "sent" | "voided" | "not created" {
  if (delivery.status === "voided" || delivery.invoiceStatus === "voided") {
    return "voided";
  }
  if (delivery.invoiceEmailStatus === "EmailSent") {
    return "sent";
  }
  if (delivery.invoiceStatus === "created") {
    return "created";
  }
  return "not created";
}

export function firmInvoiceAmount(delivery: DeliveryRecord) {
  if (firmInvoiceState(delivery) === "not created") {
    return null;
  }
  return delivery.invoiceTotal ?? delivery.totalAmount;
}

export async function loadFirmEngagementView(
  email: string,
  engagementId: string,
  options?: { agentStore?: AgentStore; firmStore?: FirmStore },
) {
  const { engagement, firm } = await requireFirmEngagement(
    email,
    engagementId,
    options?.agentStore,
    options?.firmStore,
  );
  const agents = options?.agentStore ?? (await getAgentStore());
  const firms = options?.firmStore ?? (await getFirmStore());
  const permits = (await agents.listPermits(engagement.id)).filter((row) => row.status === "active");
  const deliveries = await agents.listDeliveries(engagement.id);
  const issue = await ensureLetterIssueTracked(engagement, firms);
  const pricing = engagementPricing(engagement);
  const commissionPercent = await effectiveCommissionRateForEngagement(engagement.id, firms);
  return {
    firmName: firm.name,
    engagementId: engagement.id,
    reference: engagement.reference,
    buyerName: engagement.intake.buyerLegalName,
    status: engagement.status,
    submittedAt: engagement.submittedAt,
    acceptedAt: engagement.acceptedAt,
    executedAt: engagement.executedAt,
    signingMethod: engagement.signingMethod,
    agreementSent: Boolean(engagement.docusign.sentAt || engagement.signingMethod),
    agreementSigned: engagement.status === "executed",
    letterIssuedAt: issue?.issuedAt ?? null,
    letterIssuedBy: issue?.issuedByLabel ?? null,
    commissionPercent,
    letterReady:
      (engagement.status === "accepted" || engagement.status === "executed") &&
      engagement.reservationLetter.status !== "sent",
    adultRate: pricing.adultRate,
    juvenileRate: pricing.juvenileRate,
    reservedCapacity: pricing.reservedCapacity,
    estimatedTotal: pricing.estimatedTotal,
    permits: permits.map((permit) => ({
      id: permit.id,
      permitNumber: permit.permitNumber,
    })),
    deliveries: deliveries.map((delivery) => ({
      id: delivery.id,
      permitNumber: delivery.permitNumber,
      deliveryDate: delivery.deliveryDate,
      adults: delivery.adults,
      juveniles: delivery.juveniles,
      status: delivery.status,
      invoiceAmount: firmInvoiceAmount(delivery),
      invoiceState: firmInvoiceState(delivery),
    })),
    payments: adminOversightEnabled()
      ? await firmPaymentCommissionView(firm.id, engagement.id, deliveries)
      : null,
  };
}

async function firmPaymentCommissionView(
  firmId: string,
  engagementId: string,
  deliveries: DeliveryRecord[],
) {
  const { loadCommissionRows, commissionTotals } = await import("../admin/commission");
  const { getAdminStore } = await import("../admin/store");
  const { paymentStatusLabel } = await import("../admin/payments");
  const rows = (await loadCommissionRows({ firmId })).filter((row) => row.engagementId === engagementId);
  const snapshots = await (await getAdminStore()).listSnapshots();
  const byDelivery = new Map(snapshots.map((row) => [row.deliveryId, row]));
  return {
    invoices: deliveries
      .filter((delivery) => delivery.invoiceId)
      .map((delivery) => {
        const snapshot = byDelivery.get(delivery.id);
        const commission = rows.find((row) => row.deliveryId === delivery.id);
        return {
          deliveryId: delivery.id,
          invoiceId: delivery.invoiceId,
          docNumber: delivery.invoiceDocNumber,
          paymentStatus: snapshot ? paymentStatusLabel(snapshot) : null,
          amountPaid: snapshot?.amountPaid ?? null,
          commissionCents: commission?.commissionCents ?? null,
          commissionState: commission?.state ?? null,
        };
      }),
    totals: commissionTotals(rows),
  };
}

export async function firmCommissionTotalsForUser(email: string) {
  const { firm } = await requireFirmUser(email);
  if (!adminOversightEnabled()) {
    return null;
  }
  const { loadCommissionRows, commissionTotals } = await import("../admin/commission");
  return commissionTotals(await loadCommissionRows({ firmId: firm.id }));
}

export async function listFirmEngagementViews(email: string, options?: { agentStore?: AgentStore; firmStore?: FirmStore }) {
  const { firm } = await requireFirmUser(email, options?.agentStore, options?.firmStore);
  const firms = options?.firmStore ?? (await getFirmStore());
  const assignments = await firms.listAssignmentsForFirm(firm.id);
  const views = [];
  for (const assignment of assignments) {
    views.push(await loadFirmEngagementView(email, assignment.engagementId, options));
  }
  return views;
}

export async function letterIssuedCapacity(firmStore?: FirmStore) {
  const store = firmStore ?? (await getFirmStore());
  const issued = new Set(await store.listIssuedEngagementIds());
  let total = 0;
  for (const engagement of await listEngagements()) {
    const sent = engagement.reservationLetter.status === "sent" && Boolean(engagement.reservationLetter.sentAt);
    if ((issued.has(engagement.id) || sent) && engagement.status !== "declined" && !engagement.archivedAt) {
      total += engagement.intake.tortoiseCount;
    }
  }
  return total;
}

export async function issueReservationLetter(input: {
  engagementId: string;
  actorKind: "admin" | "firm";
  actorId?: string | null;
  actorLabel: string;
  firmEmail?: string;
  firmStore?: FirmStore;
  agentStore?: AgentStore;
}) {
  const engagement = await getEngagement(input.engagementId);
  if (!engagement) {
    throw new FirmError("Engagement not found.");
  }
  if (input.actorKind === "firm") {
    if (!input.firmEmail) {
      throw new FirmError("Not found.");
    }
    await requireFirmEngagement(input.firmEmail, input.engagementId, input.agentStore, input.firmStore);
  }
  if (engagement.status !== "accepted" && engagement.status !== "executed") {
    throw new FirmError("Generate the letter after Accept or seller signature. It is not emailed until send is approved.");
  }
  if (engagement.reservationLetter.status === "sent" && engagement.reservationLetter.sentAt) {
    throw new FirmError(
      `This letter was already sent ${new Date(engagement.reservationLetter.sentAt).toLocaleString("en-US")}.`,
    );
  }
  const store = input.firmStore ?? (await getFirmStore());
  const existing = await store.getLetterIssue(engagement.id);
  if (existing?.issuedAt) {
    throw new FirmError("This reservation letter was already issued.");
  }
  const owner = crypto.randomUUID();
  const claimed = await store.claimLetterIssue(engagement.id, owner, Date.now());
  if (claimed === "issued") {
    throw new FirmError("This reservation letter was already issued.");
  }
  if (claimed === "busy") {
    throw new FirmError("This reservation letter is already being issued.");
  }
  try {
    const { engagement: next, result } = await approveAndSendReservationLetter(engagement);
    await saveEngagement(next);
    if (!result.sent) {
      await store.releaseLetterClaim(engagement.id, owner);
      throw new FirmError(result.error ?? "Unable to send the reservation letter.");
    }
    const issuedAt = next.reservationLetter.sentAt ?? new Date().toISOString();
    const saved = await store.completeLetterIssue(engagement.id, owner, {
      issuedAt,
      issuedByKind: input.actorKind,
      issuedById: input.actorId ?? null,
      issuedByLabel: input.actorLabel,
    });
    if (!saved) {
      throw new FirmError("This reservation letter was already issued.");
    }
    return { engagement: next, issuedAt };
  } catch (error) {
    await store.releaseLetterClaim(engagement.id, owner);
    throw error;
  }
}

export async function firmCanDownloadLetter(email: string, engagementId: string) {
  if (!firmsEnabled()) {
    return false;
  }
  try {
    const { engagement } = await requireFirmEngagement(email, engagementId);
    return letterIsIssued(engagement);
  } catch {
    return false;
  }
}

export async function letterSendMayBeStuck(engagementId: string, firmStore?: FirmStore, now = Date.now()) {
  const store = firmStore ?? (await getFirmStore());
  const issue = await store.getLetterIssue(engagementId);
  if (!issue?.claimOwner || issue.issuedAt || issue.claimUntil == null) {
    return false;
  }
  return now - issue.claimUntil >= LETTER_STUCK_MS;
}

export async function checkAndRetryLetterIssue(input: {
  engagementId: string;
  actorLabel?: string;
  firmStore?: FirmStore;
}) {
  requireFirms();
  const engagement = await getEngagement(input.engagementId);
  if (!engagement) {
    throw new FirmError("Engagement not found.");
  }
  const store = input.firmStore ?? (await getFirmStore());
  const existing = await store.getLetterIssue(engagement.id);
  if (existing?.issuedAt) {
    throw new FirmError("This reservation letter was already issued.");
  }
  if (engagement.reservationLetter.status === "sent" && engagement.reservationLetter.sentAt) {
    await store.markLetterIssued(engagement.id, {
      issuedAt: engagement.reservationLetter.sentAt,
      issuedByKind: existing?.issuedByKind ?? "admin",
      issuedById: existing?.issuedById ?? null,
      issuedByLabel: existing?.issuedByLabel ?? input.actorLabel ?? "Canaan Preserve",
    });
    return { engagement, issuedAt: engagement.reservationLetter.sentAt, retried: false };
  }
  if (!(await letterSendMayBeStuck(engagement.id, store))) {
    throw new FirmError("This letter send is not marked stuck yet.");
  }
  const owner = crypto.randomUUID();
  const taken = await store.takeOverLetterClaim(engagement.id, owner, Date.now());
  if (taken === "issued") {
    throw new FirmError("This reservation letter was already issued.");
  }
  try {
    const { engagement: next, result } = await approveAndSendReservationLetter(engagement);
    await saveEngagement(next);
    if (!result.sent) {
      throw new FirmError(result.error ?? "Unable to send the reservation letter.");
    }
    const issuedAt = next.reservationLetter.sentAt ?? new Date().toISOString();
    const saved = await store.completeLetterIssue(engagement.id, owner, {
      issuedAt,
      issuedByKind: "admin",
      issuedById: null,
      issuedByLabel: input.actorLabel ?? "Canaan Preserve",
    });
    if (!saved) {
      throw new FirmError("This reservation letter was already issued.");
    }
    return { engagement: next, issuedAt, retried: true };
  } catch (error) {
    throw error;
  }
}

export { CommissionError };
export type { LetterIssueRecord, PermitRecord };
