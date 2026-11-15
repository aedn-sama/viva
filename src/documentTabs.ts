import { detectPastedLanguage, fileExtensions, fileNameWithExtension, languageFor, type Language } from "./documentFormats";
import { detectCsvDelimiter, type CsvDelimiter, type CsvSelection } from "./csv";

export type PreviewState = {
  scrollTop: number;
  scrollLeft: number;
  expanded: Set<string>;
  activeRow: number;
  query: string;
  searchMode: "Text" | "JSONPath";
  activeMatch: number;
  delimiter: CsvDelimiter;
  selection: CsvSelection | null;
};
export type DocumentTab = {
  id: string;
  fileName: string;
  content: string;
  language: Language;
  manualFormat: boolean;
  isDirty: boolean;
  savedName: string;
  savedContent: string;
  isUntitled: boolean;
  preview: PreviewState;
  message: string;
};
export type LoadedDocument = { id?: string; fileName: string; content: string };
export type TabsState = { tabs: DocumentTab[]; activeId: string; nextId: number };
export type TabPatch = Partial<Pick<DocumentTab, "fileName" | "content" | "language" | "manualFormat" | "message">>;
export type TabsAction =
  | { type: "restore"; state: TabsState }
  | { type: "new" }
  | { type: "open"; documents: LoadedDocument[] }
  | { type: "activate"; id: string }
  | { type: "cycle"; direction: 1 | -1 }
  | { type: "close"; id: string }
  | { type: "update"; id: string; patch: TabPatch }
  | { type: "preview"; id: string; patch: Partial<PreviewState> }
  | { type: "saved"; id: string; content: string; fileName: string; exportedName: string; message: string };

function nextUntitledName(tabs: readonly DocumentTab[]): string {
  const names = new Set(tabs.map((tab) => tab.fileName.toLowerCase()));
  let number = 1;
  while (names.has(`untitled-${number}.txt`)) number++;
  return `untitled-${number}.txt`;
}

function createTab(id: number, document?: LoadedDocument, existingTabs: readonly DocumentTab[] = []): DocumentTab {
  const fileName = document?.fileName ?? nextUntitledName(existingTabs);
  const content = document?.content ?? "";
  const detected = languageFor(fileName);
  return {
    id: document?.id ?? String(id), fileName, content, language: detected,
    manualFormat: false, isDirty: false, savedName: fileName, savedContent: content,
    isUntitled: !document, message: "",
    preview: { scrollTop: 0, scrollLeft: 0, expanded: new Set(["root"]), activeRow: 0, query: "", searchMode: "Text", activeMatch: 0, delimiter: detected === "CSV" ? detectCsvDelimiter(content) : ",", selection: null },
  };
}

export function initialTabs(): TabsState {
  return { tabs: [createTab(1)], activeId: "1", nextId: 2 };
}

function dirty(tab: DocumentTab): DocumentTab {
  return { ...tab, isDirty: tab.fileName !== tab.savedName || tab.content !== tab.savedContent };
}

export function pastedPatch(tab: DocumentTab, content: string, isValidXml: (text: string) => boolean): TabPatch {
  if (tab.manualFormat || tab.language === "CSV") return { content, message: "" };
  const language = detectPastedLanguage(content, { isValidXml });
  const renamed = fileNameWithExtension(tab.fileName, fileExtensions[language][0]);
  return { content, language, fileName: renamed.ok ? renamed.value : tab.fileName, message: "" };
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case "restore": return action.state.tabs.length ? action.state : initialTabs();
    case "new": {
      const tab = createTab(state.nextId, undefined, state.tabs);
      return { tabs: [...state.tabs, tab], activeId: tab.id, nextId: state.nextId + 1 };
    }
    case "open": {
      if (!action.documents.length) return state;
      const current = state.tabs.find((tab) => tab.id === state.activeId);
      const replace = current?.isUntitled && !current.isDirty && !current.content;
      const added = action.documents.map((document, index) => createTab(state.nextId + index, document));
      const tabs = replace ? state.tabs.flatMap((tab) => tab.id === state.activeId ? added : [tab]) : [...state.tabs, ...added];
      return { tabs, activeId: added[added.length - 1].id, nextId: state.nextId + added.length };
    }
    case "activate": return state.tabs.some((tab) => tab.id === action.id) ? { ...state, activeId: action.id } : state;
    case "cycle": {
      const index = state.tabs.findIndex((tab) => tab.id === state.activeId);
      return { ...state, activeId: state.tabs[(index + action.direction + state.tabs.length) % state.tabs.length].id };
    }
    case "close": {
      const index = state.tabs.findIndex((tab) => tab.id === action.id);
      if (index < 0) return state;
      const tabs = state.tabs.filter((tab) => tab.id !== action.id);
      if (!tabs.length) {
        const tab = createTab(state.nextId);
        return { tabs: [tab], activeId: tab.id, nextId: state.nextId + 1 };
      }
      return { ...state, tabs, activeId: state.activeId === action.id ? tabs[Math.min(index, tabs.length - 1)].id : state.activeId };
    }
    case "update": return { ...state, tabs: state.tabs.map((tab) => tab.id === action.id ? dirty({ ...tab, ...action.patch }) : tab) };
    case "preview": return { ...state, tabs: state.tabs.map((tab) => tab.id === action.id ? { ...tab, preview: { ...tab.preview, ...action.patch } } : tab) };
    case "saved": return { ...state, tabs: state.tabs.map((tab) => {
      if (tab.id !== action.id) return tab;
      // An asynchronous save belongs to its original tab and exact content snapshot.
      return dirty({ ...tab, fileName: tab.fileName === action.fileName ? action.exportedName : tab.fileName,
        savedName: action.exportedName, savedContent: action.content, isUntitled: false, message: action.message });
    }) };
  }
}
