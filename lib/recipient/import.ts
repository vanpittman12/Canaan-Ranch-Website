import { isRealCalendarDate } from "../agent/dates";
import { TORTOISE_SEXES, type TortoiseSex } from "./types";
import { MAX_IMPORT_ROWS, parseDateCell, readXlsx, XlsxReadError } from "./xlsx";

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

export type ImportDraftRow = {
  dateReceived: string;
  tortoiseId: string;
  sex: string;
  sizeMm: string;
  weightG: string;
  health: string;
  releaseDate: string;
  markingType: string;
  markedBy: string;
  releasedBy: string;
  onMap: string;
  onTable: string;
};

export type ImportPreviewRow = ImportDraftRow & {
  line: number;
  errors: string[];
};

const HEADER_ALIASES: Record<keyof ImportDraftRow, string[]> = {
  dateReceived: ["date received", "received", "date"],
  tortoiseId: ["gopher tortoise id", "tortoise id", "id", "gt id"],
  sex: ["sex"],
  sizeMm: ["size", "size (mm)", "size mm", "carapace"],
  weightG: ["weight", "weight (g)", "weight g"],
  health: ["health"],
  releaseDate: ["release date", "released"],
  markingType: ["marking type", "marking"],
  markedBy: ["marked by", "mark by"],
  releasedBy: ["released by", "release by"],
  onMap: ["on map", "map"],
  onTable: ["on table", "table", "pen", "enclosure"],
};

const FIELD_ORDER: Array<keyof ImportDraftRow> = [
  "dateReceived",
  "tortoiseId",
  "sex",
  "sizeMm",
  "weightG",
  "health",
  "releaseDate",
  "markingType",
  "markedBy",
  "releasedBy",
  "onMap",
  "onTable",
];

function normalizeHeader(value: string) {
  return value.trim().toLowerCase().replace(/[_:]+/g, " ").replace(/\s+/g, " ");
}

function splitLine(line: string, delimiter: string) {
  if (delimiter === ",") {
    const cells: string[] = [];
    let current = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i];
      if (char === '"') {
        if (quoted && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          quoted = !quoted;
        }
      } else if (char === delimiter && !quoted) {
        cells.push(current);
        current = "";
      } else {
        current += char;
      }
    }
    cells.push(current);
    return cells.map((cell) => cell.trim());
  }
  return line.split(delimiter).map((cell) => cell.trim());
}

function detectDelimiter(text: string) {
  const first = text.split(/\r?\n/).find((line) => line.trim()) ?? "";
  if (first.includes("\t")) {
    return "\t";
  }
  return ",";
}

function looksLikeHeader(cells: string[]) {
  const joined = cells.map(normalizeHeader);
  return joined.some((cell) => cell.includes("tortoise") || cell.includes("date received") || cell === "sex");
}

function mapHeader(cells: string[]) {
  const map: Partial<Record<keyof ImportDraftRow, number>> = {};
  cells.forEach((cell, index) => {
    const header = normalizeHeader(cell);
    for (const field of FIELD_ORDER) {
      if (HEADER_ALIASES[field].includes(header) && map[field] == null) {
        map[field] = index;
      }
    }
  });
  return map;
}

function emptyDraft(): ImportDraftRow {
  return {
    dateReceived: "",
    tortoiseId: "",
    sex: "",
    sizeMm: "",
    weightG: "",
    health: "",
    releaseDate: "",
    markingType: "",
    markedBy: "",
    releasedBy: "",
    onMap: "",
    onTable: "",
  };
}

function rowFromCells(cells: string[], headerMap?: Partial<Record<keyof ImportDraftRow, number>>): ImportDraftRow {
  const draft = emptyDraft();
  if (headerMap && Object.keys(headerMap).length > 0) {
    for (const field of FIELD_ORDER) {
      const index = headerMap[field];
      if (index != null) {
        draft[field] = cells[index] ?? "";
      }
    }
    return draft;
  }
  const offset = cells.length >= 13 && /^\d+$/.test(cells[0] ?? "") ? 1 : 0;
  FIELD_ORDER.forEach((field, index) => {
    draft[field] = cells[index + offset] ?? "";
  });
  return draft;
}

