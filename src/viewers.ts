import { invoke } from '@tauri-apps/api/core';

export const ROW = 28;
export const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};
export function action(text: string, run: () => void, label = text) {
  const button = node('button', '', text);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.addEventListener('click', run);
  return button;
}

export type Scope = { id: number; revision: number };
export type Metadata = { format: import('./editor').Format; units: number; columns: number; delimiter: string | null; bytes: number; elapsed: number; error: string | null };
export type ViewHandle = { refresh: () => void; close: () => void };

function report(host: HTMLElement, error: unknown) {
  host.dispatchEvent(new CustomEvent('viewer-error', { bubbles: true, detail: String(error) }));
}

function keepVisible(view: HTMLElement, index: number, header = 0) {
  const top = view.scrollTop;
  const height = view.clientHeight - header;
  if (index * ROW < top) view.scrollTop = index * ROW;
  if ((index + 1) * ROW > top + height) view.scrollTop = (index + 1) * ROW - height;
}

export function virtualRows<T>(
  host: HTMLElement, count: () => number,
  fetch: (start: number, count: number) => Promise<T[]>,
  render: (row: T, index: number) => HTMLElement,
): ViewHandle {
  const canvas = node('div', 'row-canvas');
  host.replaceChildren(canvas);
  let frame = 0;
  let request = 0;
  let closed = false;
  let lastStart = -1;
  let lastEnd = -1;
  const refresh = (force = true) => {
    if (closed) return;
    if (force) { lastStart = -1; request++; }
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const total = count();
      const start = Math.max(0, Math.min(total, Math.floor(host.scrollTop / ROW) - 8));
      const end = Math.min(total, Math.ceil((host.scrollTop + host.clientHeight) / ROW) + 8);
      canvas.style.height = `${total * ROW}px`;
      if (lastStart === start && lastEnd === end) return;
      lastStart = start;
      lastEnd = end;
      const ticket = ++request;
      void fetch(start, Math.max(0, end - start)).then(rows => {
        if (closed || ticket !== request) return;
        canvas.replaceChildren(...rows.map((row, i) => {
          const element = render(row, start + i);
          element.style.transform = `translate3d(0,${(start + i) * ROW}px,0)`;
          return element;
        }));
      }).catch(error => { if (!closed && ticket === request) report(host, error); });
    });
  };
  const scroll = () => refresh(false);
  host.addEventListener('scroll', scroll, { passive: true });
  const resize = new ResizeObserver(scroll);
  resize.observe(host);
  refresh();
  return { refresh, close: () => {
    closed = true;
    cancelAnimationFrame(frame);
    resize.disconnect();
    host.removeEventListener('scroll', scroll);
    canvas.remove();
  } };
}

type TreeRow = {
  id: number; depth: number; key: string; valuePreview: string; childCount: number;
  isExpanded: boolean; parentIndex: number | null; offset: number;
};

