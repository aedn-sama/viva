import { expect, test, type Page } from "@playwright/test";

function fenced(source: string) { return `\`\`\`mermaid\n${source}\n\`\`\``; }

async function openMarkdown(page: Page, text: string) {
  await page.locator('input[type="file"]').setInputFiles({ name: "diagrams.md", mimeType: "text/markdown", buffer: Buffer.from(text) });
  await expect(page.getByRole("article", { name: "Markdown preview" })).toBeVisible();
}

test.beforeEach(async ({ page }) => { await page.goto("/", { waitUntil: "domcontentloaded" }); });

test("renders Mermaid flowcharts and leaves ordinary code and GitHub Markdown intact", async ({ page }) => {
  await openMarkdown(page, `${fenced("flowchart TD\n  A[Start] --> B[Finish]")}\n\n\`flowchart TD\`\n\n\`\`\`js\nconst count = 1;\n\`\`\`\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n- [x] Done`);
  const preview = page.getByRole("article", { name: "Markdown preview" });
  await expect(preview.locator(".mermaid-diagram svg")).toBeVisible({ timeout: 15000 });
  await expect(preview.locator(".mermaid-diagram")).toContainText("Start");
  await expect(preview.locator(".mermaid-diagram")).toContainText("Finish");
  await expect(preview.locator("pre code.language-js")).toHaveText("const count = 1;\n");
  await expect(preview.locator("code").filter({ hasText: /^flowchart TD$/ })).toHaveCount(1);
  await expect(preview.locator("table")).toBeVisible();
  await expect(preview.getByRole("checkbox")).toBeChecked();
});

for (const diagram of [
  { name: "sequence", source: "sequenceDiagram\n Alice->>Bob: Ping", label: "Ping" },
  { name: "class", source: "classDiagram\n class Account {\n +String name\n }", label: "Account" },
  { name: "state", source: "stateDiagram-v2\n [*] --> Idle\n Idle --> Active", label: "Idle" },
  { name: "ER", source: "erDiagram\n CUSTOMER ||--o{ ORDER : places", label: "CUSTOMER" },
  { name: "Gantt", source: "gantt\n dateFormat YYYY-MM-DD\n section Work\n Task :a1, 2026-11-15, 1d", label: "Task" },
  { name: "pie", source: 'pie title Share\n "Used" : 40\n "Free" : 60', label: "Share" },
  { name: "mindmap", source: "mindmap\n root((Project))\n  One\n  Two", label: "Project" },
  { name: "timeline", source: "timeline\n title Releases\n 2026 : Build", label: "Releases" },
  { name: "Git graph", source: "gitGraph\n commit\n branch develop\n checkout develop\n commit", label: "develop" },
  { name: "journey", source: "journey\n title Planning\n section Work\n Build: 5: Team", label: "Planning" },
]) {
  test(`renders ${diagram.name} diagrams`, async ({ page }) => {
    await openMarkdown(page, fenced(diagram.source));
    const preview = page.locator(".mermaid-diagram");
    await expect(preview.locator("svg")).toBeVisible({ timeout: 15000 });
    await expect(preview).toContainText(diagram.label);
    await expect(preview.getByRole("alert")).toHaveCount(0);
  });
}

test("renders multiple diagrams with distinct SVG IDs", async ({ page }) => {
  await openMarkdown(page, `${fenced("graph LR\n A[First] --> B[Second]")}\n\n${fenced("sequenceDiagram\n Alice->>Bob: Hello")}`);
  const diagrams = page.locator(".mermaid-diagram svg");
  await expect(diagrams).toHaveCount(2, { timeout: 15000 });
  const ids = await diagrams.evaluateAll((elements) => elements.map((element) => element.id));
  expect(new Set(ids).size).toBe(2);
});

test("updates diagrams during editing and discards stale renders", async ({ page }) => {
  await openMarkdown(page, fenced("flowchart TD\n A[Original] --> B[End]"));
  const editor = page.locator(".cm-content");
  await editor.fill(fenced("flowchart TD\n A[Stale] --> B[End]"));
  await editor.fill(fenced("flowchart LR\n A[Latest] --> B[End]"));
  const preview = page.locator(".mermaid-diagram");
  await expect(preview.locator("svg")).toBeVisible({ timeout: 15000 });
  await expect(preview).toContainText("Latest");
  await expect(preview).not.toContainText("Stale");
  await expect(preview).not.toContainText("Original");
});

test("shows source and an error for invalid diagrams and recovers after correction", async ({ page }) => {
  const invalid = "flowchart TD\n A[unfinished";
  await openMarkdown(page, fenced(invalid));
  const preview = page.locator(".mermaid-diagram");
  await expect(preview.getByRole("alert")).toBeVisible({ timeout: 15000 });
  await expect(preview.locator("pre code")).toContainText(invalid);
  await expect(preview.locator("svg")).toHaveCount(0);
  await page.locator(".cm-content").fill(fenced("flowchart TD\n A[Fixed] --> B[End]"));
  await expect(preview.locator("svg")).toBeVisible();
  await expect(preview).toContainText("Fixed");
  await expect(preview.getByRole("alert")).toHaveCount(0);
});

test("searches rendered diagram labels together with ordinary Markdown", async ({ page }) => {
  await openMarkdown(page, `# Needle\n\n${fenced("flowchart TD\n A[Needle] --> B[Needle]")}`);
  await expect(page.locator(".mermaid-diagram svg")).toBeVisible({ timeout: 15000 });
  const search = page.getByRole("textbox", { name: "Search document" });
  await search.fill("needle");
  await expect(page.locator(".mermaid-diagram tspan[data-search-hit]")).toHaveCount(2);
  await expect(page.locator(".match-count")).toHaveText("1 / 3");
  await page.getByRole("button", { name: "Next result", exact: true }).click();
  await expect(page.locator(".mermaid-diagram tspan.active-search-match")).toHaveText("Needle");
  await expect(page.locator(".match-count")).toHaveText("2 / 3");
  await search.fill("flowchart");
  await expect(page.locator(".match-count")).toHaveText("0 matches");
  await expect(page.locator(".mermaid-diagram svg")).toBeVisible();
});

test("keeps diagram HTML and executable links inactive", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await openMarkdown(page, fenced('%%{init: {"securityLevel":"loose"}}%%\nflowchart TD\n A["<img src=x onerror=alert(1)>"] --> B[Safe]\nclick B "javascript:alert(1)"'));
  const preview = page.locator(".mermaid-diagram");
  await expect(preview.locator("svg")).toBeVisible({ timeout: 15000 });
  await expect(preview.locator('script, img, [onerror], a[href^="javascript:"]')).toHaveCount(0);
  expect(dialogs).toEqual([]);
});
