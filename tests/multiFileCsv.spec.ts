import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.beforeEach(async ({ page }) => { await page.goto("/", { waitUntil: "domcontentloaded" }); });

async function open(page: Page, documents: Array<{ name: string; text: string }>) {
  await page.locator('input[type="file"]').setInputFiles(documents.map(({ name, text }) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) })));
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", documents[documents.length - 1].name);
}
async function format(page: Page, extension: string) {
  await page.getByRole("button", { name: "Edit file extension", exact: true }).dblclick();
  const input = page.getByRole("combobox", { name: "File extension", exact: true });
  await input.fill(extension);
  await input.press("Enter");
}
async function rename(page: Page, name: string) {
  await page.getByRole("tab", { selected: true }).locator(".tab-title").dblclick();
  const input = page.getByRole("textbox", { name: "Filename", exact: true });
  await input.fill(name);
  await input.press("Enter");
}
async function paste(page: Page, text: string) {
  const editor = page.locator(".cm-content");
  await editor.click();
  await editor.press("ControlOrMeta+a");
  await editor.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}
async function resizeColumn(page: Page, column: string, delta: number) {
  const box = await page.getByRole("separator", { name: `Resize column ${column}`, exact: true }).boundingBox();
  if (!box) throw new Error("Missing CSV resize handle");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
}
async function shortcut(page: Page, key: string, shiftKey = false) {
  await expect(page.getByRole("tab", { selected: true })).toBeVisible();
  await page.keyboard.press(`Control+${shiftKey ? "Shift+" : ""}${key}`);
}

test("creates empty tabs, opens multiple files and replaces only a pristine untitled tab", async ({ page }) => {
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.txt");
  await expect(page.getByLabel("Plain text preview")).toBeEmpty();
  await open(page, [{ name: "one.txt", text: "One" }, { name: "two.json", text: '{"two":2}' }]);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.locator(".tree-row").filter({ hasText: "two" })).toContainText("2");
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.txt");
  await page.locator(".cm-content").fill("Keep me");
  await open(page, [{ name: "three.md", text: "# Three" }]);
  await expect(page.getByRole("tab")).toHaveCount(4);
  await expect(page.getByRole("heading", { name: "Three" })).toBeVisible();
  await page.getByRole("tab", { name: "untitled-1.txt", exact: true }).click();
  await expect(page.getByLabel("Plain text preview")).toHaveText("Keep me");
});

test("isolates undo/redo and dirty status and saves only the active renamed file", async ({ page }, testInfo) => {
  await open(page, [{ name: "one.txt", text: "One" }, { name: "two.txt", text: "Two" }]);
  await page.locator(".cm-content").fill("Two edited");
  await expect(page.getByRole("tab", { name: "two.txt", exact: true }).getByLabel("Unsaved")).toBeVisible();
  await page.getByRole("tab", { name: "one.txt", exact: true }).click();
  await page.locator(".cm-content").fill("One edited");
  await page.getByRole("tab", { name: "two.txt", exact: true }).click();
  await expect(page.locator(".cm-content")).toHaveText("Two edited");
  await page.locator(".cm-content").press("ControlOrMeta+z");
  await expect(page.locator(".cm-content")).toHaveText("Two");
  await expect(page.getByRole("tab", { name: "two.txt", exact: true }).getByLabel("Unsaved")).toHaveCount(0);
  await page.locator(".cm-content").press("ControlOrMeta+Shift+z");
  await expect(page.getByLabel("Plain text preview")).toHaveText("Two edited");
  await rename(page, "renamed.notes.txt");
  const downloading = page.waitForEvent("download");
  await page.keyboard.press("Control+s");
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("renamed.notes.txt");
  const path = testInfo.outputPath("renamed.notes.txt");
  await download.saveAs(path);
  expect(await readFile(path, "utf8")).toBe("Two edited");
  await expect(page.getByRole("tab", { name: "renamed.notes.txt", exact: true }).getByLabel("Unsaved")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "one.txt", exact: true }).getByLabel("Unsaved")).toBeVisible();
  await page.getByRole("tab", { name: "one.txt", exact: true }).click();
  await page.locator(".cm-content").press("ControlOrMeta+z");
  await expect(page.getByLabel("Plain text preview")).toHaveText("One");
});

