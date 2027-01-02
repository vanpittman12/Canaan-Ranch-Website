import { getRecipientStore } from "./store";
import { formatUsdCents, listRecipientProjects, refreshAllAccruals } from "./service";
import type { ProjectSummaryView, TransferRecord, TortoiseLogRecord } from "./types";
import { escapeFormula, sanitizeSheetName, writeXlsx, type XlsxSheet } from "./xlsx";

export type ExportFilters = {
  from?: string | null;
  to?: string | null;
  firmId?: string | null;
};

function inRange(date: string | null | undefined, filters: ExportFilters) {
  if (!date) {
    return true;
  }
  if (filters.from && date < filters.from) {
    return false;
  }
  if (filters.to && date > filters.to) {
    return false;
  }
  return true;
}

function asDate(value: string | null | undefined) {
  if (!value) {
    return null;
  }
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function yn(value: boolean | "Y" | "N") {
  if (value === true || value === "Y") {
    return "Y";
  }
  return "N";
}

const LOG_TITLE = "Canaan Preserve Recipient Site - Gopher Tortoise Relocation Data";
const TRANSFER_TITLE = "Canaan Preserve Recipient Site";

export async function buildRecipientWorkbook(filters: ExportFilters = {}) {
  await refreshAllAccruals();
  const store = await getRecipientStore();
  const settings = await store.getSettings();
  const projects = (await listRecipientProjects({ firmId: filters.firmId ?? null })).filter((project) => {
    if (!filters.from && !filters.to) {
      return true;
    }
    return true;
  });

  const included: ProjectSummaryView[] = [];
  for (const project of projects) {
    const logs = await store.listLog(project.permitId);
    const transfers = await store.listTransfers(project.permitId);
    const logHit = logs.some((row) => inRange(row.dateReceived, filters));
    const transferHit = transfers.some((row) => !row.voided && inRange(row.transferDate, filters));
    if (!filters.from && !filters.to) {
      included.push(project);
    } else if (logHit || transferHit) {
      included.push(project);
    }
  }

  const rateLabel = (settings.endowmentRateCents / 100).toFixed(2);
  const summaryRows: XlsxSheet["rows"] = [
    [
      "Consultant",
      "Project",
      "Permittee",
      "County",
      "Permitted Number of GTs",
      "Adults Actually Relocated",
      "Capacity Released",
      "Deposit (N/Y)",
      "Agreement (N/Y)",
      "Reservation Letter",
      "Permit No.",
      "Expiration Date",
      "Number of Adults Relocated",
      "Juveniles",
      "Hatchlings",
      "Nests",
      "Final Permittee Invoice Sent",
      `Habitat Management Endowment (${rateLabel})`,
      "Habitat Management Endowment Payment Date",
    ],
  ];
  for (const project of included) {
    summaryRows.push([
      project.consultant,
      project.project,
      project.permittee,
      project.county,
      project.permittedNumber,
      project.adultsActuallyRelocated,
      project.capacityReleased,
      "n/a",
      project.agreement,
      project.reservationLetter,
      project.permitNo,
      asDate(project.expirationDate),
      project.adults,
      project.juveniles,
      project.hatchlings,
      project.nests,
      yn(project.finalInvoiceSent),
      project.endowmentAmountCents / 100,
      asDate(project.endowmentPaymentDate),
    ]);
  }

  const usedNames = new Set<string>(["summary", "transfer"]);
  const sheets: XlsxSheet[] = [{ name: "Summary", rows: summaryRows }];

  for (const project of included) {
    const logs = (await store.listLog(project.permitId)).filter((row) => inRange(row.dateReceived, filters));
    const sheet = logSheet(project, logs);
    sheets.push({ ...sheet, name: sanitizeSheetName(sheet.name, usedNames) });
  }

  const transferRows: XlsxSheet["rows"] = [
    [TRANSFER_TITLE, ""],
    [
      "Project Name",
      "Permit No.",
      "Number of Tortoises Permitted",
      "Consultant",
      "Transfer Date",
      "Permittee/Transfer Agent Name",
      "Permittee/Transfer Agent Signature",
      "No. of Tortoises Transferred/ Accepted",
      "Tortoise Health Notes",
    ],
  ];
  const transfers: TransferRecord[] = [];
  for (const project of included) {
    const rows = (await store.listTransfers(project.permitId)).filter(
      (row) => !row.voided && inRange(row.transferDate, filters),
    );
    transfers.push(...rows);
  }
  for (const row of transfers) {
    const signature = [row.signatureName, row.signatureDate, row.signatureStampedBy, row.signatureStampedAt]
      .filter(Boolean)
      .join(" · ");
    transferRows.push([
      row.projectName,
      row.permitNo,
      row.numberPermitted,
      row.consultant,
      asDate(row.transferDate),
      row.permitteeName,
      signature,
      `${row.noTransferred} / ${row.noAccepted}`,
      row.healthNotes,
    ]);
  }
  sheets.push({
    name: "Transfer",
    rows: transferRows,
    merges: ["A1:B1"],
  });

  return writeXlsx(sheets);
}

function logSheet(project: ProjectSummaryView, logs: TortoiseLogRecord[]): XlsxSheet {
  const rows: XlsxSheet["rows"] = [
    [LOG_TITLE],
    [`${project.project} - Canaan Preserve Recipient Site - Gopher Tortoise Relocation Data`],
    [
      "No.",
      "Project",
      "Date Received",
      "Gopher Tortoise ID",
      "Sex",
      "Size",
      "Weight",
      "Health",
      "Release Date",
      "Marking Type",
      "Mark By",
      "Release By",
      "On Map",
      "On Table",
    ],
  ];
  for (const log of logs) {
    rows.push([
      log.rowNo,
      project.project,
      asDate(log.dateReceived),
      log.tortoiseId,
      log.sex,
      log.sizeMm,
      log.weightG,
      log.health,
      asDate(log.releaseDate),
      log.markingType,
      log.markedBy,
      log.releasedBy,
      log.onMap,
      log.onTable,
    ]);
  }
  return {
    name: project.project || project.permitNo,
    rows,
    merges: ["A1:L1"],
  };
}

export function endowmentCsv(rows: Array<{
  permitNumber: string;
  project: string;
  firmName: string | null;
  tortoiseCount: number;
  owedCents: number;
  depositedCents: number;
  outstandingCents: number;
  overdueCount: number;
  paymentDate: string | null;
}>) {
  const header = [
    "Permit No.",
    "Project",
    "Firm",
    "Tortoises received",
    "Owed",
    "Deposited",
    "Outstanding",
    "Overdue tortoises",
    "Payment date",
  ];
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push(
      [
        csv(row.permitNumber),
        csv(row.project),
        csv(row.firmName ?? ""),
        String(row.tortoiseCount),
        (row.owedCents / 100).toFixed(2),
        (row.depositedCents / 100).toFixed(2),
        (row.outstandingCents / 100).toFixed(2),
        String(row.overdueCount),
        csv(row.paymentDate ?? ""),
      ].join(","),
    );
  }
  return lines.join("\n");
}

function csv(value: string) {
  const escaped = value.replace(/"/g, '""');
  const safe = /^[=+\-@\t\r]/.test(escaped) || /^[ \t\r]+[=+\-@]/.test(escaped) ? `'${escaped}` : escaped;
  return `"${safe}"`;
}
