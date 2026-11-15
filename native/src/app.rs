use crate::{
    formats::Format,
    platform::{FileIo, FileMessage, SaveRequest},
    workspace::{STORAGE_KEY, SearchMode, Workspace},
};
use eframe::egui;
use egui_commonmark::CommonMarkCache;

pub struct ViewerApp {
    pub workspace: Workspace,
    io: Option<FileIo>,
    markdown: CommonMarkCache,
    rename: Option<(u64, String)>,
    close_pending: Option<u64>,
    exit_pending: bool,
    allow_exit: bool,
    replace: Option<String>,
    status: String,
    focus_search: bool,
}

impl ViewerApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        Self::from_snapshot(cc, None)
    }

    pub fn from_snapshot(cc: &eframe::CreationContext<'_>, snapshot: Option<String>) -> Self {
        let mut status = String::new();
        let workspace = match snapshot.or_else(|| {
            cc.storage
                .and_then(|storage| storage.get_string(STORAGE_KEY))
        }) {
            Some(snapshot) => match Workspace::restore(&snapshot) {
                Ok(workspace) => workspace,
                Err(error) => {
                    status = error;
                    Workspace::default()
                }
            },
            None => Workspace::default(),
        };
        let io = match FileIo::new(&cc.egui_ctx) {
            Ok(io) => Some(io),
            Err(error) => {
                status = error;
                None
            }
        };
        cc.egui_ctx.set_theme(egui::ThemePreference::Dark);
        cc.egui_ctx.style_mut(|style| {
            for text_style in [
                egui::TextStyle::Body,
                egui::TextStyle::Button,
                egui::TextStyle::Monospace,
            ] {
                if let Some(font) = style.text_styles.get_mut(&text_style) {
                    font.size = 14.0;
                }
            }
            style.spacing.item_spacing = egui::vec2(8.0, 7.0);
            style.spacing.button_padding = egui::vec2(10.0, 5.0);
            style.visuals.selection.bg_fill = egui::Color32::from_rgb(31, 76, 92);
            style.visuals.panel_fill = egui::Color32::from_rgb(22, 26, 33);
            style.visuals.window_fill = egui::Color32::from_rgb(26, 31, 39);
        });
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(io) = &io {
            let paths = std::env::args_os()
                .skip(1)
                .map(std::path::PathBuf::from)
                .collect::<Vec<_>>();
            if !paths.is_empty() {
                io.load_paths(paths, &cc.egui_ctx);
            }
        }
        Self {
            workspace,
            io,
            markdown: CommonMarkCache::default(),
            rename: None,
            close_pending: None,
            exit_pending: false,
            allow_exit: false,
            replace: None,
            status,
            focus_search: false,
        }
    }

    fn receive_files(&mut self) {
        let Some(io) = &mut self.io else {
            return;
        };
        while let Ok(message) = io.receiver.try_recv() {
            match message {
                FileMessage::Opened {
                    name,
                    content,
                    path,
                } => self.workspace.open(name, content, path, true),
                FileMessage::Saved {
                    request,
                    name,
                    path,
                } => {
                    io.saving.remove(&request.id);
                    self.workspace
                        .saved(request.id, &request.name, name, request.content, path);
                }
                #[cfg(not(target_arch = "wasm32"))]
                FileMessage::Cancelled(id) => {
                    io.saving.remove(&id);
                }
                FileMessage::Failed { id, error } => {
                    if let Some(id) = id {
                        io.saving.remove(&id);
                        if let Some(tab) = self.workspace.tabs.iter_mut().find(|tab| tab.id == id) {
                            tab.status.clone_from(&error);
                        }
                    }
                    self.status = error;
                }
            }
        }
    }

    fn save_active(&mut self, save_as: bool, ctx: &egui::Context) {
        let tab = self.workspace.active();
        #[cfg(not(target_arch = "wasm32"))]
        let path = if save_as || tab.name != tab.saved_name {
            None
        } else {
            tab.path.clone()
        };
        let request = SaveRequest {
            id: tab.id,
            name: tab.name.clone(),
            content: tab.content.clone(),
            #[cfg(not(target_arch = "wasm32"))]
            path,
        };
        #[cfg(target_arch = "wasm32")]
        let _ = save_as;
        if let Some(io) = &mut self.io {
            io.save(request, ctx);
        }
    }

    fn request_close(&mut self, id: u64) {
        if self
            .workspace
            .tabs
            .iter()
            .any(|tab| tab.id == id && tab.is_dirty())
        {
            self.close_pending = Some(id);
        } else {
            self.workspace.close(id);
        }
    }

    fn shortcuts(&mut self, ctx: &egui::Context) {
        let shortcut = |key, shift| {
            egui::KeyboardShortcut::new(
                egui::Modifiers {
                    shift,
                    ..egui::Modifiers::COMMAND
                },
                key,
            )
        };
        if ctx.input_mut(|i| i.consume_shortcut(&shortcut(egui::Key::S, true))) {
            self.save_active(true, ctx);
        } else if ctx.input_mut(|i| i.consume_shortcut(&shortcut(egui::Key::S, false))) {
            self.save_active(false, ctx);
        }
        if ctx.input_mut(|i| i.consume_shortcut(&shortcut(egui::Key::O, false)))
            && let Some(io) = &self.io
        {
            io.open(ctx);
        }
        if ctx.input_mut(|i| i.consume_shortcut(&shortcut(egui::Key::N, false))) {
            self.workspace.new_tab();
        }
        if ctx.input_mut(|i| i.consume_shortcut(&shortcut(egui::Key::W, false))) {
            self.request_close(self.workspace.active_id);
        }
        if ctx.input_mut(|i| i.consume_shortcut(&shortcut(egui::Key::F, false))) {
            self.focus_search = true;
        }
        if ctx.input_mut(|i| i.consume_shortcut(&shortcut(egui::Key::Tab, true))) {
            self.workspace.cycle(false);
        } else if ctx.input_mut(|i| i.consume_shortcut(&shortcut(egui::Key::Tab, false))) {
            self.workspace.cycle(true);
        }
        if ctx.input_mut(|i| i.consume_key(egui::Modifiers::NONE, egui::Key::F3)) {
            self.workspace.active_mut().move_match(true);
        }
        if ctx.input_mut(|i| i.consume_key(egui::Modifiers::SHIFT, egui::Key::F3)) {
            self.workspace.active_mut().move_match(false);
        }
    }

    fn toolbar(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("controls").show(ctx, |ui| {
            ui.horizontal(|ui| {
                if ui.button("Open").clicked()
                    && let Some(io) = &self.io
                {
                    io.open(ctx);
                }
                let saving = self
                    .io
                    .as_ref()
                    .is_some_and(|io| io.saving.contains(&self.workspace.active_id));
                if ui.add_enabled(!saving, egui::Button::new("Save")).clicked() {
                    self.save_active(false, ctx);
                }
                if ui
                    .add_enabled(!saving, egui::Button::new("Save As"))
                    .clicked()
                {
                    self.save_active(true, ctx);
                }
                ui.separator();
                let mut format = self.workspace.active().format;
                egui::ComboBox::from_id_salt("format")
                    .selected_text(format.name())
                    .show_ui(ui, |ui| {
                        for candidate in Format::ALL {
                            ui.selectable_value(&mut format, candidate, candidate.name());
                        }
                    });
                if format != self.workspace.active().format {
                    self.workspace.active_mut().set_format(format);
                }
                if ui
                    .add_enabled(format.is_structured(), egui::Button::new("Pretty Print"))
                    .clicked()
                {
                    self.workspace.active_mut().format_content();
                }
                ui.checkbox(&mut self.workspace.show_editor, "Editor");
                if ui.button("Theme").clicked() {
                    let theme = if ctx.style().visuals.dark_mode {
                        egui::ThemePreference::Light
                    } else {
                        egui::ThemePreference::Dark
                    };
                    ctx.set_theme(theme);
                }
            });
            self.search_bar(ui);
        });
    }

    fn search_bar(&mut self, ui: &mut egui::Ui) {
        let tab = self.workspace.active_mut();
        ui.horizontal(|ui| {
            let response = ui.add(
                egui::TextEdit::singleline(&mut tab.query)
                    .id_salt("search")
                    .hint_text("text")
                    .desired_width(260.0),
            );
            response.clone().on_hover_text("Search");
            if self.focus_search {
                response.request_focus();
                self.focus_search = false;
            }
            if tab.format.is_structured() {
                egui::ComboBox::from_id_salt("search_mode")
                    .selected_text(match tab.search_mode {
                        SearchMode::Text => "Text",
                        SearchMode::Path => {
                            if tab.format == Format::Xml {
                                "XPath"
                            } else {
                                "JSONPath"
                            }
                        }
                    })
                    .show_ui(ui, |ui| {
                        ui.selectable_value(&mut tab.search_mode, SearchMode::Text, "Text");
                        ui.selectable_value(
                            &mut tab.search_mode,
                            SearchMode::Path,
                            if tab.format == Format::Xml {
                                "XPath"
                            } else {
                                "JSONPath"
                            },
                        );
                    });
            }
            tab.prepare_preview();
            if tab.search_mode == SearchMode::Text {
                if ui.button("Previous").clicked() {
                    tab.move_match(false);
                }
                if ui.button("Next").clicked() {
                    tab.move_match(true);
                }
                let count = tab.cache.matches.len();
                ui.label(format!(
                    "{} / {count}",
                    if count == 0 { 0 } else { tab.active_match + 1 }
                ));
                if ui.button("Replace").clicked() {
                    self.replace = if self.replace.is_some() {
                        None
                    } else {
                        Some(String::new())
                    };
                }
            }
        });
        if let Some(replacement) = &mut self.replace {
            ui.horizontal(|ui| {
                ui.add(
                    egui::TextEdit::singleline(replacement)
                        .hint_text("replacement")
                        .desired_width(260.0),
                );
                if ui.button("Replace All").clicked() && !tab.query.is_empty() {
                    tab.content =
                        crate::formats::replace_matches(&tab.content, &tab.query, replacement);
                    tab.changed(false);
                }
            });
        }
    }

    fn tabs(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("tabs").show(ctx, |ui| {
            egui::ScrollArea::horizontal()
                .id_salt("tab_scroll")
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        let mut closing = None;
                        for tab in &self.workspace.tabs {
                            let title = if tab.is_dirty() {
                                format!("{} *", tab.name)
                            } else {
                                tab.name.clone()
                            };
                            let response =
                                ui.selectable_label(tab.id == self.workspace.active_id, title);
                            if response.clicked() {
                                self.workspace.active_id = tab.id;
                            }
                            if response.double_clicked() {
                                self.rename = Some((tab.id, tab.name.clone()));
                            }
                            response.context_menu(|ui| {
                                if ui.button("Rename").clicked() {
                                    self.rename = Some((tab.id, tab.name.clone()));
                                    ui.close();
                                }
                                if ui.button("Close").clicked() {
                                    closing = Some(tab.id);
                                    ui.close();
                                }
                            });
                            if ui
                                .small_button("×")
                                .on_hover_text(format!("Close {}", tab.name))
                                .clicked()
                            {
                                closing = Some(tab.id);
                            }
                            ui.separator();
                        }
                        if let Some(id) = closing {
                            self.request_close(id);
                        }
                        if ui.button("+").on_hover_text("New file").clicked() {
                            self.workspace.new_tab();
                        }
                    });
                });
        });
    }

    fn dialogs(&mut self, ctx: &egui::Context) {
        if let Some((id, mut name)) = self.rename.take() {
            let mut keep_open = true;
            egui::Window::new("Filename")
                .id(egui::Id::new("rename"))
                .collapsible(false)
                .resizable(false)
                .show(ctx, |ui| {
                    let field = ui.text_edit_singleline(&mut name);
                    if !field.has_focus() {
                        field.request_focus();
                    }
                    let enter = field.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
                    if ui.button("Rename").clicked() || enter {
                        if let Some(tab) = self.workspace.tabs.iter_mut().find(|tab| tab.id == id) {
                            match tab.rename(&name) {
                                Ok(()) => keep_open = false,
                                Err(error) => self.status = error,
                            }
                        } else {
                            keep_open = false;
                        }
                    }
                    if ui.button("Cancel").clicked()
                        || ui.input(|i| i.key_pressed(egui::Key::Escape))
                    {
                        keep_open = false;
                    }
                });
            if keep_open {
                self.rename = Some((id, name));
            }
        }
        if let Some(id) = self.close_pending {
            if !self
                .workspace
                .tabs
                .iter()
                .any(|tab| tab.id == id && tab.is_dirty())
            {
                self.workspace.close(id);
                self.close_pending = None;
            } else {
                egui::Window::new("Unsaved")
                    .collapsible(false)
                    .resizable(false)
                    .show(ctx, |ui| {
                        if let Some(tab) = self.workspace.tabs.iter().find(|tab| tab.id == id) {
                            ui.label(&tab.name);
                        }
                        ui.horizontal(|ui| {
                            if ui.button("Save").clicked() {
                                self.workspace.active_id = id;
                                self.save_active(false, ctx);
                            }
                            if ui.button("Discard").clicked() {
                                self.workspace.close(id);
                                self.close_pending = None;
                            }
                            if ui.button("Cancel").clicked() {
                                self.close_pending = None;
                            }
                        });
                    });
            }
        }
        if self.exit_pending {
            egui::Window::new("Unsaved")
                .id(egui::Id::new("exit"))
                .collapsible(false)
                .resizable(false)
                .show(ctx, |ui| {
                    ui.horizontal(|ui| {
                        if ui.button("Save").clicked() {
                            self.save_active(false, ctx);
                        }
                        if ui.button("Keep drafts").clicked() {
                            self.allow_exit = true;
                            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                        }
                        if ui.button("Cancel").clicked() {
                            self.exit_pending = false;
                        }
                    });
                });
        }
    }
}

