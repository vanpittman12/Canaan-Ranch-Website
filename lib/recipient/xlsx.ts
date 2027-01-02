/**
 * Minimal .xlsx writer and reader for Cloudflare Workers.
 * Uses fflate, already in this project for Word files. No Node streams.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export type XlsxCell = string | number | Date | null | undefined;

export type XlsxSheet = {
  name: string;
  rows: XlsxCell[][];
  merges?: string[];
};

const DATE_STYLE = 1;
const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);

export function excelSerial(date: Date) {
  return (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - EXCEL_EPOCH_UTC) / 86400000;
}

export function dateFromExcelSerial(serial: number) {
  const utc = EXCEL_EPOCH_UTC + Math.round(serial) * 86400000;
  const date = new Date(utc);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function escapeFormula(value: string) {
  if (/^[=+\-@\t\r]/.test(value) || /^[ \t\r]+[=+\-@]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

export const MAX_XLSX_COLUMNS = 16384; // XFD
export const MIN_IMPORT_COLUMNS = 14;
export const MAX_IMPORT_COLUMNS = 64;
export const MAX_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;
export const MAX_STORED_CELLS = MAX_IMPORT_ROWS * MAX_IMPORT_COLUMNS;

export class XlsxReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxReadError";
  }
}

export function sanitizeSheetName(name: string, used: Set<string>) {
  const cleaned = name.replace(/[:\\/?*[\]]/g, " ").replace(/\s+/g, " ").trim() || "Sheet";
  let base = cleaned.slice(0, 31);
  let candidate = base;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` ${n}`;
    candidate = `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
    n += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function xmlEscape(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function colLetter(index: number) {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function cellXml(row: number, col: number, value: XlsxCell) {
  const ref = `${colLetter(col)}${row}`;
  if (value == null || value === "") {
    return "";
  }
  if (value instanceof Date) {
    return `<c r="${ref}" s="${DATE_STYLE}"><v>${excelSerial(value)}</v></c>`;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<c r="${ref}" s="0"><v>${value}</v></c>`;
  }
  const text = escapeFormula(String(value));
  return `<c r="${ref}" s="0" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
}

function sheetXml(sheet: XlsxSheet) {
  const rows = sheet.rows
    .map((cells, rowIndex) => {
      const body = cells.map((cell, colIndex) => cellXml(rowIndex + 1, colIndex, cell)).join("");
      return `<row r="${rowIndex + 1}">${body}</row>`;
    })
    .join("");
  const merges =
    sheet.merges && sheet.merges.length > 0
      ? `<mergeCells count="${sheet.merges.length}">${sheet.merges
          .map((ref) => `<mergeCell ref="${ref}"/>`)
          .join("")}</mergeCells>`
      : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${`<sheetData>${rows}</sheetData>`}${merges}</worksheet>`;
}

export function writeXlsx(sheets: XlsxSheet[]): Uint8Array {
  const used = new Set<string>();
  const named = sheets.map((sheet) => ({ ...sheet, name: sanitizeSheetName(sheet.name, used) }));
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${named
  .map(
    (_, index) =>
      `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  )
  .join("")}
</Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
${named
  .map((sheet, index) => `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
  .join("")}
</sheets>
</workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${named
  .map(
    (_, index) =>
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  )
  .join("")}
<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`),
    "xl/styles.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="YYYY-MM-DD"/></numFmts>
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`),
  };
  named.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(sheetXml(sheet));
  });
  return zipSync(files, { level: 6 });
}

function decodeXml(value: string) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseSharedStrings(xml: string) {
  const strings: string[] = [];
  const items = xml.match(/<si[\s\S]*?<\/si>/g) ?? [];
  for (const item of items) {
    const texts = [...item.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((match) => decodeXml(match[1]));
    strings.push(texts.join(""));
  }
  return strings;
}

function colIndex(ref: string) {
  const letters = ref.replace(/[0-9]/g, "").toUpperCase();
  if (!letters || letters.length > 3) {
    throw new XlsxReadError("This spreadsheet uses a column past XFD.");
  }
  let n = 0;
  for (const char of letters) {
    if (char < "A" || char > "Z") {
      throw new XlsxReadError("This spreadsheet has a bad column reference.");
    }
    n = n * 26 + (char.charCodeAt(0) - 64);
  }
  const index = n - 1;
  if (index >= MAX_XLSX_COLUMNS) {
    throw new XlsxReadError("This spreadsheet uses a column past XFD.");
  }
  return index;
}

function neededZipPart(name: string) {
  return (
    name === "xl/workbook.xml" ||
    name === "xl/_rels/workbook.xml.rels" ||
    name === "xl/sharedStrings.xml" ||
    name === "xl/styles.xml" ||
    /^xl\/worksheets\/[^/]+\.xml$/.test(name)
  );
}

function inspectZip(bytes: Uint8Array) {
  let total = 0;
  try {
    unzipSync(bytes, {
      filter(file) {
        total += file.originalSize || 0;
        if (total > MAX_XLSX_UNCOMPRESSED_BYTES) {
          throw new XlsxReadError("This spreadsheet is too large to open.");
        }
        return false;
      },
    });
  } catch (error) {
    if (error instanceof XlsxReadError) {
      throw error;
    }
    throw new XlsxReadError("This file is not a readable spreadsheet.");
  }
  return total;
}

export type ReadSheet = {
  name: string;
  rows: Array<Array<string | number | null>>;
  merges: string[];
};

export function readXlsx(bytes: Uint8Array): ReadSheet[] {
  inspectZip(bytes);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter(file) {
        return neededZipPart(file.name);
      },
    });
  } catch (error) {
    if (error instanceof XlsxReadError) {
      throw error;
    }
    throw new XlsxReadError("This file is not a readable spreadsheet.");
  }
  if (!files["xl/workbook.xml"]) {
    throw new XlsxReadError("This file is not a readable spreadsheet.");
  }
  const workbook = strFromU8(files["xl/workbook.xml"] ?? new Uint8Array());
  const rels = strFromU8(files["xl/_rels/workbook.xml.rels"] ?? new Uint8Array());
  const shared = files["xl/sharedStrings.xml"]
    ? parseSharedStrings(strFromU8(files["xl/sharedStrings.xml"]))
    : [];
  const styles = files["xl/styles.xml"] ? strFromU8(files["xl/styles.xml"]) : "";
  const dateStyles = new Set<number>();
  const xfBlocks = styles.match(/<cellXfs[\s\S]*?<\/cellXfs>/)?.[0] ?? "";
  [...xfBlocks.matchAll(/<xf\b([^>]*)\/?>/g)].forEach((match, index) => {
    const attrs = match[1];
    const numFmt = Number(/numFmtId="(\d+)"/.exec(attrs)?.[1] ?? "0");
    if (numFmt === 14 || numFmt === 164 || numFmt === 165) {
      dateStyles.add(index);
    }
  });
  const sheets: ReadSheet[] = [];
  const sheetTags = [...workbook.matchAll(/<sheet\b([^>]*)\/?>/g)];
  for (const tag of sheetTags) {
    const name = decodeXml(/name="([^"]*)"/.exec(tag[1])?.[1] ?? "Sheet");
    const rid = /r:id="([^"]*)"/.exec(tag[1])?.[1] ?? "";
    const target = new RegExp(`Id="${rid}"[^>]*Target="([^"]*)"`).exec(rels)?.[1]
      ?? new RegExp(`Target="([^"]*)"[^>]*Id="${rid}"`).exec(rels)?.[1]
      ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    const xml = strFromU8(files[path] ?? files[`xl/${target}`] ?? new Uint8Array());
    const merges = [...xml.matchAll(/<mergeCell[^>]*ref="([^"]+)"/g)].map((match) => match[1]);
    const rowXmls = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((match) => match[1]);
    if (rowXmls.length > MAX_IMPORT_ROWS + 1) {
      throw new XlsxReadError("This spreadsheet has more than 5,000 rows.");
    }
    const probeLimit = Math.min(rowXmls.length, 20);
    let headerWidth = 0;
    let headerFilled = 0;
    for (let index = 0; index < probeLimit; index += 1) {
      const probe = parseSheetRow(rowXmls[index], MAX_IMPORT_COLUMNS, shared, dateStyles);
      const width = lastRealColumn(probe);
      const filled = probe.filter((cell) => cell != null && cell !== "").length;
      if (filled > headerFilled || (filled === headerFilled && width > headerWidth)) {
        headerFilled = filled;
        headerWidth = width;
      }
    }
    const columnCap = Math.min(MAX_IMPORT_COLUMNS, Math.max(headerWidth, MIN_IMPORT_COLUMNS));
    const rows: Array<Array<string | number | null>> = [];
    let storedCells = 0;
    for (const rowXml of rowXmls) {
      const cells = parseSheetRow(rowXml, columnCap, shared, dateStyles);
      storedCells += cells.length;
      if (storedCells > MAX_STORED_CELLS) {
        throw new XlsxReadError("This spreadsheet has too many cells to open.");
      }
      rows.push(cells);
    }
    sheets.push({ name, rows, merges });
  }
  return sheets;
}

function lastRealColumn(cells: Array<string | number | null>) {
  let width = Math.min(cells.length, MAX_IMPORT_COLUMNS);
  while (width > 0 && (cells[width - 1] == null || cells[width - 1] === "")) {
    width -= 1;
  }
  return width;
}

function parseSheetRow(
  rowXml: string,
  maxCols: number,
  shared: string[],
  dateStyles: Set<number>,
) {
  const cells: Array<string | number | null> = [];
  for (const cellMatch of rowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
    const attrs = cellMatch[1];
    const body = cellMatch[2];
    const ref = /r="([^"]+)"/.exec(attrs)?.[1] ?? "A1";
    const index = colIndex(ref);
    if (index >= MAX_XLSX_COLUMNS) {
      throw new XlsxReadError("This spreadsheet uses a column past XFD.");
    }
    if (index >= maxCols) {
      continue;
    }
    while (cells.length < index) {
      cells.push(null);
    }
    const type = /t="([^"]+)"/.exec(attrs)?.[1];
    const style = Number(/s="(\d+)"/.exec(attrs)?.[1] ?? "0");
    if (type === "inlineStr") {
      const text = [...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((item) => decodeXml(item[1])).join("");
      cells[index] = text;
    } else if (type === "s") {
      const value = Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "0");
      cells[index] = shared[value] ?? "";
    } else {
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      if (raw == null) {
        cells[index] = null;
      } else if (dateStyles.has(style)) {
        cells[index] = dateFromExcelSerial(Number(raw));
      } else {
        const num = Number(raw);
        cells[index] = Number.isFinite(num) ? num : raw;
      }
    }
  }
  return cells;
}

export function parseDateCell(value: string | number | null | undefined): string | null {
  if (value == null || value === "") {
    return null;
  }
  if (typeof value === "number") {
    return dateFromExcelSerial(value);
  }
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (us) {
    return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  }
  return text;
}
