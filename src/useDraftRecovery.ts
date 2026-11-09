import { useCallback, useEffect, useRef, useState } from "react";
import { IndexedDbDraftStorage } from "./draftStorage";
import { recoverySnapshot, restoreWorkspace, type EditorRecoveries, type RecoveredWorkspace } from "./draftRecovery";
import type { TabsState } from "./documentTabs";
import { initialTabs } from "./documentTabs";

export function useDraftRecovery() {
  const [workspace, setWorkspace] = useState<RecoveredWorkspace | null>(null);
  const [readError, setReadError] = useState("");
  const [writeError, setWriteError] = useState("");
  const storage = useRef<IndexedDbDraftStorage | null>(null);
  const revision = useRef(0);
  const preserveUnreadBackup = useRef(false);

  useEffect(() => {
    let disposed = false;
    const store = new IndexedDbDraftStorage();
    storage.current = store;
    void store.read().then((loaded) => {
      if (disposed) return;
      const restored = restoreWorkspace(loaded.ok ? loaded.value : null);
      preserveUnreadBackup.current = !loaded.ok || !restored.ok;
      if (!loaded.ok) setReadError(loaded.error);
      else if (!restored.ok) setReadError(restored.error);
      const fallback = restoreWorkspace(null);
      if (restored.ok) setWorkspace(restored.value);
      else if (fallback.ok) setWorkspace(fallback.value);
    });
    return () => { disposed = true; if (storage.current === store) storage.current = null; store.close(); };
  }, []);

  const persist = useCallback((state: TabsState, editors: EditorRecoveries, showEditor: boolean, destinations: Record<string, unknown>) => {
    const store = storage.current;
    if (!store) return;
    // A failed read must not replace an existing backup with the startup document.
    if (preserveUnreadBackup.current && state.tabs.every((tab) => tab.isUntitled && !tab.isDirty && !tab.content)) return;
    preserveUnreadBackup.current = false;
    const current = ++revision.current;
    const snapshot = recoverySnapshot(state, editors, showEditor, destinations);
    void store.write(snapshot).then((result) => {
      if (storage.current !== store || current !== revision.current) return;
      setWriteError(result.ok ? "" : result.error);
    });
  }, []);

  const releaseInitial = useCallback(() => {
    setWorkspace({ state: initialTabs(), editors: {}, destinations: {}, showEditor: true });
  }, []);

  return { workspace, persist, error: readError || writeError, reportError: setReadError, releaseInitial };
}
