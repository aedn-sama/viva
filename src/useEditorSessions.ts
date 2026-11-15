import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { Compartment, EditorSelection, EditorState, StateEffect, StateField, countColumn, findClusterBreak, findColumn, type Extension } from "@codemirror/state";
import { EditorView, crosshairCursor, drawSelection, keymap, lineNumbers, rectangularSelection, type Command, type KeyBinding } from "@codemirror/view";
import { defaultKeymap, history, historyField, historyKeymap, indentWithTab, isolateHistory } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import { markdown } from "@codemirror/lang-markdown";
import { StreamLanguage } from "@codemirror/language";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { javascript as json5 } from "@codemirror/legacy-modes/mode/javascript";
import { oneDark } from "@codemirror/theme-one-dark";
import { sqlLanguage } from "./sql";
import type { DocumentTab } from "./documentTabs";
import type { Language } from "./documentFormats";
import { record, type EditorRecoveries } from "./draftRecovery";
import { findSourceRange, type SourceTarget } from "./sourceNavigation";

type EditorSession = { state: EditorState; scrollTop: number; scrollLeft: number };
type EditorSessionsOptions = {
  tab: DocumentTab;
  tabIds: string[];
  recovered: EditorRecoveries;
  columnSelection: boolean;
  searchQuery: string;
  onChange: (id: string, text: string, pasted: boolean) => void;
  onSessionChange: () => void;
  onRecoveryError: (message: string) => void;
};
const historyFields = { history: historyField };

type ColumnBox = { anchorLine: number; headLine: number; anchorColumn: number; headColumn: number };
const setColumnBox = StateEffect.define<ColumnBox>();
const columnBox = StateField.define<ColumnBox | null>({
  create: () => null,
  update: (box, transaction) => {
    for (const effect of transaction.effects) if (effect.is(setColumnBox)) return effect.value;
    return transaction.docChanged || transaction.selection ? null : box;
  },
});

function currentColumnBox(state: EditorState): ColumnBox {
  const saved = state.field(columnBox);
  if (saved) return saved;
  const { ranges, main, mainIndex } = state.selection;
  const columnAt = (position: number) => {
    const line = state.doc.lineAt(position);
    return countColumn(line.text, state.tabSize, position - line.from);
  };
  return {
    anchorLine: state.doc.lineAt(ranges.length === 1 ? main.anchor : ranges[mainIndex === 0 ? ranges.length - 1 : 0].anchor).number,
    headLine: state.doc.lineAt(main.head).number,
    anchorColumn: Math.max(...ranges.map((range) => columnAt(range.anchor))),
    headColumn: Math.max(...ranges.map((range) => columnAt(range.head))),
  };
}

function extendColumn(horizontal: number, vertical: number, byWord = false): Command {
  return (view) => {
    const { state } = view;
    const box = { ...currentColumnBox(state) };
    box.headLine = Math.max(1, Math.min(state.doc.lines, box.headLine + vertical));
    if (horizontal) {
      if (byWord) {
        const line = state.doc.line(box.headLine);
        const cursor = EditorSelection.cursor(line.from + findColumn(line.text, box.headColumn, state.tabSize));
        const position = Math.max(line.from, Math.min(line.to, view.moveByGroup(cursor, horizontal > 0).head));
        box.headColumn = countColumn(line.text, state.tabSize, position - line.from);
      } else box.headColumn = Math.max(0, box.headColumn + horizontal);
    }
    const first = Math.min(box.anchorLine, box.headLine);
    const last = Math.max(box.anchorLine, box.headLine);
    const ranges = [];
    for (let number = first; number <= last; number++) {
      const line = state.doc.line(number);
      ranges.push(EditorSelection.range(
        line.from + findColumn(line.text, box.anchorColumn, state.tabSize),
        line.from + findColumn(line.text, box.headColumn, state.tabSize),
      ));
    }
    view.dispatch({ selection: EditorSelection.create(ranges, box.headLine - first), effects: setColumnBox.of(box), scrollIntoView: true, userEvent: "select.column" });
    return true;
  };
}

function deleteInColumns(enabled: () => boolean, forward: boolean, byWord = false): Command {
  return (view) => {
    const { state } = view;
    if (!enabled() && state.selection.ranges.length === 1) return false;
    // Continuous selections (including Select All) retain normal deletion.
    if (state.selection.ranges.some((range) => state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number)) return false;
    const transaction = state.changeByRange((range) => {
      const line = state.doc.lineAt(range.head);
      const next = byWord ? view.moveByGroup(range, forward).head : line.from + findClusterBreak(line.text, range.head - line.from, forward);
      const from = range.empty ? forward ? range.head : Math.max(line.from, next) : range.from;
      const to = range.empty ? forward ? Math.min(line.to, next) : range.head : range.to;
      return { changes: { from, to }, range: EditorSelection.cursor(from) };
    });
    // Consume the key at line boundaries, even when every caret is blocked.
    if (!transaction.changes.empty) view.dispatch({ ...transaction, scrollIntoView: true, userEvent: forward ? "delete.forward" : "delete.backward" });
    return true;
  };
}

