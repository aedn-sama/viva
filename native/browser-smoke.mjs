import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, extname, sep } from "node:path";
import { chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("./web-dist/", import.meta.url));
const screenshots = fileURLToPath(new URL("../test-results/egui/", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const path = resolve(root, `.${new URL(request.url, "http://localhost").pathname === "/" ? "/index.html" : new URL(request.url, "http://localhost").pathname}`);
  if (!path.startsWith(root.endsWith(sep) ? root : root + sep)) { response.writeHead(403).end(); return; }
  try { response.setHeader("Content-Type", types[extname(path)] ?? "application/octet-stream"); response.end(await readFile(path)); }
  catch { response.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const url = `http://127.0.0.1:${address.port}`;
  await page.goto(url);
  await expect(page.locator("#status")).toHaveCount(0, { timeout: 30000 });
  const snapshot = () => page.evaluate(async () => {
    const { loadWorkspace } = await import("/web-bridge.js");
    const stored = await loadWorkspace();
    return stored ? JSON.parse(stored) : null;
  });
  const source = '{"name":"Éloïse","code":"001","items":[1,2,3]}\n';
  await page.locator('input[type="file"]').setInputFiles({ name: "smoke.json", mimeType: "application/json", buffer: Buffer.from(source) });
  await expect.poll(async () => (await snapshot())?.tabs[0]?.name, { timeout: 10000 }).toBe("smoke.json");
  assert.equal((await snapshot()).tabs[0].content, source);
  assert.equal((await snapshot()).tabs[0].format, "Json");
  const pending = page.waitForEvent("download");
  await page.keyboard.press("Control+s");
  const download = await pending;
  assert.equal(download.suggestedFilename(), "smoke.json");
  const bytes = await readFile(await download.path());
  assert.equal(bytes.toString("utf8"), source);
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: resolve(screenshots, "json.png") });

  await page.keyboard.press("Control+n");
  await expect.poll(async () => (await snapshot())?.tabs.length, { timeout: 10000 }).toBe(2);
  await page.mouse.click(850, 240);
  const pasted = "# Native and browser\n\n**Éloïse**\n";
  await page.evaluate((text) => navigator.clipboard.writeText(text), pasted);
  await page.keyboard.press("Control+v");
  await expect.poll(async () => (await snapshot())?.tabs[1]?.content, { timeout: 10000 }).toBe(pasted);
  await expect.poll(async () => (await snapshot())?.tabs[1]?.format).toBe("Markdown");
  await page.screenshot({ path: resolve(screenshots, "markdown.png") });
  await page.reload();
  await expect(page.locator("#status")).toHaveCount(0, { timeout: 30000 });
  assert.equal((await snapshot()).tabs[1].content, pasted);
  const recoveredDownload = page.waitForEvent("download");
  await page.keyboard.press("Control+s");
  assert.equal((await readFile(await (await recoveredDownload).path())).toString("utf8"), pasted);

  const sql = "-- Customer lookup\nSELECT id, name, email\nFROM customers\nWHERE active = true\nORDER BY name;\n";
  const chooser = page.waitForEvent("filechooser");
  await page.mouse.click(1080, 32);
  await (await chooser).setFiles({ name: "customers.sql", mimeType: "text/plain", buffer: Buffer.from(sql) });
  await expect.poll(async () => (await snapshot())?.tabs.at(-1)?.name, { timeout: 10000 }).toBe("customers.sql");
  await page.keyboard.press("Control+f");
  await page.keyboard.insertText("customers");
  await expect.poll(async () => (await snapshot())?.tabs.at(-1)?.query, { timeout: 10000 }).toBe("customers");
  await page.mouse.click(518, 90);
  await page.screenshot({ path: resolve(screenshots, "sql.png") });
  // Hide the preview and edit in the left half of the now full-width editor.
  await page.mouse.click(1210, 90);
  await page.mouse.click(170, 230);
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("-- edited");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await snapshot())?.tabs.at(-1)?.content, { timeout: 10000 }).toBe("-- edited\n" + sql);
  await page.mouse.click(1210, 90);
  await page.screenshot({ path: resolve(screenshots, "sql-edited.png") });
  await page.setViewportSize({ width: 800, height: 600 });
  await page.screenshot({ path: resolve(screenshots, "compact.png") });
  await page.setViewportSize({ width: 1280, height: 800 });

  const scrollingSql = Array.from({ length: 120 }, (_, row) => `SELECT ${row} AS row_number;`).join("\n");
  await page.locator('input[type="file"]').setInputFiles({ name: "scroll.sql", mimeType: "text/plain", buffer: Buffer.from(scrollingSql) });
  await expect.poll(async () => (await snapshot())?.tabs.at(-1)?.name, { timeout: 10000 }).toBe("scroll.sql");
  await page.mouse.click(850, 240);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.keyboard.press("Control+End");
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.mouse.move(220, 420);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.mouse.wheel(0, 2400);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.screenshot({ path: resolve(screenshots, "scrolled.png") });

  // The recovery store must support documents beyond localStorage's usual quota.
  const large = "x".repeat(6 * 1024 * 1024);
  await page.evaluate(async (text) => {
    const { loadWorkspace, saveWorkspace } = await import("/web-bridge.js");
    const workspace = JSON.parse(await loadWorkspace());
    workspace.tabs[0].content = text;
    workspace.tabs[0].format = "Text";
    await saveWorkspace(JSON.stringify(workspace));
  }, large);
  assert.equal((await snapshot()).tabs[0].content.length, large.length);
  assert.deepEqual(errors, []);
  console.log("PASS: WASM startup, UTF-8 open/save, tabs, paste detection, Markdown, recovery, header actions, search, preview toggle and >5 MiB IndexedDB snapshot");
  await context.close();
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
