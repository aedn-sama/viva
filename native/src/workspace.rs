use crate::formats::{self, CsvTable, Format, Selection, Tree};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::PathBuf};

pub const STORAGE_KEY: &str = "viewmosch.egui.workspace.v1";

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub enum SearchMode {
    #[default]
    Text,
    Path,
}

#[derive(Default)]
pub struct PreviewCache {
    pub tree: Option<Tree>,
    pub csv: Option<CsvTable>,
    pub error: Option<String>,
    pub rows: Vec<(usize, usize)>,
    pub matches: Vec<std::ops::Range<usize>>,
    pub rendered_revision: Option<u64>,
    pub rendered_query: String,
    pub rendered_mode: SearchMode,
    pub rows_dirty: bool,
}

#[derive(Deserialize, Serialize)]
pub struct Tab {
    pub id: u64,
    pub name: String,
    pub content: String,
    pub format: Format,
    pub manual_format: bool,
    pub saved_name: String,
    pub saved_content: String,
    pub path: Option<PathBuf>,
    pub query: String,
    pub search_mode: SearchMode,
    pub delimiter: u8,
    pub expanded: HashSet<usize>,
    pub selection: Option<Selection>,
    #[serde(skip)]
    pub cache: PreviewCache,
    #[serde(skip)]
    pub revision: u64,
    #[serde(skip)]
    pub active_match: usize,
    #[serde(skip)]
    pub jump_to_match: bool,
    #[serde(skip)]
    pub status: String,
}

impl Tab {
    pub fn new(id: u64, name: String, content: String, path: Option<PathBuf>) -> Self {
        let format = Format::for_name(&name);
        Self {
            id,
            saved_name: name.clone(),
            saved_content: content.clone(),
            name,
            content,
            format,
            manual_format: false,
            path,
            query: String::new(),
            search_mode: SearchMode::Text,
            delimiter: b',',
            expanded: HashSet::from([0]),
            selection: None,
            cache: PreviewCache::default(),
            revision: 0,
            active_match: 0,
            jump_to_match: false,
            status: String::new(),
        }
    }

    pub fn is_dirty(&self) -> bool {
        self.content != self.saved_content || self.name != self.saved_name
    }

    pub fn changed(&mut self, pasted: bool) {
        self.revision = self.revision.wrapping_add(1);
        self.status.clear();
        if pasted && !self.manual_format {
            self.format = formats::detect_paste(&self.content);
            self.name = formats::with_extension(&self.name, self.format);
        }
    }

    pub fn set_format(&mut self, format: Format) {
        self.format = format;
        self.name = formats::with_extension(&self.name, format);
        self.manual_format = true;
        self.search_mode = SearchMode::Text;
        self.expanded = HashSet::from([0]);
        self.changed(false);
    }

    pub fn rename(&mut self, name: &str) -> Result<(), String> {
        let valid = formats::validate_name(name)?;
        if Format::for_name(&valid) != Format::for_name(&self.name) {
            self.format = Format::for_name(&valid);
            self.manual_format = true;
            self.search_mode = SearchMode::Text;
        }
        self.name = valid;
        self.changed(false);
        Ok(())
    }

    pub fn prepare_preview(&mut self) {
        if self.cache.rendered_revision == Some(self.revision)
            && self.cache.rendered_query == self.query
            && self.cache.rendered_mode == self.search_mode
        {
            return;
        }
        let document_changed = self.cache.rendered_revision != Some(self.revision);
        if document_changed
            || self.cache.rendered_mode != self.search_mode
            || self.search_mode == SearchMode::Path
        {
            self.cache.tree = None;
            self.cache.csv = None;
            self.cache.error = None;
            if !self.content.trim().is_empty() {
                if self.format == Format::Csv {
                    match formats::parse_csv(&self.content, self.delimiter) {
                        Ok(table) => self.cache.csv = Some(table),
                        Err(error) => self.cache.error = Some(error),
                    }
                } else if self.format.is_structured() {
                    let path = (self.search_mode == SearchMode::Path && !self.query.is_empty())
                        .then_some(self.query.as_str());
                    match formats::parse_tree(&self.content, self.format, path) {
                        Ok(tree) => self.cache.tree = Some(tree),
                        Err(error) => self.cache.error = Some(error),
                    }
                }
            }
        }
        self.cache.matches = if self.search_mode == SearchMode::Text {
            formats::find_matches(&self.content, &self.query)
        } else {
            Vec::new()
        };
        self.active_match = self
            .active_match
            .min(self.cache.matches.len().saturating_sub(1));
        self.cache.rendered_revision = Some(self.revision);
        self.cache.rendered_query.clone_from(&self.query);
        self.cache.rendered_mode = self.search_mode;
        self.cache.rows_dirty = true;
    }

