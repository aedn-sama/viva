import { describe, expect, it } from "vitest";
import { initialTabs, tabsReducer } from "../src/documentTabs";
import { recoverySnapshot, restoreWorkspace } from "../src/draftRecovery";

describe("untitled filenames", () => {
  it("starts at one even after other files were imported", () => {
    const opened = tabsReducer(initialTabs(), { type: "open", documents: [
      { fileName: "one.txt", content: "One" }, { fileName: "two.json", content: "{}" },
    ] });
    const state = tabsReducer(opened, { type: "new" });
    expect(state.tabs.at(-1)).toMatchObject({ id: "4", fileName: "untitled-1.txt", isDirty: false });
  });

  it("increments only when the filename already exists among open tabs", () => {
    let state = initialTabs();
    state = tabsReducer(state, { type: "new" });
    state = tabsReducer(state, { type: "new" });
    expect(state.tabs.map((tab) => tab.fileName)).toEqual(["untitled-1.txt", "untitled-2.txt", "untitled-3.txt"]);
  });

  it("reuses a gap without reusing a closed tab's identity or contents", () => {
    let state = tabsReducer(initialTabs(), { type: "update", id: "1", patch: { content: "Closed draft" } });
    state = tabsReducer(state, { type: "new" });
    state = tabsReducer(state, { type: "close", id: "1" });
    state = tabsReducer(state, { type: "new" });
    expect(state.tabs.at(-1)).toMatchObject({ id: "3", fileName: "untitled-1.txt", content: "", isDirty: false });
    expect(state.tabs[0].fileName).toBe("untitled-2.txt");
  });

  it("keeps the filename at one after repeatedly closing the last tab", () => {
    let state = initialTabs();
    const ids = new Set([state.activeId]);
    for (let index = 0; index < 20; index++) {
      state = tabsReducer(state, { type: "close", id: state.activeId });
      expect(state.tabs).toHaveLength(1);
      expect(state.tabs[0]).toMatchObject({ fileName: "untitled-1.txt", content: "", isDirty: false });
      expect(ids.has(state.activeId)).toBe(false);
      ids.add(state.activeId);
    }
  });

  it("checks imported and renamed filenames, including case differences", () => {
    let state = tabsReducer(initialTabs(), { type: "open", documents: [
      { fileName: "untitled-1.txt", content: "Imported" }, { fileName: "UNTITLED-2.TXT", content: "Also imported" },
    ] });
    state = tabsReducer(state, { type: "new" });
    expect(state.tabs.at(-1)?.fileName).toBe("untitled-3.txt");
  });

  it("makes a name available when its tab is renamed", () => {
    let state = tabsReducer(initialTabs(), { type: "update", id: "1", patch: { fileName: "report.txt" } });
    state = tabsReducer(state, { type: "new" });
    expect(state.tabs.map((tab) => tab.fileName)).toEqual(["report.txt", "untitled-1.txt"]);
  });

  it("treats a different extension as a different filename", () => {
    let state = tabsReducer(initialTabs(), { type: "open", documents: [{ fileName: "untitled-1.csv", content: "a,b" }] });
    state = tabsReducer(state, { type: "new" });
    expect(state.tabs.at(-1)?.fileName).toBe("untitled-1.txt");
  });

  it("ignores the recovered identity counter when choosing filenames", () => {
    const restored = restoreWorkspace({ ...recoverySnapshot(initialTabs(), {}, true), nextId: 1000 });
    if (!restored.ok) throw new Error(restored.error);
    let state = tabsReducer(restored.value.state, { type: "close", id: restored.value.state.activeId });
    expect(state.tabs[0]).toMatchObject({ id: "1000", fileName: "untitled-1.txt" });
    state = tabsReducer(state, { type: "new" });
    expect(state.tabs.at(-1)).toMatchObject({ id: "1001", fileName: "untitled-2.txt" });
  });
});
