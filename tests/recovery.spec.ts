import { expect, test, type Page } from "@playwright/test";

async function readBackup(page: Page): Promise<{ names: string[]; activeId: string | null }> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const opening = indexedDB.open("viewMosch-recovery", 1);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      const transaction = database.transaction("workspace", "readonly");
      const request = transaction.objectStore("workspace").get("current");
      request.onsuccess = () => {
        const value: unknown = request.result;
        if (value && typeof value === "object" && "tabs" in value && Array.isArray(value.tabs)) {
          const names = value.tabs.flatMap((tab: unknown) => tab && typeof tab === "object" && "fileName" in tab && typeof tab.fileName === "string" ? [tab.fileName] : []);
          resolve({ names, activeId: "activeId" in value && typeof value.activeId === "string" ? value.activeId : null });
        } else resolve({ names: [], activeId: null });
      };
      transaction.oncomplete = () => database.close();
      transaction.onabort = () => { database.close(); reject(transaction.error); };
    };
  }));
}
async function start(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { selected: true })).toBeVisible();
}
async function rename(page: Page, name: string) {
  await page.getByRole("tab", { selected: true }).locator(".tab-title").dblclick();
  const input = page.getByRole("textbox", { name: "Filename", exact: true });
  await input.fill(name);
  await input.press("Enter");
}
async function reload(page: Page) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { selected: true })).toBeVisible();
}
async function mockPickers(page: Page) {
  await page.addInitScript(() => {
    window.showSaveFilePicker = async (options) => {
      sessionStorage.setItem("test-picker-count", String(Number(sessionStorage.getItem("test-picker-count") ?? "0") + 1));
      if (sessionStorage.getItem("test-cancel-save")) throw new DOMException("Cancelled", "AbortError");
      const root = await navigator.storage.getDirectory();
      return root.getFileHandle(options?.suggestedName ?? "saved.txt", { create: true });
    };
    window.showOpenFilePicker = async () => {
      const root = await navigator.storage.getDirectory();
      return [await root.getFileHandle("imported.txt", { create: true })];
    };
  });
}
async function diskText(page: Page, name: string) {
  return page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    return (await (await root.getFileHandle(name)).getFile()).text();
  }, name);
}

test("restores multiple unsaved tabs, pipe CSV, selection, active tab and split state", async ({ page, context }) => {
  await start(page);
  await page.locator(".cm-content").fill('name|code|note\nAlice|001|"a|b"');
  await rename(page, "pipe.csv");
  await page.getByRole("combobox", { name: "CSV delimiter" }).selectOption("|");
  await expect(page.getByRole("gridcell", { name: "C2", exact: true })).toHaveText("a|b");
  await page.getByRole("gridcell", { name: "B2", exact: true }).click();
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.locator(".cm-content").fill("Second unsaved document");
  await rename(page, "second.txt");
  await page.getByRole("tab", { name: "pipe.csv", exact: true }).click();
  await page.getByRole("button", { name: "Hide editor", exact: true }).click();
  await expect.poll(async () => (await readBackup(page)).names).toEqual(["pipe.csv", "second.txt"]);
  await reload(page);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "pipe.csv");
  await expect(page.getByRole("combobox", { name: "CSV delimiter" })).toHaveValue("|");
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveText("001");
  await expect(page.getByRole("gridcell", { name: "B2", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".editor-panel")).toBeHidden();
  await page.getByRole("button", { name: "Show editor", exact: true }).click();
  await page.getByRole("tab", { name: "second.txt", exact: true }).click();
  await expect(page.locator(".cm-content")).toHaveText("Second unsaved document");
  const url = page.url();
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(url);
  await expect(reopened.getByRole("tab")).toHaveCount(2);
  await expect(reopened.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "second.txt");
  await expect(reopened.getByLabel("Plain text preview")).toHaveText("Second unsaved document");
});