impl eframe::App for ViewerApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        ctx.request_repaint_after(std::time::Duration::from_secs(2));
        self.receive_files();
        self.shortcuts(ctx);
        let dropped = ctx.input(|i| i.raw.dropped_files.clone());
        if let Some(io) = &self.io {
            for file in dropped {
                #[cfg(not(target_arch = "wasm32"))]
                if let Some(path) = file.path {
                    io.load_paths(vec![path], ctx);
                    continue;
                }
                if let Some(bytes) = file.bytes {
                    io.open_bytes(file.name, &bytes);
                }
            }
        }
        if ctx.input(|i| i.viewport().close_requested())
            && !self.allow_exit
            && self.workspace.tabs.iter().any(|tab| tab.is_dirty())
        {
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            self.exit_pending = true;
        }
        self.toolbar(ctx);
        self.tabs(ctx);
        egui::TopBottomPanel::bottom("status").show(ctx, |ui| {
            ui.horizontal(|ui| {
                let tab = self.workspace.active();
                ui.label(&tab.name);
                ui.separator();
                ui.label(format!("{} bytes", tab.content.len()));
                ui.separator();
                ui.label(tab.format.name());
                if !tab.status.is_empty() {
                    ui.separator();
                    ui.label(&tab.status);
                }
                if !self.status.is_empty() {
                    ui.separator();
                    ui.colored_label(egui::Color32::LIGHT_RED, &self.status);
                }
            });
        });
        self.workspace.active_mut().prepare_preview();
        if self.workspace.show_editor {
            egui::SidePanel::left("preview_panel")
                .default_width(600.0)
                .width_range(200.0..=2000.0)
                .resizable(true)
                .show(ctx, |ui| {
                    crate::preview::show(ui, self.workspace.active_mut(), &mut self.markdown);
                });
            egui::CentralPanel::default().show(ctx, |ui| {
                crate::preview::editor(ui, self.workspace.active_mut());
            });
        } else {
            egui::CentralPanel::default().show(ctx, |ui| {
                crate::preview::show(ui, self.workspace.active_mut(), &mut self.markdown);
            });
        }
        self.dialogs(ctx);
    }

    fn save(&mut self, _storage: &mut dyn eframe::Storage) {
        match serde_json::to_string(&self.workspace) {
            Ok(snapshot) => {
                #[cfg(not(target_arch = "wasm32"))]
                _storage.set_string(STORAGE_KEY, snapshot);
                #[cfg(target_arch = "wasm32")]
                if let Some(io) = &self.io {
                    io.persist(snapshot);
                }
            }
            Err(error) => self.status = format!("Recovery save failed: {error}"),
        }
    }

    fn auto_save_interval(&self) -> std::time::Duration {
        std::time::Duration::from_secs(1)
    }
}