export function treeViewer(host: HTMLElement, scope: Scope, info: Metadata, sync: (offset: number, focus?: boolean) => void, changed: () => void): ViewHandle {
  host.setAttribute('role', 'tree');
  host.setAttribute('aria-label', 'Document structure');
  host.tabIndex = 0;
  let selected = 0;
  let busy = false;
  let closed = false;
  const cache = new Map<number, TreeRow>();
  const elements = new Map<number, HTMLElement>();
  const select = (index: number) => {
    elements.get(selected)?.setAttribute('aria-selected', 'false');
    selected = Math.max(0, Math.min(info.units - 1, index));
    const element = elements.get(selected);
    if (element?.isConnected) {
      element.setAttribute('aria-selected', 'true');
      host.setAttribute('aria-activedescendant', element.id);
      const row = cache.get(selected);
      if (row) sync(row.offset);
    }
    keepVisible(host, selected);
  };
  const toggle = async (index: number) => {
    if (busy) return;
    busy = true;
    try {
      const count = await invoke<number>('tree_toggle', { ...scope, index });
      if (closed) return;
      info.units = count;
      view.refresh();
      changed();
    } catch (error) { if (!closed) report(host, error); }
    finally { busy = false; }
  };
  const onKey = (event: KeyboardEvent) => {
    const current = cache.get(selected);
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (busy) return;
    if (event.key === 'ArrowDown') select(selected + 1);
    if (event.key === 'ArrowUp') select(selected - 1);
    if (event.key === 'Home') select(0);
    if (event.key === 'End') select(info.units - 1);
    if (!current) return;
    if (event.key === 'ArrowRight' && current.childCount) {
      if (current.isExpanded) select(selected + 1);
      else void toggle(selected);
    }
    if (event.key === 'ArrowLeft') {
      if (current.isExpanded) void toggle(selected);
      else if (current.parentIndex !== null) select(current.parentIndex);
    }
    if (event.key === 'Enter') sync(current.offset, true);
    if (event.key === ' ' && current.childCount) void toggle(selected);
  };
  host.addEventListener('keydown', onKey);
  const view = virtualRows<TreeRow>(host, () => info.units, (start, count) => invoke('tree_slice', { ...scope, start, count }), (item, index) => {
    if (cache.size >= 512) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) { cache.delete(oldest); elements.delete(oldest); }
    }
    cache.set(index, item);
    const row = node('div', 'tree-row');
    elements.set(index, row);
    row.id = `tree-${scope.id}-${item.id}`;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(item.depth + 1));
    row.setAttribute('aria-selected', String(index === selected));
    if (index === selected) {
      host.setAttribute('aria-activedescendant', row.id);
      sync(item.offset);
    }
    if (item.childCount) row.setAttribute('aria-expanded', String(item.isExpanded));
    row.style.setProperty('--depth', String(item.depth));
    const caret = node('span', 'tree-caret', item.childCount ? (item.isExpanded ? '▾' : '▸') : '·');
    caret.setAttribute('aria-hidden', 'true');
    const key = node('span', item.key.startsWith('@') ? 'tree-attribute' : 'tree-key', item.key);
    row.append(caret, key);
    if (item.childCount) row.append(node('span', 'muted', `{${item.childCount}}`));
    if (item.valuePreview) row.append(node('span', 'tree-value', item.valuePreview));
    row.addEventListener('click', event => {
      host.focus({ preventScroll: true });
      select(index);
      if (event.target === caret && item.childCount) void toggle(index);
    });
    row.addEventListener('dblclick', event => {
      if (event.target === caret) return;
      if (item.childCount) void toggle(index);
      else sync(item.offset, true);
    });
    return row;
  });
  return { refresh: view.refresh, close() { closed = true; view.close(); cache.clear(); elements.clear(); host.removeEventListener('keydown', onKey); } };
}

type Cell = { row: number; col: number };
function letter(index: number) {
  let label = '';
  for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) {
    label = String.fromCharCode(65 + (i - 1) % 26) + label;
  }
  return label;
}

