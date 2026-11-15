import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { escapeBareXmlAmpersands, fileAccept, fileExtensions, isSupportedFile, languageFor, parseData, prettyPrint, type Language } from "./documentFormats";
import { pastedPatch, tabsReducer, type PreviewState, type TabPatch, type LoadedDocument } from "./documentTabs";
import { useEditorSessions } from "./useEditorSessions";
import type { SourceTarget } from "./sourceNavigation";
import { useDraftRecovery } from "./useDraftRecovery";
import type { RecoveredWorkspace } from "./draftRecovery";
import { cancelled, droppedHandles, isFileDestination, saveBrowserFile, type BrowserFileHandle, type FileDestination } from "./fileAccess";
import { TabBar } from "./TabBar";
import { CsvPreview } from "./CsvPreview";
import { isCsvDelimiter, parseCsv } from "./csv";
import { PlainTextPreview } from "./PlainTextPreview";
import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import "./App.css";

const MarkdownPreview = lazy(() => import("./MarkdownPreview").then((module) => ({ default: module.MarkdownPreview })));
const ROW_HEIGHT = 26;
type RowType = "root" | "branch" | "string" | "number" | "boolean" | "null";
type TreeNode = { id: string; key: string; value: string; type: Exclude<RowType, "root">; childCount: number; childAt?: (index: number) => TreeNode; source?: SourceTarget };
type TreeRow = Omit<TreeNode, "type"> & { depth: number; type: RowType };
type ParseResult = { root?: TreeNode; data?: unknown; xmlDocument?: Document; dataAvailable: boolean; error?: string; elapsed: number };
type PathMatch = { key: string; value: unknown; path: (string | number)[] };
type PathResult = { matches?: PathMatch[]; xmlNodes?: Node[]; error?: string };

function FolderIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 6.5h6l1.7 2H20a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7.5a1 1 0 0 1 .5-1Z" /></svg>; }
function SearchIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3" /><path d="m16 16 4.3 4.3" /></svg>; }
function CopyIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="10.5" height="11" rx="1" /><path d="M15.8 8V5.5a1 1 0 0 0-1-1H5.5a1 1 0 0 0-1 1V15a1 1 0 0 0 1 1H8" /></svg>; }
function LinkIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.2 13.8a3.5 3.5 0 0 0 5 0l2-2a3.5 3.5 0 0 0-5-5l-1.1 1.1" /><path d="M13.8 10.2a3.5 3.5 0 0 0-5 0l-2 2a3.5 3.5 0 0 0 5 5l1.1-1.1" /></svg>; }
function SaveIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3.5h11l3 3V20a.5.5 0 0 1-.5.5h-13A.5.5 0 0 1 5 20V3.5Z" /><path d="M8 3.5v5h7v-5M8 20.5v-7h8v7" /></svg>; }
function CodeIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18" /></svg>; }

function scalarNode(key: string, value: unknown, id: string): TreeNode {
  if (value === null || value === undefined) return { id, key, value: "null", type: "null", childCount: 0 };
  if (typeof value === "boolean") return { id, key, value: String(value), type: "boolean", childCount: 0 };
  if (typeof value === "number" || typeof value === "bigint") return { id, key, value: String(value), type: "number", childCount: 0 };
  return { id, key, value: JSON.stringify(value instanceof Date ? value.toISOString() : String(value)), type: "string", childCount: 0 };
}

function dataNode(key: string, value: unknown, id: string, path?: readonly (string | number)[]): TreeNode {
  const source: SourceTarget | undefined = path && { kind: "json", path };
  if (Array.isArray(value)) return { id, key, value: `[${value.length}]`, type: "branch", source, childCount: value.length, childAt: (index) => dataNode(String(index), value[index], `${id}/${index}`, path && [...path, index]) };
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const entries = Object.entries(value as Record<string, unknown>);
    return { id, key, value: `{${entries.length}}`, type: "branch", source, childCount: entries.length, childAt: (index) => dataNode(entries[index][0], entries[index][1], `${id}/${index}`, path && [...path, entries[index][0]]) };
  }
  return { ...scalarNode(key, value, id), source };
}

function xmlNode(key: string, node: Node, id: string): TreeNode {
  const source: SourceTarget = { kind: "xml", node };
  if (!(node instanceof Element)) return { ...scalarNode(key, node.nodeType === Node.TEXT_NODE ? node.textContent?.trim() : node.nodeValue, id), source };
  if (!node.attributes.length && !node.children.length && node.textContent?.trim()) return { ...scalarNode(key, node.textContent.trim(), id), source };
  const children: Array<{ key: string; node: Node }> = [];
  for (const attribute of Array.from(node.attributes)) children.push({ key: `@${attribute.name}`, node: attribute });
  for (const child of Array.from(node.childNodes)) {
    if (child instanceof Element) children.push({ key: child.tagName, node: child });
    if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) children.push({ key: "#text", node: child });
  }
  return { id, key, value: `{${children.length}}`, type: "branch", source, childCount: children.length, childAt: (index) => xmlNode(children[index].key, children[index].node, `${id}/${index}`) };
}

