import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function paste(page: Page, text: string) {
  const editor = page.getByRole("textbox", { name: "Document editor" });
  await editor.click();
  await editor.press("ControlOrMeta+a");
  await editor.evaluate((element, source) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", source);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { selected: true })).toBeVisible();
});

test("opens SQL with highlighting in both panes, searches across tokens, and preserves saved bytes", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const source = "-- report\r\nSELECT name, 42 FROM users WHERE name = 'Alex';\r\nSELECT name FROM users;\r\n";
  await page.locator('input[type="file"]').setInputFiles({ name: "report.SQL", mimeType: "application/sql", buffer: Buffer.from(source) });
  const preview = page.getByLabel("SQL preview", { exact: true });
  await expect(preview).toHaveText(source);
  await expect(page.locator(".parse-error")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "JSONPath", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pretty Print", exact: true })).toHaveCount(0);
  for (const pane of [preview, page.locator(".cm-content")]) {
    const keyword = pane.locator("span").filter({ hasText: /^SELECT$/ }).first();
    const comment = pane.locator("span").filter({ hasText: /^-- report\r?$/ }).last();
    const string = pane.locator("span").filter({ hasText: /^'Alex'$/ }).first();
    await expect(keyword).toBeVisible();
    expect(await keyword.evaluate((element) => getComputedStyle(element).color)).not.toBe(await pane.evaluate((element) => getComputedStyle(element).color));
    expect(await comment.evaluate((element) => getComputedStyle(element).color)).not.toBe(await keyword.evaluate((element) => getComputedStyle(element).color));
    expect(await string.evaluate((element) => getComputedStyle(element).color)).not.toBe(await keyword.evaluate((element) => getComputedStyle(element).color));
  }
  await page.getByRole("textbox", { name: "Search document" }).fill("select name");
  await expect(page.locator(".match-count")).toHaveText("1 / 2");
  await expect(preview.locator("mark[data-search-hit]")).toHaveText(["SELECT name", "SELECT name"]);
  await page.getByRole("button", { name: "Next result" }).click();
  await expect(page.locator(".match-count")).toHaveText("2 / 2");
  await expect(preview.locator("mark.active-search-match")).toHaveText("SELECT name");
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Save/ }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("report.SQL");
  const path = testInfo.outputPath("report.SQL");
  await download.saveAs(path);
  expect(await readFile(path, "utf8")).toBe(source);
  expect(errors).toEqual([]);
});

test("detects pasted SQL and preserves it when selecting SQL manually", async ({ page }) => {
  await paste(page, "-- query\nSELECT 1;");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.sql");
  await expect(page.getByLabel("SQL preview", { exact: true })).toHaveText("-- query\nSELECT 1;");
  await page.getByRole("button", { name: "Edit file extension", exact: true }).click();
  await page.getByRole("combobox", { name: "File extension", exact: true }).fill("sql");
  await page.getByRole("option", { name: "SQL (.sql)", exact: true }).click();
  await paste(page, "SELECT");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.sql");
  await expect(page.getByLabel("SQL preview", { exact: true })).toHaveText("SELECT");
  await expect(page.locator(".parse-error")).toHaveCount(0);
  await page.getByRole("button", { name: "Edit file extension", exact: true }).click();
  await page.getByRole("option", { name: "Text (.txt)", exact: true }).click();
  await expect(page.getByLabel("Plain text preview", { exact: true })).toHaveText("SELECT");
  await expect(page.getByLabel("SQL preview", { exact: true })).toHaveCount(0);
});

test("opens dropped SQL and keeps highlighting when switching tabs", async ({ page }) => {
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["SELECT 42;"], "dropped.sql"));
    document.querySelector("main")?.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  await expect(page.getByLabel("SQL preview", { exact: true })).toHaveText("SELECT 42;");
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await expect(page.getByLabel("Plain text preview", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "dropped.sql", exact: true }).click();
  await expect(page.getByLabel("SQL preview", { exact: true }).locator("span").filter({ hasText: /^SELECT$/ })).toBeVisible();
  await expect(page.locator(".cm-content span").filter({ hasText: /^SELECT$/ })).toBeVisible();
});

test("preserves multiline comments and literal HTML while searching within tokens and editing", async ({ page }) => {
  const source = "/* first\n second */\nSELECT '<img src=x onerror=alert(1)>', 42;";
  await page.locator('input[type="file"]').setInputFiles({ name: "query.sql", mimeType: "application/sql", buffer: Buffer.from(source) });
  const preview = page.getByLabel("SQL preview", { exact: true });
  expect(await preview.textContent()).toBe(source);
  await expect(preview.locator("img")).toHaveCount(0);
  const query = page.getByRole("textbox", { name: "Search document" });
  await query.fill("second */");
  await expect(preview.locator("mark[data-search-hit]")).toHaveText("second */");
  await query.fill("lect");
  await expect(page.locator(".match-count")).toHaveText("1 / 1");
  await expect(preview.locator("mark[data-search-hit]")).toHaveText("LECT");
  expect(await preview.textContent()).toBe(source);
  await query.fill("");
  await page.getByRole("button", { name: "Hide editor", exact: true }).click();
  await expect(preview.locator("span").filter({ hasText: /^SELECT$/ })).toHaveCSS("color", "rgb(198, 120, 221)");
  await page.getByRole("button", { name: "Show editor", exact: true }).click();
  await page.getByRole("textbox", { name: "Document editor" }).fill("SELECT 2;");
  expect(await preview.textContent()).toBe("SELECT 2;");
  await expect(preview.locator("span").filter({ hasText: /^SELECT$/ })).toHaveCSS("color", "rgb(198, 120, 221)");
});
