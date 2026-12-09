import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ask, open, save } from '@tauri-apps/plugin-dialog';
import { ChangeSet, EditorState, type Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { configureEditor, editorState, LineBreaks, highlighted, normalize, select, setColumns, type Format } from './editor';
import { action, csvViewer, diffViewer, node, treeViewer, type DiffMeta, type Metadata, type Scope, type ViewHandle } from './viewers';
import { exportDocument, exportMarkdown, previewMarkdown, type MarkdownPage } from './markdown';
import { logViewer } from './log-viewer';
import { parseLog } from './logs';
import './style.css';

type Encoding = 'utf8' | 'utf16le' | 'utf16be';
type Loaded = { path: string; name: string; source: string; encoding: Encoding };
type SearchMode = 'Text' | 'XPath' | 'JSONPath';
type Match = { from: number; to: number; context: string };

type Doc = {
  kind: 'document';
  id: number;
  name: string;
  nameEdited?: boolean;
  path?: string;
  editor: EditorState;
  pending: ChangeSet;
  indexed: Text;
  inFlight?: { remaining: ChangeSet };
  saved: Text;
  saving?: boolean;
  lineBreaks: LineBreaks;
  savedBreaks: LineBreaks;
  rawEditsAt: number;
  encoding: Encoding;
  format: Format;
  formatOverride?: Format;
  revision: number;
  parsed: number;
  meta?: Metadata;
  timer?: number;
  job?: Promise<void>;
  searchMode: SearchMode;
  delimiter: number | null;
  columnSelect: boolean;
  showViewer: boolean;
  showEditor: boolean;
};
type Comparison = { kind: 'diff'; id: number; name: string; left: string; right: string; meta: DiffMeta };
type Tab = Doc | Comparison;

const fileFormats = [
  ['json', 'JSON'], ['json5', 'JSON5'], ['jsonl', 'JSON Lines', 'ndjson'],
  ['xml', 'XML'], ['csv', 'CSV'], ['md', 'Markdown', 'markdown'],
  ['yaml', 'YAML', 'yml'], ['toml', 'TOML'], ['sql', 'SQL'],
  ['abap', 'ABAP'], ['log', 'Log stream'], ['txt', 'Plain text', 'text'],
] as const satisfies readonly (readonly [Format, string, string?])[];
const formatOptions = [
  { value: undefined, label: 'Auto detect', terms: ['auto', 'automatic'] },
  ...fileFormats.map(([value, label, alias]) => ({
    value, label, terms: [value, label.toLowerCase(), alias ?? ''],
  })),
];

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('Workspace root is missing');

const top = node('header', 'top');
const find = node('section', 'find');
find.setAttribute('aria-label', 'Search and replace');
const searchRow = node('div', 'search-row');
const replaceRow = node('div', 'search-row replace-row');
replaceRow.hidden = true;
const pattern = node('input');
pattern.type = 'search';
pattern.placeholder = 'Search document';
pattern.setAttribute('aria-label', 'Search document');
const replacement = node('input');
replacement.placeholder = 'Replace with';
replacement.setAttribute('aria-label', 'Replace with');
const mode = node('select');
mode.setAttribute('aria-label', 'Search mode');
const matchCount = node('output', 'match-count');
matchCount.setAttribute('aria-live', 'polite');
const replaceToggle = action('›', () => {
  replaceRow.hidden = !replaceRow.hidden;
  replaceToggle.textContent = replaceRow.hidden ? '›' : '⌄';
  replaceToggle.setAttribute('aria-expanded', String(!replaceRow.hidden));
  if (!replaceRow.hidden) replacement.focus();
}, 'Toggle replace');
replaceToggle.setAttribute('aria-expanded', 'false');
const previousHit = action('▲', () => navigate(-1), 'Previous match');
const nextHit = action('▼', () => navigate(1), 'Next match');
const replaceOne = action('Replace', () => run(() => changeMatches(false)));
const replaceAll = action('Replace all', () => run(() => changeMatches(true)));
searchRow.append(replaceToggle, pattern, mode, matchCount, previousHit, nextHit);
replaceRow.append(replacement, replaceOne, replaceAll);
find.append(searchRow, replaceRow);

const tools = node('div', 'top-tools');
const openButton = action('Open file', () => run(openDocuments));
const saveButton = action('Save', () => run(saveDocument));
saveButton.title = 'Save (Ctrl+S)';
const htmlMenu = node('div', 'menu export-menu');
htmlMenu.hidden = true;
const htmlButton = action('Export HTML', () => run(() => exportActive('browser')));
const htmlOptions = action('▾', () => {
  htmlMenu.hidden = !htmlMenu.hidden;
  htmlOptions.setAttribute('aria-expanded', String(!htmlMenu.hidden));
  if (!htmlMenu.hidden) htmlMenu.querySelector('button')?.focus();
}, 'HTML export options');
htmlOptions.setAttribute('aria-expanded', 'false');
const htmlGroup = node('div', 'split-button');
htmlGroup.append(htmlButton, htmlOptions, htmlMenu);
htmlMenu.append(action('Open browser', () => run(() => exportActive('browser'))), action('Save as HTML', () => run(() => exportActive('html'))));
const pdfButton = action('Export PDF', () => run(() => exportActive('pdf')));
const viewerSwitch = action('Preview', () => togglePane('viewer'));
const editorSwitch = action('Editor', () => togglePane('editor'));
const paneSwitches = node('div', 'pane-switches');
paneSwitches.append(viewerSwitch, editorSwitch);
tools.append(openButton, saveButton, htmlGroup, pdfButton, paneSwitches);
top.append(find, tools);

const tabStrip = node('nav', 'tab-strip');
tabStrip.setAttribute('aria-label', 'Open documents');
const tabList = node('div', 'tabs');
tabList.setAttribute('role', 'tablist');
const addTab = action('+', () => newDocument(), 'New tab');
addTab.className = 'add-tab';
tabStrip.append(tabList, addTab);

const panes = node('section', 'panes');
const preview = node('section', 'pane preview-pane');
const previewBar = node('header', 'pane-bar');
const previewTitle = node('h2', '', 'STRUCTURE');
const previewTools = node('div', 'pane-tools');
previewBar.append(previewTitle, previewTools);
const viewerHost = node('div', 'viewer-host');
preview.append(previewBar, viewerHost);
const editPane = node('section', 'pane editor-pane');
const editBar = node('header', 'pane-bar');
const editTools = node('div', 'pane-tools');
const columnButton = action('Column select', toggleColumns);
const prettyButton = action('Pretty Print', () => run(prettyPrint));
editTools.append(columnButton, prettyButton, node('span', 'editable', 'EDITABLE'));
editBar.append(node('h2', '', 'EDITOR'), editTools);
const editorHost = node('div', 'editor-host');
editPane.append(editBar, editorHost);
panes.append(preview, editPane);

const footer = node('footer', 'status');
const statusName = node('span', 'status-name');
const statusSize = node('span', 'status-size');
const statusUnits = node('span', 'status-units');
const statusElapsed = node('span', 'status-time');
const statusState = node('span', 'status-state');
statusState.setAttribute('role', 'status');
footer.append(statusName, statusSize, statusUnits, statusElapsed, statusState);
const context = node('div', 'menu context-menu');
context.hidden = true;

const formatPicker = node('div', 'menu format-picker');
formatPicker.hidden = true;
const formatInput = node('input');
formatInput.id = 'format-input';
formatInput.placeholder = 'Type a format or extension';
formatInput.setAttribute('aria-label', 'Find file format');
formatInput.setAttribute('role', 'combobox');
formatInput.setAttribute('aria-autocomplete', 'list');
formatInput.setAttribute('aria-controls', 'format-suggestions');
formatInput.setAttribute('aria-expanded', 'false');
const formatSuggestions = node('div', 'format-suggestions');
formatSuggestions.id = 'format-suggestions';
formatSuggestions.setAttribute('role', 'listbox');
formatSuggestions.setAttribute('aria-label', 'File formats');
const noFormat = node('p', 'muted format-empty', 'No matching formats.');
noFormat.setAttribute('role', 'status');
formatPicker.append(formatInput, formatSuggestions, noFormat);
let formatTab: Doc | undefined;
let suggestions = formatOptions;
let highlightedFormat = 0;

const closeDialog = node('dialog', 'close-dialog');
closeDialog.setAttribute('aria-label', 'Close viewMosch');
const closeActions = node('div', 'close-actions');
const keepOpen = action('Cancel', () => closeDialog.close('cancel'));
closeActions.append(keepOpen, action('Discard and close', () => closeDialog.close('discard')));
closeDialog.append(node('p', '', 'Discard unsaved changes and close viewMosch?'), closeActions);

app.append(top, tabStrip, panes, footer, context, formatPicker, closeDialog);

const tabs = new Map<number, Tab>();
let active: Tab | undefined;
let nextId = 0;
let renameInput: HTMLInputElement | undefined;
let view: ViewHandle | undefined;
let markdownView: ReturnType<typeof previewMarkdown> | undefined;
let lastViewer = '';
let searchTimer: number | undefined;
let searchSerial = 0;
let hits: Match[] = [];
let hitCount = 0;
let hitPage = 0;
const searchPageSize = 128;
let selectedHit = -1;
let exporting = false;
let closing = false;
const editor = new EditorView({ parent: editorHost });
const structural = new Set<Format>(['xml', 'json', 'json5', 'jsonl']);
const scope = (doc: Doc): Scope => ({ id: doc.id, revision: doc.revision });
const source = (doc: Doc): string => doc.lineBreaks.slice(doc.editor.doc);
const dirty = (tab: Tab) => tab.kind === 'document' && (tab.nameEdited || !tab.editor.doc.eq(tab.saved) || !tab.lineBreaks.equals(tab.savedBreaks));

function status(message?: string, error = false) {
  statusName.textContent = active?.name ?? '';
  statusName.title = statusName.textContent;
  if (active?.kind === 'document') {
    const meta = active.meta;
    const size = meta && active.revision === active.parsed ? meta.bytes : active.editor.doc.length;
    statusSize.textContent = size < 1024 ? `${size} B` : size < 1048576 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / 1048576).toFixed(1)} MiB`;
    const units = meta && active.revision === active.parsed && !meta.error ? meta.units : active.editor.doc.lines;
    const label = meta && !meta.error && active.revision === active.parsed ? structural.has(active.format) ? 'nodes' : active.format === 'csv' ? 'rows' : 'lines' : 'lines';
    statusUnits.textContent = `${units.toLocaleString()} ${label}`;
    statusElapsed.textContent = meta ? `parsed ${timing(meta.elapsed)}ms` : '';
    message ??= active.revision !== active.parsed ? 'parsing…' : meta?.error ?? 'ready';
    error ||= active.revision === active.parsed && Boolean(meta?.error);
  } else {
    statusSize.textContent = '';
    statusUnits.textContent = active ? `${active.meta.changes.toLocaleString()} changes` : '';
    statusElapsed.textContent = active ? `compared ${timing(active.meta.elapsed)}ms` : '';
    message ??= active ? 'ready' : '';
  }
  statusState.textContent = message;
  statusState.title = message ?? '';
  statusState.classList.toggle('error', error);
}

const timing = (ms: number) => ms < 10 ? ms.toFixed(1) : String(Math.round(ms));

function run(task: () => void | Promise<void>) {
  void Promise.resolve().then(task).catch(error => status(String(error), true));
}
app.addEventListener('viewer-status', event => {
  if (event instanceof CustomEvent) status(String(event.detail));
});
app.addEventListener('viewer-error', event => {
  if (event instanceof CustomEvent) status(String(event.detail), true);
});

const formatBadge = (id: number) => tabList.querySelector<HTMLButtonElement>(`[data-format-tab="${id}"]`);

function closeFormatPicker(restoreFocus = false) {
  if (!formatTab) return;
  const badge = formatBadge(formatTab.id);
  formatTab = undefined;
  formatPicker.hidden = true;
  formatInput.setAttribute('aria-expanded', 'false');
  formatInput.removeAttribute('aria-activedescendant');
  badge?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) badge?.focus();
}

function positionFormatPicker() {
  const badge = formatTab && formatBadge(formatTab.id);
  if (!badge) { closeFormatPicker(); return; }
  const rect = badge.getBoundingClientRect();
  const width = formatPicker.offsetWidth;
  const height = formatPicker.offsetHeight;
  formatPicker.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - width - 4))}px`;
  formatPicker.style.top = `${Math.max(4, Math.min(rect.bottom + 4, window.innerHeight - height - 4))}px`;
}

