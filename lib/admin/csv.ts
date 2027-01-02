export function csvCell(value: string | number | null | undefined) {
  const raw = value == null ? "" : String(value);
  const dangerous =
    /^[\t\r]/.test(raw) || /^[\s]*[=+\-@]/.test(raw);
  const escaped = dangerous ? `'${raw}` : raw;
  if (/[",\n\r]/.test(escaped)) {
    return `"${escaped.replace(/"/g, '""')}"`;
  }
  return escaped;
}

export function toCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function csvResponse(filename: string, body: string) {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

export function inDateRange(iso: string | null | undefined, from: string | null, to: string | null) {
  if (!iso) {
    return !from && !to;
  }
  const day = iso.slice(0, 10);
  if (from && day < from) {
    return false;
  }
  if (to && day > to) {
    return false;
  }
  return true;
}