test("restores independent undo/redo, cursor and scroll positions, including inactive tabs", async ({ page }) => {
  await start(page);
  const content = Array.from({ length: 300 }, (_, index) => `line ${index}`).join("\n");
  await page.locator(".cm-content").fill(content);
  await rename(page, "long.txt");
  const editor = page.locator(".cm-content");
  await editor.click();
  await editor.press("ControlOrMeta+Home");
  await editor.press("ArrowRight");
  await editor.press("ArrowRight");
  await page.locator(".cm-scroller").evaluate((element) => { element.scrollTop = 1800; });
  await page.locator(".tree-scroll").evaluate((element) => { element.scrollTop = 2400; });
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await editor.fill("Other history");
  await reload(page);
  await expect(editor).toHaveText("Other history");
  await editor.press("ControlOrMeta+z");
  await expect(page.getByLabel("Plain text preview")).toBeEmpty();
  await editor.press("ControlOrMeta+Shift+z");
  await expect(page.getByLabel("Plain text preview")).toHaveText("Other history");
  await page.getByRole("tab", { name: "long.txt", exact: true }).click();
  await expect.poll(() => page.locator(".cm-scroller").evaluate((element) => element.scrollTop)).toBeGreaterThan(1500);
  await expect.poll(() => page.locator(".tree-scroll").evaluate((element) => element.scrollTop)).toBeGreaterThan(2000);
  await editor.press("x");
  await expect(page.getByLabel("Plain text preview")).toContainText("lixne 0");
  await editor.press("ControlOrMeta+z");
  await expect(page.getByLabel("Plain text preview")).toHaveText(content);
});

test("saves to the same browser file and retains the destination when recovering later edits", async ({ page }) => {
  await mockPickers(page);
  await start(page);
  await page.locator(".cm-content").fill("First version");
  await rename(page, "saved.txt");
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByRole("status")).toHaveText("saved");
  await expect.poll(() => diskText(page, "saved.txt")).toBe("First version");
  await expect.poll(async () => (await readBackup(page)).names).toEqual([]);
  await page.locator(".cm-content").fill("Second version");
  await page.keyboard.press("Control+s");
  await expect.poll(() => diskText(page, "saved.txt")).toBe("Second version");
  expect(await page.evaluate(() => sessionStorage.getItem("test-picker-count"))).toBe("1");
  await page.locator(".cm-content").fill("Recovered third version");
  await expect.poll(async () => (await readBackup(page)).names).toEqual(["saved.txt"]);
  await reload(page);
  await expect(page.locator(".cm-content")).toHaveText("Recovered third version");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("saved");
  await expect.poll(() => diskText(page, "saved.txt")).toBe("Recovered third version");
  expect(await page.evaluate(() => sessionStorage.getItem("test-picker-count"))).toBe("1");
  await expect.poll(async () => (await readBackup(page)).names).toEqual([]);
  await reload(page);
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "untitled-1.txt");
  await expect(page.getByLabel("Plain text preview")).toBeEmpty();
});

test("overwrites imported file handles and uses a new destination after rename", async ({ page }) => {
  await mockPickers(page);
  await start(page);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await root.getFileHandle("imported.txt", { create: true });
    const writable = await file.createWritable();
    await writable.write("Original");
    await writable.close();
  });
  await page.getByRole("button", { name: /Open/ }).click();
  await expect(page.locator(".cm-content")).toHaveText("Original");
  await expect.poll(async () => (await readBackup(page)).names).toEqual([]);
  await page.locator(".cm-content").fill("Updated original");
  await page.keyboard.press("Control+s");
  await expect.poll(() => diskText(page, "imported.txt")).toBe("Updated original");
  expect(await page.evaluate(() => sessionStorage.getItem("test-picker-count"))).toBeNull();
  await rename(page, "renamed.txt");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("saved");
  await expect.poll(() => diskText(page, "renamed.txt")).toBe("Updated original");
  expect(await diskText(page, "imported.txt")).toBe("Updated original");
  expect(await page.evaluate(() => sessionStorage.getItem("test-picker-count"))).toBe("1");
});

test("removes closed drafts and keeps recovery when Save As is cancelled", async ({ page }) => {
  await mockPickers(page);
  await start(page);
  await page.locator(".cm-content").fill("Close this draft");
  await rename(page, "closed.txt");
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.locator(".cm-content").fill("Keep this draft");
  await rename(page, "keep.txt");
  await page.getByRole("button", { name: "Close closed.txt", exact: true }).click();
  await page.evaluate(() => sessionStorage.setItem("test-cancel-save", "true"));
  await page.keyboard.press("Control+s");
  await expect.poll(async () => (await readBackup(page)).names).toEqual(["keep.txt"]);
  await reload(page);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "keep.txt");
  await expect(page.getByLabel("Plain text preview")).toHaveText("Keep this draft");
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toBeVisible();
});