function chooseFormat(format: Format | undefined) {
  const doc = formatTab;
  if (!doc) return;
  closeFormatPicker(true);
  if (doc.formatOverride === format) return;
  doc.formatOverride = format;
  renderTabs();
  if (active === doc) {
    clearHits();
    resetViewer();
    if (doc.showViewer) viewerHost.append(node('p', 'empty', 'Parsing…'));
  }
  scheduleParse(doc, true);
}

function showFormatSuggestions() {
  const term = formatInput.value.trim().toLowerCase().replace(/^\./, '');
  suggestions = term ? formatOptions
    .filter(option => option.terms.some(value => value.includes(term)))
    .sort((a, b) => Number(b.terms.includes(term)) - Number(a.terms.includes(term)) ||
      Number(b.terms.some(value => value.startsWith(term))) - Number(a.terms.some(value => value.startsWith(term)))) :
    formatOptions;
  highlightedFormat = term ? 0 : Math.max(0, suggestions.findIndex(option => option.value === formatTab?.formatOverride));
  formatSuggestions.replaceChildren(...suggestions.map((option, index) => {
    const item = node('div', 'format-option');
    item.id = `format-option-${index}`;
    item.setAttribute('role', 'option');
    item.append(node('span', '', option.label));
    if (option.value) item.append(node('span', 'badge', `.${option.value}`));
    item.classList.toggle('current-format', option.value === formatTab?.formatOverride);
    item.addEventListener('pointerdown', event => event.preventDefault());
    item.addEventListener('click', () => chooseFormat(option.value));
    return item;
  }));
  noFormat.hidden = Boolean(suggestions.length);
  highlightFormat();
  positionFormatPicker();
}