test("keeps cursor, editor scroll and preview scroll separately for each tab", async ({ page }) => {
  const lines = Array.from({ length: 300 }, (_, index) => `line ${index}`).join("\n");
  await open(page, [{ name: "long.txt", text: lines }, { name: "short.txt", text: "Short" }]);
  await page.getByRole("tab", { name: "long.txt", exact: true }).click();
  const editor = page.locator(".cm-content");
  await editor.click();
  await editor.press("ControlOrMeta+Home");
  await editor.press("ArrowRight");
  await editor.press("ArrowRight");
  await page.locator(".cm-scroller").evaluate((element) => { element.scrollTop = 1800; });
  await page.locator(".tree-scroll").evaluate((element) => { element.scrollTop = 2400; });
  await expect.poll(() => page.locator(".cm-scroller").evaluate((element) => element.scrollTop)).toBeGreaterThan(1500);
  await expect.poll(() => page.locator(".tree-scroll").evaluate((element) => element.scrollTop)).toBeGreaterThan(2000);
  await page.getByRole("tab", { name: "short.txt", exact: true }).click();
  await expect(page.getByLabel("Plain text preview")).toHaveText("Short");
  await expect.poll(() => page.locator(".cm-scroller").evaluate((element) => element.scrollTop)).toBe(0);
  await page.getByRole("tab", { name: "long.txt", exact: true }).click();
  await expect.poll(() => page.locator(".cm-scroller").evaluate((element) => element.scrollTop)).toBeGreaterThan(1500);
  await expect.poll(() => page.locator(".tree-scroll").evaluate((element) => element.scrollTop)).toBeGreaterThan(2000);
  await editor.press("x");
  await expect(page.getByLabel("Plain text preview")).toContainText("lixne 0");
  await expect(page.getByLabel("Plain text preview").locator('[data-line="300"]')).toHaveCount(1);
});

test("handles new, cycle, reverse cycle and close shortcuts, including the last tab", async ({ page }) => {
  await shortcut(page, "n");
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-2.txt");
  await shortcut(page, "Tab");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.txt");
  await shortcut(page, "Tab", true);
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-2.txt");
  await shortcut(page, "w");
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: "Close untitled-1.txt" }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.txt");
  await expect(page.locator(".cm-editor")).toHaveCount(1);
});

test("validates rename, cancels with Escape and commits on blur", async ({ page }) => {
  await page.getByRole("tab", { selected: true }).locator(".tab-title").dblclick();
  const input = page.getByRole("textbox", { name: "Filename", exact: true });
  await input.fill("bad/name.txt");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toHaveText("Invalid filename");
  await input.press("Escape");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.txt");
  await page.getByRole("tab", { selected: true }).locator(".tab-title").dblclick();
  await input.fill("valid.name.txt");
  await page.getByRole("textbox", { name: "Search document" }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "valid.name.txt");
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toBeVisible();
});

test("detects CSV and its delimiter, allows overrides, and preserves CSV mode on paste", async ({ page }, testInfo) => {
  const text = 'name;id;note\r\nAlice;001;"a;b"\r\nBob;002;"two\nlines"\r\n';
  await open(page, [{ name: "input.csv", text }]);
  await expect(page.getByRole("combobox", { name: "CSV delimiter" })).toHaveValue(";");
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("001");
  await page.getByRole("combobox", { name: "CSV delimiter" }).selectOption(",");
  await expect(page.locator(".parse-error")).toContainText("Invalid CSV");
  await page.getByRole("combobox", { name: "CSV delimiter" }).selectOption(";");
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("001");
  await expect(page.getByRole("gridcell", { name: "C2", exact: true })).toHaveText("a;b");
  await expect(page.getByRole("gridcell", { name: "C3", exact: true })).toHaveText("two\nlines");
  await paste(page, 'value;note\n003;new');
  await expect(page.getByRole("gridcell", { name: "A2", exact: true })).toHaveText("003");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "input.csv");
  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Save/ }).click();
  const download = await downloading;
  const path = testInfo.outputPath("input.csv");
  await download.saveAs(path);
  expect(await readFile(path, "utf8")).toBe('value;note\r\n003;new');
});

for (const delimiter of [",", ";", "|", "\t"]) {
  test(`opens CSV with automatic ${JSON.stringify(delimiter)} delimiter detection`, async ({ page }) => {
    await open(page, [{ name: "input.csv", text: `name${delimiter}code\nAlice${delimiter}001` }]);
    await expect(page.getByRole("combobox", { name: "CSV delimiter" })).toHaveValue(delimiter);
    await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("001");
  });
}

test("copies single cells, whole columns and dragged rectangles", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, [{ name: "input.txt", text: 'name,code,note\nAlice,001,"a,b"\nBob,002,last' }]);
  await format(page, "csv");
  const first = page.getByRole("gridcell", { name: "B2", exact: true });
  await first.click();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+c");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("001");
  await page.getByRole("columnheader", { name: "Column B", exact: true }).click();
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("code\r\n001\r\n002");
  const start = await page.getByRole("gridcell", { name: "A2", exact: true }).boundingBox();
  const end = await page.getByRole("gridcell", { name: "C3", exact: true }).boundingBox();
  if (!start || !end) throw new Error("Missing CSV cells");
  await page.mouse.move(start.x + 20, start.y + 14);
  await page.mouse.down();
  await page.mouse.move(end.x + 30, end.y + 14, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator('[role="gridcell"][aria-selected="true"]')).toHaveCount(6);
  await page.keyboard.press("Control+c");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Alice\t001\ta,b\r\nBob\t002\tlast");
});

