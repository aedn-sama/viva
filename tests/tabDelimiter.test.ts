import { expect, it } from "vitest";
import { parseCsv } from "../src/csv";
import { initialTabs, tabsReducer } from "../src/documentTabs";
import { recoverySnapshot, restoreWorkspace } from "../src/draftRecovery";

it("parses tab-separated fields, quoted tabs, empty cells and other delimiters literally", () => {
  expect(parseCsv('name\tvalue\tnote\r\n001\t"a\tb"\t,;|\r\n\tlast\t\r\n', "\t")).toEqual({
    ok: true,
    value: { columnCount: 3, rows: [["name", "value", "note"], ["001", "a\tb", ",;|"], ["", "last", ""]] },
  });
  expect(parseCsv("a\tb", ",")).toMatchObject({ value: { columnCount: 1, rows: [["a\tb"]] } });
});

it("restores a draft with the tab delimiter selected", () => {
  const state = tabsReducer(initialTabs(), { type: "preview", id: "1", patch: { delimiter: "\t" } });
  const snapshot = recoverySnapshot(state, {}, true);
  const recovered = restoreWorkspace(JSON.parse(JSON.stringify(snapshot)));
  expect(recovered).toMatchObject({ ok: true, value: { state } });
});
