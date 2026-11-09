import { expect, test, type Page } from "@playwright/test";

async function start(page: Page, source: string, columnMode = true, column = 0) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const editor = page.getByRole("textbox", { name: "Document editor", exact: true });
  await editor.fill(source);
  if (columnMode) await page.getByRole("button", { name: "Column selection", exact: true }).click();
  await editor.press("ControlOrMeta+Home");
  for (let index = 0; index < column; index++) await editor.press("ArrowRight");
  return editor;
}

async function point(page: Page, number: number, column: number) {
  return page.locator(".cm-line").nth(number).evaluate((line, column) => {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    let remaining = column;
    while ((node = walker.nextNode())) {
      const length = node.textContent?.length ?? 0;
      if (remaining <= length) {
        const range = document.createRange();
        range.setStart(node, remaining);
        range.collapse(true);
        const bounds = range.getBoundingClientRect();
        return { x: bounds.x, y: bounds.y + bounds.height / 2 };
      }
      remaining -= length;
    }
    throw new Error("Column not found");
  }, column);
}

test("Ctrl+arrows extend and shrink columns across short and empty lines", async ({ page }) => {
  const editor = await start(page, "abc123\nx\n\ndef456\ntail", true, 3);
  for (let count = 0; count < 3; count++) await editor.press("Control+ArrowDown");
  await editor.press("Shift+ArrowRight");
  await editor.press("Shift+ArrowRight");
  await editor.press("Control+ArrowUp");
  await page.keyboard.type("Z");
  await expect(page.locator(".cm-line")).toHaveText(["abcZ3", "xZ", "Z", "def456", "tail"]);
  await editor.press("ControlOrMeta+z");
  await expect(page.locator(".cm-line")).toHaveText(["abc123", "x", "", "def456", "tail"]);
});

test("Shift+arrows select rectangles upward and to the left", async ({ page }) => {
  const editor = await start(page, "abc123\nabc456\nabc789", true);
  await editor.press("ControlOrMeta+End");
  await editor.press("Shift+ArrowUp");
  await editor.press("Shift+ArrowUp");
  for (let count = 0; count < 3; count++) await editor.press("Shift+ArrowLeft");
  await editor.press("Delete");
  await expect(page.locator(".cm-line")).toHaveText(["abc", "abc", "abc"]);
});

test("Ctrl+Shift+arrows extend a column selection by words", async ({ page }) => {
  const editor = await start(page, "one two three\nx\none two three", true, 4);
  await editor.press("Control+Shift+ArrowDown");
  await editor.press("Control+Shift+ArrowDown");
  await editor.press("Control+Shift+ArrowRight");
  await editor.press("Delete");
  await expect(page.locator(".cm-line")).toHaveText(["one  three", "x", "one  three"]);
});

test("Delete stops at every line end and preserves empty rows and undo", async ({ page }) => {
  const editor = await start(page, "abc12\nx\n\ndef345\ntail", true, 3);
  for (let count = 0; count < 3; count++) await editor.press("Control+ArrowDown");
  await editor.press("Delete");
  await expect(page.locator(".cm-line")).toHaveText(["abc2", "x", "", "def45", "tail"]);
  await editor.press("ControlOrMeta+z");
  await expect(page.locator(".cm-line")).toHaveText(["abc12", "x", "", "def345", "tail"]);
  for (let count = 0; count < 8; count++) await editor.press("Delete");
  await expect(page.locator(".cm-line")).toHaveText(["abc", "x", "", "def", "tail"]);
});

test("Backspace and word deletion stop at line boundaries", async ({ page }) => {
  const editor = await start(page, "abc def\nx\n\nabc def\ntail", true, 3);
  for (let count = 0; count < 3; count++) await editor.press("Control+ArrowDown");
  for (let count = 0; count < 4; count++) await editor.press("Control+Delete");
  await expect(page.locator(".cm-line")).toHaveText(["abc", "x", "", "abc", "tail"]);
  for (let count = 0; count < 8; count++) await editor.press("Backspace");
  await expect(page.locator(".cm-line")).toHaveText(["", "", "", "", "tail"]);
});

test("Alt-drag selections preserve line breaks with column mode disabled", async ({ page }) => {
  const editor = await start(page, "abc123\nx\n\ndef456\ntail", false);
  const from = await point(page, 0, 3);
  const to = await point(page, 3, 5);
  await page.keyboard.down("Alt");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await editor.press("Delete");
  await expect(page.locator(".cm-line")).toHaveText(["abc3", "x", "", "def6", "tail"]);
  for (let count = 0; count < 4; count++) await editor.press("Delete");
  await expect(page.locator(".cm-line")).toHaveText(["abc", "x", "", "def", "tail"]);
});

test("Ctrl+Alt+Shift+arrows select columns without enabling the mode", async ({ page }) => {
  const editor = await start(page, "abc123\nabc456\nabc789", false, 3);
  await editor.press("Control+Alt+Shift+ArrowDown");
  await editor.press("Control+Alt+Shift+ArrowDown");
  await editor.press("Control+Alt+Shift+ArrowRight");
  await page.keyboard.type("Z");
  await expect(page.locator(".cm-line")).toHaveText(["abcZ23", "abcZ56", "abcZ89"]);
});

test("normal Delete joins lines and Select All still clears a document in column mode", async ({ page }) => {
  const editor = await start(page, "abc\ndef", false, 3);
  await editor.press("Delete");
  await expect(page.locator(".cm-line")).toHaveText(["abcdef"]);
  await editor.fill("abc\ndef");
  await page.getByRole("button", { name: "Column selection", exact: true }).click();
  await editor.press("ControlOrMeta+a");
  await editor.press("Delete");
  await expect(editor).toBeEmpty();
});