function parseDocument(documentText: string, language: Language): ParseResult {
  const start = performance.now();
  try {
    if (!documentText.trim()) return { dataAvailable: false, elapsed: performance.now() - start };
    if (language === "Markdown" || language === "Text" || language === "CSV" || language === "SQL") return { dataAvailable: false, elapsed: performance.now() - start };
    if (language === "XML") {
      const document = parseXmlForPreview(documentText);
      const error = document.querySelector("parsererror");
      if (error) throw new Error(error.textContent?.trim() || "Invalid XML");
      return { root: xmlNode("root", document.documentElement, "root"), xmlDocument: document, dataAvailable: false, elapsed: performance.now() - start };
    }
    const result = parseData(documentText, language);
    if (!result.ok) return { dataAvailable: false, error: result.error, elapsed: performance.now() - start };
    return { root: dataNode("root", result.value, "root", language === "JSON" ? [] : undefined), data: result.value, dataAvailable: true, elapsed: performance.now() - start };
  } catch (error) { return { dataAvailable: false, error: error instanceof Error ? error.message : "Unable to parse document", elapsed: performance.now() - start }; }
}

function jsonPath(data: unknown, path: string): PathResult {
  if (!path.startsWith("$")) return { error: "JSONPath must start with $" };
  let matches: PathMatch[] = [{ key: "root", value: data, path: [] }];
  let cursor = 1;
  while (cursor < path.length) {
    let key: string;
    if (path.startsWith("..", cursor)) {
      const match = path.slice(cursor + 2).match(/^[A-Za-z_$][\w$-]*/);
      if (!match) return { error: `Expected a property at character ${cursor + 2}` };
      key = match[0];
      const descendants: PathMatch[] = [];
      const pending = [...matches];
      const visited = new WeakSet<object>();
      while (pending.length) {
        const current = pending.pop();
        const value = current?.value;
        if (!current || !value || typeof value !== "object") continue;
        if (visited.has(value)) continue;
        visited.add(value);
        for (const [childKey, childValue] of Object.entries(value)) {
          const child = { key: childKey, value: childValue, path: [...current.path, Array.isArray(value) ? Number(childKey) : childKey] };
          if (childKey === key) descendants.push(child);
          if (childValue && typeof childValue === "object") pending.push(child);
        }
      }
      matches = descendants;
      cursor += key.length + 2;
      continue;
    }
    if (path[cursor] === ".") {
      const match = path.slice(cursor + 1).match(/^[A-Za-z_$][\w$-]*/);
      if (!match) return { error: `Expected a property at character ${cursor + 1}` };
      key = match[0];
      cursor += key.length + 1;
    } else if (path[cursor] === "[") {
      const close = path.indexOf("]", cursor + 1);
      if (close === -1) return { error: "Missing closing ]" };
      const token = path.slice(cursor + 1, close).trim();
      if (/^\d+$/.test(token)) key = token;
      else if (/^(["']).*\1$/.test(token)) {
        try { key = JSON.parse(token[0] === "'" ? `"${token.slice(1, -1).replace(/"/g, '\\"')}"` : token); } catch { return { error: "Invalid bracket property" }; }
      } else return { error: "Use a property name or array index inside []" };
      cursor = close + 1;
    } else return { error: `Unexpected character ${path[cursor]}` };
    matches = matches.flatMap((match) => {
      if (Array.isArray(match.value) && /^\d+$/.test(key)) return Number(key) in match.value ? [{ key, value: match.value[Number(key)], path: [...match.path, Number(key)] }] : [];
      if (match.value && typeof match.value === "object" && key in match.value) return [{ key, value: (match.value as Record<string, unknown>)[key], path: [...match.path, key] }];
      return [];
    });
  }
  return { matches };
}

function dataMatchesNode(matches: PathMatch[], language: Language): TreeNode {
  if (matches.length === 1) return dataNode(matches[0].key, matches[0].value, "root", language === "JSON" ? matches[0].path : undefined);
  return { id: "root", key: "matches", value: `[${matches.length}]`, type: "branch", childCount: matches.length,
    childAt: (index) => dataNode(String(index), matches[index].value, `root/${index}`, language === "JSON" ? matches[index].path : undefined) };
}

function xmlResultNode(node: Node, id: string): TreeNode {
  if (node instanceof Element) return xmlNode(node.tagName, node, id);
  if (node.nodeType === Node.ATTRIBUTE_NODE) return xmlNode(`@${node.nodeName}`, node, id);
  return { ...scalarNode(node.nodeName, node.nodeValue, id), source: { kind: "xml", node } };
}

function xmlPath(document: Document, path: string): PathResult {
  try {
    const result = document.evaluate(path, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    return { xmlNodes: Array.from({ length: result.snapshotLength }, (_, index) => result.snapshotItem(index)!).filter((node): node is Node => node !== null) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid XPath" };
  }
}

function xmlMatchesNode(nodes: Node[]): TreeNode {
  if (nodes.length === 1) return xmlResultNode(nodes[0], "root");
  return { id: "root", key: "matches", value: `[${nodes.length}]`, type: "branch", childCount: nodes.length, childAt: (index) => xmlResultNode(nodes[index], `root/${index}`) };
}

function directExpanded(node: TreeNode, expanded: Set<string>) {
  const prefix = `${node.id}/`;
  return Array.from(expanded, (id) => id.startsWith(prefix) ? id.slice(prefix.length) : "").filter((part) => /^\d+$/.test(part)).map(Number).filter((index) => index < node.childCount).sort((left, right) => left - right);
}

function visibleCount(node: TreeNode, expanded: Set<string>): number {
  if (!node.childAt || !expanded.has(node.id)) return 1;
  return 1 + node.childCount + directExpanded(node, expanded).reduce((extra, index) => extra + visibleCount(node.childAt!(index), expanded) - 1, 0);
}

function rowAt(node: TreeNode, rowIndex: number, depth: number, expanded: Set<string>): TreeRow {
  if (rowIndex === 0) return { ...node, depth, type: depth === 0 ? "root" : node.type };
  if (!node.childAt || !expanded.has(node.id)) throw new Error("Row is not visible");
  let extraBefore = 0;
  for (const childIndex of directExpanded(node, expanded)) {
    const renderedStart = childIndex + extraBefore;
    const child = node.childAt(childIndex);
    const childRows = visibleCount(child, expanded);
    if (rowIndex - 1 < renderedStart) return rowAt(node.childAt(rowIndex - 1 - extraBefore), 0, depth + 1, expanded);
    if (rowIndex - 1 < renderedStart + childRows) return rowAt(child, rowIndex - 1 - renderedStart, depth + 1, expanded);
    extraBefore += childRows - 1;
  }
  return rowAt(node.childAt(rowIndex - 1 - extraBefore), 0, depth + 1, expanded);
}

function rowIndexForId(node: TreeNode, id: string, expanded: Set<string>, start = 0): number {
  if (node.id === id) return start;
  if (!node.childAt || !expanded.has(node.id) || !id.startsWith(`${node.id}/`)) return -1;
  const childIndex = Number(id.slice(node.id.length + 1).split("/", 1)[0]);
  if (!Number.isInteger(childIndex) || childIndex < 0 || childIndex >= node.childCount) return -1;
  let childStart = start + childIndex + 1;
  for (const expandedIndex of directExpanded(node, expanded)) {
    if (expandedIndex >= childIndex) break;
    childStart += visibleCount(node.childAt(expandedIndex), expanded) - 1;
  }
  const child = node.childAt(childIndex);
  return child.id === id ? childStart : rowIndexForId(child, id, expanded, childStart);
}

function parseXmlForPreview(text: string): Document {
  return new DOMParser().parseFromString(escapeBareXmlAmpersands(text), "application/xml");
}

function isValidXml(text: string): boolean {
  const document = parseXmlForPreview(text);
  return document.documentElement !== null && !document.querySelector("parsererror");
}

function App() {
  const recovery = useDraftRecovery();
  const pendingDrops = useRef<PendingDrop[]>([]);
  if (!recovery.workspace) return <main className="app-shell" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
    event.preventDefault();
    pendingDrops.current.push({ files: Array.from(event.dataTransfer.files).filter(({ name }) => isSupportedFile(name)), handles: droppedHandles(event.dataTransfer.items) });
  }}><span role="status">Loading</span></main>;
  return <Workspace recovery={recovery} workspace={recovery.workspace} pendingDrops={pendingDrops.current} />;
}

type PendingDrop = { files: File[]; handles: Promise<BrowserFileHandle[]> };
type WorkspaceProps = { recovery: ReturnType<typeof useDraftRecovery>; workspace: RecoveredWorkspace; pendingDrops: PendingDrop[] };

function Workspace({ recovery, workspace, pendingDrops }: WorkspaceProps) {
  const [state, dispatch] = useReducer(tabsReducer, workspace.state);
  useEffect(() => { recovery.releaseInitial(); }, [recovery.releaseInitial]);
  const tab = state.tabs.find((entry) => entry.id === state.activeId) ?? state.tabs[0];
  const { content: documentText, language, fileName, preview, message: saveMessage } = tab;
  const { expanded, scrollTop, scrollLeft, query, searchMode, activeRow, activeMatch: activePreviewMatch } = preview;
  const stateRef = useRef(state);
  stateRef.current = state;
  const fileInput = useRef<HTMLInputElement>(null);
  const treeScroll = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ height: 540, width: 600 });
  const [showEditor, setShowEditor] = useState(workspace.showEditor);
  const [columnSelection, setColumnSelection] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [replacement, setReplacement] = useState("");
  const showEditorRef = useRef(showEditor);
  showEditorRef.current = showEditor;
  const destinations = useRef(new Map<string, FileDestination>(Object.entries(workspace.destinations).flatMap(([id, target]) => isFileDestination(target) ? [[id, target]] : [])));
  const saving = useRef(new Set<string>());
  const persist = useRef<() => void>(() => undefined);
  const persistTimer = useRef<number | undefined>(undefined);
  const schedulePersistence = () => {
    window.clearTimeout(persistTimer.current);
    persistTimer.current = window.setTimeout(() => persist.current(), 80);
  };
  const [draggingFile, setDraggingFile] = useState(false);
  const [previewMatchCount, setPreviewMatchCount] = useState(0);
  const tabIds = useMemo(() => state.tabs.map((entry) => entry.id), [state.tabs]);
  const update = (patch: TabPatch) => dispatch({ type: "update", id: tab.id, patch });
  const updatePreview = (patch: Partial<PreviewState>) => dispatch({ type: "preview", id: tab.id, patch });
  const setSaveMessage = (message: string) => update({ message });
  const parsed = useMemo(() => parseDocument(documentText, language), [documentText, language]);
  const csv = useMemo(() => language === "CSV" ? parseCsv(documentText, preview.delimiter) : null, [documentText, language, preview.delimiter]);
  const isMarkdown = language === "Markdown";
  const isPlainText = language === "Text";
  const isCsv = language === "CSV";
  const isSql = language === "SQL";
  const isTextPreview = isMarkdown || isPlainText || isCsv || isSql;
  const effectiveSearchMode = isTextPreview ? "Text" : searchMode;
  const editorSession = useEditorSessions({ tab, tabIds, recovered: workspace.editors, columnSelection, searchQuery: effectiveSearchMode === "Text" ? query : "",
    onSessionChange: schedulePersistence, onRecoveryError: recovery.reportError, onChange: (id, content, pasted) => {
    const source = stateRef.current.tabs.find((entry) => entry.id === id);
    if (!source || source.content === content) return;
    dispatch({ type: "update", id, patch: pasted ? pastedPatch(source, content, isValidXml) : { content, message: "" } });
    dispatch({ type: "preview", id, patch: { activeMatch: 0, selection: null } });
  } });

  persist.current = () => {
    window.clearTimeout(persistTimer.current);
    const ids = new Set(stateRef.current.tabs.filter((entry) => entry.isDirty || entry.isUntitled).map((entry) => entry.id));
    recovery.persist(stateRef.current, editorSession.capture(ids), showEditorRef.current, Object.fromEntries(destinations.current));
  };

  useLayoutEffect(() => {
    const ids = new Set(state.tabs.map((entry) => entry.id));
    for (const id of destinations.current.keys()) if (!ids.has(id)) destinations.current.delete(id);
    persist.current();
  }, [state, showEditor, recovery.persist]);

  useEffect(() => {
    const flush = () => persist.current();
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(persistTimer.current);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useLayoutEffect(() => {
    const element = treeScroll.current;
    if (!element) return;
    element.scrollTop = tab.preview.scrollTop;
    element.scrollLeft = tab.preview.scrollLeft;
    setPreviewMatchCount(0);
  }, [tab.id]);

  useLayoutEffect(() => {
    const element = treeScroll.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewport({ height: element.clientHeight, width: element.clientWidth }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const pathName = language === "XML" ? "XPath" : "JSONPath";
  const pathResult = effectiveSearchMode === "JSONPath" && query ? language === "XML" ? parsed.xmlDocument ? xmlPath(parsed.xmlDocument, query) : { error: "XPath is unavailable while XML is invalid" } : parsed.dataAvailable ? jsonPath(parsed.data, query) : { error: "JSONPath is unavailable while the document is invalid" } : undefined;
  const pathRoot = pathResult?.matches ? dataMatchesNode(pathResult.matches, language) : undefined;
  const xmlPathRoot = pathResult?.xmlNodes ? xmlMatchesNode(pathResult.xmlNodes) : undefined;
  const pathMatchCount = pathResult?.matches?.length ?? pathResult?.xmlNodes?.length;
  const displayRoot = isTextPreview ? undefined : pathResult ? pathRoot || xmlPathRoot : parsed.root;
  const displayError = isCsv ? csv && !csv.ok ? csv.error : undefined : isTextPreview ? undefined : parsed.error || pathResult?.error;
  const totalRows = displayRoot ? visibleCount(displayRoot, expanded) : 0;
  const start = Math.min(totalRows, Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 8));
  const end = Math.min(totalRows, Math.ceil((scrollTop + viewport.height) / ROW_HEIGHT) + 10);
  const matches = (row: TreeRow) => effectiveSearchMode === "JSONPath" || !query || `${row.key} ${row.value}`.toLowerCase().includes(query.toLowerCase());
  const toggle = (node: Pick<TreeNode, "id" | "childAt">) => {
    if (!node.childAt) return;
    const next = new Set(expanded);
    if (next.has(node.id)) next.delete(node.id); else next.add(node.id);
    updatePreview({ expanded: next });
  };

  function activateRow(row: number) {
    const next = Math.max(0, Math.min(row, totalRows - 1));
    updatePreview({ activeRow: next });
    const container = treeScroll.current;
    if (!container) return;
    const top = next * ROW_HEIGHT;
    if (top < container.scrollTop) container.scrollTop = top;
    if (top + ROW_HEIGHT > container.scrollTop + container.clientHeight) container.scrollTop = top - container.clientHeight + ROW_HEIGHT;
    container.focus();
  }

  function navigateTree(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!displayRoot || !totalRows) return;
    const row = rowAt(displayRoot, Math.min(activeRow, totalRows - 1), 0, expanded);
    if (event.key === "ArrowDown") activateRow(activeRow + 1);
    else if (event.key === "ArrowUp") activateRow(activeRow - 1);
    else if (event.key === "ArrowRight" && row.childAt) {
      if (!expanded.has(row.id)) toggle(row);
      else activateRow(activeRow + 1);
    } else if (event.key === "ArrowLeft") {
      if (row.childAt && expanded.has(row.id)) toggle(row);
      else if (!row.childAt) {
        const parentId = row.id.slice(0, row.id.lastIndexOf("/"));
        const parentIndex = parentId ? rowIndexForId(displayRoot, parentId, expanded) : -1;
        if (parentIndex < 0) return;
        const parent = rowAt(displayRoot, parentIndex, 0, expanded);
        if (!parent.childAt || !expanded.has(parent.id)) return;
        toggle(parent);
        activateRow(parentIndex);
      } else return;
    } else return;
    event.preventDefault();
  }

  const saveFile = useCallback(async () => {
    const current = stateRef.current;
    const source = current.tabs.find((entry) => entry.id === current.activeId);
    if (!source || saving.current.has(source.id)) return;
    const { id, fileName, content, language } = source;
    saving.current.add(id);
    const saved = (exportedName: string, message: string) => dispatch({ type: "saved", id, fileName, content, exportedName, message });
    try {
      const previous = destinations.current.get(id);
      if (!isTauri()) {
        const result = await saveBrowserFile(fileName, content, previous);
        if (result.status === "cancelled") return;
        if (result.status === "error") { dispatch({ type: "update", id, patch: { message: result.error } }); return; }
        if (result.status === "saved") {
          if (stateRef.current.tabs.some((entry) => entry.id === id)) destinations.current.set(id, result.destination);
          saved(result.fileName, "saved");
          return;
        }
        const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        saved(fileName, "downloaded");
        return;
      }
      const extensions = [fileName.split(".").pop() || fileExtensions[language][0]];
      const filters = [{ name: `${language} files`, extensions }];
      const reusePath = previous?.kind === "native" && previous.fileName === fileName;
      let path = reusePath ? previous.path : await save({ defaultPath: fileName, filters });
      if (!path) return;
      try { await writeTextFile(path, content); }
      catch (error) {
        if (!reusePath) throw error;
        // Tauri file scopes may need authorization again after an app restart.
        path = await save({ defaultPath: path, filters });
        if (!path) return;
        await writeTextFile(path, content);
      }
      const exportedName = path.split(/[\\/]/).pop() || fileName;
      if (stateRef.current.tabs.some((entry) => entry.id === id)) destinations.current.set(id, { kind: "native", path, fileName: exportedName });
      saved(exportedName, "saved");
    } catch {
      dispatch({ type: "update", id, patch: { message: "save failed" } });
    } finally { saving.current.delete(id); }
  }, []);

  function formatDocument() {
    if (language === "XML" && parsed.error) { setSaveMessage(`format failed: ${parsed.error}`); return; }
    const result = prettyPrint(documentText, language);
    if (!result.ok) { setSaveMessage(`format failed: ${result.error}`); return; }
    update({ content: result.value, message: "formatted" });
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (!["s", "n", "w", "tab"].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === "s") void saveFile();
      if (key === "n") dispatch({ type: "new" });
      if (key === "w") dispatch({ type: "close", id: stateRef.current.activeId });
      if (key === "tab") dispatch({ type: "cycle", direction: event.shiftKey ? -1 : 1 });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [saveFile]);

  const loadPaths = useCallback(async (paths: string[]) => {
    const documents: LoadedDocument[] = [];
    const results = await Promise.allSettled(paths.filter(isSupportedFile).map(async (path) => {
      const id = crypto.randomUUID();
      const fileName = path.split(/[\\/]/).pop() || path;
      const content = await readTextFile(path);
      return { id, fileName, content, path };
    }));
    for (const result of results) if (result.status === "fulfilled") {
      const { id, fileName, content, path } = result.value;
      destinations.current.set(id, { kind: "native", path, fileName });
      documents.push({ id, fileName, content });
    }
    dispatch({ type: "open", documents });
    if (results.some((result) => result.status === "rejected")) dispatch({ type: "update", id: stateRef.current.activeId, patch: { message: "open failed" } });
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onDragDropEvent((event) => {
      if (event.payload.type === "over") setDraggingFile(true);
      else if (event.payload.type === "drop") { setDraggingFile(false); void loadPaths(event.payload.paths); }
      else setDraggingFile(false);
    }).then((listener) => {
      if (disposed) listener(); else unlisten = listener;
    }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, [loadPaths]);

  async function loadFiles(files: File[], handles: BrowserFileHandle[] = []) {
    const results = await Promise.allSettled(files.map(async (file, index) => {
      const id = crypto.randomUUID();
      const content = await file.text();
      const handle = handles[index];
      return { id, fileName: file.name, content, handle };
    }));
    const documents = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    for (const document of documents) if (document.handle) destinations.current.set(document.id, { kind: "browser", handle: document.handle, fileName: document.fileName });
    dispatch({ type: "open", documents });
    if (results.some((result) => result.status === "rejected")) dispatch({ type: "update", id: stateRef.current.activeId, patch: { message: "open failed" } });
  }

  async function chooseFiles() {
    try {
      if (isTauri()) {
        const paths = await openDialog({ multiple: true, directory: false, filters: [{ name: "Files", extensions: Object.values(fileExtensions).flat() }] });
        if (paths) await loadPaths(Array.isArray(paths) ? paths : [paths]);
      } else if (window.showOpenFilePicker) {
        const handles = await window.showOpenFilePicker({ multiple: true });
        const results = await Promise.allSettled(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
        const opened = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
        await loadFiles(opened.map((entry) => entry.file), opened.map((entry) => entry.handle));
        if (results.some((result) => result.status === "rejected")) setSaveMessage("open failed");
      } else fileInput.current?.click();
    } catch (error) { if (!cancelled(error)) setSaveMessage("open failed"); }
  }

  async function openFile(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    await loadFiles(files);
  }

  async function dropFile(event: React.DragEvent<HTMLElement>) {
    event.preventDefault();
    setDraggingFile(false);
    const pending = droppedHandles(event.dataTransfer.items);
    const files = Array.from(event.dataTransfer.files).filter(({ name }) => isSupportedFile(name));
    const handles = (await pending).filter((handle) => isSupportedFile(handle.name));
    if (handles.length === files.length && handles.length) await loadFiles(files, handles);
    else await loadFiles(files);
  }

  useEffect(() => {
    for (const drop of pendingDrops.splice(0)) void drop.handles.then((handles) => {
      const supported = handles.filter((handle) => isSupportedFile(handle.name));
      return loadFiles(drop.files, supported.length === drop.files.length ? supported : []);
    });
  }, [pendingDrops]);

  const bytes = useMemo(() => new TextEncoder().encode(documentText).length, [documentText]);
  const fileSize = bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  const csvRows = csv?.ok ? csv.value.rows.length : 0;

  return <main className={`app-shell ${draggingFile ? "is-dropping" : ""}`} onDragOver={(event) => event.preventDefault()} onDragEnter={(event) => { if (Array.from(event.dataTransfer.types).includes("Files")) setDraggingFile(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFile(false); }} onDrop={dropFile}>
    <header className="topbar"><div className="brand"><img className="brand-mark" src={`${import.meta.env.BASE_URL}viewMosch.svg`} alt="" /><strong>viewMosch</strong></div><div className="file-actions"><button className="open-button" onClick={() => void chooseFiles()}><FolderIcon />Open <span>file</span></button><button className="open-button" onClick={() => void saveFile()}><SaveIcon />Save <kbd>Ctrl+S</kbd></button></div><input ref={fileInput} className="file-input" type="file" accept={fileAccept} multiple onChange={openFile} /></header>
    <section className="toolbar" aria-label="Search">
      <div className="search-box" style={{ position: "relative" }} onKeyDown={(event) => { if (event.key === "Escape") setShowReplace(false); }}><button className="nav-button" aria-label="Toggle replace" title="Replace" aria-expanded={showReplace && effectiveSearchMode === "Text"} aria-controls="replace-controls" onClick={() => {
        const next = !showReplace || effectiveSearchMode !== "Text";
        setShowReplace(next);
        if (next) updatePreview({ searchMode: "Text" });
      }}><svg viewBox="0 0 16 16" aria-hidden="true"><path d={showReplace && effectiveSearchMode === "Text" ? "m4 6 4 4 4-4" : "m6 4 4 4-4 4"} /></svg></button><SearchIcon /><input aria-label="Search document" value={query} onChange={(event) => updatePreview({ query: event.target.value, activeMatch: 0 })} placeholder={effectiveSearchMode === "JSONPath" ? language === "XML" ? "//pageSize" : "$.version" : "text"} />
        {showReplace && effectiveSearchMode === "Text" && <div id="replace-controls" role="group" aria-label="Replace" style={{ position: "absolute", top: "calc(100% + 5px)", left: -1, right: -1, zIndex: 5, padding: 8, border: "1px solid #36383e", borderRadius: 5, background: "#111216", boxShadow: "0 5px 12px #0008" }}>
          <div className="search-box"><input aria-label="Replace with" value={replacement} onChange={(event) => setReplacement(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && editorSession.hasSearchMatch) { event.preventDefault(); editorSession.replace(replacement, event.ctrlKey || event.metaKey); } }} placeholder="text" /></div>
          <div className="editor-actions" style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}><button disabled={!editorSession.hasSearchMatch} style={{ opacity: editorSession.hasSearchMatch ? 1 : 0.4 }} onClick={() => editorSession.replace(replacement, false)}>Replace first</button><button disabled={!editorSession.hasSearchMatch} style={{ opacity: editorSession.hasSearchMatch ? 1 : 0.4 }} onClick={() => editorSession.replace(replacement, true)}>Replace All</button></div>
        </div>}
      </div>
      <div className="search-mode"><button className={effectiveSearchMode === "Text" ? "active" : ""} onClick={() => updatePreview({ searchMode: "Text" })}>Text</button>{!isTextPreview && <button className={effectiveSearchMode === "JSONPath" ? "active" : ""} onClick={() => updatePreview({ searchMode: "JSONPath" })}>{pathName}</button>}</div>
      <span className="match-count" aria-live="polite">{isTextPreview && query ? previewMatchCount ? `${Math.min(activePreviewMatch, previewMatchCount - 1) + 1} / ${previewMatchCount}` : "0 matches" : pathMatchCount !== undefined ? `${pathMatchCount} match${pathMatchCount === 1 ? "" : "es"}` : query ? "visible" : ""}</span>
      <button className="nav-button" aria-label="Previous result" disabled={!isTextPreview || !previewMatchCount} onClick={() => updatePreview({ activeMatch: (activePreviewMatch - 1 + previewMatchCount) % previewMatchCount })}>&#9650;</button>
      <button className="nav-button" aria-label="Next result" disabled={!isTextPreview || !previewMatchCount} onClick={() => updatePreview({ activeMatch: (activePreviewMatch + 1) % previewMatchCount })}>&#9660;</button>
      <div className="toolbar-spacer" /><span className="view-label">{isCsv ? "TABLE" : isTextPreview ? "PREVIEW" : "TREE"}</span><button className="split-button" onClick={() => setShowEditor((visible) => !visible)} aria-label={showEditor ? "Hide editor" : "Show editor"} aria-pressed={showEditor} title={showEditor ? "Hide editor" : "Show editor"}><CodeIcon /></button>
    </section>
    <TabBar tabs={state.tabs} activeId={tab.id} onActivate={(id) => dispatch({ type: "activate", id })} onClose={(id) => dispatch({ type: "close", id })} onNew={() => dispatch({ type: "new" })} onRename={(id, name, changeFormat) => {
      dispatch({ type: "update", id, patch: { fileName: name, message: "", ...(changeFormat ? { language: languageFor(name), manualFormat: true } : {}) } });
    }} />
    <section id="document-workspace" className={`workspace ${showEditor ? "" : "editor-hidden"}`}><aside className="tree-panel"><div className="tree-header"><span>{isCsv ? "CSV" : isSql ? "SQL" : isPlainText ? "TEXT" : isMarkdown ? "MARKDOWN" : "STRUCTURE"}</span>{isCsv ? <select aria-label="CSV delimiter" value={preview.delimiter} onChange={(event) => updatePreview({ delimiter: isCsvDelimiter(event.target.value) ? event.target.value : ",", selection: null, activeMatch: 0 })}><option value=",">Comma</option><option value=";">Semicolon</option><option value="|">Pipe (|)</option><option value={"\t"}>Tab</option></select> : <span>{isTextPreview ? "" : pathMatchCount !== undefined ? `${pathMatchCount} ${pathName} matches` : displayRoot ? `${displayRoot.childCount} root items` : displayError ? "Invalid" : "No data"}</span>}</div><div ref={treeScroll} className="tree-scroll" tabIndex={0} onKeyDown={isTextPreview ? undefined : navigateTree} onScroll={(event) => {
      const element = event.currentTarget;
      if (element.scrollTop !== scrollTop || element.scrollLeft !== scrollLeft) updatePreview({ scrollTop: element.scrollTop, scrollLeft: element.scrollLeft });
    }}>
      {isCsv ? displayError ? <div className="parse-error">{displayError}</div> : csv?.ok && <CsvPreview key={tab.id} table={csv.value} selection={preview.selection} onSelection={(selection) => updatePreview({ selection })} container={treeScroll} scrollTop={scrollTop} scrollLeft={scrollLeft} height={viewport.height} width={viewport.width} query={query} activeMatch={activePreviewMatch} onMatchCount={setPreviewMatchCount} onMessage={setSaveMessage} /> : isPlainText || isSql ? <PlainTextPreview key={tab.id} language={isSql ? "SQL" : "Text"} text={documentText} query={query} activeMatch={activePreviewMatch} onMatchCount={setPreviewMatchCount} /> : isMarkdown ? <Suspense fallback={<div className="markdown-preview">Loading</div>}><MarkdownPreview key={tab.id} text={documentText} query={query} activeMatch={activePreviewMatch} onMatchCount={setPreviewMatchCount} /></Suspense> : displayError ? <div className="parse-error">{displayError}</div> : <div className="tree-canvas" style={{ height: totalRows * ROW_HEIGHT }}><div className="tree-rows" style={{ transform: `translateY(${start * ROW_HEIGHT}px)` }}>{displayRoot && Array.from({ length: end - start }, (_, offset) => {
        const row = rowAt(displayRoot, start + offset, 0, expanded); const open = expanded.has(row.id);
        const rowIndex = start + offset;
        return <div className={`tree-row ${row.type} ${matches(row) ? "match" : ""} ${rowIndex === activeRow ? "active" : ""}`} style={{ paddingLeft: 16 + row.depth * 24 }} key={row.id} onClick={() => {
          activateRow(rowIndex);
          toggle(row);
          if (row.source) { setShowEditor(true); editorSession.revealSource(row.source); }
        }}><span className="indent-guide" style={{ left: 14 + row.depth * 24 }} />{row.childAt ? <button className="chevron" onClick={(event) => { event.stopPropagation(); activateRow(rowIndex); toggle(row); }} aria-label={`Toggle ${row.key}`}>{open ? "⌄" : "›"}</button> : <span className="leaf-dot" />}<span className="node-key">{row.key}</span>{row.key !== "root" && <span className="colon">:</span>}{row.value && <span className={`node-value ${row.type}`}>{row.value}</span>}<span className="row-actions"><button onClick={(event) => { event.stopPropagation(); navigator.clipboard.writeText(row.value ? `"${row.key}": ${row.value}` : row.key).catch(() => undefined); }} aria-label="Copy row"><CopyIcon /></button><button onClick={(event) => event.stopPropagation()} aria-label="Copy deep link"><LinkIcon /></button></span></div>;
      })}</div></div>}</div></aside>
      <section className="editor-panel"><div className="editor-header"><div><span className="editor-dot" /><span>EDITOR</span></div><div className="editor-actions"><button aria-label="Column selection" aria-pressed={columnSelection} title="Column selection (Alt+drag)" style={columnSelection ? { borderColor: "#53afc3", background: "#14272d" } : undefined} onClick={() => setColumnSelection((enabled) => !enabled)}>Column select</button>{!isTextPreview && <button onClick={formatDocument}>Pretty Print</button>}<span className="editor-state">EDITABLE</span></div></div><div className="code-editor" ref={editorSession.host} /></section></section>
    <footer className="statusbar"><span>{fileName}</span><i /><span>{fileSize}</span><i /><span>{isCsv ? `${csvRows} rows` : isSql ? "SQL" : isPlainText ? "Text" : isMarkdown ? "Markdown" : `${totalRows} visible rows`}</span>{!isTextPreview && <><i /><span>parsed {Math.round(parsed.elapsed)}ms</span></>}<span className="status-spacer" /><span>{isCsv || isTextPreview ? "" : `${end - start} rendered`}</span><i className="live" /><span role="status" title={recovery.error || saveMessage}>{recovery.error || (displayError ? "invalid" : saveMessage || "ready")}</span></footer>
  </main>;
}

export default App;
