import { invoke } from '@tauri-apps/api/core';
import { logLevels, parseLog, type LogEntry } from './logs';
import { action, node, ROW, virtualRows, type ViewHandle } from './viewers';

export function logViewer(host: HTMLElement, source: string): ViewHandle {
  const panel = node('section', 'log-view');
  const controls = node('div', 'log-controls');
  const filters = node('div', 'log-filters');
  const toggles = node('div', 'log-levels');
  toggles.setAttribute('role', 'group');
  toggles.setAttribute('aria-label', 'Log levels');
  const query = node('input');
  query.type = 'search';
  query.placeholder = 'Search log entries';
  query.setAttribute('aria-label', 'Search log summaries and structured data');
  const regex = node('input');
  regex.type = 'checkbox';
  const regexLabel = node('label', 'toggle');
  regexLabel.append(regex, ' Regex');
  const bySource = node('select');
  bySource.setAttribute('aria-label', 'Filter by source');
  bySource.append(new Option('All sources', ''));
  const byTopic = node('select');
  byTopic.setAttribute('aria-label', 'Filter by topic');
  byTopic.append(new Option('All topics', ''));
  const status = node('output', 'log-count');
  status.setAttribute('aria-live', 'polite');
  const list = node('div', 'log-stream');
  list.setAttribute('aria-label', 'Log stream');
  list.tabIndex = 0;
  let keyboardIndex = 0;
  const inspector = node('section', 'log-inspector');
  inspector.setAttribute('aria-label', 'Log entry details');
  inspector.hidden = true;
  filters.append(query, regexLabel, bySource, byTopic);
  controls.append(filters, toggles, status);
  panel.append(controls, list, inspector);
  host.append(panel);

  const entries: LogEntry[] = [];
  let visible: LogEntry[] = entries;
  const enabled = new Set<string>();
  let selected: LogEntry | undefined;
  let closed = false;
  let searching = 0;
  let timer: number | undefined;
  let loading = true;
  const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  const count = () => {
    status.classList.remove('error');
    status.textContent = `${loading ? 'Reading… ' : ''}${visible.length.toLocaleString()} of ${entries.length.toLocaleString()} entries`;
  };
  const error = (cause: unknown) => {
    status.classList.add('error');
    status.textContent = String(cause);
  };
  const copy = (value: string | (() => string)) => {
    void Promise.resolve().then(() => invoke('copy_log_text', { text: typeof value === 'function' ? value() : value })).then(() => {
      if (!closed) host.dispatchEvent(new CustomEvent('viewer-status', { bubbles: true, detail: 'Copied to clipboard' }));
    }).catch(cause => { if (!closed) error(cause); });
  };
  const tree = (key: string, value: unknown, root = false): HTMLElement => {
    const row = node('div', 'log-field');
    if (value !== null && typeof value === 'object') {
      const pairs = Object.entries(value);
      const details = node('details');
      const heading = node('summary', '', `${key} ${Array.isArray(value) ? '[' : '{'}${pairs.length}${Array.isArray(value) ? ']' : '}'}`);
      const children = node('div', 'log-branches');
      let rendered = 0;
      const more = action('Show more fields', () => appendFields());
      const appendFields = () => {
        for (const [name, child] of pairs.slice(rendered, rendered + 100)) children.append(tree(name, child));
        rendered += 100;
        more.hidden = rendered >= pairs.length;
        children.append(more);
      };
      details.addEventListener('toggle', () => { if (details.open && !rendered) appendFields(); });
      details.append(heading, children);
      if (root) { details.open = true; appendFields(); }
      row.append(details);
    } else {
      row.append(node('span', 'log-value', `${key}  ${JSON.stringify(value)}`));
    }
    const button = action('Copy', () => copy(() => typeof value === 'string' ? value : JSON.stringify(value, null, 2)), `Copy ${key}`);
    row.append(button);
    return row;
  };
  const closeInspector = () => {
    selected = undefined;
    inspector.hidden = true;
    inspector.replaceChildren();
    list.focus();
    view.refresh();
  };
  function inspect(entry: LogEntry) {
    selected = entry;
    inspector.hidden = false;
    const toolbar = node('div', 'log-inspector-tools');
    const body = node('div', 'log-inspector-body');
    const formatted = action('Structured', () => show(false));
    const raw = action('Raw', () => show(true));
    const close = action('Close', closeInspector, 'Close log details');
    const data = entry.structuredData;
    function show(rawMode: boolean) {
      formatted.setAttribute('aria-pressed', String(!rawMode));
      raw.setAttribute('aria-pressed', String(rawMode));
      if (rawMode) body.replaceChildren(node('pre', '', entry.raw));
      else {
        body.replaceChildren(tree('Entry', data, true));
        if (entry.stack) {
          const stack = node('details');
          stack.open = true;
          stack.append(node('summary', '', 'Stack trace / continuation'), node('pre', '', entry.stack));
          body.append(stack);
        }
      }
    }
    toolbar.append(node('span', 'badge', `#${entry.id + 1} · ${entry.format}`), formatted, raw,
      action('Copy raw', () => copy(entry.raw)), action('Copy JSON', () => copy(() => JSON.stringify(data, null, 2))), close);
    inspector.replaceChildren(toolbar, body);
    show(false);
    formatted.focus();
    view.refresh();
  }
  const view = virtualRows(list, () => visible.length, async (start, length) => visible.slice(start, start + length), (item, index) => {
    const row = action('', () => { keyboardIndex = index; inspect(item); }, `Line ${item.id + 1}, ${item.level}, ${item.summary}`);
    row.className = 'log-row';
    row.tabIndex = -1;
    row.setAttribute('aria-expanded', String(selected === item));
    row.classList.toggle('log-current', keyboardIndex === index);
    const time = node('span', 'log-time', item.timestamp ?? '—');
    time.title = item.timestamp ?? 'No timestamp';
    const summary = node('span', 'log-summary', item.summary);
    summary.title = item.summary;
    const badges = node('span', 'log-badges');
    const labels = [item.source, ...item.badges].filter(Boolean);
    badges.title = labels.join(' · ');
    for (const label of labels) badges.append(node('span', 'badge', label));
    row.append(node('span', 'log-id', String(item.id + 1)), time, node('span', `log-level level-${item.level.toLowerCase()}`, item.level), summary, badges);
    return row;
  });
  list.addEventListener('keydown', event => {
    if (event.target !== list || !visible.length) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      inspect(visible[keyboardIndex]);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      keyboardIndex = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
        : Math.min(visible.length - 1, Math.max(0, keyboardIndex + (event.key === 'ArrowDown' ? 1 : -1)));
      const top = keyboardIndex * ROW;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (top + ROW > list.scrollTop + list.clientHeight) list.scrollTop = top + ROW - list.clientHeight;
      view.refresh();
    }
  });
  inspector.addEventListener('keydown', event => { if (event.key === 'Escape') closeInspector(); });

  function matchesData(item: LogEntry, match: (value: string) => boolean) {
    try {
      return match(JSON.stringify(item.structuredData));
    } catch (cause) {
      if (!(cause instanceof RangeError)) throw cause;
      return match(item.raw);
    }
  }
  async function filter(ticket: number) {
    const text = query.value;
    let match: (value: string) => boolean;
    try {
      if (regex.checked) {
        const expression = new RegExp(text, 'i');
        match = value => expression.test(value);
      } else {
        const needle = text.toLowerCase();
        match = value => value.toLowerCase().includes(needle);
      }
    } catch (cause) {
      query.setAttribute('aria-invalid', 'true');
      error(cause);
      return;
    }
    query.removeAttribute('aria-invalid');
    const sourceFilter = bySource.value;
    const topicFilter = byTopic.value;
    const levels = new Set(enabled);
    const results: LogEntry[] = [];
    if (!text && !sourceFilter && !topicFilter && !levels.size) visible = entries;
    else {
      status.textContent = 'Filtering…';
      let deadline = performance.now() + 8;
      for (const item of entries) {
        if ((!levels.size || levels.has(item.level)) && (!sourceFilter || item.source === sourceFilter)
          && (!topicFilter || item.topic === topicFilter)
          && (!text || match(item.summary) || matchesData(item, match))) results.push(item);
        if (performance.now() >= deadline) {
          await pause();
          if (closed || ticket !== searching) return;
          deadline = performance.now() + 8;
        }
      }
      visible = results;
    }
    keyboardIndex = 0;
    list.scrollTop = 0;
    count();
    view.refresh();
  }
  function schedule() {
    const ticket = ++searching;
    clearTimeout(timer);
    timer = window.setTimeout(() => { void filter(ticket).catch(error); }, 100);
  }
  for (const level of logLevels) {
    const button = action(level, () => {
      if (enabled.has(level)) enabled.delete(level);
      else enabled.add(level);
      button.setAttribute('aria-pressed', String(enabled.has(level)));
      schedule();
    });
    button.className = `log-level level-${level.toLowerCase()}`;
    button.setAttribute('aria-pressed', 'false');
    toggles.append(button);
  }
  query.addEventListener('input', schedule);
  for (const control of [regex, bySource, byTopic]) control.addEventListener('change', schedule);
  count();
  void (async () => {
    await pause();
    const sources = new Set<string>();
    const topics = new Set<string>();
    let deadline = performance.now() + 8;
    for (const item of parseLog(source)) {
      if (closed) return;
      entries.push(item);
      if (item.source) sources.add(item.source);
      if (item.topic) topics.add(item.topic);
      if (performance.now() >= deadline) {
        if (query.getAttribute('aria-invalid') !== 'true' && visible === entries) count();
        view.refresh();
        await pause();
        deadline = performance.now() + 8;
      }
    }
    if (closed) return;
    for (const value of [...sources].sort()) bySource.append(new Option(value, value));
    for (const value of [...topics].sort()) byTopic.append(new Option(value, value));
    loading = false;
    schedule();
  })().catch(cause => { if (!closed) error(cause); });
  return { refresh: view.refresh, close() { closed = true; clearTimeout(timer); view.close(); panel.remove(); } };
}