test("keeps the editor usable if IndexedDB is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { get: () => { throw new DOMException("Blocked", "SecurityError"); } });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await start(page);
  await expect(page.getByRole("status")).toHaveText("Recovery storage unavailable");
  await page.locator(".cm-content").fill("Still editable");
  await expect(page.getByLabel("Plain text preview")).toHaveText("Still editable");
  expect(errors).toEqual([]);
});

test("falls back to a clean workspace on invalid stored data without crashing", async ({ page }) => {
  await start(page);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const opening = indexedDB.open("viewMosch-recovery", 1);
    opening.onsuccess = () => {
      const database = opening.result;
      const transaction = database.transaction("workspace", "readwrite");
      transaction.objectStore("workspace").put({ version: 900, tabs: "invalid" }, "current");
      transaction.oncomplete = () => { database.close(); resolve(); };
      transaction.onabort = () => { database.close(); reject(transaction.error); };
    };
  }));
  // Abrupt navigation would trigger pagehide and replace this fixture with a valid snapshot.
  await page.evaluate(() => {
    window.addEventListener("pagehide", (event) => event.stopImmediatePropagation(), { capture: true });
  });
  await reload(page);
  await expect(page.getByRole("status")).toHaveText("Recovery data invalid");
  await expect(page.getByLabel("Plain text preview")).toBeEmpty();
});

test("recovers a draft larger than the usual localStorage limit", async ({ page }) => {
  test.setTimeout(60000);
  await start(page);
  await rename(page, "large.csv");
  const text = Array.from({ length: 1000 }, (_, index) => `${index},${"x".repeat(6000)}`).join("\n");
  await page.locator(".cm-content").fill(text);
  await expect.poll(async () => (await readBackup(page)).names, { timeout: 15000 }).toEqual(["large.csv"]);
  await reload(page);
  await expect(page.getByRole("gridcell", { name: "A2", exact: true })).toHaveText("1");
  const length = await page.locator(".cm-content").evaluate((element) => element.textContent?.length ?? 0);
  expect(length).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => new Promise<number>((resolve) => {
    const opening = indexedDB.open("viewMosch-recovery", 1);
    opening.onsuccess = () => {
      const database = opening.result;
      const transaction = database.transaction("workspace", "readonly");
      const request = transaction.objectStore("workspace").get("current");
      request.onsuccess = () => {
        const value: unknown = request.result;
        const tab: unknown = value && typeof value === "object" && "tabs" in value && Array.isArray(value.tabs) ? value.tabs[0] : null;
        resolve(tab && typeof tab === "object" && "content" in tab && typeof tab.content === "string" ? tab.content.length : 0);
      };
      transaction.oncomplete = () => database.close();
    };
  })), { timeout: 15000 }).toBe(text.length);
});

test("preserves drafts when a file write fails and retries the original destination", async ({ page }) => {
  await mockPickers(page);
  await start(page);
  await page.locator(".cm-content").fill("Saved baseline");
  await rename(page, "retry.txt");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("saved");
  await page.locator(".cm-content").fill("Unsaved after failure");
  await page.evaluate(() => {
    FileSystemFileHandle.prototype.createWritable = async () => { throw new DOMException("Denied", "NotAllowedError"); };
  });
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("File write failed");
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toBeVisible();
  expect(await diskText(page, "retry.txt")).toBe("Saved baseline");
  await reload(page);
  await expect(page.locator(".cm-content")).toHaveText("Unsaved after failure");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("saved");
  await expect.poll(() => diskText(page, "retry.txt")).toBe("Unsaved after failure");
  expect(await page.evaluate(() => sessionStorage.getItem("test-picker-count"))).toBe("1");
});

test("retains the previous backup on storage quota failure and recovers after retry", async ({ page }) => {
  await start(page);
  await page.locator(".cm-content").fill("Previous backup");
  await rename(page, "quota.txt");
  await expect.poll(async () => (await readBackup(page)).names).toEqual(["quota.txt"]);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (sessionStorage.getItem("test-quota")) throw new DOMException("Full", "QuotaExceededError");
      return put.apply(this, args);
    };
    sessionStorage.setItem("test-quota", "true");
  });
  await page.locator(".cm-content").fill("Editing while storage is full");
  await expect(page.getByRole("status")).toHaveText("Recovery write failed");
  await expect(page.getByLabel("Plain text preview")).toHaveText("Editing while storage is full");
  await page.evaluate(() => sessionStorage.removeItem("test-quota"));
  await page.locator(".cm-content").fill("Recovered after retry");
  await expect(page.getByRole("status")).toHaveText("ready");
  await reload(page);
  await expect(page.locator(".cm-content")).toHaveText("Recovered after retry");
});

