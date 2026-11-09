import { expect, test, type Page } from "@playwright/test";

async function picker(page: Page) {
  await page.getByRole("button", { name: "Edit file extension", exact: true }).click();
  const input = page.getByRole("combobox", { name: "File extension", exact: true });
  await expect(input).toBeFocused();
  return input;
}
async function open(page: Page, name: string, text: string) {
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", name);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { selected: true })).toBeVisible();
});

test("one click shows an editable combobox with all supported formats and aliases", async ({ page }) => {
  const input = await picker(page);
  await expect(input).toHaveValue("txt");
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("listbox", { name: "File formats", exact: true }).getByRole("option")).toHaveText([
    "JSON (.json)", "XML (.xml)", "YAML (.yaml)", "YAML (.yml)", "Markdown (.md)", "Markdown (.markdown)",
    "Text (.txt)", "TOML (.toml)", "JSON5 (.json5)", "JSONL (.jsonl)", "CSV (.csv)", "SQL (.sql)",
  ]);
});

test("selects a supported format and updates the filename and preview without changing content", async ({ page }) => {
  const source = '{"value":42}';
  await page.locator(".cm-content").fill(source);
  await picker(page);
  await page.getByRole("option", { name: "JSON (.json)", exact: true }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.json");
  await expect(page.locator(".tree-row").filter({ hasText: "value" })).toContainText("42");
  await expect(page.locator(".cm-content")).toHaveText(source);
  await expect(page.getByRole("listbox", { name: "File formats" })).toHaveCount(0);
});

test("filters suggestions while typing and allows a custom extension with Enter", async ({ page }) => {
  await page.locator(".cm-content").fill("Literal text");
  const input = await picker(page);
  await input.fill("json");
  await expect(page.getByRole("option")).toHaveText(["JSON (.json)", "JSON5 (.json5)", "JSONL (.jsonl)"]);
  await input.fill(".log");
  await expect(page.getByRole("option")).toHaveCount(0);
  await expect(page.locator(".format-picker")).toContainText("0 results");
  await input.press("Enter");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.log");
  await expect(page.getByLabel("Plain text preview")).toHaveText("Literal text");
});

test("allows custom extensions with blur and preserves input validation", async ({ page }) => {
  let input = await picker(page);
  await input.fill("bad/path");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toHaveText("Enter a valid file extension.");
  await input.fill("notes");
  await page.getByRole("textbox", { name: "Search document" }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.notes");
  input = await picker(page);
  await input.fill("xml");
  await input.press("Escape");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.notes");
  await expect(page.getByRole("listbox", { name: "File formats" })).toHaveCount(0);
});

test("supports keyboard navigation without forcing autocomplete on custom input", async ({ page }) => {
  await page.locator(".cm-content").fill("# Keyboard heading");
  const input = await picker(page);
  await input.fill("markdown");
  await input.press("ArrowDown");
  await expect(input).toHaveAttribute("aria-activedescendant", /-0$/);
  await input.press("Enter");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.md");
  await expect(page.getByRole("heading", { name: "Keyboard heading" })).toBeVisible();
});

test("keeps double-click editing available", async ({ page }) => {
  await page.getByRole("button", { name: "Edit file extension", exact: true }).dblclick();
  const input = page.getByRole("combobox", { name: "File extension", exact: true });
  await expect(input).toBeFocused();
  await input.fill("custom");
  await input.press("Enter");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.custom");
});

test("opening and dismissing the picker does not activate CSV automatically", async ({ page }) => {
  await open(page, "data.csv", "name,code\nAlice,001");
  await picker(page);
  await page.getByRole("textbox", { name: "Search document" }).click();
  await expect(page.getByLabel("Plain text preview")).toHaveText("name,code\nAlice,001");
  await expect(page.getByRole("grid", { name: "CSV table" })).toHaveCount(0);
  await picker(page);
  await page.getByRole("option", { name: "CSV (.csv)", exact: true }).click();
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("001");
});

test("edits an inactive tab without affecting the other file", async ({ page }) => {
  await open(page, "first.txt", "First");
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.locator(".cm-content").fill("Second");
  await page.getByRole("button", { name: "Edit file extension first.txt", exact: true }).click();
  const input = page.getByRole("combobox", { name: "File extension", exact: true });
  await expect(input).toBeFocused();
  await input.fill("log");
  await input.press("Enter");
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "first.log");
  await expect(page.getByLabel("Plain text preview")).toHaveText("First");
  await page.getByRole("tab", { name: "untitled-1.txt", exact: true }).click();
  await expect(page.getByLabel("Plain text preview")).toHaveText("Second");
});

test("positions the picker inside a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await picker(page);
  const bounds = await page.locator(".format-picker").boundingBox();
  if (!bounds) throw new Error("Missing format picker");
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await page.getByRole("option", { name: "CSV (.csv)", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "CSV delimiter" })).toBeVisible();
});