function highlightFormat() {
  for (const [index, item] of Array.from(formatSuggestions.children).entries()) {
    item.setAttribute('aria-selected', String(index === highlightedFormat));
  }
  const selected = formatSuggestions.children[highlightedFormat];
  if (selected) {
    formatInput.setAttribute('aria-activedescendant', selected.id);
    selected.scrollIntoView({ block: 'nearest' });
  } else formatInput.removeAttribute('aria-activedescendant');
}

function openFormatPicker(doc: Doc) {
  if (formatTab === doc) { closeFormatPicker(true); return; }
  hideMenus();
  formatTab = doc;
  formatBadge(doc.id)?.setAttribute('aria-expanded', 'true');
  formatInput.value = '';
  formatInput.setAttribute('aria-expanded', 'true');
  formatPicker.hidden = false;
  showFormatSuggestions();
  formatInput.focus();
}

formatInput.addEventListener('input', showFormatSuggestions);
formatInput.addEventListener('keydown', event => {
  if (event.key === 'Tab') {
    closeFormatPicker(true);
    return;
  }
  if (!suggestions.length) return;
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    chooseFormat(suggestions[highlightedFormat].value);
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    highlightedFormat = (highlightedFormat + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length;
    highlightFormat();
  }
});
window.addEventListener('resize', () => { if (formatTab) positionFormatPicker(); });
tabList.addEventListener('scroll', () => { if (formatTab) positionFormatPicker(); }, { passive: true });

function hideMenus() {
  closeFormatPicker();
  htmlMenu.hidden = true;
  htmlOptions.setAttribute('aria-expanded', 'false');
  context.hidden = true;
}

function renderTabs() {
  if (renameInput) return;
  const focusedBadge = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.formatTab : undefined;
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.tab : undefined;
  tabList.replaceChildren(...Array.from(tabs.values(), tab => {
    const group = node('div', 'tab');
    group.classList.toggle('active', active === tab);
    const label = action('', () => {
      if (active !== tab) {
        activate(tab, label);
      }
    });
    label.className = 'tab-label';
    label.dataset.tab = String(tab.id);
    label.setAttribute('role', 'tab');
    label.setAttribute('aria-selected', String(active === tab));
    label.setAttribute('aria-label', `${tab.name}${dirty(tab) ? ', unsaved' : ''}`);
    label.tabIndex = active === tab ? 0 : -1;
    label.title = tab.kind === 'document' ? tab.path ?? tab.name : tab.name;
    label.append(node('span', 'tab-name', tab.name));
    if (dirty(tab)) label.append(node('span', 'unsaved', '●'));
    const close = action('×', () => run(() => closeTab(tab)), `Close ${tab.name}`);
    close.className = 'tab-close';
    group.append(label);
    if (tab.kind === 'document') {
      label.title += ' · Double-click or press F2 to rename';
      label.addEventListener('dblclick', () => editFilename(tab, label));
      const badge = action(`.${tab.format}`, () => openFormatPicker(tab), `Change file format for ${tab.name} (.${tab.format})`);
      badge.className = 'badge format-badge';
      badge.dataset.formatTab = String(tab.id);
      badge.setAttribute('aria-haspopup', 'listbox');
      badge.setAttribute('aria-expanded', String(formatTab === tab));
      badge.setAttribute('aria-controls', 'format-suggestions');
      badge.title = tab.formatOverride ? 'Change file format (manual)' : 'Change file format (auto detected)';
      group.append(badge);
    } else group.append(node('span', 'badge', 'diff'));
    group.append(close);
    group.addEventListener('contextmenu', event => {
      event.preventDefault();
      if (tab.kind === 'document') openContext(tab, event.clientX, event.clientY);
    });
    label.addEventListener('keydown', event => {
      if (event.key === 'F2' && tab.kind === 'document') {
        event.preventDefault();
        editFilename(tab, label);
        return;
      }
      const entries = Array.from(tabs.values());
      const i = entries.indexOf(tab);
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        if (tab.kind === 'document') {
          const rect = label.getBoundingClientRect();
          openContext(tab, rect.left, rect.bottom);
        }
        return;
      }
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 : (i + (event.key === 'ArrowLeft' ? -1 : 1) + entries.length) % entries.length;
      activate(entries[next]);
      tabList.querySelector<HTMLElement>(`[data-tab="${entries[next].id}"]`)?.focus();
    });
    return group;
  }));
  const current = tabList.querySelector<HTMLElement>('[aria-selected=true]');
  if (focused && current?.dataset.tab === focused) current.focus({ preventScroll: true });
  current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (focusedBadge) formatBadge(Number(focusedBadge))?.focus({ preventScroll: true });
  if (formatTab) positionFormatPicker();
}

