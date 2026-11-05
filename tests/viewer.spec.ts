import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function openDocument(page: Page, name: string, text: string) {
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.locator(".editor-header")).toContainText(name);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
});

test("renders Markdown with text-only search and a working editor icon", async ({ page }) => {
  await page.getByRole("button", { name: "JSONPath", exact: true }).click();
  await openDocument(page, "notes.md", "# Notes\n\nHello **world**.\n\n| Name | Status |\n| --- | --- |\n| Alex | Ready |\n\n- [x] Done\n\n```js\nconst value = 1;\n```\n\n<script>alert('unsafe')</script>\n\n[unsafe](javascript:alert(1))");
  const preview = page.getByRole("article", { name: "Markdown preview" });
  await expect(preview.getByRole("heading", { name: "Notes" })).toBeVisible();
  await expect(preview.locator("strong")).toHaveText("world");
  await expect(preview.locator("table")).toBeVisible();
  await expect(preview.getByRole("checkbox")).toBeChecked();
  await expect(preview.locator("pre code")).toHaveText("const value = 1;\n");
  await expect(preview.locator("script")).toHaveCount(0);
  await expect(preview.locator('a[href^="javascript:"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /JSONPath|XPath/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pretty Print" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Hide editor" }).locator("svg")).toHaveCount(1);
  await expect(page.locator(".split-button")).not.toContainText("&lt;");
  await page.getByRole("button", { name: "Hide editor" }).click();
  await expect(page.locator(".editor-panel")).toBeHidden();
  await expect(preview).toBeVisible();
  await page.getByRole("button", { name: "Show editor" }).click();
  await expect(page.locator(".editor-panel")).toBeVisible();
});

test("searches rendered Markdown, navigates hits, and follows edits", async ({ page }) => {
  await openDocument(page, "search.md", "# Search\n\nNeedle and **NEEDLE**.\n\n`a+b` and [label](https://example.com/hidden-url).\n");
  const search = page.getByRole("textbox", { name: "Search document" });
  const preview = page.getByRole("article", { name: "Markdown preview" });
  await search.fill("needle");
  await expect(preview.locator("mark")).toHaveCount(2);
  await expect(page.locator(".match-count")).toHaveText("1 / 2");
  await page.getByRole("button", { name: "Next result" }).click();
  await expect(page.locator(".match-count")).toHaveText("2 / 2");
  await expect(preview.locator("mark.active-search-match")).toHaveText("NEEDLE");
  await page.getByRole("button", { name: "Next result" }).click();
  await expect(page.locator(".match-count")).toHaveText("1 / 2");
  await page.getByRole("button", { name: "Previous result" }).click();
  await expect(page.locator(".match-count")).toHaveText("2 / 2");
  await search.fill("hidden-url");
  await expect(page.locator(".match-count")).toHaveText("0 matches");
  await search.fill("a+b");
  await expect(preview.locator("mark")).toHaveCount(1);
  await search.fill("");
  await page.locator(".cm-content").fill("# Updated\n\nNew text");
  await expect(preview.getByRole("heading", { name: "Updated" })).toBeVisible();
  await expect(preview.locator("mark")).toHaveCount(0);
});

test("opens plain text literally, preserves whitespace, and offers only text search", async ({ page }) => {
  await page.getByRole("button", { name: "JSONPath", exact: true }).click();
  const source = "  # Literal heading\n\n\t**not bold** <b>not HTML</b>\n  Needle and NEEDLE a+b\n";
  await openDocument(page, "notes.TXT", source);
  const preview = page.getByLabel("Plain text preview");
  expect(await preview.textContent()).toBe(source);
  await expect(preview).toHaveCSS("white-space", "pre-wrap");
  await expect(preview.locator("h1, strong, b")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /JSONPath|XPath|Pretty Print/ })).toHaveCount(0);
  await expect(page.locator(".parse-error")).toHaveCount(0);
  const search = page.getByRole("textbox", { name: "Search document" });
  await search.fill("needle");
  await expect(preview.locator("mark")).toHaveCount(2);
  expect(await preview.textContent()).toBe(source);
  await page.getByRole("button", { name: "Next result" }).click();
  await expect(preview.locator("mark.active-search-match")).toHaveText("NEEDLE");
  await page.getByRole("button", { name: "Previous result" }).click();
  await expect(page.locator(".match-count")).toHaveText("1 / 2");
  await search.fill("a+b");
  await expect(preview.locator("mark")).toHaveCount(1);
  await search.fill("absent");
  await expect(page.locator(".match-count")).toHaveText("0 matches");
  await expect(page.getByRole("button", { name: "Next result" })).toBeDisabled();
  await search.fill("");
  await page.locator(".cm-content").fill("Edited plain text");
  await expect(preview).toHaveText("Edited plain text");
  await openDocument(page, "data.json", '{"value":1}');
  await expect(page.getByRole("button", { name: "JSONPath", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pretty Print" })).toBeVisible();
});

test("handles empty plain text and drag-and-drop", async ({ page }) => {
  await openDocument(page, "empty.txt", "");
  await expect(page.getByLabel("Plain text preview")).toBeEmpty();
  await expect(page.getByRole("status")).toHaveText("ready");
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["  Dropped\n\ttext"], "drop.txt", { type: "text/plain" }));
    document.querySelector("main")?.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer }));
  });
  await expect(page.locator(".editor-header")).toContainText("drop.txt");
  expect(await page.getByLabel("Plain text preview").textContent()).toBe("  Dropped\n\ttext");
});