function columnKeymap(enabled: () => boolean): KeyBinding[] {
  const bindings: KeyBinding[] = [];
  for (const [arrow, horizontal, vertical] of [
    ["ArrowLeft", -1, 0], ["ArrowRight", 1, 0], ["ArrowUp", 0, -1], ["ArrowDown", 0, 1],
  ] as const) {
    for (const modifier of ["Shift", "Ctrl", "Ctrl-Shift", "Meta-Shift", "Ctrl-Alt-Shift"]) {
      const forced = modifier === "Ctrl-Alt-Shift";
      const command = extendColumn(horizontal, vertical, !forced && horizontal !== 0 && modifier !== "Shift");
      bindings.push({ key: `${modifier}-${arrow}`, run: (view) => (forced || enabled()) && command(view) });
    }
  }
  for (const [key, forward] of [["Delete", true], ["Backspace", false]] as const) {
    bindings.push({ key, run: deleteInColumns(enabled, forward) });
    bindings.push({ key: `Ctrl-${key}`, run: deleteInColumns(enabled, forward, true) });
    bindings.push({ key: `Alt-${key}`, run: deleteInColumns(enabled, forward, true) });
  }
  return bindings;
}

function searchPattern(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
}

function syntaxFor(language: Language): Extension {
  switch (language) {
    case "Text": case "CSV": return [];
    case "SQL": return sqlLanguage;
    case "XML": return xml();
    case "YAML": return yaml();
    case "Markdown": return markdown();
    case "TOML": return StreamLanguage.define(toml);
    case "JSON5": return StreamLanguage.define(json5);
    default: return json();
  }
}

