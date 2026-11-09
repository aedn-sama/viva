import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fileExtensions, fileNameWithExtension, validateFileName } from "./documentFormats";
import type { DocumentTab } from "./documentTabs";

type TabBarProps = {
  tabs: DocumentTab[];
  activeId: string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, name: string, changeFormat: boolean) => void;
};
type RenameDraft = { id: string; kind: "name" | "extension"; value: string; error: string; changed?: boolean };
type PickerPosition = { left: number; top: number; width: number };
type PendingPicker = { id: string; button: HTMLButtonElement };
const formats = Object.entries(fileExtensions).flatMap(([language, extensions]) => extensions.map((extension) => ({ language, extension })));

export function TabBar({ tabs, activeId, onActivate, onClose, onNew, onRename }: TabBarProps) {
  const [draft, setDraft] = useState<RenameDraft | null>(null);
  const [picker, setPicker] = useState<PickerPosition | null>(null);
  const [highlighted, setHighlighted] = useState(-1);
  const bar = useRef<HTMLDivElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const pendingPicker = useRef<PendingPicker | null>(null);
  const finished = useRef(false);

  useEffect(() => { bar.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }, [activeId]);
  useEffect(() => {
    const pending = pendingPicker.current;
    pendingPicker.current = null;
    if (!pending || pending.id !== activeId || !pending.button.isConnected) return;
    const tab = tabs.find((item) => item.id === pending.id);
    if (tab) begin(tab, "extension", pending.button);
  }, [activeId, tabs]);
  useEffect(() => { options.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [highlighted]);
  useEffect(() => {
    if (draft && (draft.id !== activeId || !tabs.some((tab) => tab.id === draft.id))) {
      finished.current = true;
      setDraft(null);
      setPicker(null);
    }
  }, [activeId, tabs, draft]);

  function begin(tab: DocumentTab, kind: RenameDraft["kind"], button?: HTMLButtonElement) {
    if (kind === "extension" && button && tab.id !== activeId) {
      pendingPicker.current = { id: tab.id, button };
      onActivate(tab.id);
      return;
    }
    pendingPicker.current = null;
    finished.current = false;
    if (tab.id !== activeId) onActivate(tab.id);
    setHighlighted(-1);
    if (kind === "extension" && button) {
      const rect = button.getBoundingClientRect();
      const width = Math.min(220, window.innerWidth - 16);
      setPicker({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: rect.bottom + 6, width });
    } else setPicker(null);
    setDraft({ id: tab.id, kind, value: kind === "name" ? tab.fileName : tab.fileName.split(".").pop() ?? "txt", error: "" });
  }

  function cancel() {
    pendingPicker.current = null;
    finished.current = true;
    setDraft(null);
    setPicker(null);
  }

  function commit(value = draft?.value, explicit = false) {
    if (!draft || finished.current) return;
    if (draft.kind === "extension" && !draft.changed && !explicit) { cancel(); return; }
    const tab = tabs.find((item) => item.id === draft.id);
    if (!tab || value === undefined) { cancel(); return; }
    const result = draft.kind === "name" ? validateFileName(value) : fileNameWithExtension(tab.fileName, value);
    if (!result.ok) { setDraft({ ...draft, error: result.error }); return; }
    const valid = validateFileName(result.value);
    if (!valid.ok) { setDraft({ ...draft, error: valid.error }); return; }
    finished.current = true;
    const changedExtension = tab.fileName.split(".").pop()?.toLowerCase() !== valid.value.split(".").pop()?.toLowerCase();
    onRename(tab.id, valid.value, draft.kind === "extension" || changedExtension);
    setDraft(null);
    setPicker(null);
  }

  const query = draft?.changed ? draft.value.trim().replace(/^\.+/, "").toLowerCase() : "";
  const suggestions = formats.filter(({ language, extension }) => !query || language.toLowerCase().includes(query) || extension.includes(query));
  const optionsId = `format-options-${draft?.id}`;

  return <><div className="tab-strip"><div className="tab-list" role="tablist" aria-label="Files" ref={bar}>
    {tabs.map((tab) => <div role="tab" aria-selected={tab.id === activeId} aria-controls="document-workspace" aria-label={tab.fileName} tabIndex={tab.id === activeId ? 0 : -1} key={tab.id} className={`document-tab ${tab.id === activeId ? "active" : ""}`} onClick={() => onActivate(tab.id)} onKeyDown={(event) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onActivate(tab.id); }
      if (event.key === "F2") { event.preventDefault(); begin(tab, "name"); }
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const index = tabs.findIndex((item) => item.id === tab.id);
        const next = tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
        onActivate(next.id);
        bar.current?.querySelectorAll<HTMLElement>('[role="tab"]')[tabs.indexOf(next)]?.focus();
      }
    }}>
      {draft?.id === tab.id && draft.kind === "name" ? <input autoFocus className="tab-input" aria-label="Filename" aria-invalid={Boolean(draft.error)} value={draft.value} size={Math.max(5, Math.min(draft.value.length, 30))} onFocus={(event) => event.currentTarget.select()} onClick={(event) => event.stopPropagation()} onChange={(event) => { finished.current = false; setDraft({ ...draft, value: event.target.value, error: "" }); }} onBlur={() => commit()} onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") { event.preventDefault(); commit(undefined, true); }
        if (event.key === "Escape") { event.preventDefault(); cancel(); }
      }} /> : <><span className="tab-title" onDoubleClick={() => begin(tab, "name")}>{tab.fileName}</span><button className="file-extension" aria-label={`Edit file extension${tab.id === activeId ? "" : ` ${tab.fileName}`}`} aria-haspopup="listbox" aria-expanded={draft?.id === tab.id && draft.kind === "extension"} onClick={(event) => { event.stopPropagation(); begin(tab, "extension", event.currentTarget); }} onDoubleClick={(event) => { event.stopPropagation(); begin(tab, "extension", event.currentTarget); }}>.{tab.fileName.split(".").pop()}</button></>}
      {tab.isDirty && <span className="dirty-indicator" aria-label="Unsaved" />}
      <button className="close-tab" aria-label={`Close ${tab.fileName}`} onClick={(event) => { event.stopPropagation(); if (draft?.id === tab.id) cancel(); onClose(tab.id); }}>×</button>
      {draft?.id === tab.id && draft.kind === "name" && draft.error && <span className="rename-error" role="alert">{draft.error}</span>}
    </div>)}
  </div><button className="new-tab" aria-label="New file" onClick={onNew}>+</button></div>
    {draft?.kind === "extension" && picker && createPortal(<div className="format-picker tab-input" style={{ position: "fixed", zIndex: 20, left: picker.left, top: picker.top, width: picker.width, maxHeight: `calc(100vh - ${picker.top + 8}px)`, padding: 6, display: "flex", flexDirection: "column", gap: 5 }}>
      <input autoFocus className="tab-input" role="combobox" aria-label="File extension" aria-expanded="true" aria-autocomplete="list" aria-controls={optionsId} aria-activedescendant={highlighted >= 0 ? `${optionsId}-${highlighted}` : undefined} aria-invalid={Boolean(draft.error)} value={draft.value} style={{ width: "100%", flexShrink: 0 }} onFocus={(event) => event.currentTarget.select()} onChange={(event) => { finished.current = false; setDraft({ ...draft, value: event.target.value, error: "", changed: true }); setHighlighted(-1); }} onBlur={() => commit()} onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") { event.preventDefault(); cancel(); }
        if (event.key === "Enter") { event.preventDefault(); commit(highlighted >= 0 ? suggestions[highlighted]?.extension : undefined, true); }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (suggestions.length) setHighlighted((current) => event.key === "ArrowDown" ? (current + 1) % suggestions.length : (current < 0 ? suggestions.length - 1 : (current - 1 + suggestions.length) % suggestions.length));
        }
      }} />
      <div id={optionsId} role="listbox" aria-label="File formats" ref={options} style={{ display: "flex", flexDirection: "column", minHeight: 0, maxHeight: 250, overflowY: "auto" }}>
        {suggestions.map(({ language, extension }, index) => <button type="button" role="option" id={`${optionsId}-${index}`} aria-selected={highlighted >= 0 ? highlighted === index : extension === draft.value.toLowerCase()} data-highlighted={highlighted === index} tabIndex={-1} key={extension} style={{ flexShrink: 0, padding: "6px 8px", textAlign: "left", borderRadius: 3, background: highlighted === index ? "#204350" : "transparent", color: highlighted === index ? "#a8eefb" : "inherit", font: "inherit" }} onMouseEnter={() => setHighlighted(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => commit(extension, true)}>{language} (.{extension})</button>)}
        {!suggestions.length && <span style={{ padding: "6px 8px", color: "#858c96" }}>0 results</span>}
      </div>
      {draft.error && <span className="rename-error" role="alert">{draft.error}</span>}
    </div>, document.body)}
  </>;
}
