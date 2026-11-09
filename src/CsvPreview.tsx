import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { columnLabel, selectionBounds, serializeSelection, type CellPosition, type CsvSelection, type CsvTable } from "./csv";

type CsvPreviewProps = {
  table: CsvTable;
  selection: CsvSelection | null;
  onSelection: (selection: CsvSelection | null) => void;
  container: RefObject<HTMLDivElement | null>;
  scrollTop: number;
  scrollLeft: number;
  height: number;
  width: number;
  query: string;
  activeMatch: number;
  onMatchCount: (count: number) => void;
  onMessage: (message: string) => void;
};
const ROW_HEIGHT = 28;
const MIN_COLUMN_WIDTH = 48;
const MAX_AUTO_WIDTH = 480;
const GUTTER = 48;

function fitColumnWidths(table: CsvTable): number[] {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("Cannot measure CSV column widths");
  context.font = "500 10px 'JetBrains Mono', monospace";
  const widths = Array.from({ length: table.columnCount }, (_, column) => Math.max(MIN_COLUMN_WIDTH, Math.ceil(context.measureText(columnLabel(column)).width) + 19));
  context.font = "12px 'JetBrains Mono', monospace";
  for (const row of table.rows) {
    row.forEach((value, column) => {
      if (widths[column] >= MAX_AUTO_WIDTH) return;
      const textWidth = context.measureText(value.replace(/[\t\r\n\f ]+/g, " ")).width;
      widths[column] = Math.min(MAX_AUTO_WIDTH, Math.max(widths[column], Math.ceil(textWidth) + 19));
    });
  }
  return widths;
}

function columnAt(offsets: number[], position: number): number {
  let left = 0;
  let right = offsets.length - 2;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (offsets[middle + 1] <= position) left = middle + 1;
    else right = middle;
  }
  return left;
}