export function csvViewer(host: HTMLElement, toolbar: HTMLElement, scope: Scope, info: Metadata, delimiterChanged: (value: number | null) => void): ViewHandle {
  const gutter = 48;
  const defaultWidth = 136;
  const widths: number[] = [];
  let active: Cell = { row: 0, col: 0 };
  let anchor = active;
  let column = false;
  let whole = false;
  let closed = false;
  let frame = 0;
  let request = 0;
  let layoutKey = '';
  let lastRows: string[][] = [];
  const sheet = node('div', 'csv-sheet');
  const headers = node('div', 'csv-headers');
  const body = node('div', 'csv-body');
  sheet.append(headers, body);
  host.replaceChildren(sheet);
  host.tabIndex = 0;
  host.setAttribute('role', 'grid');
  host.setAttribute('aria-label', 'CSV table');
  host.setAttribute('aria-rowcount', String(info.units + 1));
  host.setAttribute('aria-colcount', String(info.columns + 1));

  const width = (col: number) => widths[col] ?? defaultWidth;
  const offsets = [gutter];
  const updateOffsets = (start = 0) => {
    for (let col = start; col < info.columns; col++) offsets[col + 1] = offsets[col] + width(col);
    sheet.style.width = `${offsets[info.columns]}px`;
    sheet.style.height = `${(info.units + 1) * ROW}px`;
  };
  updateOffsets();
  const bounds = (): { rows: [number, number]; columns: [number, number] } => ({
    rows: whole || column ? [0, info.units] : [Math.min(anchor.row, active.row), Math.min(info.units, Math.max(anchor.row, active.row) + 1)],
    columns: whole ? [0, info.columns] : [Math.min(anchor.col, active.col), Math.min(info.columns, Math.max(anchor.col, active.col) + 1)],
  });
  const copy = async () => {
    await invoke<string>('csv_export', { ...scope, ...bounds(), output: 'clipboard' });
    if (!closed) host.dispatchEvent(new CustomEvent('viewer-status', { bubbles: true, detail: 'copied' }));
  };
  const delimiter = node('select');
  delimiter.setAttribute('aria-label', 'CSV delimiter');
  for (const [value, label] of [['', 'Auto delimiter'], [';', 'Semicolon ;'], [',', 'Comma ,'], ['\t', 'Tab'], ['|', 'Pipe |']]) {
    const option = node('option', '', label);
    option.value = value;
    delimiter.append(option);
  }
  delimiter.value = info.delimiter ?? '';
  delimiter.addEventListener('change', () => delimiterChanged(delimiter.value ? delimiter.value.charCodeAt(0) : null));
  toolbar.append(delimiter, action('Copy', () => { void copy().catch(error => report(host, error)); }));

  const ensure = () => {
    keepVisible(host, active.row, ROW);
    const start = offsets[active.col];
    const end = offsets[active.col + 1];
    if (start < host.scrollLeft + gutter) host.scrollLeft = start - gutter;
    if (end > host.scrollLeft + host.clientWidth) host.scrollLeft = end - host.clientWidth;
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.ctrlKey && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      void copy().catch(error => report(host, error));
      return;
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      whole = true;
      schedule(true);
      return;
    }
    const next = { ...active };
    switch (event.key) {
      case 'ArrowDown': next.row++; break;
      case 'ArrowUp': next.row--; break;
      case 'ArrowRight': next.col++; break;
      case 'ArrowLeft': next.col--; break;
      case 'Home': next.col = 0; if (event.ctrlKey) next.row = 0; break;
      case 'End': next.col = info.columns - 1; if (event.ctrlKey) next.row = info.units - 1; break;
      case 'PageDown': next.row += Math.max(1, Math.floor(host.clientHeight / ROW) - 1); break;
      case 'PageUp': next.row -= Math.max(1, Math.floor(host.clientHeight / ROW) - 1); break;
      case ' ': if (event.ctrlKey) { event.preventDefault(); column = true; whole = false; anchor = active; schedule(true); } return;
      default: return;
    }
    event.preventDefault();
    active = { row: Math.max(0, Math.min(info.units - 1, next.row)), col: Math.max(0, Math.min(info.columns - 1, next.col)) };
    if (!event.shiftKey) anchor = active;
    column = whole = false;
    ensure();
    schedule(true);
  };
  host.addEventListener('keydown', keydown);

  const firstColumn = (position: number) => {
    let lo = 0;
    let hi = info.columns;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid + 1] <= position) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  let dragging = false;
  const schedule = (redraw = false) => {
    if (closed || dragging || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const top = Math.floor(host.scrollTop / ROW);
      const start = Math.max(0, top - 8);
      const end = Math.min(info.units, Math.max(start, top + Math.ceil(host.clientHeight / ROW) + 8));
      const first = Math.max(0, firstColumn(host.scrollLeft + gutter) - 2);
      const last = Math.min(info.columns, firstColumn(host.scrollLeft + host.clientWidth) + 3);
      const key = `${start}:${end}:${first}:${last}`;
      const display = (rows: string[][]) => {
        const { rows: selectedRows, columns: selectedCols } = bounds();
        const columnsStyle = ['48px', ...Array.from({ length: last - first }, (_, i) => `var(--col-w-${i + first},${width(i + first)}px)`)].join(' ');
        const corner = action('↖', () => { whole = true; schedule(true); }, 'Select entire table');
        corner.className = 'csv-index csv-corner';
        const header = node('div', 'csv-grid-row');
        header.style.gridTemplateColumns = columnsStyle;
        header.setAttribute('role', 'row');
        header.append(corner);
        for (let col = first; col < last; col++) {
          const cell = node('div', 'csv-col', letter(col));
          cell.setAttribute('role', 'columnheader');
          cell.setAttribute('aria-colindex', String(col + 2));
          if ((column || whole) && col >= selectedCols[0] && col < selectedCols[1]) cell.classList.add('picked');
          cell.addEventListener('click', () => {
            host.focus({ preventScroll: true });
            active = { ...active, col }; anchor = active; column = true; whole = false;
            schedule(true);
          });
          const handle = node('span', 'csv-resize');
          handle.title = `Resize column ${letter(col)}`;
          handle.addEventListener('click', event => event.stopPropagation());
          handle.addEventListener('pointerdown', event => {
            event.preventDefault();
            event.stopPropagation();
            const x = event.clientX;
            const initial = width(col);
            dragging = true;
            handle.setPointerCapture(event.pointerId);
            handle.onpointermove = move => {
              widths[col] = Math.max(58, initial + move.clientX - x);
              sheet.style.setProperty(`--col-w-${col}`, `${widths[col]}px`);
            };
            const finish = () => {
              dragging = false;
              handle.onpointermove = null;
              updateOffsets(col);
              schedule(true);
            };
            handle.onpointerup = finish;
            handle.onpointercancel = finish;
          });
          cell.append(handle);
          header.append(cell);
        }
        const left = offsets[first] - gutter;
        header.style.transform = `translate3d(${left}px,0,0)`;
        corner.style.transform = `translate3d(${host.scrollLeft - left}px,0,0)`;
        headers.replaceChildren(header);
        body.replaceChildren(...rows.map((cells, i) => {
          const row = i + start;
          const line = node('div', 'csv-grid-row');
          line.setAttribute('role', 'row');
          line.setAttribute('aria-rowindex', String(row + 2));
          line.style.gridTemplateColumns = columnsStyle;
          line.style.transform = `translate3d(${left}px,${row * ROW}px,0)`;
          const index = node('span', 'csv-index', String(row + 1));
          index.style.transform = `translate3d(${host.scrollLeft - left}px,0,0)`;
          index.setAttribute('role', 'rowheader');
          line.append(index);
          cells.forEach((value, j) => {
            const col = first + j;
            const cell = node('span', 'csv-cell', value);
            cell.id = `csv-${scope.id}-${row}-${col}`;
            cell.setAttribute('role', 'gridcell');
            cell.setAttribute('aria-colindex', String(col + 2));
            const selected = row >= selectedRows[0] && row < selectedRows[1] && col >= selectedCols[0] && col < selectedCols[1];
            if (selected) { cell.classList.add('picked'); cell.setAttribute('aria-selected', 'true'); }
            if (active.row === row && active.col === col) {
              cell.classList.add('current');
              host.setAttribute('aria-activedescendant', cell.id);
            }
            cell.title = value;
            cell.addEventListener('click', event => {
              host.focus({ preventScroll: true });
              active = { row, col };
              if (!event.shiftKey) anchor = active;
              whole = column = false;
              schedule(true);
            });
            line.append(cell);
          });
          return line;
        }));
      };
      if (layoutKey === key) { if (redraw) display(lastRows); return; }
      layoutKey = key;
      lastRows = [];
      const ticket = ++request;
      void invoke<string[][]>('csv_slice', { ...scope, rows: [start, end], columns: [first, last] }).then(rows => {
        if (closed || dragging || ticket !== request) return;
        lastRows = rows;
        display(rows);
      }).catch(error => { if (!closed && ticket === request) report(host, error); });
    });
  };
  const scroll = () => {
    const first = Math.max(0, firstColumn(host.scrollLeft + gutter) - 2);
    const x = host.scrollLeft - (offsets[first] - gutter);
    for (const index of sheet.querySelectorAll<HTMLElement>('.csv-index')) index.style.transform = `translate3d(${x}px,0,0)`;
    schedule();
  };
  host.addEventListener('scroll', scroll, { passive: true });
  const resized = new ResizeObserver(() => schedule());
  resized.observe(host);
  schedule();
  return { refresh: () => schedule(true), close() {
    closed = true;
    cancelAnimationFrame(frame);
    resized.disconnect();
    host.removeEventListener('scroll', scroll);
    host.removeEventListener('keydown', keydown);
    sheet.remove();
  } };
}