function editFilename(doc: Doc, label: HTMLButtonElement) {
  if (renameInput || doc.saving) return;
  if (active !== doc) activate(doc, label);
  const input = node('input', 'tab-name');
  input.setAttribute('aria-label', 'Filename');
  input.value = doc.name;
  input.size = 18;
  input.maxLength = 180;
  renameInput = input;
  const finish = (reason: 'enter' | 'escape' | 'blur') => {
    if (renameInput !== input) return;
    renameInput = undefined;
    const name = input.value.trim();
    if (reason !== 'escape' && name && name !== doc.name) {
      if (/[<>:"/\\|?*\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
        status('Enter a filename valid on Windows.', true);
      } else {
        doc.name = name;
        doc.nameEdited = name !== doc.path?.split(/[\\/]/).pop();
        status();
      }
    }
    renderTabs();
    if (reason !== 'blur') tabList.querySelector<HTMLElement>(`[data-tab="${doc.id}"]`)?.focus({ preventScroll: true });
  };
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === 'Enter' ? 'enter' : 'escape');
  });
  input.addEventListener('blur', () => finish('blur'));
  label.replaceWith(input);
  input.focus();
  const suffix = doc.name.lastIndexOf('.');
  input.setSelectionRange(0, suffix > 0 && doc.path ? suffix : doc.name.length);
}

function updateTabDirty(doc: Doc) {
  const label = tabList.querySelector<HTMLElement>(`[data-tab="${doc.id}"]`);
  if (!label) return;
  const indicator = label.querySelector('.unsaved');
  if (dirty(doc) && !indicator) label.append(node('span', 'unsaved', '●'));
  else if (!dirty(doc)) indicator?.remove();
  label.setAttribute('aria-label', `${doc.name}${dirty(doc) ? ', unsaved' : ''}`);
}

function resetViewer() {
  view?.close();
  markdownView?.close();
  view = undefined;
  markdownView = undefined;
  lastViewer = '';
  previewTools.replaceChildren();
  viewerHost.replaceChildren();
  viewerHost.scrollTop = 0;
  viewerHost.scrollLeft = 0;
  viewerHost.tabIndex = -1;
  for (const attr of ['role', 'aria-label', 'aria-activedescendant', 'aria-rowcount', 'aria-colcount']) viewerHost.removeAttribute(attr);
}

function layout() {
  const doc = active?.kind === 'document' ? active : undefined;
  const hasPreview = Boolean(doc && (structural.has(doc.format) || doc.format === 'csv' || doc.format === 'md' || doc.format === 'log'));
  const showPreview = Boolean(active?.kind === 'diff' || (hasPreview && doc?.showViewer));
  preview.hidden = !showPreview;
  editPane.hidden = !doc || (showPreview && !doc.showEditor);
  panes.classList.toggle('split', showPreview && !editPane.hidden);
  preview.classList.toggle('diff-pane', active?.kind === 'diff');
  viewerSwitch.disabled = !hasPreview;
  editorSwitch.disabled = !doc || !hasPreview;
  viewerSwitch.setAttribute('aria-pressed', String(showPreview && Boolean(doc)));
  editorSwitch.setAttribute('aria-pressed', String(!editPane.hidden));
  columnButton.disabled = !doc;
  columnButton.setAttribute('aria-pressed', String(Boolean(doc?.columnSelect)));
  prettyButton.hidden = !doc || !['xml', 'json', 'json5'].includes(doc.format);
  saveButton.disabled = !doc || Boolean(doc.saving);
  htmlButton.disabled = htmlOptions.disabled = pdfButton.disabled = !doc || exporting;
  pattern.disabled = mode.disabled = !doc;
  replaceToggle.disabled = !doc;
  if (!editPane.hidden) editor.requestMeasure();
}


function showContent() {
  layout();
  if (!active) return;
  if (active.kind === 'diff') {
    if (lastViewer === `diff:${active.id}`) return;
    resetViewer();
    lastViewer = `diff:${active.id}`;
    previewTitle.textContent = 'COMPARE';
    const names = node('div', 'diff-labels');
    names.append(node('span', '', active.left), node('span', '', active.right));
    viewerHost.before(names);
    const diff = diffViewer(viewerHost, previewTools, active.id, active.meta);
    view = { refresh: diff.refresh, close() { names.remove(); diff.close(); } };
    return;
  }
  const doc = active;
  const format = doc.format;
  previewTitle.textContent = format === 'csv' ? 'CSV' : format === 'md' ? 'MARKDOWN' : format === 'log' ? 'LOG STREAM' : 'STRUCTURE';
  if (!doc.meta || doc.revision !== doc.parsed) return;
  const metadata = doc.meta;
  const key = `${doc.id}:${format}:${format === 'md' ? (doc.editor.doc.length ? 'md' : 'empty') : doc.parsed}`;
  if (lastViewer !== key || metadata.error) {
    resetViewer();
    lastViewer = key;
    if (metadata.error) {
      viewerHost.append(node('p', 'empty error', metadata.error));
      return;
    }
    if (!doc.editor.doc.length) viewerHost.append(node('p', 'empty', 'This document is empty.'));
    else if (format === 'csv' && metadata.columns) view = csvViewer(viewerHost, previewTools, scope(doc), metadata, value => {
      doc.delimiter = value;
      scheduleParse(doc, true);
    });
    else if (format === 'csv') viewerHost.append(node('p', 'empty', 'No CSV records.'));
    else if (structural.has(format)) view = treeViewer(viewerHost, scope(doc), metadata, (offset, focus) => {
      if (active !== doc || doc.parsed !== doc.revision) return;
      if (focus && editPane.hidden) { doc.showEditor = true; layout(); }
      if (!editPane.hidden) select(editor, doc.lineBreaks.offset(doc.editor.doc, offset), undefined, focus);
    }, () => status());
    else if (format === 'log') view = logViewer(viewerHost, source(doc));
    else if (format === 'md') markdownView = previewMarkdown(viewerHost);
  }
  if (format === 'md' && markdownView) {
    const target = markdownView;
    const rev = doc.revision;
    run(async () => {
      const index = await invoke<MarkdownPage[]>('markdown_index', { id: doc.id, revision: rev });
      if (active === doc && doc.revision === rev && markdownView === target) {
        target.update(index, page => invoke('markdown_page', { id: doc.id, revision: rev, index: page }));
      }
    });
  }
}