export function validateDraftRow(row: ImportDraftRow, line: number): ImportPreviewRow {
  const errors: string[] = [];
  const dateReceived = parseDateCell(row.dateReceived) ?? "";
  if (!dateReceived || !isRealCalendarDate(dateReceived)) {
    errors.push("Enter a valid Date Received.");
  }
  if (!row.tortoiseId.trim()) {
    errors.push("Enter the Gopher Tortoise ID.");
  }
  const sex = TORTOISE_SEXES.find((value) => value.toLowerCase() === row.sex.trim().toLowerCase());
  if (!sex) {
    errors.push("Sex must be Male, Female, SubAdult, Juvenile, or Unknown.");
  }
  if (row.sizeMm.trim() && !/^\d+$/.test(row.sizeMm.trim())) {
    errors.push("Size must be a whole number of millimeters.");
  }
  const weight = row.weightG.trim();
  if (weight && weight !== "-" && weight !== "—" && !/^\d+$/.test(weight)) {
    errors.push("Weight must be a whole number of grams, or left blank.");
  }
  const releaseDate = row.releaseDate.trim() ? parseDateCell(row.releaseDate) : "";
  if (row.releaseDate.trim() && (!releaseDate || !isRealCalendarDate(releaseDate))) {
    errors.push("Enter a valid Release Date, or leave it blank.");
  }
  return {
    ...row,
    dateReceived: dateReceived || row.dateReceived,
    sex: sex ?? row.sex,
    releaseDate: releaseDate || row.releaseDate,
    line,
    errors,
  };
}

export function parseTabularText(text: string): ImportPreviewRow[] {
  const delimiter = detectDelimiter(text);
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length === 0) {
    return [];
  }
  const first = splitLine(lines[0], delimiter);
  const header = looksLikeHeader(first);
  const headerMap = header ? mapHeader(first) : undefined;
  const start = header ? 1 : 0;
  const dataLines = lines.slice(start);
  if (dataLines.length > MAX_IMPORT_ROWS) {
    throw new Error("This import has more than 5,000 rows.");
  }
  return dataLines.map((line, index) => validateDraftRow(rowFromCells(splitLine(line, delimiter), headerMap), start + index + 1));
}

export function parseXlsxBytes(bytes: Uint8Array): ImportPreviewRow[] {
  let sheets;
  try {
    sheets = readXlsx(bytes);
  } catch (error) {
    throw new Error(error instanceof XlsxReadError ? error.message : "This file is not a readable spreadsheet.");
  }
  const sheet = sheets[0];
  if (!sheet) {
    return [];
  }
  const rows = sheet.rows.filter((row) => row.some((cell) => cell != null && String(cell).trim() !== ""));
  if (rows.length === 0) {
    return [];
  }
  const first = rows[0].map((cell) => (cell == null ? "" : String(cell)));
  const header = looksLikeHeader(first);
  const headerMap = header ? mapHeader(first) : undefined;
  const start = header ? 1 : 0;
  const dataRows = rows.slice(start);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new Error("This import has more than 5,000 rows.");
  }
  return dataRows.map((row, index) => {
    const cells = row.map((cell) => {
      if (cell == null) {
        return "";
      }
      if (typeof cell === "number" && cell > 20000 && cell < 80000) {
        return parseDateCell(cell) ?? String(cell);
      }
      return String(cell);
    });
    return validateDraftRow(rowFromCells(cells, headerMap), start + index + 1);
  });
}

export function parsedSex(value: string): TortoiseSex {
  return (TORTOISE_SEXES.find((item) => item.toLowerCase() === value.trim().toLowerCase()) ?? "Unknown") as TortoiseSex;
}

export function recheckPreviewRows(rows: ImportPreviewRow[]): ImportPreviewRow[] {
  if (!Array.isArray(rows)) {
    throw new Error("The preview could not be read. Preview the rows again.");
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new Error("This import has more than 5,000 rows.");
  }
  return rows.map((row, index) =>
    validateDraftRow(
      {
        dateReceived: String(row?.dateReceived ?? ""),
        tortoiseId: String(row?.tortoiseId ?? ""),
        sex: String(row?.sex ?? ""),
        sizeMm: String(row?.sizeMm ?? ""),
        weightG: String(row?.weightG ?? ""),
        health: String(row?.health ?? ""),
        releaseDate: String(row?.releaseDate ?? ""),
        markingType: String(row?.markingType ?? ""),
        markedBy: String(row?.markedBy ?? ""),
        releasedBy: String(row?.releasedBy ?? ""),
        onMap: String(row?.onMap ?? ""),
        onTable: String(row?.onTable ?? ""),
      },
      Number(row?.line) || index + 1,
    ),
  );
}
