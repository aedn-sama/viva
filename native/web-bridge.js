const databaseName = "viewmosch-egui";
let databasePromise;
let saveQueue = Promise.resolve();

function database() {
  databasePromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("workspace");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Draft database blocked"));
  });
  return databasePromise;
}

export async function loadWorkspace() {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("workspace", "readonly");
    const request = transaction.objectStore("workspace").get("current");
    transaction.oncomplete = () => resolve(request.result ?? undefined);
    transaction.onabort = () => reject(transaction.error ?? new Error("Draft read aborted"));
    transaction.onerror = () => reject(transaction.error);
  });
}

async function writeWorkspace(snapshot) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("workspace", "readwrite");
    transaction.objectStore("workspace").put(snapshot, "current");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Draft write aborted"));
    transaction.onerror = () => reject(transaction.error);
  });
}

export function saveWorkspace(snapshot) {
  // Serialize writes so an older snapshot cannot overwrite a newer one.
  const pending = saveQueue.catch(() => {}).then(() => writeWorkspace(snapshot));
  saveQueue = pending;
  return pending;
}