test("fits CSV columns on first display and resizes without changing selection", async ({ page }) => {
  const longValue = "long column value ".repeat(30);
  const text = ["id,note,description", ...Array.from({ length: 100 }, (_, row) => `${row},${row === 99 ? "value beyond the first viewport" : "short"},${longValue}`)].join("\n");
  await open(page, [{ name: "widths.csv", text }]);
  await format(page, "csv");
  await page.evaluate(() => document.fonts.ready);
  const first = page.getByRole("columnheader", { name: "Column A", exact: true });
  const second = page.getByRole("columnheader", { name: "Column B", exact: true });
  const third = page.getByRole("columnheader", { name: "Column C", exact: true });
  const firstWidth = await first.evaluate((cell) => cell.getBoundingClientRect().width);
  const fittedWidth = await second.evaluate((cell) => cell.getBoundingClientRect().width);
  expect(firstWidth).toBeLessThan(100);
  expect(fittedWidth).toBeGreaterThan(200);
  expect(fittedWidth).toBeLessThan(400);
  expect(await third.evaluate((cell) => cell.getBoundingClientRect().width)).toBeLessThanOrEqual(480);
  await page.getByRole("gridcell", { name: "A2", exact: true }).click();
  const handle = page.getByRole("separator", { name: "Resize column B", exact: true });
  await resizeColumn(page, "B", 80);
  await expect.poll(() => second.evaluate((cell) => cell.getBoundingClientRect().width)).toBeCloseTo(fittedWidth + 80, 0);
  expect(await first.evaluate((cell) => cell.getBoundingClientRect().width)).toBe(firstWidth);
  await expect(page.locator('[role="gridcell"][aria-selected="true"]')).toHaveCount(1);
  await expect(page.getByRole("gridcell", { name: "A2", exact: true })).toHaveAttribute("aria-selected", "true");
  await handle.dblclick();
  await expect.poll(() => second.evaluate((cell) => cell.getBoundingClientRect().width)).toBe(fittedWidth);
  await handle.focus();
  await handle.press("ArrowLeft");
  await expect.poll(() => second.evaluate((cell) => cell.getBoundingClientRect().width)).toBe(fittedWidth - 10);
  await handle.press("Home");
  await expect.poll(() => second.evaluate((cell) => cell.getBoundingClientRect().width)).toBe(fittedWidth);
  await resizeColumn(page, "B", -fittedWidth);
  await expect.poll(() => second.evaluate((cell) => cell.getBoundingClientRect().width)).toBe(48);
});

