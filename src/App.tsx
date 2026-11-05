import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import { markdown } from "@codemirror/lang-markdown";
import { StreamLanguage } from "@codemirror/language";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { javascript as json5 } from "@codemirror/legacy-modes/mode/javascript";
import { oneDark } from "@codemirror/theme-one-dark";
import { detectPastedLanguage, escapeBareXmlAmpersands, fileAccept, fileExtensions, fileNameWithExtension, isSupportedFile, languageFor, parseData, prettyPrint, type Language } from "./documentFormats";
import { PlainTextPreview } from "./PlainTextPreview";
import { save } from "@tauri-apps/plugin-dialog";
import { readTextFile, stat, writeTextFile } from "@tauri-apps/plugin-fs";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import "./App.css";

const MarkdownPreview = lazy(() => import("./MarkdownPreview").then((module) => ({ default: module.MarkdownPreview })));
const ROW_HEIGHT = 26;
const initialDocument = `{
  "version": "1.2.0",
  "generatedAt": "2026-05-27T10:42:18Z",
  "users": [
    { "id": 0, "name": "Alex Lee", "email": "alex@example.com", "active": true }
  ],
  "settings": { "pageSize": 100, "includeArchived": false }
}`;

type RowType = "root" | "branch" | "string" | "number" | "boolean" | "null";
type TreeNode = { id: string; key: string; value: string; type: Exclude<RowType, "root">; childCount: number; childAt?: (index: number) => TreeNode };
type TreeRow = Omit<TreeNode, "type"> & { depth: number; type: RowType };
type ParseResult = { root?: TreeNode; data?: unknown; xmlDocument?: Document; dataAvailable: boolean; error?: string; elapsed: number };
type PathMatch = { key: string; value: unknown };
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

function dataNode(key: string, value: unknown, id: string): TreeNode {
  if (Array.isArray(value)) return { id, key, value: `[${value.length}]`, type: "branch", childCount: value.length, childAt: (index) => dataNode(String(index), value[index], `${id}/${index}`) };
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const entries = Object.entries(value as Record<string, unknown>);
    return { id, key, value: `{${entries.length}}`, type: "branch", childCount: entries.length, childAt: (index) => dataNode(entries[index][0], entries[index][1], `${id}/${index}`) };
  }
  return scalarNode(key, value, id);
}

function xmlNode(key: string, source: Element | string, id: string): TreeNode {
  if (typeof source === "string") return scalarNode(key, source, id);
  if (!source.attributes.length && !source.children.length && source.textContent?.trim()) return scalarNode(key, source.textContent.trim(), id);
  const children: Array<{ key: string; value: Element | string }> = [];
  for (const attribute of Array.from(source.attributes)) children.push({ key: `@${attribute.name}`, value: attribute.value });
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE) children.push({ key: (child as Element).tagName, value: child as Element });
    if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) children.push({ key: "#text", value: child.textContent.trim() });
  }
  return { id, key, value: `{${children.length}}`, type: "branch", childCount: children.length, childAt: (index) => xmlNode(children[index].key, children[index].value, `${id}/${index}`) };
}

function parseDocument(documentText: string, language: Language): ParseResult {
  const start = performance.now();
  try {
    if (!documentText.trim()) return { dataAvailable: false, elapsed: performance.now() - start };
    if (language === "Markdown" || language === "Text") return { dataAvailable: false, elapsed: performance.now() - start };
    if (language === "XML") {
      const document = parseXmlForPreview(documentText);
      const error = document.querySelector("parsererror");
      if (error) throw new Error(error.textContent?.trim() || "Invalid XML");
      return { root: xmlNode("root", document.documentElement, "root"), xmlDocument: document, dataAvailable: false, elapsed: performance.now() - start };
    }
    const result = parseData(documentText, language);
    if (!result.ok) return { dataAvailable: false, error: result.error, elapsed: performance.now() - start };
    return { root: dataNode("root", result.value, "root"), data: result.value, dataAvailable: true, elapsed: performance.now() - start };
  } catch (error) { return { dataAvailable: false, error: error instanceof Error ? error.message : "Unable to parse document", elapsed: performance.now() - start }; }
}