    pub fn move_match(&mut self, forward: bool) {
        let count = self.cache.matches.len();
        if count == 0 {
            return;
        }
        self.active_match = if forward {
            (self.active_match + 1) % count
        } else {
            (self.active_match + count - 1) % count
        };
        self.jump_to_match = true;
    }

    pub fn format_content(&mut self) {
        match formats::pretty_print(&self.content, self.format) {
            Ok(formatted) => {
                self.content = formatted;
                self.changed(false);
                self.status = "Formatted".into();
            }
            Err(error) => self.status = error,
        }
    }
}

#[derive(Deserialize, Serialize)]
pub struct Workspace {
    pub version: u32,
    pub tabs: Vec<Tab>,
    pub active_id: u64,
    pub next_id: u64,
    pub show_editor: bool,
}

impl Default for Workspace {
    fn default() -> Self {
        Self {
            version: 1,
            tabs: vec![Tab::new(1, "untitled-1.txt".into(), String::new(), None)],
            active_id: 1,
            next_id: 2,
            show_editor: true,
        }
    }
}

impl Workspace {
    pub fn restore(snapshot: &str) -> Result<Self, String> {
        let mut workspace: Self =
            serde_json::from_str(snapshot).map_err(|e| format!("Recovery: {e}"))?;
        if workspace.version != 1 || workspace.tabs.is_empty() {
            return Err("Invalid workspace version or tabs".into());
        }
        let mut ids = HashSet::new();
        for tab in &mut workspace.tabs {
            if !ids.insert(tab.id)
                || tab.id >= workspace.next_id
                || formats::validate_name(&tab.name).is_err()
                || !b",;|\t".contains(&tab.delimiter)
                || (!tab.format.is_structured() && tab.search_mode == SearchMode::Path)
            {
                return Err("Invalid recovered tab".into());
            }
            if cfg!(target_arch = "wasm32") {
                tab.path = None;
            }
        }
        if !ids.contains(&workspace.active_id) {
            return Err("Invalid active tab".into());
        }
        Ok(workspace)
    }

    pub fn active(&self) -> &Tab {
        &self.tabs[self.active_index()]
    }
    pub fn active_mut(&mut self) -> &mut Tab {
        let index = self.active_index();
        &mut self.tabs[index]
    }
    pub fn active_index(&self) -> usize {
        self.tabs
            .iter()
            .position(|tab| tab.id == self.active_id)
            .unwrap_or(0)
    }

    pub fn new_tab(&mut self) {
        let mut number = 1;
        while self.tabs.iter().any(|tab| {
            tab.name
                .eq_ignore_ascii_case(&format!("untitled-{number}.txt"))
        }) {
            number += 1;
        }
        self.open(format!("untitled-{number}.txt"), String::new(), None, false);
    }

    pub fn open(
        &mut self,
        name: String,
        content: String,
        path: Option<PathBuf>,
        replace_empty: bool,
    ) {
        let Some(next_id) = self.next_id.checked_add(1) else {
            self.active_mut().status = "Tab ID limit".into();
            return;
        };
        let tab = Tab::new(self.next_id, name, content, path);
        if replace_empty
            && self.active().content.is_empty()
            && self.active().path.is_none()
            && !self.active().is_dirty()
        {
            let index = self.active_index();
            self.tabs[index] = tab;
        } else {
            self.tabs.push(tab);
        }
        self.active_id = self.next_id;
        self.next_id = next_id;
    }

    pub fn close(&mut self, id: u64) {
        let Some(index) = self.tabs.iter().position(|tab| tab.id == id) else {
            return;
        };
        if self.tabs.len() == 1 {
            self.new_tab();
            if self.tabs.len() == 1 {
                return;
            }
        }
        self.tabs.remove(index);
        if self.active_id == id {
            self.active_id = self.tabs[index.min(self.tabs.len() - 1)].id;
        }
    }

