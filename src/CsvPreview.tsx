import { useEffect, useMemo, useRef, type RefObject } from "react";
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
const COLUMN_WIDTH = 160;
const GUTTER = 48;

export function CsvPreview({ table, selection, onSelection, container, scrollTop, scrollLeft, height, width, query, activeMatch, onMatchCount, onMessage }: CsvPreviewProps) {
  const drag = useRef<{ anchor: CellPosition; x: number; y: number; columns: boolean; pointerId: number } | null>(null);
  const frame = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const previousSearch = useRef({ query, activeMatch });
  const start = Math.min(table.rows.length, Math.max(0, Math.floor((scrollTop - ROW_HEIGHT) / ROW_HEIGHT) - 6));
  const end = Math.min(table.rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + 6);
  const firstColumn = Math.min(table.columnCount, Math.max(0, Math.floor((scrollLeft - GUTTER) / COLUMN_WIDTH) - 2));
  const lastColumn = Math.min(table.columnCount, Math.ceil((scrollLeft + width) / COLUMN_WIDTH) + 2);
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

  useEffect(() => { onMatchCount(hits.length); }, [hits, onMatchCount]);
  useEffect(() => {
    const element = container.current;
    const hit = hits[activeMatch];
    const changed = previousSearch.current.query !== query || previousSearch.current.activeMatch !== activeMatch;
    previousSearch.current = { query, activeMatch };
    if (!element || !hit || !changed) return;
    element.scrollTop = Math.max(0, hit.row * ROW_HEIGHT - element.clientHeight / 2);
    element.scrollLeft = Math.max(0, hit.column * COLUMN_WIDTH - element.clientWidth / 2);
  }, [hits, query, activeMatch, container]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); drag.current = null; }, []);

  function position(x: number, y: number): CellPosition {
    const element = container.current;
    if (!element) return { row: 0, column: 0 };
    const rect = element.getBoundingClientRect();
    return {
      row: Math.max(0, Math.min(table.rows.length - 1, Math.floor((y - rect.top + element.scrollTop - ROW_HEIGHT) / ROW_HEIGHT))),
      column: Math.max(0, Math.min(table.columnCount - 1, Math.floor((x - rect.left + element.scrollLeft - GUTTER) / COLUMN_WIDTH))),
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
    const current = drag.current;
    drag.current = null;
    cancelAnimationFrame(frame.current);
    if (current && root.current?.hasPointerCapture(current.pointerId)) root.current.releasePointerCapture(current.pointerId);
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
      const left = GUTTER + focus.column * COLUMN_WIDTH;
      if (top < element.scrollTop + ROW_HEIGHT) element.scrollTop = top - ROW_HEIGHT;
      if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + ROW_HEIGHT - element.clientHeight;
      if (left < element.scrollLeft + GUTTER) element.scrollLeft = left - GUTTER;
      if (left + COLUMN_WIDTH > element.scrollLeft + element.clientWidth) element.scrollLeft = left + COLUMN_WIDTH - element.clientWidth;
    }
  }} onPointerDown={(event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const cell = event.target.closest<HTMLElement>("[data-csv-column]");
    if (!cell) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const column = Number(cell.dataset.csvColumn);
    const wholeColumn = cell.dataset.csvRow === undefined;
    const clicked = { row: wholeColumn ? 0 : Number(cell.dataset.csvRow), column };
    const anchor = event.shiftKey && selection ? { row: wholeColumn ? 0 : selection.anchor.row, column: selection.anchor.column } : clicked;
    onSelection({ anchor, focus: wholeColumn ? { row: table.rows.length - 1, column } : clicked });
    drag.current = { anchor, x: event.clientX, y: event.clientY, columns: wholeColumn, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
    frame.current = requestAnimationFrame(autoscroll);
  }} onPointerMove={(event) => {
    if (!drag.current) return;
    drag.current.x = event.clientX; drag.current.y = event.clientY; extend();
  }} onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}>
    <button className="csv-copy" disabled={!selection} onClick={() => void copy()}>Copy</button>
    <table role="grid" aria-label="CSV table" aria-readonly="true" aria-rowcount={table.rows.length + 1} aria-colcount={table.columnCount} style={{ width: GUTTER + table.columnCount * COLUMN_WIDTH }}>
      <thead><tr><th className="csv-row-number" />{firstColumn > 0 && <th aria-hidden="true" style={{ width: firstColumn * COLUMN_WIDTH }} />}{columns.map((column) => <th scope="col" key={column} data-csv-column={column} aria-label={`Column ${columnLabel(column)}`} className={bounds && bounds.left <= column && bounds.right >= column ? "selected" : ""} style={{ width: COLUMN_WIDTH }}>{columnLabel(column)}</th>)}{lastColumn < table.columnCount && <th aria-hidden="true" style={{ width: (table.columnCount - lastColumn) * COLUMN_WIDTH }} />}</tr></thead>
      <tbody>
        {start > 0 && <tr aria-hidden="true" className="csv-spacer"><td colSpan={columns.length + 3} style={{ height: start * ROW_HEIGHT }} /></tr>}
        {Array.from({ length: Math.max(0, end - start) }, (_, offset) => {
          const row = start + offset;
          return <tr key={row} aria-rowindex={row + 2}><th className="csv-row-number" scope="row">{row + 1}</th>{firstColumn > 0 && <td aria-hidden="true" style={{ width: firstColumn * COLUMN_WIDTH }} />}{columns.map((column) => {
            const value = table.rows[row][column] ?? "";
            const selected = Boolean(bounds && row >= bounds.top && row <= bounds.bottom && column >= bounds.left && column <= bounds.right);
            const match = Boolean(query && value.toLowerCase().includes(query.toLowerCase()));
            return <td role="gridcell" aria-label={`${columnLabel(column)}${row + 1}`} aria-colindex={column + 1} aria-selected={selected} data-csv-row={row} data-csv-column={column} key={column} className={selected ? "selected" : ""} title={value} style={{ width: COLUMN_WIDTH }}>{match ? <mark className={active?.row === row && active.column === column ? "active-search-match" : ""}>{value}</mark> : value}</td>;
          })}{lastColumn < table.columnCount && <td aria-hidden="true" style={{ width: (table.columnCount - lastColumn) * COLUMN_WIDTH }} />}</tr>;
        })}
        {end < table.rows.length && <tr aria-hidden="true" className="csv-spacer"><td colSpan={columns.length + 3} style={{ height: (table.rows.length - end) * ROW_HEIGHT }} /></tr>}
      </tbody>
    </table>
  </div>;
}
