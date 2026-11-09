export type BrowserFileHandle = FileSystemFileHandle & {
  queryPermission?: (options: { mode: "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (options: { mode: "readwrite" }) => Promise<PermissionState>;
};
export type FileDestination =
  | { kind: "browser"; handle: BrowserFileHandle; fileName: string }
  | { kind: "native"; path: string; fileName: string };
export type BrowserSaveResult =
  | { status: "saved"; destination: FileDestination; fileName: string }
  | { status: "cancelled" }
  | { status: "unsupported" }
  | { status: "error"; error: string };
export type FilePickerOptions = { multiple?: boolean; suggestedName?: string; types?: Array<{ description: string; accept: Record<string, string[]> }> };

declare global {
  interface Window {
    showOpenFilePicker?: (options?: FilePickerOptions) => Promise<BrowserFileHandle[]>;
    showSaveFilePicker?: (options?: FilePickerOptions) => Promise<BrowserFileHandle>;
  }
}

type HandleDragItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
export function isBrowserFileHandle(value: unknown): value is BrowserFileHandle {
  return object(value) && value.kind === "file" && typeof value.name === "string" && typeof value.getFile === "function" && typeof value.createWritable === "function";
}
export function isFileDestination(value: unknown): value is FileDestination {
  return object(value) && typeof value.fileName === "string" && (value.kind === "native" ? typeof value.path === "string" : value.kind === "browser" && isBrowserFileHandle(value.handle));
}
export function cancelled(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}
export function droppedHandles(items: DataTransferItemList): Promise<BrowserFileHandle[]> {
  // Invoke during the drop event; browsers expire drag handles after this task.
  const pending = Array.from(items, (item: HandleDragItem) => item.getAsFileSystemHandle?.() ?? Promise.resolve(null));
  return Promise.allSettled(pending).then((results) => results.flatMap((result) => result.status === "fulfilled" && isBrowserFileHandle(result.value) ? [result.value] : []));
}
export async function saveBrowserFile(fileName: string, content: string, previous?: FileDestination): Promise<BrowserSaveResult> {
  try {
    let handle: BrowserFileHandle;
    if (previous?.kind === "browser" && previous.fileName === fileName) handle = previous.handle;
    else {
      if (!window.showSaveFilePicker) return { status: "unsupported" };
      handle = await window.showSaveFilePicker({ suggestedName: fileName });
    }
    if (handle.queryPermission && await handle.queryPermission({ mode: "readwrite" }) !== "granted") {
      if (!handle.requestPermission || await handle.requestPermission({ mode: "readwrite" }) !== "granted") return { status: "error", error: "Write permission denied" };
    }
    const writable = await handle.createWritable();
    try { await writable.write(content); await writable.close(); }
    catch (error) { try { await writable.abort(); } catch { /* The stream may already be closed. */ } throw error; }
    return { status: "saved", fileName: handle.name, destination: { kind: "browser", handle, fileName: handle.name } };
  } catch (error) {
    return cancelled(error) ? { status: "cancelled" } : { status: "error", error: "File write failed" };
  }
}
