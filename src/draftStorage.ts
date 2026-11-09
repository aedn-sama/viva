import { applyRecoveryCheckpoint, recoveryCheckpoint, type DraftStorage, type RecoverySnapshot } from "./draftRecovery";
import type { Result } from "./documentFormats";

export const DRAFT_DATABASE = "viewMosch-recovery";
const STORE = "workspace";
const KEY = "current";
const CHECKPOINT = "viewMosch-recovery-position-v1";

export class IndexedDbDraftStorage implements DraftStorage {
  private database: IDBDatabase | null = null;
  private opening: Promise<Result<IDBDatabase>> | null = null;
  private closed = false;

  private open(): Promise<Result<IDBDatabase>> {
    if (this.closed) return Promise.resolve({ ok: false, error: "Recovery storage closed" });
    if (this.database) return Promise.resolve({ ok: true, value: this.database });
    if (this.opening) return this.opening;
    this.opening = new Promise((resolve) => {
      try {
        const request = indexedDB.open(DRAFT_DATABASE, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onerror = () => { this.opening = null; resolve({ ok: false, error: "Recovery storage unavailable" }); };
        request.onblocked = () => resolve({ ok: false, error: "Recovery storage blocked" });
        request.onsuccess = () => {
          const database = request.result;
          if (this.closed) { database.close(); resolve({ ok: false, error: "Recovery storage closed" }); return; }
          this.database = database;
          database.onversionchange = () => { database.close(); this.database = null; this.opening = null; };
          resolve({ ok: true, value: database });
        };
      } catch { this.opening = null; resolve({ ok: false, error: "Recovery storage unavailable" }); }
    });
    return this.opening;
  }

  async read(): Promise<Result<unknown>> {
    const opened = await this.open();
    if (!opened.ok) return opened;
    return new Promise((resolve) => {
      try {
        const transaction = opened.value.transaction(STORE, "readonly");
        const request = transaction.objectStore(STORE).get(KEY);
        let value: unknown;
        request.onsuccess = () => { value = request.result; };
        transaction.oncomplete = () => {
          let checkpoint: unknown = null;
          try { checkpoint = JSON.parse(localStorage.getItem(CHECKPOINT) ?? "null"); } catch { /* IndexedDB remains the primary recovery store. */ }
          resolve({ ok: true, value: applyRecoveryCheckpoint(value, checkpoint) });
        };
        transaction.onabort = transaction.onerror = () => resolve({ ok: false, error: "Recovery read failed" });
      } catch { resolve({ ok: false, error: "Recovery read failed" }); }
    });
  }

  write(snapshot: RecoverySnapshot | null): Promise<Result<void>> {
    try { localStorage.setItem(CHECKPOINT, JSON.stringify(recoveryCheckpoint(snapshot))); } catch { /* Recovery still works when only IndexedDB is available. */ }
    // Start the transaction in the caller's task, including pagehide.
    if (this.database && !this.closed) return this.writeToDatabase(this.database, snapshot);
    return this.open().then((opened) => opened.ok ? this.writeToDatabase(opened.value, snapshot) : opened);
  }

  private writeToDatabase(database: IDBDatabase, snapshot: RecoverySnapshot | null): Promise<Result<void>> {
    return new Promise((resolve) => {
      try {
        const transaction = database.transaction(STORE, "readwrite");
        transaction.oncomplete = () => resolve({ ok: true, value: undefined });
        transaction.onabort = transaction.onerror = () => resolve({ ok: false, error: "Recovery write failed" });
        if (snapshot) transaction.objectStore(STORE).put(snapshot, KEY);
        else transaction.objectStore(STORE).delete(KEY);
      } catch { resolve({ ok: false, error: "Recovery write failed" }); }
    });
  }

  close(): void {
    this.closed = true;
    this.database?.close();
    this.database = null;
  }
}
