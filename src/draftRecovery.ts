import { fileExtensions, type Result } from "./documentFormats";
import { initialTabs, type DocumentTab, type PreviewState, type TabsState } from "./documentTabs";
import type { CsvSelection } from "./csv";

export type EditorRecovery = { state: unknown; scrollTop: number; scrollLeft: number };
export type EditorRecoveries = Record<string, EditorRecovery>;
export type StoredTab = Omit<DocumentTab, "preview"> & { preview: Omit<PreviewState, "expanded"> & { expanded: string[] } };
export type RecoverySnapshot = {
  version: 1;
  tabs: StoredTab[];
  activeId: string;
  nextId: number;
  editors: EditorRecoveries;
  destinations: Record<string, unknown>;
  showEditor: boolean;
};
export type RecoveredWorkspace = { state: TabsState; editors: EditorRecoveries; destinations: Record<string, unknown>; showEditor: boolean };
export interface DraftStorage {
  read(): Promise<Result<unknown>>;
  write(snapshot: RecoverySnapshot | null): Promise<Result<void>>;
  close(): void;
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const position = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const integer = (value: unknown): value is number => position(value) && Number.isSafeInteger(value);
function selection(value: unknown): value is CsvSelection | null {
  if (value === null) return true;
  return record(value) && [value.anchor, value.focus].every((cell) => record(cell) && integer(cell.row) && integer(cell.column));
}
function storedTab(value: unknown): value is StoredTab {
  if (!record(value) || !record(value.preview)) return false;
  const preview = value.preview;
  return typeof value.id === "string" && !!value.id &&
    typeof value.fileName === "string" && !!value.fileName && typeof value.content === "string" &&
    typeof value.savedName === "string" && typeof value.savedContent === "string" &&
    typeof value.language === "string" && Object.prototype.hasOwnProperty.call(fileExtensions, value.language) &&
    typeof value.manualFormat === "boolean" && typeof value.isDirty === "boolean" && typeof value.isUntitled === "boolean" &&
    position(preview.scrollTop) && position(preview.scrollLeft) && integer(preview.activeRow) && integer(preview.activeMatch) &&
    typeof preview.query === "string" && (preview.searchMode === "Text" || preview.searchMode === "JSONPath") &&
    (preview.delimiter === "," || preview.delimiter === ";" || preview.delimiter === "|") && selection(preview.selection) &&
    Array.isArray(preview.expanded) && preview.expanded.every((id) => typeof id === "string");
}

export function recoverySnapshot(state: TabsState, editors: EditorRecoveries, showEditor: boolean, destinations: Record<string, unknown> = {}): RecoverySnapshot | null {
  const tabs = state.tabs.filter((tab) => tab.isDirty || tab.isUntitled);
  if (!tabs.length) return null;
  const ids = new Set(tabs.map((tab) => tab.id));
  return {
    version: 1,
    tabs: tabs.map((tab) => ({ ...tab, message: "", preview: { ...tab.preview, expanded: [...tab.preview.expanded] } })),
    activeId: ids.has(state.activeId) ? state.activeId : tabs[0].id,
    nextId: state.nextId, showEditor,
    editors: Object.fromEntries(Object.entries(editors).filter(([id]) => ids.has(id))),
    destinations: Object.fromEntries(Object.entries(destinations).filter(([id]) => ids.has(id))),
  };
}

export function restoreWorkspace(value: unknown): Result<RecoveredWorkspace> {
  if (value === null || value === undefined) return { ok: true, value: { state: initialTabs(), editors: {}, destinations: {}, showEditor: true } };
  if (!record(value) || value.version !== 1 || !Array.isArray(value.tabs) || !value.tabs.every(storedTab) ||
      !integer(value.nextId) || value.nextId < 1 || typeof value.activeId !== "string" ||
      !record(value.editors) || !record(value.destinations) || typeof value.showEditor !== "boolean") return { ok: false, error: "Recovery data invalid" };
  const tabs: DocumentTab[] = value.tabs.map((tab) => ({ ...tab, message: "",
    isDirty: tab.content !== tab.savedContent || tab.fileName !== tab.savedName,
    preview: { ...tab.preview, expanded: new Set(tab.preview.expanded) },
  })).filter((tab) => tab.isDirty || tab.isUntitled);
  const ids = new Set(tabs.map((tab) => tab.id));
  if (ids.size !== tabs.length) return { ok: false, error: "Recovery data invalid" };
  const editors: EditorRecoveries = {};
  for (const [id, editor] of Object.entries(value.editors)) {
    if (ids.has(id) && record(editor) && position(editor.scrollTop) && position(editor.scrollLeft) && record(editor.state)) editors[id] = { state: editor.state, scrollTop: editor.scrollTop, scrollLeft: editor.scrollLeft };
  }
  const nextId = tabs.reduce((next, tab) => Math.max(next, /^\d+$/.test(tab.id) ? Number(tab.id) + 1 : 1), value.nextId);
  if (!Number.isSafeInteger(nextId)) return { ok: false, error: "Recovery data invalid" };
  return { ok: true, value: {
    state: tabs.length ? { tabs, activeId: ids.has(value.activeId) ? value.activeId : tabs[0].id, nextId } : initialTabs(),
    editors, destinations: Object.fromEntries(Object.entries(value.destinations).filter(([id]) => ids.has(id))), showEditor: value.showEditor,
  } };
}

// Keep the unload checkpoint small: document text and history stay in IndexedDB.
export function recoveryCheckpoint(snapshot: RecoverySnapshot | null) {
  return {
    version: 1,
    activeId: snapshot?.activeId ?? "",
    nextId: snapshot?.nextId ?? 1,
    showEditor: snapshot?.showEditor ?? true,
    tabs: snapshot?.tabs.map(({ id, fileName, language, manualFormat, preview }) => ({ id, fileName, language, manualFormat, preview })) ?? [],
    editors: Object.fromEntries(Object.entries(snapshot?.editors ?? {}).flatMap(([id, editor]) => {
      if (!record(editor.state) || typeof editor.state.doc !== "string") return [];
      return [[id, { selection: editor.state.selection, docLength: editor.state.doc.length, scrollTop: editor.scrollTop, scrollLeft: editor.scrollLeft }]];
    })),
  };
}

export function applyRecoveryCheckpoint(value: unknown, checkpoint: unknown): unknown {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.tabs) || !record(value.editors) ||
      !record(checkpoint) || checkpoint.version !== 1 || !Array.isArray(checkpoint.tabs) || !record(checkpoint.editors)) return value;
  const metadataTabs = checkpoint.tabs;
  const tabs = value.tabs.flatMap((tab: unknown) => {
    if (!storedTab(tab)) return [tab];
    const metadata: unknown = metadataTabs.find((entry: unknown) => record(entry) && entry.id === tab.id);
    if (!record(metadata)) return [];
    const merged = { ...tab, fileName: metadata.fileName, language: metadata.language, manualFormat: metadata.manualFormat, preview: metadata.preview };
    return [storedTab(merged) ? merged : tab];
  });
  const editors = { ...value.editors };
  for (const [id, editor] of Object.entries(editors)) {
    const metadata: unknown = checkpoint.editors[id];
    if (!record(editor) || !record(editor.state) || typeof editor.state.doc !== "string" || !record(metadata) ||
        metadata.docLength !== editor.state.doc.length || !position(metadata.scrollTop) || !position(metadata.scrollLeft) || !record(metadata.selection)) continue;
    const ranges = metadata.selection.ranges;
    const docLength = editor.state.doc.length;
    if (!Array.isArray(ranges) || !integer(metadata.selection.main) || metadata.selection.main >= ranges.length ||
        !ranges.every((range: unknown) => record(range) && integer(range.anchor) && integer(range.head) && range.anchor <= docLength && range.head <= docLength)) continue;
    editors[id] = { state: { ...editor.state, selection: metadata.selection }, scrollTop: metadata.scrollTop, scrollLeft: metadata.scrollLeft };
  }
  return { ...value, tabs, editors, activeId: typeof checkpoint.activeId === "string" ? checkpoint.activeId : value.activeId,
    nextId: integer(checkpoint.nextId) ? checkpoint.nextId : value.nextId,
    showEditor: typeof checkpoint.showEditor === "boolean" ? checkpoint.showEditor : value.showEditor };
}