export function CsvPreview({ table, selection, onSelection, container, scrollTop, scrollLeft, height, width, query, activeMatch, onMatchCount, onMessage }: CsvPreviewProps) {
  const drag = useRef<{ anchor: CellPosition; x: number; y: number; columns: boolean; pointerId: number } | null>(null);
  const resize = useRef<{ column: number; x: number; width: number; pointerId: number; handle: HTMLElement } | null>(null);
  const [fontsReady, setFontsReady] = useState(() => document.fonts.status === "loaded");
  const [resized, setResized] = useState<{ table: CsvTable; widths: Record<number, number> }>({ table, widths: {} });
  if (resized.table !== table) setResized({ table, widths: {} });
  const fittedWidths = useMemo(() => fitColumnWidths(table), [table, fontsReady]);
  const columnWidths = useMemo(() => fittedWidths.map((fitted, column) => resized.table === table ? resized.widths[column] ?? fitted : fitted), [table, fittedWidths, resized]);
  const offsets = useMemo(() => {
    const positions = [0];
    for (const columnWidth of columnWidths) positions.push(positions[positions.length - 1] + columnWidth);
    return positions;
  }, [columnWidths]);
  const totalWidth = offsets[table.columnCount];
  const frame = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const previousSearch = useRef({ query, activeMatch });
  const start = Math.min(table.rows.length, Math.max(0, Math.floor((scrollTop - ROW_HEIGHT) / ROW_HEIGHT) - 6));
  const end = Math.min(table.rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + 6);
  const firstColumn = Math.max(0, columnAt(offsets, scrollLeft) - 2);
  const lastColumn = Math.min(table.columnCount, columnAt(offsets, scrollLeft + width - GUTTER) + 3);
  const columns = Array.from({ length: Math.max(0, lastColumn - firstColumn) }, (_, offset) => firstColumn + offset);
  const bounds = selection ? selectionBounds(selection) : null;
  const hits = useMemo(() => {
    const matches: CellPosition[] = [];
    if (query) table.rows.forEach((row, rowIndex) => row.forEach((value, column) => {
      if (value.toLowerCase().includes(query.toLowerCase())) matches.push({ row: rowIndex, column });
    }));
    return matches;
  }, [table, query]);
  const active = hits[activeMatch];

  useEffect(() => {
    let mounted = true;
    void document.fonts.ready.then(() => { if (mounted) setFontsReady(true); });
    return () => { mounted = false; };
  }, []);
  useEffect(() => { onMatchCount(hits.length); }, [hits, onMatchCount]);
  useEffect(() => {
    const element = container.current;
    const hit = hits[activeMatch];
    const changed = previousSearch.current.query !== query || previousSearch.current.activeMatch !== activeMatch;
    previousSearch.current = { query, activeMatch };
    if (!element || !hit || !changed) return;
    element.scrollTop = Math.max(0, hit.row * ROW_HEIGHT - element.clientHeight / 2);
    element.scrollLeft = Math.max(0, GUTTER + offsets[hit.column] - element.clientWidth / 2);
  }, [hits, query, activeMatch, container, offsets]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); drag.current = null; resize.current = null; }, []);

  function resizeColumn(column: number, columnWidth: number) {
    setResized((previous) => ({ table, widths: { ...(previous.table === table ? previous.widths : {}), [column]: Math.max(MIN_COLUMN_WIDTH, columnWidth) } }));
  }

  function position(x: number, y: number): CellPosition {
    const element = container.current;
    if (!element) return { row: 0, column: 0 };
    const rect = element.getBoundingClientRect();
    return {
      row: Math.max(0, Math.min(table.rows.length - 1, Math.floor((y - rect.top + element.scrollTop - ROW_HEIGHT) / ROW_HEIGHT))),
      column: columnAt(offsets, x - rect.left + element.scrollLeft - GUTTER),
    };
  }

  function extend() {
    const current = drag.current;
    if (!current) return;
    const focus = position(current.x, current.y);
    onSelection({ anchor: current.anchor, focus: current.columns ? { row: table.rows.length - 1, column: focus.column } : focus });
  }

  function autoscroll() {
    const element = container.current;
    const current = drag.current;
    if (!element || !current) return;
    const rect = element.getBoundingClientRect();
    const dx = current.x < rect.left + GUTTER + 20 ? -16 : current.x > rect.right - 20 ? 16 : 0;
    const dy = current.y < rect.top + ROW_HEIGHT + 20 ? -12 : current.y > rect.bottom - 20 ? 12 : 0;
    if (dx || dy) { element.scrollTop += dy; element.scrollLeft += dx; extend(); }
    frame.current = requestAnimationFrame(autoscroll);
  }

  function finishDrag() {
    const current = resize.current ?? drag.current;
    const owner = resize.current?.handle ?? root.current;
    drag.current = null;
    resize.current = null;
    cancelAnimationFrame(frame.current);
    if (current && owner?.hasPointerCapture(current.pointerId)) owner.releasePointerCapture(current.pointerId);
  }

  async function copy() {
    if (!selection) return;
    try { await navigator.clipboard.writeText(serializeSelection(table, selection)); onMessage("copied"); }
    catch { onMessage("copy failed"); }
  }

  if (!table.rows.length) return <div className="empty-state">No data</div>;

  return <div ref={root} className="csv-preview" tabIndex={0} aria-label="CSV selection" onCopy={(event) => {
    if (!selection) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", serializeSelection(table, selection));
    onMessage("copied");
  }} onKeyDown={(event) => {
    if (event.target instanceof Element && event.target.closest("[data-csv-resize]")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault(); onSelection({ anchor: { row: 0, column: 0 }, focus: { row: table.rows.length - 1, column: table.columnCount - 1 } }); return;
    }
    if (event.key === "Escape") { finishDrag(); onSelection(null); return; }
    if (!selection || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const focus = { row: Math.max(0, Math.min(table.rows.length - 1, selection.focus.row + (event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0))), column: Math.max(0, Math.min(table.columnCount - 1, selection.focus.column + (event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0))) };
    onSelection({ anchor: event.shiftKey ? selection.anchor : focus, focus });
    const element = container.current;
    if (element) {
      const top = (focus.row + 1) * ROW_HEIGHT;
      const left = GUTTER + offsets[focus.column];
      if (top < element.scrollTop + ROW_HEIGHT) element.scrollTop = top - ROW_HEIGHT;
      if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + ROW_HEIGHT - element.clientHeight;
      if (left < element.scrollLeft + GUTTER) element.scrollLeft = left - GUTTER;
      if (left + columnWidths[focus.column] > element.scrollLeft + element.clientWidth) element.scrollLeft = left + columnWidths[focus.column] - element.clientWidth;
    }
  }} onPointerDown={(event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const cell = event.target.closest<HTMLElement>("[data-csv-column]");
    if (!cell) return;
    event.preventDefault();
    const column = Number(cell.dataset.csvColumn);
    const handle = event.target.closest<HTMLElement>("[data-csv-resize]");
    if (handle) {
      handle.focus({ preventScroll: true });
      resize.current = { column, x: event.clientX, width: columnWidths[column], pointerId: event.pointerId, handle };
      handle.setPointerCapture(event.pointerId);
      return;
    }
    event.currentTarget.focus({ preventScroll: true });
    const wholeColumn = cell.dataset.csvRow === undefined;
    const clicked = { row: wholeColumn ? 0 : Number(cell.dataset.csvRow), column };
    const anchor = event.shiftKey && selection ? { row: wholeColumn ? 0 : selection.anchor.row, column: selection.anchor.column } : clicked;
    onSelection({ anchor, focus: wholeColumn ? { row: table.rows.length - 1, column } : clicked });
    drag.current = { anchor, x: event.clientX, y: event.clientY, columns: wholeColumn, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
    frame.current = requestAnimationFrame(autoscroll);
  }} onPointerMove={(event) => {
    if (resize.current) {
      const current = resize.current;
      resizeColumn(current.column, current.width + event.clientX - current.x);
      return;
    }
    if (!drag.current) return;
    drag.current.x = event.clientX; drag.current.y = event.clientY; extend();
  }} onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}>
    <button className="csv-copy" disabled={!selection} onClick={() => void copy()}>Copy</button>
    <table role="grid" aria-label="CSV table" aria-readonly="true" aria-rowcount={table.rows.length + 1} aria-colcount={table.columnCount} style={{ width: GUTTER + totalWidth }}>
      <thead><tr><th className="csv-row-number" />{firstColumn > 0 && <th aria-hidden="true" style={{ width: offsets[firstColumn], padding: 0, border: 0 }} />}{columns.map((column) => <th scope="col" key={column} data-csv-column={column} aria-label={`Column ${columnLabel(column)}`} className={bounds && bounds.left <= column && bounds.right >= column ? "selected" : ""} style={{ position: "relative", width: columnWidths[column] }}>{columnLabel(column)}<span role="separator" aria-label={`Resize column ${columnLabel(column)}`} aria-orientation="vertical" aria-valuemin={MIN_COLUMN_WIDTH} aria-valuenow={columnWidths[column]} tabIndex={0} data-csv-resize style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: 8, borderRight: "2px solid #37515d", cursor: "col-resize" }} onDoubleClick={() => resizeColumn(column, fittedWidths[column])} onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
        event.preventDefault();
        resizeColumn(column, event.key === "Home" ? fittedWidths[column] : columnWidths[column] + (event.key === "ArrowLeft" ? -10 : 10));
      }} /></th>)}{lastColumn < table.columnCount && <th aria-hidden="true" style={{ width: totalWidth - offsets[lastColumn], padding: 0, border: 0 }} />}</tr></thead>
      <tbody>
        {start > 0 && <tr aria-hidden="true" className="csv-spacer"><td colSpan={columns.length + 3} style={{ height: start * ROW_HEIGHT }} /></tr>}
        {Array.from({ length: Math.max(0, end - start) }, (_, offset) => {
          const row = start + offset;
          return <tr key={row} aria-rowindex={row + 2}><th className="csv-row-number" scope="row">{row + 1}</th>{firstColumn > 0 && <td aria-hidden="true" style={{ width: offsets[firstColumn], padding: 0, border: 0 }} />}{columns.map((column) => {
            const value = table.rows[row][column] ?? "";
            const selected = Boolean(bounds && row >= bounds.top && row <= bounds.bottom && column >= bounds.left && column <= bounds.right);
            const match = Boolean(query && value.toLowerCase().includes(query.toLowerCase()));
            return <td role="gridcell" aria-label={`${columnLabel(column)}${row + 1}`} aria-colindex={column + 1} aria-selected={selected} data-csv-row={row} data-csv-column={column} key={column} className={selected ? "selected" : ""} title={value} style={{ width: columnWidths[column] }}>{match ? <mark className={active?.row === row && active.column === column ? "active-search-match" : ""}>{value}</mark> : value}</td>;
          })}{lastColumn < table.columnCount && <td aria-hidden="true" style={{ width: totalWidth - offsets[lastColumn], padding: 0, border: 0 }} />}</tr>;
        })}
        {end < table.rows.length && <tr aria-hidden="true" className="csv-spacer"><td colSpan={columns.length + 3} style={{ height: (table.rows.length - end) * ROW_HEIGHT }} /></tr>}
      </tbody>
    </table>
  </div>;
}