export function useEditorSessions(options: EditorSessionsOptions) {
  const { tab, tabIds } = options;
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const sessions = useRef(new Map<string, EditorSession>());
  const recovered = useRef({ ...options.recovered });
  const serialized = useRef(new WeakMap<EditorState, unknown>());
  const activeId = useRef<string | null>(null);
  const pendingScroll = useRef<{ id: string; scrollTop: number; scrollLeft: number } | null>(null);
  const synchronizing = useRef(false);
  const callbacks = useRef(options);
  const languageSupport = useRef(new Compartment());
  const selectionSupport = useRef(new Compartment());
  callbacks.current = options;
  const hasSearchMatch = useMemo(() => Boolean(options.searchQuery) && searchPattern(options.searchQuery).test(tab.content), [options.searchQuery, tab.content]);

  useLayoutEffect(() => {
    if (!host.current) return;
    function createSession(): EditorSession {
      const lineBreak = tab.content.match(/\r\n|\r|\n/)?.[0] ?? "\n";
      const extensions: Extension[] = [
        lineNumbers(), oneDark, history(), languageSupport.current.of(syntaxFor(tab.language)),
        EditorState.allowMultipleSelections.of(true), columnBox, drawSelection(), crosshairCursor(),
        rectangularSelection({ eventFilter: (event) => event.button === 0 && (callbacks.current.columnSelection || event.altKey) }),
        selectionSupport.current.of([]),
        keymap.of([...columnKeymap(() => callbacks.current.columnSelection), ...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.contentAttributes.of({ "aria-label": "Document editor" }),
        EditorView.domEventHandlers({ scroll: () => { callbacks.current.onSessionChange(); return false; } }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && activeId.current && !synchronizing.current) callbacks.current.onChange(activeId.current, update.state.doc.sliceString(0, update.state.doc.length, lineBreak), update.transactions.some((transaction) => transaction.isUserEvent("input.paste")));
          if (update.selectionSet) callbacks.current.onSessionChange();
        }),
      ];
      const saved = recovered.current[tab.id];
      delete recovered.current[tab.id];
      if (saved) {
        try {
          if (!record(saved.state) || saved.state.doc !== tab.content.replace(/\r\n?/g, "\n")) throw new Error("Editor content mismatch");
          return { state: EditorState.fromJSON(saved.state, { extensions }, historyFields), scrollTop: saved.scrollTop, scrollLeft: saved.scrollLeft };
        } catch { callbacks.current.onRecoveryError("Editor recovery failed"); }
      }
      return { state: EditorState.create({ doc: tab.content, extensions }), scrollTop: 0, scrollLeft: 0 };
    }
    function restoreScroll(view: EditorView, session: EditorSession) {
      // CodeMirror.focus() restores its DOM selection, including offscreen cursors.
      if (host.current?.offsetParent && !document.activeElement?.matches('[role="tab"]:focus-visible')) view.focus();
      pendingScroll.current = { id: tab.id, scrollTop: session.scrollTop, scrollLeft: session.scrollLeft };
      view.requestMeasure({ read: () => null, write: () => {
        if (activeId.current !== tab.id) return;
        view.scrollDOM.scrollTop = session.scrollTop;
        view.scrollDOM.scrollLeft = session.scrollLeft;
        pendingScroll.current = null;
        callbacks.current.onSessionChange();
      } });
    }
    let view = editor.current;
    if (!view) {
      activeId.current = tab.id;
      const session = createSession();
      view = new EditorView({ parent: host.current, state: session.state });
      editor.current = view;
      restoreScroll(view, session);
    }
    if (activeId.current !== tab.id) {
      if (activeId.current) sessions.current.set(activeId.current, { state: view.state, scrollTop: pendingScroll.current?.id === activeId.current ? pendingScroll.current.scrollTop : view.scrollDOM.scrollTop, scrollLeft: pendingScroll.current?.id === activeId.current ? pendingScroll.current.scrollLeft : view.scrollDOM.scrollLeft });
      activeId.current = tab.id;
      const session = sessions.current.get(tab.id) ?? createSession();
      sessions.current.delete(tab.id);
      view.setState(session.state);
      restoreScroll(view, session);
    }
    view.dispatch({ effects: [
      languageSupport.current.reconfigure(syntaxFor(tab.language)),
      selectionSupport.current.reconfigure(options.columnSelection ? EditorView.theme({ ".cm-content": { cursor: "crosshair" } }) : []),
    ] });
    if (view.state.doc.toString() !== tab.content.replace(/\r\n?/g, "\n")) {
      synchronizing.current = true;
      try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: tab.content } }); }
      finally { synchronizing.current = false; }
    }
  }, [tab.id, tab.content, tab.language, options.columnSelection]);

  const revealSource = useCallback((target: SourceTarget) => {
    const view = editor.current;
    if (!view) return;
    const range = findSourceRange(view.state.doc.toString(), target);
    if (!range) return;
    const id = activeId.current;
    view.dispatch({ selection: { anchor: range.from, head: range.to }, effects: EditorView.scrollIntoView(range.from, { y: "center" }), userEvent: "select" });
    view.requestMeasure({ read: () => null, write: () => {
      if (editor.current === view && activeId.current === id) view.focus();
    } });
  }, []);

  const replace = useCallback((replacement: string, all: boolean) => {
    const view = editor.current;
    const query = callbacks.current.searchQuery;
    if (!view || !query) return;
    const pattern = searchPattern(query);
    const content = view.state.doc.toString();
    const changes = [];
    const insert = replacement.replace(/\r\n?/g, "\n");
    for (const match of content.matchAll(pattern)) {
      changes.push({ from: match.index, to: match.index + match[0].length, insert });
      if (!all) break;
    }
    if (!changes.length) return;
    view.dispatch({ changes, userEvent: "input.replace", annotations: isolateHistory.of("full") });
  }, []);

  useLayoutEffect(() => {
    const existing = new Set(tabIds);
    for (const id of sessions.current.keys()) if (!existing.has(id)) sessions.current.delete(id);
    for (const id of Object.keys(recovered.current)) if (!existing.has(id)) delete recovered.current[id];
  }, [tabIds]);

  const capture = useCallback((ids: ReadonlySet<string>): EditorRecoveries => {
    const snapshots = Object.fromEntries(Object.entries(recovered.current).filter(([id]) => ids.has(id)));
    function serialize(state: EditorState): unknown {
      if (!serialized.current.has(state)) serialized.current.set(state, state.toJSON(historyFields));
      return serialized.current.get(state);
    }
    for (const [id, session] of sessions.current) if (ids.has(id)) snapshots[id] = { ...session, state: serialize(session.state) };
    const view = editor.current;
    if (view && activeId.current && ids.has(activeId.current)) snapshots[activeId.current] = { state: serialize(view.state), scrollTop: pendingScroll.current?.id === activeId.current ? pendingScroll.current.scrollTop : view.scrollDOM.scrollTop, scrollLeft: pendingScroll.current?.id === activeId.current ? pendingScroll.current.scrollLeft : view.scrollDOM.scrollLeft };
    return snapshots;
  }, []);

  useLayoutEffect(() => () => {
    // StrictMode remounts effects; retain the snapshot before destroying the view.
    const view = editor.current;
    if (view && activeId.current) recovered.current[activeId.current] = { state: view.state.toJSON(historyFields), scrollTop: pendingScroll.current?.id === activeId.current ? pendingScroll.current.scrollTop : view.scrollDOM.scrollTop, scrollLeft: pendingScroll.current?.id === activeId.current ? pendingScroll.current.scrollLeft : view.scrollDOM.scrollLeft };
    view?.destroy();
    editor.current = null;
    sessions.current.clear();
    activeId.current = null;
    pendingScroll.current = null;
  }, []);

  return { host, capture, hasSearchMatch, replace, revealSource };
}