test("keeps newer edits and the correct tab when an asynchronous file save completes", async ({ page }) => {
  await mockPickers(page);
  await start(page);
  await page.locator(".cm-content").fill("Baseline");
  await rename(page, "race.txt");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("saved");
  await page.evaluate(() => {
    const write = FileSystemWritableFileStream.prototype.write;
    FileSystemWritableFileStream.prototype.write = async function (data) {
      sessionStorage.setItem("test-write-pending", "true");
      await new Promise<void>((resolve) => window.addEventListener("test-continue-write", () => resolve(), { once: true }));
      return write.call(this, data);
    };
  });
  await page.locator(".cm-content").fill("Saving snapshot");
  await page.keyboard.press("Control+s");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("test-write-pending"))).toBe("true");
  await page.locator(".cm-content").fill("Newer unsaved content");
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.locator(".cm-content").fill("Other tab");
  await page.evaluate(() => window.dispatchEvent(new Event("test-continue-write")));
  await expect.poll(() => diskText(page, "race.txt")).toBe("Saving snapshot");
  await expect(page.getByLabel("Plain text preview")).toHaveText("Other tab");
  await page.getByRole("tab", { name: "race.txt", exact: true }).click();
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toBeVisible();
  await reload(page);
  await expect(page.locator(".cm-content")).toHaveText("Newer unsaved content");
  await expect(page.getByRole("tab", { selected: true }).getByLabel("Unsaved")).toBeVisible();
});

test("reuses native paths and recovers their save destination through the Tauri adapter", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "isTauri", { value: true });
    Object.defineProperty(window, "__TAURI_EVENT_PLUGIN_INTERNALS__", { value: { unregisterListener: () => undefined } });
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: () => 1,
      invoke: async (command: string, args: unknown, options?: { headers?: Record<string, string> }) => {
        if (command === "plugin:dialog|open") return ["/documents/native.txt"];
        if (command === "plugin:dialog|save") {
          sessionStorage.setItem("test-native-picker", String(Number(sessionStorage.getItem("test-native-picker") ?? "0") + 1));
          return "/documents/native.txt";
        }
        if (command === "plugin:fs|read_text_file") return [...new TextEncoder().encode("Native original")];
        if (command === "plugin:fs|write_text_file") {
          if (sessionStorage.getItem("test-native-denied")) {
            sessionStorage.removeItem("test-native-denied");
            throw new Error("Forbidden path");
          }
          sessionStorage.setItem("test-native-path", decodeURIComponent(options?.headers?.path ?? ""));
          if (args instanceof Uint8Array) sessionStorage.setItem("test-native-content", new TextDecoder().decode(args));
          return;
        }
        return 1;
      },
    } });
  });
  await start(page);
  await page.getByRole("button", { name: /Open/ }).click();
  await expect(page.locator(".cm-content")).toHaveText("Native original");
  await page.locator(".cm-content").fill("Native edited");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("saved");
  expect(await page.evaluate(() => sessionStorage.getItem("test-native-path"))).toBe("/documents/native.txt");
  expect(await page.evaluate(() => sessionStorage.getItem("test-native-picker"))).toBeNull();
  await page.locator(".cm-content").fill("Native recovery");
  await reload(page);
  await expect(page.locator(".cm-content")).toHaveText("Native recovery");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("saved");
  expect(await page.evaluate(() => sessionStorage.getItem("test-native-content"))).toBe("Native recovery");
  expect(await page.evaluate(() => sessionStorage.getItem("test-native-picker"))).toBeNull();
  await page.locator(".cm-content").fill("Reauthorized native save");
  await page.evaluate(() => sessionStorage.setItem("test-native-denied", "true"));
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status")).toHaveText("saved");
  expect(await page.evaluate(() => sessionStorage.getItem("test-native-picker"))).toBe("1");
  expect(await page.evaluate(() => sessionStorage.getItem("test-native-content"))).toBe("Reauthorized native save");
});
