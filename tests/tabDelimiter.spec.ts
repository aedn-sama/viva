import { expect, test } from "@playwright/test";

test("displays tab-separated CSV and preserves the delimiter on reload", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.locator(".cm-content").fill('name\tcode\tnote\nAlice\t001\t"a\tb"');
  await page.getByRole("tab", { selected: true }).locator(".tab-title").dblclick();
  const filename = page.getByRole("textbox", { name: "Filename", exact: true });
  await filename.fill("tabs.csv");
  await filename.press("Enter");
  const delimiter = page.getByRole("combobox", { name: "CSV delimiter" });
  await delimiter.selectOption({ label: "Tab" });
  await expect(delimiter).toHaveValue("\t");
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("001");
  await expect(page.getByRole("gridcell", { name: "C2", exact: true })).toHaveText("a\tb");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(delimiter).toHaveValue("\t");
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("001");
  await expect(page.getByRole("gridcell", { name: "C2", exact: true })).toHaveText("a\tb");
});