function togglePane(which: 'viewer' | 'editor') {
  if (active?.kind !== 'document') return;
  if (which === 'viewer') {
    active.showViewer = !active.showViewer;
    if (!active.showViewer) active.showEditor = true;
  } else {
    active.showEditor = !active.showEditor;
    if (!active.showEditor) active.showViewer = true;
  }
  layout();
  view?.refresh();
}

function toggleColumns() {
  if (active?.kind !== 'document') return;
  active.columnSelect = !active.columnSelect;
  setColumns(editor, active.columnSelect);
  active.editor = editor.state;
  columnButton.setAttribute('aria-pressed', String(active.columnSelect));
  editor.focus();
}

function activate(tab: Tab, clickedLabel?: HTMLButtonElement) {
  renameInput?.blur();
  closeFormatPicker();
  if (active?.kind === 'document') active.editor = editor.state;
  if (active !== tab) resetViewer();
  active = tab;
  if (tab.kind === 'document') {
    editor.setState(tab.editor);
    if (tab.parsed === tab.revision) {
      configureEditor(editor, tab.format, Boolean(tab.meta && tab.meta.bytes >= 10_000_000));
      tab.editor = editor.state;
    }
  } else {
    editor.setState(EditorState.create());
  }
  if (clickedLabel) {
    for (const label of tabList.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
      const current = label.dataset.tab === String(tab.id);
      label.parentElement?.classList.toggle('active', current);
      label.setAttribute('aria-selected', String(current));
      label.tabIndex = current ? 0 : -1;
    }
    clickedLabel.focus();
  } else renderTabs();
  showContent();
  setupSearchModes();
  clearHits();
  scheduleSearch();
  status();
}

function newDocument(file?: Loaded, reveal = true): Doc {
  const id = ++nextId;
  const name = file?.name ?? 'New document';
  const text = normalize(file?.source ?? '');
  const lineBreaks = LineBreaks.read(file?.source ?? '');
  const extension = name.split('.').pop()?.toLowerCase();
  const format = fileFormats.find(([value, , alias]) => value === extension || alias === extension)?.[0] ?? 'txt';
  const state = editorState(text, format, changes => {
    if (active !== doc) return;
    doc.lineBreaks = doc.lineBreaks.edit(doc.editor.doc, changes);
    doc.editor = editor.state;
    doc.pending = doc.pending.compose(changes);
    if (doc.inFlight) doc.inFlight.remaining = doc.inFlight.remaining.compose(changes);
    updateTabDirty(doc);
    clearHits();
    scheduleParse(doc);
  });
  const doc: Doc = {
    kind: 'document', id, name, path: file?.path, editor: state, saved: state.doc, indexed: state.doc, pending: ChangeSet.empty(state.doc.length), lineBreaks, savedBreaks: lineBreaks, rawEditsAt: -1, encoding: file?.encoding ?? 'utf8',
    format, revision: 0, parsed: -1, searchMode: 'Text', delimiter: null, columnSelect: false,
    showViewer: true, showEditor: true,
  };
  tabs.set(id, doc);
  if (reveal) {
    activate(doc);
    if (!file) editor.focus();
  }
  scheduleParse(doc, true);
  return doc;
}

