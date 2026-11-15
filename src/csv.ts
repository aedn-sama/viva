import type { Result } from "./documentFormats";

export type CsvDelimiter = "," | ";" | "|" | "\t";
export type CellPosition = { row: number; column: number };
export type CsvSelection = { anchor: CellPosition; focus: CellPosition };
export type CsvTable = { rows: string[][]; columnCount: number };

export function isCsvDelimiter(value: unknown): value is CsvDelimiter {
  return value === "," || value === ";" || value === "|" || value === "\t";
}

export function parseCsv(text: string, delimiter: CsvDelimiter): Result<CsvTable> {
  const source = text.replace(/^\uFEFF/, "");
  if (!source) return { ok: true, value: { rows: [], columnCount: 0 } };
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  let columnCount = 0;
  function finishRow() {
    row.push(field);
    columnCount = Math.max(columnCount, row.length);
    rows.push(row);
    row = [];
    field = "";
    closed = false;
  }
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') { field += '"'; index++; }
        else { quoted = false; closed = true; }
      } else field += character;
    } else if (character === delimiter) {
      row.push(field); field = ""; closed = false;
    } else if (character === "\r" || character === "\n") {
      if (character === "\r" && source[index + 1] === "\n") index++;
      finishRow();
    } else if (character === '"' && !field && !closed) quoted = true;
    else {
      if (closed || character === '"') return { ok: false, error: `Invalid CSV at character ${index + 1}` };
      field += character;
    }
  }
  if (quoted) return { ok: false, error: "Unterminated quoted field" };
  if (field || row.length || !/[\r\n]$/.test(source)) finishRow();
  return { ok: true, value: { rows, columnCount } };
}

export function detectCsvDelimiter(text: string): CsvDelimiter {
  let detected: CsvDelimiter = ",";
  let bestConsistency = 0;
  let bestColumnCount = 1;
  for (const delimiter of [",", ";", "\t", "|"] as const) {
    const parsed = parseCsv(text, delimiter);
    if (!parsed.ok) continue;
    const widths = new Map<number, number>();
    let recordCount = 0;
    for (const row of parsed.value.rows) {
      if (row.length === 1 && !row[0].trim()) continue;
      recordCount++;
      widths.set(row.length, (widths.get(row.length) ?? 0) + 1);
    }
    for (const [columnCount, count] of widths) {
      if (columnCount < 2) continue;
      const consistency = count / recordCount;
      if (consistency > bestConsistency || (consistency === bestConsistency && columnCount > bestColumnCount)) {
        detected = delimiter;
        bestConsistency = consistency;
        bestColumnCount = columnCount;
      }
    }
  }
  return detected;
}

export function selectionBounds(selection: CsvSelection) {
  return {
    top: Math.min(selection.anchor.row, selection.focus.row),
    bottom: Math.max(selection.anchor.row, selection.focus.row),
    left: Math.min(selection.anchor.column, selection.focus.column),
    right: Math.max(selection.anchor.column, selection.focus.column),
  };
}

export function serializeSelection(table: CsvTable, selection: CsvSelection): string {
  const { top, bottom, left, right } = selectionBounds(selection);
  if (!table.rows.length || top >= table.rows.length || left >= table.columnCount) return "";
  if (top === bottom && left === right) return table.rows[top]?.[left] ?? "";
  const lines: string[] = [];
  for (let row = Math.max(0, top); row <= Math.min(bottom, table.rows.length - 1); row++) {
    const cells: string[] = [];
    for (let column = Math.max(0, left); column <= Math.min(right, table.columnCount - 1); column++) {
      const value = table.rows[row][column] ?? "";
      cells.push(/["\t\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\r\n");
}

export function columnLabel(index: number): string {
  let label = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) label = String.fromCharCode(65 + (value - 1) % 26) + label;
  return label;
}