for (const [name, source] of [
  ["saved.json", '{"name":"Alex"}\n'],
  ["saved.xml", "<root>Alex</root>\n"],
  ["saved.yaml", "name: Alex\n"],
  ["saved.json5", "// preserved comment\n{name:'Alex'}\n"],
  ["saved.jsonl", '{"name":"Alex"}\n{"name":"Sam"}\n'],
  ["saved.toml", '# preserved comment\nname="Alex"\n'],
  ["saved.md", "# Alex\n\n**Notes**\n"],
  ["saved.txt", "  Alex\n\n\tNotes\n"],
]) {
  test(`downloads ${name} in the browser`, async ({ page }, testInfo) => {
    await openDocument(page, name, source);
    const pendingDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Save/ }).click();
    const download = await pendingDownload;
    expect(download.suggestedFilename()).toBe(name);
    const path = testInfo.outputPath(name);
    await download.saveAs(path);
    expect(await readFile(path, "utf8")).toBe(source);
    await expect(page.getByRole("status")).toHaveText("downloaded");
  });
}

test("Ctrl+S downloads the current edited document", async ({ page }, testInfo) => {
  await openDocument(page, "edited.txt", "Original text");
  const source = "Edited text\n  indentation";
  await page.locator(".cm-content").fill(source);
  const pendingDownload = page.waitForEvent("download");
  await page.keyboard.press("Control+s");
  const download = await pendingDownload;
  const path = testInfo.outputPath("edited.txt");
  await download.saveAs(path);
  expect(await readFile(path, "utf8")).toBe(source);
});

for (const document of [
  { name: "data.json", text: '{"name":"Alex","count":2}', path: "$.name", value: "Alex" },
  { name: "data.json5", text: "// example\n{name:'Alex', count:2,}", path: "$.name", value: "Alex" },
  { name: "data.jsonl", text: '{ "name": "Alex" }\n{ "name": "Sam" }\n', path: "$[1].name", value: "Sam" },
  { name: "data.toml", text: 'name="Alex"\ncount=9223372036854775807\n', path: "$.name", value: "Alex" },
  { name: "data.xml", text: '<root><name>Alex</name><count>2</count></root>', path: "//name", value: "Alex" },
  { name: "data.yaml", text: 'name: Alex\ncount: 2\n', path: "$.name", value: "Alex" },
]) {
  test(`opens, pretty prints, and searches ${document.name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openDocument(page, document.name, document.text);
    await expect(page.locator(".parse-error")).toHaveCount(0);
    await page.getByRole("button", { name: "Pretty Print" }).click();
    await expect(page.getByRole("status")).toHaveText("formatted");
    await expect(page.locator(".parse-error")).toHaveCount(0);
    await page.getByRole("button", { name: document.name.endsWith(".xml") ? "XPath" : "JSONPath", exact: true }).click();
    await page.getByRole("textbox", { name: "Search document" }).fill(document.path);
    await expect(page.locator(".tree-row")).toContainText(document.value);
    await expect(page.locator(".match-count")).toHaveText("1 match");
    expect(errors).toEqual([]);
  });
}

test("keeps invalid documents unchanged when pretty printing fails", async ({ page }) => {
  const source = '{"ok":1}\ninvalid\n';
  await openDocument(page, "broken.jsonl", source);
  await expect(page.locator(".parse-error")).toContainText("line 2");
  const before = await page.locator(".cm-content").innerText();
  await page.getByRole("button", { name: "Pretty Print" }).click();
  expect(await page.locator(".cm-content").innerText()).toBe(before);
  await openDocument(page, "valid.md", "# Recovered");
  await expect(page.getByRole("heading", { name: "Recovered" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("ready");
});

test("supports browser drag and drop for the new extensions", async ({ page }) => {
  for (const [name, text] of [["drop.toml", 'title="Dropped"'], ["drop.json5", "{title:'Dropped'}"], ["drop.jsonl", '{"title":"Dropped"}\n'], ["drop.md", "# Dropped"]]) {
    await page.evaluate(({ name, text }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], name, { type: "text/plain" }));
      document.querySelector("main")?.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer }));
    }, { name, text });
    await expect(page.locator(".editor-header")).toContainText(name);
    await expect(page.locator(".parse-error")).toHaveCount(0);
  }
  await expect(page.getByRole("heading", { name: "Dropped" })).toBeVisible();
});