export type DiffMeta = { rows: number; changes: number; elapsed: number };
type DiffLine = { number: number; parts: { text: string; emphasis: boolean }[] };
type DiffRow = { left: DiffLine | null; right: DiffLine | null; change: number | null; hidden: number };

export function diffViewer(host: HTMLElement, toolbar: HTMLElement, id: number, initial: DiffMeta): ViewHandle {
  let collapsed = true;
  let meta = initial;
  let current = -1;
  let closed = false;
  const total = node('span', 'diff-count', `${initial.changes} change${initial.changes === 1 ? '' : 's'}`);
  let serial = 0;
  const goto = async () => {
    const token = ++serial;
    const position = await invoke<number>('diff_change', { id, collapsed, index: current });
    if (closed || token !== serial) return;
    host.scrollTop = Math.max(0, position * ROW - host.clientHeight / 3);
    view.refresh();
  };
  const step = (direction: number) => {
    const count = meta.changes;
    if (!count) return;
    current = (Math.max(current, -Number(direction > 0)) + direction + count) % count;
    void goto().catch(error => { if (!closed) report(host, error); });
  };
  const prev = action('↑', () => step(-1), 'Previous change');
  const next = action('↓', () => step(1), 'Next change');
  prev.title = 'Previous change';
  next.title = 'Next change';
  prev.disabled = next.disabled = !initial.changes;
  const collapse = node('input');
  collapse.type = 'checkbox';
  collapse.checked = true;
  const label = node('label', 'toggle');
  label.append(collapse, 'Collapse unchanged');
  toolbar.append(total, prev, next, label);
  collapse.addEventListener('change', () => {
    const value = collapse.checked;
    serial++;
    void invoke<DiffMeta>('diff_metadata', { id, collapsed: value }).then(info => {
      if (closed || collapse.checked !== value) return;
      collapsed = value;
      meta = info;
      if (current >= 0) return goto();
      host.scrollTop = 0;
      view.refresh();
    }).catch(error => { if (!closed) report(host, error); });
  });
  const view = virtualRows<DiffRow>(host, () => meta.rows, (start, count) => invoke('diff_slice', { id, collapsed, start, count }), row => {
    const element = node('div', 'diff-row');
    if (row.hidden) {
      element.classList.add('diff-hidden');
      element.textContent = `${row.hidden.toLocaleString()} unchanged lines`;
      return element;
    }
    if (row.change !== null && row.change === current) element.classList.add('diff-current');
    for (const [side, line] of [['left', row.left], ['right', row.right]] as const) {
      const cell = node('div', `diff-cell ${side}${row.change === null ? '' : ' changed'}${line ? '' : ' diff-empty'}`);
      if (line) {
        cell.append(node('span', 'diff-number', String(line.number)));
        const content = node('span', 'diff-text');
        content.append(...line.parts.map(part => node('span', part.emphasis ? 'diff-emphasis' : '', part.text)));
        cell.append(content);
      }
      element.append(cell);
    }
    return element;
  });
  return { refresh: view.refresh, close() { closed = true; view.close(); } };
}