    pub fn cycle(&mut self, forward: bool) {
        let count = self.tabs.len();
        let index = self.active_index();
        self.active_id = self.tabs[if forward {
            (index + 1) % count
        } else {
            (index + count - 1) % count
        }]
        .id;
    }

    pub fn saved(
        &mut self,
        id: u64,
        source_name: &str,
        saved_name: String,
        content: String,
        path: Option<PathBuf>,
    ) {
        if let Some(tab) = self.tabs.iter_mut().find(|tab| tab.id == id) {
            if tab.name == source_name {
                tab.name.clone_from(&saved_name);
            }
            tab.saved_name = saved_name;
            tab.saved_content = content;
            tab.path = path;
            tab.status = "Saved".into();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_files_replaces_only_empty_tab_and_preserves_dirty_documents() {
        let mut workspace = Workspace::default();
        workspace.open("one.json".into(), "{}".into(), None, true);
        assert_eq!(workspace.tabs.len(), 1);
        workspace.active_mut().content = "edited".into();
        workspace.open("two.yaml".into(), "x: 1".into(), None, true);
        assert_eq!(workspace.tabs.len(), 2);
        assert!(workspace.tabs[0].is_dirty());
        workspace.cycle(false);
        assert_eq!(workspace.active().name, "one.json");
    }

    #[test]
    fn closing_last_tab_creates_a_new_empty_document() {
        let mut workspace = Workspace::default();
        workspace.close(1);
        assert_eq!(workspace.tabs.len(), 1);
        assert!(workspace.active().content.is_empty());
        assert_ne!(workspace.active_id, 1);
        assert!(workspace.next_id > workspace.active_id);
    }

    #[test]
    fn asynchronous_save_belongs_to_original_tab_and_snapshot() {
        let mut workspace = Workspace::default();
        let original = workspace.active_id;
        workspace.active_mut().content = "first".into();
        workspace.new_tab();
        workspace.tabs[0].content = "newer".into();
        workspace.saved(
            original,
            "untitled-1.txt",
            "saved.txt".into(),
            "first".into(),
            Some("saved.txt".into()),
        );
        assert!(workspace.tabs[0].is_dirty());
        assert_eq!(workspace.tabs[0].content, "newer");
        assert_eq!(workspace.active().name, "untitled-2.txt");
        workspace.tabs[0].content = "first".into();
        assert!(!workspace.tabs[0].is_dirty());
    }

    #[test]
    fn recovers_tabs_formats_delimiters_and_rejects_invalid_state() {
        let mut workspace = Workspace::default();
        workspace.active_mut().set_format(Format::Csv);
        workspace.active_mut().delimiter = b'\t';
        workspace.active_mut().content = "a\tb\n001\t2".into();
        workspace.active_mut().query = "001".into();
        let snapshot = serde_json::to_string(&workspace).unwrap();
        let recovered = Workspace::restore(&snapshot).unwrap();
        assert!(recovered.active().is_dirty());
        assert_eq!(recovered.active().delimiter, b'\t');
        assert_eq!(recovered.active().query, "001");
        assert!(Workspace::restore("{}").is_err());
        workspace.active_id = 999;
        assert!(Workspace::restore(&serde_json::to_string(&workspace).unwrap()).is_err());
    }

    #[test]
    fn auto_detects_paste_unless_format_was_selected() {
        let mut tab = Tab::new(1, "notes.txt".into(), "{\"x\":1}".into(), None);
        tab.changed(true);
        assert_eq!(tab.format, Format::Json);
        assert_eq!(tab.name, "notes.json");
        tab.set_format(Format::Text);
        tab.changed(true);
        assert_eq!(tab.format, Format::Text);
    }

    #[test]
    fn preview_cache_tracks_edits_queries_and_delimiters() {
        let mut tab = Tab::new(1, "table.csv".into(), "a\tb\n1\t2".into(), None);
        tab.prepare_preview();
        assert_eq!(tab.cache.csv.as_ref().unwrap().columns, 1);
        tab.delimiter = b'\t';
        tab.changed(false);
        tab.prepare_preview();
        assert_eq!(tab.cache.csv.as_ref().unwrap().columns, 2);
        tab.query = "2".into();
        tab.prepare_preview();
        assert_eq!(tab.cache.matches.len(), 1);
        tab.format = Format::Json;
        tab.content = "broken".into();
        tab.changed(false);
        tab.prepare_preview();
        assert!(tab.cache.error.is_some());
        assert!(tab.cache.csv.is_none());
    }
}