test("uses resized widths for CSV search, keyboard navigation and rectangle selection", async ({ page }) => {
  const rows = Array.from({ length: 4 }, (_, row) => Array.from({ length: 60 }, (_, column) => column === 26 && row === 2 ? "needle" : `${row}:${column} ${"x".repeat(column % 4 * 10)}`));
  await open(page, [{ name: "navigation.csv", text: rows.map((row) => row.join(",")).join("\n") }]);
  await format(page, "csv");
  await resizeColumn(page, "A", 220);
  await page.getByRole("textbox", { name: "Search document" }).fill("needle");
  await expect(page.locator(".active-search-match")).toHaveText("needle");
  await expect(page.locator(".active-search-match")).toBeInViewport();
  await page.locator(".tree-scroll").evaluate((element) => {
    const cell = element.querySelector('[aria-label="AA2"]');
    if (!cell) throw new Error("Missing CSV cell");
    element.scrollLeft += cell.getBoundingClientRect().left - element.getBoundingClientRect().left - 58;
  });
  const start = await page.getByRole("gridcell", { name: "AA2", exact: true }).boundingBox();
  const end = await page.getByRole("gridcell", { name: "AC3", exact: true }).boundingBox();
  if (!start || !end) throw new Error("Missing CSV cells");
  await page.mouse.move(start.x + 20, start.y + 14);
  await page.mouse.down();
  await page.mouse.move(end.x + 20, end.y + 14, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('[role="gridcell"][aria-selected="true"]')).toHaveCount(6);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("gridcell", { name: "AD3", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("gridcell", { name: "AD3", exact: true })).toBeInViewport();
});

test("keeps CSV delimiter and selection per tab and virtualizes both axes", async ({ page }) => {
  const text = Array.from({ length: 2000 }, (_, row) => Array.from({ length: 80 }, (_, column) => `${row}:${column}`).join(";")).join("\n");
  await open(page, [{ name: "large.csv", text }]);
  await format(page, "csv");
  await page.getByRole("combobox", { name: "CSV delimiter" }).selectOption(";");
  await page.getByRole("gridcell", { name: "B2", exact: true }).click();
  expect(await page.getByRole("gridcell").count()).toBeLessThan(500);
  await page.getByRole("textbox", { name: "Search document" }).fill("1000:26");
  await expect(page.locator(".match-count")).toHaveText("1 / 1");
  await page.getByRole("textbox", { name: "Search document" }).clear();
  await page.locator(".tree-scroll").evaluate((element) => { element.scrollTop = 28000; });
  await expect(page.getByRole("gridcell", { name: "AA1001", exact: true })).toHaveText("1000:26");
  expect(await page.getByRole("gridcell").count()).toBeLessThan(500);
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("tab", { name: "large.csv", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "CSV delimiter" })).toHaveValue(";");
  await expect(page.getByRole("gridcell", { name: "AA1001", exact: true })).toHaveText("1000:26");
  await page.locator(".tree-scroll").evaluate((element) => { element.scrollTop = 0; element.scrollLeft = 0; });
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("keeps search and rendered previews isolated and reports malformed CSV", async ({ page }) => {
  await open(page, [{ name: "notes.md", text: "# Notes\n\nNeedle **needle**" }, { name: "data.json", text: '{"value":1}' }]);
  await page.getByRole("tab", { name: "notes.md", exact: true }).click();
  await page.getByRole("textbox", { name: "Search document" }).fill("needle");
  await expect(page.locator(".match-count")).toHaveText("1 / 2");
  await page.getByRole("button", { name: "Next result" }).click();
  await page.getByRole("tab", { name: "data.json", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Search document" })).toHaveValue("");
  await page.getByRole("button", { name: "Pretty Print" }).click();
  await page.getByRole("tab", { name: "notes.md", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Search document" })).toHaveValue("needle");
  await expect(page.locator(".match-count")).toHaveText("2 / 2");
  await open(page, [{ name: "invalid.txt", text: 'a,"unfinished' }]);
  await format(page, "csv");
  await expect(page.locator(".parse-error")).toHaveText("Unterminated quoted field");
  await page.locator(".cm-content").fill("a,b\n1,2");
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("2");
});

test("opens multiple dropped files and releases closed editor sessions", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["One"], "drop-one.txt"));
    dataTransfer.items.add(new File(["Two"], "drop-two.txt"));
    document.querySelector("main")?.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "drop-two.txt");
  for (let index = 0; index < 12; index++) {
    await page.getByRole("button", { name: "New file", exact: true }).click();
    await page.locator(".cm-content").fill(`temporary ${index}`);
    await shortcut(page, "w");
  }
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await page.getByRole("tab", { name: "drop-one.txt", exact: true }).click();
  await expect(page.locator(".cm-content")).toHaveText("One");
  expect(errors).toEqual([]);
});

test("keeps CRLF files clean on open and preserves bytes when saving and undoing", async ({ page }, testInfo) => {
  const text = "First\r\nSecond\r\n";
  await open(page, [{ name: "windows.txt", text }]);
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toHaveCount(0);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Save/ }).click();
  const download = await downloading;
  const path = testInfo.outputPath("windows.txt");
  await download.saveAs(path);
  expect(await readFile(path, "utf8")).toBe(text);
  await page.locator(".cm-content").fill("Changed\ntext");
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toBeVisible();
  await page.locator(".cm-content").press("ControlOrMeta+z");
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toHaveCount(0);
  await expect(page.getByLabel("Plain text preview")).toHaveText(text);
});

test("restores CSV search scroll and handles shrinking a scrolled dataset", async ({ page }) => {
  const text = Array.from({ length: 400 }, (_, row) => `${row},needle ${row}`).join("\n");
  await open(page, [{ name: "search.csv", text }]);
  await format(page, "csv");
  await page.getByRole("textbox", { name: "Search document" }).fill("needle");
  await expect(page.locator(".match-count")).toHaveText("1 / 400");
  await page.getByRole("button", { name: "Next result" }).click();
  await expect(page.locator(".match-count")).toHaveText("2 / 400");
  await page.locator(".tree-scroll").evaluate((element) => { element.scrollTop = 6000; });
  await expect.poll(() => page.locator(".tree-scroll").evaluate((element) => element.scrollTop)).toBeGreaterThan(5500);
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("tab", { name: "search.csv", exact: true }).click();
  await expect.poll(() => page.locator(".tree-scroll").evaluate((element) => element.scrollTop)).toBeGreaterThan(5500);
  await expect(page.locator(".match-count")).toHaveText("2 / 400");
  await page.locator(".cm-content").fill("a,b\n1,2");
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("2");
});
