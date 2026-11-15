import { expect, test, type Page } from "@playwright/test";

async function openDocument(page: Page, name: string, text: string) {
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", name);
}

function node(page: Page, key: string) {
  return page.locator(".tree-row").filter({ has: page.locator(".node-key", { hasText: new RegExp(`^${key}$`) }) });
}

async function editorSelection(page: Page) {
  return page.locator(".cm-content").evaluate((editor) => {
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    if (!selection || !anchor || !editor.contains(anchor)) return null;
    const line = anchor.parentElement?.closest(".cm-line");
    if (!line) return null;
    const prefix = document.createRange();
    prefix.setStart(line, 0);
    prefix.setEnd(anchor, selection.anchorOffset);
    return { text: selection.toString(), line: line.textContent, column: prefix.toString().length };
  });
}

test.beforeEach(async ({ page }) => { await page.goto("/", { waitUntil: "domcontentloaded" }); });

test("jumps to the selected JSON property instead of a same-named property", async ({ page }) => {
  await openDocument(page, "nested.json", '{\n  "first": {"name": "first"},\n  "second": {"name": "second"}\n}');
  await page.getByRole("button", { name: "Toggle second", exact: true }).click();
  await node(page, "name").click();
  await expect.poll(() => editorSelection(page)).toEqual({ text: '"name"', line: '  "second": {"name": "second"}', column: 13 });
  await expect(page.getByRole("textbox", { name: "Document editor" })).toBeFocused();
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toHaveCount(0);
});

test("jumps to the selected repeated XML element and its attribute", async ({ page }) => {
  await openDocument(page, "nested.xml", '<root>\n  <item id="first"/>\n  <!-- ignored -->\n  <item id="second"/>\n</root>');
  await node(page, "item").nth(1).click();
  await expect.poll(() => editorSelection(page)).toEqual({ text: "item", line: '  <item id="second"/>', column: 3 });
  await node(page, "@id").click();
  await expect.poll(() => editorSelection(page)).toEqual({ text: "id", line: '  <item id="second"/>', column: 8 });
});

for (const format of ["json", "xml"] as const) {
  test(`reveals hidden editor and scrolls to an offscreen ${format} node in CRLF input`, async ({ page }) => {
    const blankLines = "\r\n".repeat(150);
    const source = format === "json" ? `{${blankLines}  "target": "value"\r\n}` : `<root>${blankLines}  <target>value</target>\r\n</root>`;
    await openDocument(page, `long.${format}`, source);
    await page.getByRole("button", { name: "Hide editor", exact: true }).click();
    await node(page, "target").click();
    await expect(page.locator(".editor-panel")).toBeVisible();
    await expect.poll(() => editorSelection(page)).toEqual({
      text: format === "json" ? '"target"' : "target",
      line: format === "json" ? '  "target": "value"' : "  <target>value</target>",
      column: format === "json" ? 2 : 3,
    });
    await expect.poll(() => page.locator(".cm-scroller").evaluate((element) => element.scrollTop)).toBeGreaterThan(1000);
    await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toHaveCount(0);
  });
}

test("follows source edits and preserves undo history", async ({ page }) => {
  const original = '{"target":1}';
  await openDocument(page, "edited.json", original);
  await page.locator(".cm-content").fill('{\n\n\n  "prefix": 0,\n  "target": 2\n}');
  await node(page, "target").click();
  await expect.poll(() => editorSelection(page)).toEqual({ text: '"target"', line: '  "target": 2', column: 2 });
  await page.getByRole("textbox", { name: "Document editor" }).press("ControlOrMeta+z");
  await expect(page.locator(".cm-content")).toHaveText(original);
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toHaveCount(0);
});

test("resolves single and multiple JSONPath results to their original source", async ({ page }) => {
  await openDocument(page, "paths.json", '{\n  "first": {"name": "first"},\n  "second": {"name": "second"}\n}');
  await page.getByRole("button", { name: "JSONPath", exact: true }).click();
  const search = page.getByRole("textbox", { name: "Search document" });
  await search.fill("$.second.name");
  await node(page, "name").click();
  const expected = { text: '"name"', line: '  "second": {"name": "second"}', column: 13 };
  await expect.poll(() => editorSelection(page)).toEqual(expected);
  await search.fill("$..name");
  await page.locator(".tree-row").filter({ hasText: '"second"' }).click();
  await expect.poll(() => editorSelection(page)).toEqual(expected);
});

test("resolves XPath attributes and mixed text to their original source", async ({ page }) => {
  await openDocument(page, "paths.xml", '<root>\n  <item id="first"/>\n  <item id="second">A & B<b/> after &amp; last</item>\n</root>');
  await page.getByRole("button", { name: "XPath", exact: true }).click();
  const search = page.getByRole("textbox", { name: "Search document" });
  await search.fill('//item[@id="second"]/@id');
  await node(page, "@id").click();
  await expect.poll(() => editorSelection(page)).toMatchObject({ text: "id", column: 8 });
  await search.fill('//item[@id="second"]/text()');
  await page.locator(".tree-row").filter({ hasText: "after & last" }).click();
  await expect.poll(() => editorSelection(page)).toMatchObject({ text: "after &amp; last", column: 30 });
});

test("keeps expand controls and keyboard navigation in the structure panel", async ({ page }) => {
  await openDocument(page, "keyboard.json", '{"branch":{"target":1}}');
  await page.getByRole("button", { name: "Toggle branch", exact: true }).click();
  await expect(page.locator(".tree-scroll")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(node(page, "target")).toHaveClass(/active/);
  await expect(page.locator(".tree-scroll")).toBeFocused();
});
