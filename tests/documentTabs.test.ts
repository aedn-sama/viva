import { describe, expect, it } from "vitest";
import { initialTabs, pastedPatch, tabsReducer } from "../src/documentTabs";

describe("document sessions", () => {
  it("creates distinct empty documents and replaces only a pristine untitled tab", () => {
    let state = initialTabs();
    expect(state.tabs[0]).toMatchObject({ fileName: "untitled-1.txt", content: "", isDirty: false });
    state = tabsReducer(state, { type: "open", documents: [{ fileName: "first.txt", content: "first" }, { fileName: "second.json", content: "{}" }] });
    expect(state.tabs.map((tab) => tab.fileName)).toEqual(["first.txt", "second.json"]);
    expect(state.activeId).toBe(state.tabs[1].id);
    state = tabsReducer(state, { type: "new" });
    state = tabsReducer(state, { type: "update", id: state.activeId, patch: { fileName: "renamed.txt" } });
    state = tabsReducer(state, { type: "open", documents: [{ fileName: "third.txt", content: "" }] });
    expect(state.tabs).toHaveLength(4);
  });
  it("isolates content, preview and dirty status and returns to a saved baseline on undo", () => {
    let state = initialTabs();
    const first = state.activeId;
    state = tabsReducer(state, { type: "new" });
    state = tabsReducer(state, { type: "update", id: first, patch: { content: "edited" } });
    state = tabsReducer(state, { type: "preview", id: first, patch: { scrollTop: 250, delimiter: ";", query: "needle" } });
    expect(state.tabs[0]).toMatchObject({ isDirty: true, content: "edited", preview: { scrollTop: 250, delimiter: ";" } });
    expect(state.tabs[1]).toMatchObject({ isDirty: false, content: "", preview: { scrollTop: 0, delimiter: ",", query: "" } });
    state = tabsReducer(state, { type: "update", id: first, patch: { content: "" } });
    expect(state.tabs[0].isDirty).toBe(false);
  });
  it("applies asynchronous save results to the original tab without clearing newer edits", () => {
    let state = initialTabs();
    const id = state.activeId;
    const fileName = state.tabs[0].fileName;
    state = tabsReducer(state, { type: "update", id, patch: { content: "snapshot" } });
    state = tabsReducer(state, { type: "new" });
    state = tabsReducer(state, { type: "update", id, patch: { content: "new edits", fileName: "new-name.txt" } });
    state = tabsReducer(state, { type: "saved", id, fileName, content: "snapshot", exportedName: "exported.txt", message: "saved" });
    expect(state.tabs[0]).toMatchObject({ fileName: "new-name.txt", content: "new edits", savedContent: "snapshot", savedName: "exported.txt", isDirty: true });
    expect(state.tabs[1]).toMatchObject({ isDirty: false, message: "" });
    state = tabsReducer(state, { type: "close", id });
    state = tabsReducer(state, { type: "saved", id, fileName, content: "snapshot", exportedName: "exported.txt", message: "saved" });
    expect(state.tabs).toHaveLength(1);
  });
  it("cycles both ways, closes inactive tabs and replaces the last tab with a fresh document", () => {
    let state = tabsReducer(initialTabs(), { type: "new" });
    const second = state.activeId;
    state = tabsReducer(state, { type: "cycle", direction: 1 });
    expect(state.activeId).toBe("1");
    state = tabsReducer(state, { type: "cycle", direction: -1 });
    expect(state.activeId).toBe(second);
    state = tabsReducer(state, { type: "close", id: "1" });
    expect(state.activeId).toBe(second);
    state = tabsReducer(state, { type: "close", id: second });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toMatchObject({ fileName: "untitled-1.txt", isDirty: false, content: "" });
  });
  it.each([",", ";", "|", "\t"])("opens CSV files and detects the %j delimiter", (delimiter) => {
    const content = `name${delimiter}code\r\nAlice${delimiter}001`;
    const state = tabsReducer(initialTabs(), { type: "open", documents: [{ fileName: "input.CSV", content }] });
    expect(state.tabs[0]).toMatchObject({ language: "CSV", content, isDirty: false, preview: { delimiter } });
  });
  it("keeps CSV mode on paste without detecting CSV in plain text pastes", () => {
    expect(pastedPatch(initialTabs().tabs[0], "a,b\n1,2", () => false)).toMatchObject({ language: "Text" });
    const state = tabsReducer(initialTabs(), { type: "open", documents: [{ fileName: "input.csv", content: "a;b" }] });
    expect(pastedPatch(state.tabs[0], "a;b\n1;2", () => false)).toEqual({ content: "a;b\n1;2", message: "" });
  });
  it("keeps a manually selected format on paste", () => {
    let state = tabsReducer(initialTabs(), { type: "open", documents: [{ fileName: "input.csv", content: "a;b" }] });
    state = tabsReducer(state, { type: "update", id: state.activeId, patch: { language: "CSV", manualFormat: true } });
    expect(pastedPatch(state.tabs[0], '{"value":1}', () => false)).toEqual({ content: '{"value":1}', message: "" });
  });
});