function suggestFilename(text: Text, format: Format, delimiter: string | null): string {
  const sample = text.sliceString(0, Math.min(text.length, 32_768)).trimStart();
  const firstLine = sample.split('\n', 1)[0].trim();
  let suggestion = firstLine;
  if (format === 'log' || format === 'json' || format === 'jsonl' || format === 'json5') {
    const row = parseLog(sample).next().value;
    if (row && typeof row === 'object' && row.format !== 'plain-log') {
      const firstField = Object.entries(row.structuredData)[0];
      if (firstField) {
        const [key, value] = firstField;
        suggestion = typeof value === 'object' && value !== null ? key : key + ' ' + String(value);
      }
    } else {
      const pair = /^[{[]\s*[{]?\s*(?:"([^"]+)"|'([^']+)'|([\w$.-]+))\s*:\s*("[^"]*"|'[^']*'|[^,\r\n}\]]+)/.exec(sample);
      if (pair) {
        const key = pair[1] ?? pair[2] ?? pair[3];
        const value = pair[4];
        suggestion = /^[{\[]/.test(value) ? key : key + ' ' + value;
      }
      else if (format === 'log' && row && typeof row === 'object') suggestion = row.summary;
    }
  } else if (format === 'csv') {
    const quoted = /^"((?:[^"]|"")*)"/.exec(sample);
    suggestion = quoted ? quoted[1].replace(/""/g, '"') : firstLine.split(delimiter ?? ',')[0];
  } else if (format === 'md') {
    let previous = '';
    let fence = '';
    for (const line of text.iterLines()) {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
        previous = '';
        continue;
      }
      if (fence) continue;
      const heading = /^ {0,3}#{1,6}\s+(.+?)(?:[ \t]+#+)?\s*$/.exec(line);
      if (heading) { suggestion = heading[1]; break; }
      if (previous && /^ {0,3}(?:=+|-+)\s*$/.test(line)) { suggestion = previous; break; }
      previous = line.trim();
    }
  } else if (format === 'xml') {
    suggestion = /<([\w:.-]+)(?=[\s/>])/.exec(sample)?.[1] ?? firstLine;
  } else if (format === 'yaml' || format === 'toml') {
    suggestion = sample.split('\n').find(line => /^\s*[^#;\s][^=:]*[=:]/.test(line)) ?? firstLine;
  }
  const clean = Array.from(suggestion.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim())
    .slice(0, 76).join('').trimEnd();
  if (!clean) return 'New document';
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(clean) ? `_${clean}` : clean;
}

function scheduleParse(doc: Doc, immediate = false) {
  if (doc.timer !== undefined) window.clearTimeout(doc.timer);
  doc.revision++;
  const revision = doc.revision;
  void invoke('invalidate', { id: doc.id, revision }).catch(error => {
    if (active === doc && revision === doc.revision) status(String(error), true);
  });
  if (active === doc) status();
  if (immediate) void parse(doc);
  else doc.timer = window.setTimeout(() => { void parse(doc); }, 190);
}

async function parse(doc: Doc): Promise<void> {
  if (doc.timer !== undefined) window.clearTimeout(doc.timer);
  doc.timer = undefined;
  const revision = doc.revision;
  if (doc.job) await doc.job;
  if (doc.revision !== revision || doc.parsed === revision || !tabs.has(doc.id)) return;
  if (doc.job) return doc.job;
  const text = doc.editor.doc;
  const inFlight = { remaining: ChangeSet.empty(text.length) };
  doc.inFlight = inFlight;
  const edits: { from: [number, number]; to: [number, number]; text: string }[] = [];
  if (doc.parsed >= 0) {
    const pos = (offset: number): [number, number] => {
      const line = doc.indexed.lineAt(offset);
      return [line.number - 1, offset - line.from];
    };
    doc.pending.iterChanges((from, to, _newFrom, _newTo, insert) => {
      edits.push({ from: pos(from), to: pos(to), text: insert.sliceString(0, undefined, doc.lineBreaks.preferred) });
    });
  }
  const input = doc.parsed < 0 || doc.rawEditsAt > doc.parsed
    ? { kind: 'full', text: source(doc) }
    : { kind: 'patch', base: doc.parsed, edits };
  const job = invoke<Metadata>('parse', { ...scope(doc), name: doc.path?.split(/[\\/]/).pop() ?? '', input, delimiter: doc.delimiter, formatOverride: doc.formatOverride ?? null }).then(meta => {
    if (!tabs.has(doc.id)) return;
    doc.parsed = revision;
    doc.indexed = text;
    doc.pending = inFlight.remaining;
    if (doc.revision !== revision) return;
    const formatChanged = doc.format !== meta.format;
    const wasLarge = Boolean(doc.meta && doc.meta.bytes >= 10_000_000);
    doc.format = meta.format;
    doc.meta = meta;
    const previousName = doc.name;
    if (!doc.path && !doc.nameEdited) doc.name = suggestFilename(text, meta.format, meta.delimiter);
    if (active === doc) {
      if (formatChanged || wasLarge !== (meta.bytes >= 10_000_000)) {
        configureEditor(editor, doc.format, meta.bytes >= 10_000_000);
        doc.editor = editor.state;
      }
      showContent();
      setupSearchModes();
      scheduleSearch();
      status();
    }
    if (formatChanged || doc.name !== previousName) renderTabs();
  }).catch(error => {
    if (String(error) !== 'Cancelled' && active === doc && revision === doc.revision) status(String(error), true);
  }).finally(() => {
    if (doc.job === job) { doc.job = undefined; doc.inFlight = undefined; }
  });
  doc.job = job;
  return job;
}

async function parsed(doc: Doc) {
  while (doc.parsed !== doc.revision) {
    const revision = doc.revision;
    await parse(doc);
    if (doc.parsed !== doc.revision && revision === doc.revision) throw new Error('Document could not be indexed');
  }
}

async function loadPaths(paths: string[]) {
  let latest: Doc | undefined;
  const failures: string[] = [];
  for (const path of paths) {
    try {
      const existing = Array.from(tabs.values()).find((tab): tab is Doc => tab.kind === 'document' && tab.path?.toLowerCase() === path.toLowerCase());
      latest = existing ?? newDocument(await invoke<Loaded>('read_file', { path }), false);
    } catch (error) { failures.push(String(error)); }
  }
  if (latest) {
    const initial = active;
    if (initial?.kind === 'document' && !initial.path && !initial.editor.doc.length && !dirty(initial)) {
      if (initial.timer !== undefined) window.clearTimeout(initial.timer);
      tabs.delete(initial.id);
      await invoke('release', { id: initial.id });
    }
    activate(latest);
  }
  if (failures.length) status(failures.join(' · '), true);
}

const filters = [{ name: 'Supported files', extensions: ['json', 'json5', 'jsonl', 'ndjson', 'xml', 'csv', 'md', 'markdown', 'yaml', 'yml', 'toml', 'sql', 'abap', 'log', 'txt'] }, { name: 'All files', extensions: ['*'] }];

async function openDocuments() {
  const paths = await open({ multiple: true, filters });
  if (!paths) return;
  await loadPaths(paths);
}

async function saveDocument() {
  if (active?.kind !== 'document' || active.saving) return;
  const doc = active;
  renameInput?.blur();
  doc.saving = true;
  layout();
  try {
    if (!doc.path || doc.nameEdited) await parsed(doc);
    const snapshot = doc.editor.doc;
    const breaks = doc.lineBreaks;
    const filename = doc.nameEdited && /\.[^.]+$/.test(doc.name) ? doc.name
      : `${doc.name}.${doc.format}`;
    const directory = doc.path?.match(/^.*[\\/]/)?.[0] ?? '';
    const path = doc.path && !doc.nameEdited ? doc.path
      : await save({ defaultPath: directory + filename, filters: [{ name: 'Document', extensions: [doc.format] }, filters[1]] });
    if (!path) return;
    await invoke('write_file', { path, source: breaks.slice(snapshot), encoding: doc.encoding });
    doc.path = path;
    doc.nameEdited = false;
    doc.name = path.split(/[\\/]/).pop() || doc.name;
    doc.saved = snapshot;
    doc.savedBreaks = breaks;
    renderTabs();
    if (active === doc) status('saved');
  } finally {
    doc.saving = false;
    layout();
  }
}

async function closeTab(tab: Tab) {
  if (dirty(tab) && !await ask(`Discard unsaved changes in “${tab.name}”?`, { title: 'Close document', kind: 'warning' })) return;
  const order = Array.from(tabs.values());
  const index = order.indexOf(tab);
  if (tab.kind === 'document' && tab.timer !== undefined) window.clearTimeout(tab.timer);
  tabs.delete(tab.id);
  if (tab === active) {
    const next = order[index + 1] ?? order[index - 1];
    if (next) activate(next);
    else newDocument();
  } else renderTabs();
  await invoke('release', { id: tab.id });
}

function setupSearchModes() {
  const doc = active?.kind === 'document' ? active : undefined;
  if (!doc) { mode.replaceChildren(); reflectSearch(); return; }
  const options: SearchMode[] = ['Text'];
  if (doc.format === 'xml') options.push('XPath');
  if (['json', 'json5', 'jsonl'].includes(doc.format)) options.push('JSONPath');
  if (!options.includes(doc.searchMode)) doc.searchMode = 'Text';
  mode.replaceChildren(...options.map(value => node('option', '', value)));
  mode.value = doc.searchMode;
  reflectSearch();
}

function reflectSearch() {
  const doc = active?.kind === 'document' ? active : undefined;
  const count = hitCount;
  matchCount.value = pattern.value && doc ? count ? `${selectedHit + 1} / ${count.toLocaleString()}` : '0 matches' : '';
  matchCount.title = '';
  previousHit.disabled = nextHit.disabled = !count;
  replaceOne.disabled = !count || doc?.searchMode !== 'Text';
  replaceAll.disabled = !count || doc?.searchMode !== 'Text';
}

function clearHits() {
  searchSerial++;
  hits = [];
  hitCount = 0;
  hitPage = 0;
  selectedHit = -1;
  reflectSearch();
}

function scheduleSearch() {
  if (searchTimer !== undefined) window.clearTimeout(searchTimer);
  const doc = active;
  if (doc?.kind !== 'document' || !pattern.value || doc.parsed !== doc.revision) return;
  const token = ++searchSerial;
  const needle = pattern.value;
  searchTimer = window.setTimeout(() => {
    void invoke<{ hits: Match[]; count: number }>('search', { ...scope(doc), token, mode: doc.searchMode, pattern: needle }).then(result => {
      if (token !== searchSerial || active !== doc) return;
      hits = result.hits;
      hitCount = result.count;
      if (hits.length) navigate(1);
      else reflectSearch();
    }).catch(error => {
      if (token !== searchSerial || active !== doc) return;
      matchCount.value = 'Query error';
      matchCount.title = String(error);
      status(String(error), true);
    });
  }, 100);
}

function navigate(step: number) {
  if (active?.kind !== 'document' || !hitCount) return;
  const doc = active;
  selectedHit = (Math.max(selectedHit, -Number(step > 0)) + step + hitCount) % hitCount;
  const index = selectedHit;
  const token = searchSerial;
  const page = Math.floor(index / searchPageSize) * searchPageSize;
  reflectSearch();
  const showHit = (hit: Match | undefined) => {
    if (!hit || active !== doc || index !== selectedHit || token !== searchSerial) return;
    if (editPane.hidden) { doc.showEditor = true; layout(); }
    select(editor, doc.lineBreaks.offset(doc.editor.doc, hit.from), doc.lineBreaks.offset(doc.editor.doc, hit.to));
    if (hit.from === hit.to && hit.context) status(hit.context);
  };
  if (page === hitPage) showHit(hits[index - hitPage]);
  else run(async () => {
    const next = await invoke<Match[]>('search_page', { id: doc.id, token, start: page });
    if (active !== doc || token !== searchSerial || index !== selectedHit) return;
    hits = next;
    hitPage = page;
    showHit(hits[index - hitPage]);
  });
}

function applySource(doc: Doc, revision: number, text: string) {
  if (doc.revision !== revision || active !== doc) throw new Error('Document changed while the operation was running');
  const previous = source(doc);
  if (text === previous) return;
  const normal = normalize(text);
  const breaks = LineBreaks.read(text, doc.lineBreaks.preferred);
  const document = editor.state.doc;
  const before = document.toString();
  let start = 0;
  while (start < before.length && start < normal.length && before[start] === normal[start]) start++;
  let end = 0;
  while (end < before.length - start && end < normal.length - start && before[before.length - 1 - end] === normal[normal.length - 1 - end]) end++;
  if (normal !== before) {
    editor.dispatch({ changes: { from: start, to: before.length - end, insert: normal.slice(start, normal.length - end) } });
  }
  doc.lineBreaks = breaks;
  if (normal === before) {
    clearHits();
    scheduleParse(doc);
  }
  doc.rawEditsAt = doc.revision;
  updateTabDirty(doc);
}

async function changeMatches(all: boolean) {
  if (active?.kind !== 'document' || active.searchMode !== 'Text' || !hitCount) return;
  const doc = active;
  const term = pattern.value;
  const value = replacement.value;
  const hit = hits[selectedHit - hitPage];
  if (!all && !hit) return;
  const selection = all ? null : [hit.from, hit.to];
  await parsed(doc);
  const revision = doc.revision;
  const output = await invoke<string>('replace', { ...scope(doc), pattern: term, replacement: value, selection });
  applySource(doc, revision, output);
}

async function prettyPrint() {
  if (active?.kind !== 'document') return;
  const doc = active;
  await parsed(doc);
  if (doc.meta?.error) throw new Error(doc.meta.error);
  const revision = doc.revision;
  applySource(doc, revision, await invoke<string>('pretty_print', scope(doc)));
}

function openContext(tab: Doc, left: number, top: number) {
  hideMenus();
  context.replaceChildren(action('Compare file…', () => run(async () => {
    hideMenus();
    const path = await open({ multiple: false, filters });
    if (path) await compareWith(tab, await invoke<Loaded>('read_file', { path }));
  })));
  for (const other of tabs.values()) {
    if (other !== tab && other.kind === 'document') {
      context.append(action(`Compare with ${other.name}`, () => run(() => compareWith(tab, other))));
    }
  }
  context.hidden = false;
  context.style.left = `${Math.max(4, Math.min(left, window.innerWidth - context.offsetWidth - 4))}px`;
  context.style.top = `${Math.max(4, Math.min(top, window.innerHeight - context.offsetHeight - 4))}px`;
  context.querySelector('button')?.focus();
}

async function compareWith(doc: Doc, other: Doc | Loaded) {
  hideMenus();
  const id = ++nextId;
  status('comparing…');
  await parsed(doc);
  const left = { kind: 'document', ...scope(doc) };
  let right;
  if ('editor' in other) {
    await parsed(other);
    right = { kind: 'document', ...scope(other) };
  } else right = { kind: 'text', text: other.source };
  const meta = await invoke<DiffMeta>('compare', { id, left, right });
  const result: Comparison = { kind: 'diff', id, name: `${doc.name} + ${other.name}`, left: doc.name, right: other.name, meta };
  tabs.set(id, result);
  activate(result);
}

async function exportActive(destination: 'browser' | 'html' | 'pdf') {
  hideMenus();
  if (active?.kind !== 'document' || exporting) return;
  const doc = active;
  exporting = true;
  layout();
  try {
    await parsed(doc);
    const revision = doc.revision;
    const file = doc.name;
    let html: string;
    if (doc.format === 'md') html = await exportMarkdown(await invoke<string>('markdown_html', scope(doc)));
    else if (doc.format === 'csv' && doc.meta?.columns) {
      html = await invoke<string>('csv_export', { ...scope(doc), rows: [0, doc.meta.units], columns: [0, doc.meta.columns], output: 'html' });
    } else html = highlighted(source(doc), doc.format);
    if (doc.revision !== revision) throw new Error('Document changed during export');
    const output = exportDocument(file, html);
    if (destination === 'browser') {
      await invoke('open_html', { source: output });
      status('opened in browser');
      return;
    }
    const path = await save({ defaultPath: `${file}.${destination}`, filters: [{ name: destination.toUpperCase(), extensions: [destination] }] });
    if (!path) return;
    status('exporting…');
    await invoke(destination === 'pdf' ? 'save_pdf' : 'write_file', { path, source: output });
    status(`${destination.toUpperCase()} exported`);
  } finally {
    exporting = false;
    layout();
  }
}

pattern.addEventListener('input', () => { clearHits(); scheduleSearch(); });
pattern.addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); navigate(event.shiftKey ? -1 : 1); }
});
mode.addEventListener('change', () => {
  if (active?.kind !== 'document') return;
  const value = mode.value;
  if (value !== 'Text' && value !== 'XPath' && value !== 'JSONPath') return;
  active.searchMode = value;
  clearHits();
  scheduleSearch();
});
replaceRow.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target === replacement) { event.preventDefault(); run(() => changeMatches(event.ctrlKey)); }
});
document.addEventListener('pointerdown', event => {
  if (!(event.target instanceof Node)) return;
  const badge = formatTab && formatBadge(formatTab.id);
  if (!formatPicker.contains(event.target) && !badge?.contains(event.target)) closeFormatPicker();
  if (!context.contains(event.target)) context.hidden = true;
  if (!htmlGroup.contains(event.target)) { htmlMenu.hidden = true; htmlOptions.setAttribute('aria-expanded', 'false'); }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (formatTab) { event.preventDefault(); closeFormatPicker(true); }
    else if (!htmlMenu.hidden) { hideMenus(); htmlOptions.focus(); }
    else if (!context.hidden) { hideMenus(); tabList.querySelector<HTMLElement>('[aria-selected=true]')?.focus(); }
    return;
  }
  if (!event.ctrlKey || event.altKey || event.metaKey) return;
  switch (event.key.toLowerCase()) {
    case 's': event.preventDefault(); run(saveDocument); break;
    case 'o': event.preventDefault(); run(openDocuments); break;
    case 'n': event.preventDefault(); newDocument(); break;
    case 'f': event.preventDefault(); pattern.focus(); pattern.select(); break;
    case 'w': if (active) { event.preventDefault(); const tab = active; run(() => closeTab(tab)); } break;
    case 'tab': {
      if (!active || tabs.size < 2) return;
      event.preventDefault();
      const entries = [...tabs.values()];
      activate(entries[(entries.indexOf(active) + (event.shiftKey ? -1 : 1) + entries.length) % entries.length]);
      break;
    }
  }
}, { capture: true });

newDocument();
if ("__TAURI_INTERNALS__" in window) {
  run(async () => {
    await getCurrentWebview().onDragDropEvent(event => {
      const type = event.payload.type;
      app.classList.toggle('dragging', type === 'enter' || type === 'over');
      if (type === 'drop') {
        const paths = event.payload.paths;
        run(() => loadPaths(paths));
      }
    });
    await getCurrentWindow().onCloseRequested(async event => {
      if (closing) {
        event.preventDefault();
        return;
      }
      if (!Array.from(tabs.values()).some(dirty)) return;
      closing = true;
      try {
        const discard = await new Promise<boolean>(resolve => {
          closeDialog.returnValue = '';
          closeDialog.addEventListener('close', () => resolve(closeDialog.returnValue === 'discard'), { once: true });
          closeDialog.showModal();
          keepOpen.focus();
        });
        if (!discard) event.preventDefault();
      } catch (error) {
        event.preventDefault();
        status(String(error), true);
      } finally {
        closing = false;
      }
    });
  });
}
