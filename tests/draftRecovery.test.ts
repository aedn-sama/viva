import { describe, expect, it } from "vitest";
import { initialTabs, tabsReducer } from "../src/documentTabs";
import { applyRecoveryCheckpoint, recoveryCheckpoint, recoverySnapshot, restoreWorkspace } from "../src/draftRecovery";
import { parseCsv } from "../src/csv";

function restored(value: unknown) {
  const result = restoreWorkspace(value);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("draft recovery contract", () => {
  it("round-trips unsaved tabs, preview settings and editor snapshots", () => {
    let state = initialTabs();
    state = tabsReducer(state, { type: "update", id: "1", patch: { fileName: "pipe.csv", content: 'a|b\n001|"x|y"', language: "CSV", manualFormat: true } });
    state = tabsReducer(state, { type: "preview", id: "1", patch: { delimiter: "|", scrollTop: 350, expanded: new Set(["root", "root/2"]), selection: { anchor: { row: 1, column: 0 }, focus: { row: 1, column: 1 } } } });
    state = tabsReducer(state, { type: "new" });
    const editors = { "1": { state: { doc: "test", selection: { main: 0, ranges: [{ anchor: 2, head: 2 }] } }, scrollTop: 300, scrollLeft: 20 } };
    const snapshot = recoverySnapshot(state, editors, false, { "1": { kind: "native", path: "/files/pipe.csv", fileName: "pipe.csv" } });
    const recovered = restored(JSON.parse(JSON.stringify(snapshot)));
    expect(recovered.state).toEqual(state);
    expect(recovered.editors).toEqual(editors);
    expect(recovered.showEditor).toBe(false);
    expect(recovered.destinations).toEqual({ "1": { kind: "native", path: "/files/pipe.csv", fileName: "pipe.csv" } });
  });
  it("excludes clean imported and saved files while preserving other drafts", () => {
    let state = tabsReducer(initialTabs(), { type: "open", documents: [{ fileName: "disk.txt", content: "Original" }] });
    expect(recoverySnapshot(state, {}, true)).toBeNull();
    state = tabsReducer(state, { type: "new" });
    const unsaved = state.activeId;
    state = tabsReducer(state, { type: "activate", id: state.tabs[0].id });
    let snapshot = recoverySnapshot(state, {}, true);
    expect(snapshot?.tabs.map((tab) => tab.id)).toEqual([unsaved]);
    expect(snapshot?.activeId).toBe(unsaved);
    state = tabsReducer(state, { type: "update", id: state.activeId, patch: { content: "Modified" } });
    state = tabsReducer(state, { type: "saved", id: state.activeId, fileName: "disk.txt", content: "Modified", exportedName: "disk.txt", message: "saved" });
    snapshot = recoverySnapshot(state, {}, true);
    expect(snapshot?.tabs.map((tab) => tab.id)).toEqual([unsaved]);
    state = tabsReducer(state, { type: "close", id: unsaved });
    expect(recoverySnapshot(state, {}, true)).toBeNull();
  });
  it("retains edits made during an asynchronous save", () => {
    let state = tabsReducer(initialTabs(), { type: "update", id: "1", patch: { content: "Snapshot" } });
    const name = state.tabs[0].fileName;
    state = tabsReducer(state, { type: "update", id: "1", patch: { content: "New edit" } });
    state = tabsReducer(state, { type: "saved", id: "1", fileName: name, content: "Snapshot", exportedName: name, message: "saved" });
    expect(restored(recoverySnapshot(state, {}, true)).state.tabs[0]).toMatchObject({ content: "New edit", savedContent: "Snapshot", isDirty: true });
  });
  it.each([false, "invalid", {}, { version: 200 }, { version: 1, tabs: [null] }])("rejects invalid or unsupported records %j", (value) => {
    expect(restoreWorkspace(value).ok).toBe(false);
  });
  it("validates tab identifiers, preview coordinates and the next untitled number", () => {
    const snapshot = recoverySnapshot(initialTabs(), {}, true);
    if (!snapshot) throw new Error("Missing snapshot");
    expect(restoreWorkspace({ ...snapshot, tabs: [...snapshot.tabs, ...snapshot.tabs] }).ok).toBe(false);
    expect(restoreWorkspace({ ...snapshot, tabs: [{ ...snapshot.tabs[0], preview: { ...snapshot.tabs[0].preview, scrollTop: -1 } }] }).ok).toBe(false);
    expect(restored({ ...snapshot, nextId: 1 }).state.nextId).toBe(2);
    expect(restored({ ...snapshot, activeId: "missing" }).state.activeId).toBe("1");
  });
  it("ignores malformed editor snapshots while retaining document content", () => {
    const snapshot = recoverySnapshot(initialTabs(), {}, true);
    expect(restored({ ...snapshot, editors: { "1": { scrollTop: -5, scrollLeft: 0, state: {} } } }).editors).toEqual({});
  });
  it("parses explicit pipe-separated fields with quotes and empty cells", () => {
    expect(parseCsv('name|id|note\r\nAlex|001|"a|b"\r\n|002|', "|")).toEqual({ ok: true, value: { rows: [["name", "id", "note"], ["Alex", "001", "a|b"], ["", "002", ""]], columnCount: 3 } });
  });
  it("restores the latest metadata without copying document text or undo history to the checkpoint", () => {
    let state = tabsReducer(initialTabs(), { type: "update", id: "1", patch: { content: "Draft content" } });
    const snapshot = recoverySnapshot(state, { "1": { state: { doc: "Draft content", selection: { main: 0, ranges: [{ anchor: 0, head: 0 }] }, history: { done: ["original history"] } }, scrollTop: 0, scrollLeft: 0 } }, true);
    state = tabsReducer(state, { type: "new" });
    const latest = recoverySnapshot(state, { "1": { state: { doc: "Draft content", selection: { main: 0, ranges: [{ anchor: 3, head: 3 }] } }, scrollTop: 200, scrollLeft: 15 } }, false);
    const checkpoint = recoveryCheckpoint(latest);
    expect(JSON.stringify(checkpoint)).not.toContain("Draft content");
    expect(JSON.stringify(checkpoint)).not.toContain("original history");
    const merged = restored(applyRecoveryCheckpoint(snapshot, checkpoint));
    expect(merged.state.tabs[0].content).toBe("Draft content");
    expect(merged.showEditor).toBe(false);
    expect(merged.editors["1"]).toMatchObject({ state: { history: { done: ["original history"] }, selection: { ranges: [{ anchor: 3, head: 3 }] } }, scrollTop: 200, scrollLeft: 15 });
  });
  it("does not resurrect closed/saved tabs from an older IndexedDB transaction", () => {
    const state = tabsReducer(initialTabs(), { type: "update", id: "1", patch: { fileName: "closed.txt", content: "Closed draft" } });
    const snapshot = recoverySnapshot(state, {}, true);
    const recovered = restored(applyRecoveryCheckpoint(snapshot, recoveryCheckpoint(null)));
    expect(recovered.state.tabs[0]).toMatchObject({ fileName: "untitled-1.txt", content: "" });
    expect(restoreWorkspace(applyRecoveryCheckpoint(snapshot, { version: 900 })).ok).toBe(true);
  });
});
