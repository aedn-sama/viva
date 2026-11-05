import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function paste(page: Page, text: string, replace = true) {
  const editor = page.locator(".cm-content");
  await editor.click();
  await editor.press(replace ? "ControlOrMeta+a" : "ControlOrMeta+End");
  await editor.evaluate((element, source) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", source);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
});

for (const document of [
  { extension: "md", source: "# Pasted notes\n\nHello **world**." },
  { extension: "json", source: '{"pasted":true}' },
  { extension: "xml", source: "<root><pasted>true</pasted></root>" },
  { extension: "txt", source: "Plain pasted text" },
]) {
  test(`detects pasted ${document.extension}, updates the preview and downloads the matching filename`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await paste(page, document.source);
    await expect(page.locator(".editor-header")).toContainText(`untitled.${document.extension}`);
    await expect(page.getByRole("button", { name: "Edit file extension" })).toHaveText(document.extension);
    await expect(page.locator(".cm-content")).toBeFocused();
    await expect(page.locator(".parse-error")).toHaveCount(0);
    if (document.extension === "md") await expect(page.getByRole("heading", { name: "Pasted notes" })).toBeVisible();
    else if (document.extension === "txt") await expect(page.getByLabel("Plain text preview")).toHaveText(document.source);
    else await expect(page.locator(".tree-row").filter({ hasText: "pasted" })).toContainText("true");
    const pendingDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Save/ }).click();
    const download = await pendingDownload;
    expect(download.suggestedFilename()).toBe(`untitled.${document.extension}`);
    const path = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(path);
    expect(await readFile(path, "utf8")).toBe(document.source);
    expect(errors).toEqual([]);
  });
}

test("detects the whole document when pasting a fragment and preserves its basename", async ({ page }) => {
  await page.locator('input[type="file"]').setInputFiles({ name: "my.notes.txt", mimeType: "text/plain", buffer: Buffer.from('{"value":') });
  await expect(page.locator(".editor-header")).toContainText("my.notes.txt");
  await paste(page, "42}", false);
  await expect(page.locator(".editor-header")).toContainText("my.notes.json");
  await expect(page.locator(".tree-row").filter({ hasText: "value" })).toContainText("42");
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.type(" ");
  await expect(page.locator(".cm-line")).toHaveText('{"value":42} ');
});

test("falls back to text for malformed input and detects subsequent pastes", async ({ page }) => {
  await paste(page, "<root><broken></root>");
  await expect(page.locator(".editor-header")).toContainText("untitled.txt");
  await expect(page.getByLabel("Plain text preview")).toHaveText("<root><broken></root>");
  await paste(page, "# Recovered");
  await expect(page.locator(".editor-header")).toContainText("untitled.md");
  await expect(page.getByRole("heading", { name: "Recovered" })).toBeVisible();
});

test("applies a custom extension with Enter and uses it for downloads", async ({ page }, testInfo) => {
  const source = await page.locator(".cm-content").innerText();
  await page.getByRole("button", { name: "Edit file extension" }).click();
  const input = page.getByRole("textbox", { name: "File extension", exact: true });
  await expect(input).toBeFocused();
  await input.fill("log");
  await input.press("Enter");
  await expect(page.locator(".editor-header")).toContainText("untitled.log");
  await expect(page.locator(".statusbar")).toContainText("untitled.log");
  await expect(page.getByLabel("Plain text preview")).toHaveText(source);
  const pendingDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Save/ }).click();
  const download = await pendingDownload;
  expect(download.suggestedFilename()).toBe("untitled.log");
  const path = testInfo.outputPath("untitled.log");
  await download.saveAs(path);
  expect(await readFile(path, "utf8")).toBe(source);
});

test("applies a known extension on blur and switches the preview without changing the content", async ({ page }) => {
  await page.locator(".cm-content").fill("# Manual heading");
  await page.getByRole("button", { name: "Edit file extension" }).click();
  await page.getByRole("textbox", { name: "File extension", exact: true }).fill(".md");
  await page.getByRole("textbox", { name: "Search document" }).click();
  await expect(page.locator(".editor-header")).toContainText("untitled.md");
  await expect(page.getByRole("heading", { name: "Manual heading" })).toBeVisible();
  await expect(page.locator(".cm-content")).toHaveText("# Manual heading");
});

test("cancels an extension edit with Escape", async ({ page }) => {
  await page.getByRole("button", { name: "Edit file extension" }).click();
  const input = page.getByRole("textbox", { name: "File extension", exact: true });
  await input.fill("xml");
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(page.locator(".editor-header")).toContainText("untitled.json");
  await expect(page.getByRole("button", { name: "Edit file extension" })).toHaveText("json");
});

test("rejects invalid extensions and allows correction", async ({ page }) => {
  await page.getByRole("button", { name: "Edit file extension" }).click();
  const input = page.getByRole("textbox", { name: "File extension", exact: true });
  await input.fill("bad/path");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toHaveText("Enter a valid file extension.");
  await expect(page.locator(".editor-header")).toContainText("untitled.json");
  await input.fill("txt");
  await input.press("Enter");
  await expect(page.locator(".editor-header")).toContainText("untitled.txt");
  await expect(page.getByRole("alert")).toHaveCount(0);
});