function jsonPath(data: unknown, path: string): PathResult {
  if (!path.startsWith("$")) return { error: "JSONPath must start with $" };
  let matches: PathMatch[] = [{ key: "root", value: data }];
  let cursor = 1;
  while (cursor < path.length) {
    let key: string;
    if (path.startsWith("..", cursor)) {
      const match = path.slice(cursor + 2).match(/^[A-Za-z_$][\w$-]*/);
      if (!match) return { error: `Expected a property at character ${cursor + 2}` };
      key = match[0];
      const descendants: PathMatch[] = [];
      const pending = matches.map((match) => match.value);
      const visited = new WeakSet<object>();
      while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== "object") continue;
        if (visited.has(value)) continue;
        visited.add(value);
        for (const [childKey, childValue] of Object.entries(value)) {
          if (childKey === key) descendants.push({ key, value: childValue });
          if (childValue && typeof childValue === "object") pending.push(childValue);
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
      if (Array.isArray(match.value) && /^\d+$/.test(key)) return Number(key) in match.value ? [{ key, value: match.value[Number(key)] }] : [];
      if (match.value && typeof match.value === "object" && key in match.value) return [{ key, value: (match.value as Record<string, unknown>)[key] }];
      return [];
    });
  }
  return { matches };
}

function xmlResultNode(node: Node, id: string): TreeNode {
  if (node.nodeType === Node.ELEMENT_NODE) return xmlNode((node as Element).tagName, node as Element, id);
  if (node.nodeType === Node.ATTRIBUTE_NODE) return scalarNode(`@${node.nodeName}`, node.nodeValue, id);
  return scalarNode(node.nodeName === "#text" ? "#text" : node.nodeName, node.nodeValue, id);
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

function syntaxFor(language: Language): Extension {
  return language === "Text" ? [] : language === "XML" ? xml() : language === "YAML" ? yaml() : language === "Markdown" ? markdown() : language === "TOML" ? StreamLanguage.define(toml) : language === "JSON5" ? StreamLanguage.define(json5) : json();
}

function parseXmlForPreview(text: string): Document {
  return new DOMParser().parseFromString(escapeBareXmlAmpersands(text), "application/xml");
}

function isValidXml(text: string): boolean {
  const document = parseXmlForPreview(text);
  return document.documentElement !== null && !document.querySelector("parsererror");
}

function App() {
  const editorHost = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const treeScroll = useRef<HTMLDivElement>(null);
  const [documentText, setDocumentText] = useState(initialDocument);
  const [language, setLanguage] = useState<Language>("JSON");
  const [languageSupport] = useState(() => new Compartment());
  const [fileName, setFileName] = useState("untitled.json");
  const [extensionDraft, setExtensionDraft] = useState<string | null>(null);
  const [extensionError, setExtensionError] = useState("");
  const [fileSize, setFileSize] = useState("1 KB");
  const [parsed, setParsed] = useState(() => parseDocument(initialDocument, "JSON"));
  const [expanded, setExpanded] = useState(() => new Set(["root"]));
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(540);
  const [query, setQuery] = useState("");
  const [searchMode, setSearchMode] = useState<"Text" | "JSONPath">("Text");
  const [showEditor, setShowEditor] = useState(true);
  const [saveMessage, setSaveMessage] = useState("");
  const [draggingFile, setDraggingFile] = useState(false);
  const [activeRow, setActiveRow] = useState(0);
  const [previewMatchCount, setPreviewMatchCount] = useState(0);
  const [activePreviewMatch, setActivePreviewMatch] = useState(0);
  const isMarkdown = language === "Markdown";
  const isPlainText = language === "Text";
  const isTextPreview = isMarkdown || isPlainText;
  const effectiveSearchMode = isTextPreview ? "Text" : searchMode;

  useEffect(() => {
    if (!editorHost.current) return;
    const view = new EditorView({ state: EditorState.create({ doc: initialDocument, extensions: [lineNumbers(), oneDark, languageSupport.of(syntaxFor("JSON")), keymap.of([...defaultKeymap, indentWithTab]), EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      const text = update.state.doc.toString();
      setDocumentText(text);
      if (update.transactions.some((transaction) => transaction.isUserEvent("input.paste"))) {
        const detected = detectPastedLanguage(text, { isValidXml });
        setLanguage(detected);
        setFileName((name) => {
          const renamed = fileNameWithExtension(name, fileExtensions[detected][0]);
          return renamed.ok ? renamed.value : name;
        });
        setSaveMessage("");
      }
    })] }), parent: editorHost.current });
    editor.current = view;
    return () => { editor.current = null; view.destroy(); };
  }, [languageSupport]);

  useEffect(() => { editor.current?.dispatch({ effects: languageSupport.reconfigure(syntaxFor(language)) }); }, [language, languageSupport]);

  useEffect(() => { const view = editor.current; if (view && view.state.doc.toString() !== documentText) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: documentText } }); }, [documentText]);
  useEffect(() => {
    const timer = window.setTimeout(() => { setParsed(parseDocument(documentText, language)); setExpanded(new Set(["root"])); setScrollTop(0); }, 160);
    return () => window.clearTimeout(timer);
  }, [documentText, language]);

  useEffect(() => { setExpanded(new Set(["root"])); setScrollTop(0); }, [query, searchMode]);
  useEffect(() => { setActivePreviewMatch(0); }, [query, documentText]);
  useEffect(() => { setActivePreviewMatch((index) => Math.min(index, Math.max(0, previewMatchCount - 1))); }, [previewMatchCount]);

  const pathName = language === "XML" ? "XPath" : "JSONPath";
  const pathResult = effectiveSearchMode === "JSONPath" && query ? language === "XML" ? parsed.xmlDocument ? xmlPath(parsed.xmlDocument, query) : { error: "XPath is unavailable while XML is invalid" } : parsed.dataAvailable ? jsonPath(parsed.data, query) : { error: "JSONPath is unavailable while the document is invalid" } : undefined;
  const pathRoot = pathResult?.matches ? pathResult.matches.length === 1 ? dataNode(pathResult.matches[0].key, pathResult.matches[0].value, "root") : dataNode("matches", pathResult.matches.map((match) => match.value), "root") : undefined;
  const xmlPathRoot = pathResult?.xmlNodes ? xmlMatchesNode(pathResult.xmlNodes) : undefined;
  const pathMatchCount = pathResult?.matches?.length ?? pathResult?.xmlNodes?.length;
  const displayRoot = isTextPreview ? undefined : pathResult ? pathRoot || xmlPathRoot : parsed.root;
  const displayError = isTextPreview ? undefined : parsed.error || pathResult?.error;
  const totalRows = displayRoot ? visibleCount(displayRoot, expanded) : 0;
  const start = Math.min(totalRows, Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 8));
  const end = Math.min(totalRows, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + 10);
  const matches = (row: TreeRow) => effectiveSearchMode === "JSONPath" || !query || `${row.key} ${row.value}`.toLowerCase().includes(query.toLowerCase());
  const toggle = (node: Pick<TreeNode, "id" | "childAt">) => node.childAt && setExpanded((current) => { const next = new Set(current); if (next.has(node.id)) next.delete(node.id); else next.add(node.id); return next; });

  useEffect(() => { setActiveRow((row) => Math.min(row, Math.max(0, totalRows - 1))); }, [totalRows]);

  function activateRow(row: number) {
    const next = Math.max(0, Math.min(row, totalRows - 1));
    setActiveRow(next);
    const container = treeScroll.current;
    if (!container) return;
    const top = next * ROW_HEIGHT;
    if (top < container.scrollTop) container.scrollTop = top;
    if (top + ROW_HEIGHT > container.scrollTop + container.clientHeight) container.scrollTop = top - container.clientHeight + ROW_HEIGHT;
    container.focus();
  }

  function navigateTree(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!displayRoot || !totalRows) return;
    const row = rowAt(displayRoot, activeRow, 0, expanded);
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

  async function saveFile() {
    const extensions = [fileName.split(".").pop() || fileExtensions[language][0]];
    try {
      if (!isTauri()) {
        const url = URL.createObjectURL(new Blob([documentText], { type: "text/plain;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        setSaveMessage("downloaded");
        return;
      }
      const path = await save({ defaultPath: fileName, filters: [{ name: `${language} files`, extensions }] });
      if (!path) return;
      await writeTextFile(path, documentText);
      setFileName(path.split(/[\\/]/).pop() || fileName);
      setSaveMessage("saved");
    } catch {
      setSaveMessage("save failed");
    }
  }

  function formatDocument() {
    if (language === "XML") {
      const validation = parseDocument(documentText, language);
      if (validation.error) { setSaveMessage(`format failed: ${validation.error}`); return; }
    }
    const result = prettyPrint(documentText, language);
    if (!result.ok) { setSaveMessage(`format failed: ${result.error}`); return; }
    setDocumentText(result.value);
    setSaveMessage("formatted");
  }

  function applyExtension() {
    if (extensionDraft === null) return;
    const result = fileNameWithExtension(fileName, extensionDraft);
    if (!result.ok) { setExtensionError(result.error); return; }
    setFileName(result.value);
    setLanguage(languageFor(result.value));
    setExtensionDraft(null);
    setExtensionError("");
    setSaveMessage("");
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveFile();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [documentText, fileName, language]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onDragDropEvent((event) => {
      if (event.payload.type === "over") setDraggingFile(true);
      else if (event.payload.type === "drop") {
        setDraggingFile(false);
        const path = event.payload.paths.find(isSupportedFile);
        if (path) void loadPath(path);
      } else setDraggingFile(false);
    }).then((listener) => {
      if (disposed) listener();
      else unlisten = listener;
    }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, []);

  function setLoadedDocument(name: string, text: string, size: number) {
    setExtensionDraft(null); setExtensionError("");
    setDocumentText(text); setFileName(name); setLanguage(languageFor(name));
    setParsed(parseDocument(text, languageFor(name))); setExpanded(new Set(["root"])); setScrollTop(0); setActiveRow(0);
    setSearchMode("Text"); setQuery(""); setSaveMessage("");
    if (treeScroll.current) treeScroll.current.scrollTop = 0;
    setFileSize(size < 1024 * 1024 ? `${Math.max(1, Math.ceil(size / 1024))} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`);
  }

  async function loadFile(file: File) {
    setLoadedDocument(file.name, await file.text(), file.size);
  }

  async function loadPath(path: string) {
    const [text, info] = await Promise.all([readTextFile(path), stat(path)]);
    setLoadedDocument(path.split(/[\\/]/).pop() || path, text, info.size);
  }

  async function openFile(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (file) await loadFile(file);
    input.value = "";
  }

  async function dropFile(event: React.DragEvent<HTMLElement>) {
    event.preventDefault();
    setDraggingFile(false);
    const file = Array.from(event.dataTransfer.files).find(({ name }) => isSupportedFile(name));
    if (file) await loadFile(file);
  }

  return <main className={`app-shell ${draggingFile ? "is-dropping" : ""}`} onDragOver={(event) => event.preventDefault()} onDragEnter={(event) => { if (Array.from(event.dataTransfer.types).includes("Files")) setDraggingFile(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFile(false); }} onDrop={dropFile}>
    <header className="topbar"><div className="brand"><span className="brand-mark">{`{}`}</span><strong>viewMosch</strong><small>large data viewer</small></div><div className="file-actions"><button className="open-button" onClick={() => fileInput.current?.click()}><FolderIcon />Open <span>file</span></button><button className="open-button" onClick={() => void saveFile()}><SaveIcon />Save <kbd>Ctrl+S</kbd></button></div><input ref={fileInput} className="file-input" type="file" accept={fileAccept} onChange={openFile} /></header>
    <section className="toolbar" aria-label="Search">
      <div className="search-box"><SearchIcon /><input aria-label="Search document" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={effectiveSearchMode === "JSONPath" ? language === "XML" ? "XPath, e.g. //pageSize" : "JSONPath, e.g. $.version" : isPlainText ? "Search text" : isMarkdown ? "Search rendered text" : "Search keys / values"} /></div>
      <div className="search-mode"><button className={effectiveSearchMode === "Text" ? "active" : ""} onClick={() => setSearchMode("Text")}>Text</button>{!isTextPreview && <button className={effectiveSearchMode === "JSONPath" ? "active" : ""} onClick={() => setSearchMode("JSONPath")}>{pathName}</button>}</div>
      <span className="match-count" aria-live="polite">{isTextPreview && query ? previewMatchCount ? `${activePreviewMatch + 1} / ${previewMatchCount}` : "0 matches" : pathMatchCount !== undefined ? `${pathMatchCount} match${pathMatchCount === 1 ? "" : "es"}` : query ? "visible" : ""}</span>
      <button className="nav-button" aria-label="Previous result" disabled={!isTextPreview || !previewMatchCount} onClick={() => setActivePreviewMatch((index) => (index - 1 + previewMatchCount) % previewMatchCount)}>&#9650;</button>
      <button className="nav-button" aria-label="Next result" disabled={!isTextPreview || !previewMatchCount} onClick={() => setActivePreviewMatch((index) => (index + 1) % previewMatchCount)}>&#9660;</button>
      <div className="toolbar-spacer" /><span className="view-label">{isTextPreview ? "PREVIEW" : "TREE"}</span><button className="split-button" onClick={() => setShowEditor((visible) => !visible)} aria-label={showEditor ? "Hide editor" : "Show editor"} aria-pressed={showEditor} title={showEditor ? "Hide editor" : "Show editor"}><CodeIcon /></button>
    </section>
    <section className={`workspace ${showEditor ? "" : "editor-hidden"}`}><aside className="tree-panel"><div className="tree-header"><span>{isPlainText ? "TEXT" : isMarkdown ? "MARKDOWN" : "STRUCTURE"}</span><span>{isPlainText ? "Plain text" : isMarkdown ? "Rendered preview" : pathMatchCount !== undefined ? `${pathMatchCount} ${pathName} matches` : displayRoot ? `${displayRoot.childCount} root items` : displayError ? "invalid document" : "empty document"}</span></div><div ref={treeScroll} className="tree-scroll" tabIndex={0} onKeyDown={isTextPreview ? undefined : navigateTree} onScroll={(event) => { if (!isTextPreview) { setScrollTop(event.currentTarget.scrollTop); setViewportHeight(event.currentTarget.clientHeight); } }}>
      {isPlainText ? <PlainTextPreview text={documentText} query={query} activeMatch={activePreviewMatch} onMatchCount={setPreviewMatchCount} /> : isMarkdown ? <Suspense fallback={<div className="markdown-preview" role="status">Loading preview…</div>}><MarkdownPreview text={documentText} query={query} activeMatch={activePreviewMatch} onMatchCount={setPreviewMatchCount} /></Suspense> : displayError ? <div className="parse-error">{displayError}</div> : <div className="tree-canvas" style={{ height: totalRows * ROW_HEIGHT }}><div className="tree-rows" style={{ transform: `translateY(${start * ROW_HEIGHT}px)` }}>{displayRoot && Array.from({ length: end - start }, (_, offset) => {
        const row = rowAt(displayRoot, start + offset, 0, expanded); const open = expanded.has(row.id);
        const rowIndex = start + offset;
        return <div className={`tree-row ${row.type} ${matches(row) ? "match" : ""} ${rowIndex === activeRow ? "active" : ""}`} style={{ paddingLeft: 16 + row.depth * 24 }} key={row.id} onClick={() => { activateRow(rowIndex); toggle(row); }}><span className="indent-guide" style={{ left: 14 + row.depth * 24 }} />{row.childAt ? <button className="chevron" onClick={(event) => { event.stopPropagation(); activateRow(rowIndex); toggle(row); }} aria-label={`Toggle ${row.key}`}>{open ? "⌄" : "›"}</button> : <span className="leaf-dot" />}<span className="node-key">{row.key}</span>{row.key !== "root" && <span className="colon">:</span>}{row.value && <span className={`node-value ${row.type}`}>{row.value}</span>}<span className="row-actions"><button onClick={(event) => { event.stopPropagation(); navigator.clipboard.writeText(row.value ? `"${row.key}": ${row.value}` : row.key).catch(() => undefined); }} aria-label="Copy row"><CopyIcon /></button><button onClick={(event) => event.stopPropagation()} aria-label="Copy deep link"><LinkIcon /></button></span></div>;
      })}</div></div>}</div></aside>
      <section className="editor-panel"><div className="editor-header"><div><span className="editor-dot" /><span>{fileName}</span>{extensionDraft === null ? <button className="file-extension" aria-label="Edit file extension" title="Edit file extension" onClick={() => { setExtensionDraft(fileName.split(".").pop() || "txt"); setExtensionError(""); }}>{fileName.split(".").pop()}</button> : <input className="file-extension extension-input" aria-label="File extension" aria-invalid={Boolean(extensionError)} title={extensionError || "Enter to apply, Escape to cancel"} autoFocus value={extensionDraft} size={Math.max(3, Math.min(extensionDraft.length, 16))} onFocus={(event) => event.currentTarget.select()} onChange={(event) => { setExtensionDraft(event.target.value); setExtensionError(""); }} onBlur={applyExtension} onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); applyExtension(); }
        if (event.key === "Escape") { event.preventDefault(); setExtensionDraft(null); setExtensionError(""); }
      }} />}{extensionError && <span className="extension-error" role="alert">{extensionError}</span>}</div><div className="editor-actions">{!isTextPreview && <button onClick={formatDocument}>Pretty Print</button>}<span className="editor-state">EDITABLE</span></div></div><div className="code-editor" ref={editorHost} /></section></section>
    <footer className="statusbar"><span>{fileName}</span><i /> <span>{fileSize}</span><i /> <span>{isPlainText ? "Plain text preview" : isMarkdown ? "Markdown preview" : `${totalRows} visible rows`}</span>{!isTextPreview && <><i /> <span>parsed {Math.round(parsed.elapsed)}ms</span></>}<span className="status-spacer" /><span>{isTextPreview ? "text search" : `${end - start} rendered`}</span><i className="live" /> <span role="status" title={saveMessage}>{displayError ? "invalid" : saveMessage || "ready"}</span></footer>
  </main>;
}

export default App;
