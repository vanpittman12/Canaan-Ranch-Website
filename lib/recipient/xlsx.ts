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
  if (/^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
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
    return `<c r="${ref}"><v>${value}</v></c>`;
  }
  const text = escapeFormula(String(value));
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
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
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="2"><xf/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>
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
  const letters = ref.replace(/[0-9]/g, "");
  let n = 0;
  for (const char of letters) {
    n = n * 26 + (char.charCodeAt(0) - 64);
  }
  return n - 1;
}

export type ReadSheet = {
  name: string;
  rows: Array<Array<string | number | null>>;
  merges: string[];
};

export function readXlsx(bytes: Uint8Array): ReadSheet[] {
  const files = unzipSync(bytes);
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
    const rows: Array<Array<string | number | null>> = [];
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: Array<string | number | null> = [];
      for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1];
        const body = cellMatch[2];
        const ref = /r="([^"]+)"/.exec(attrs)?.[1] ?? "A1";
        const index = colIndex(ref);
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
      rows.push(cells);
    }
    sheets.push({ name, rows, merges });
  }
  return sheets;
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
