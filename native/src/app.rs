use crate::{
    formats::Format,
    platform::{FileIo, FileMessage, SaveRequest},
    theme,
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
    preview_visible: bool,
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
        theme::apply(&cc.egui_ctx, true);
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
            preview_visible: true,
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
        let header = egui::TopBottomPanel::top("ide_header")
            .exact_height(64.0)
            .frame(
                theme::frame(theme::color(ctx, theme::HEADER))
                    .inner_margin(egui::Margin::symmetric(20, 0)),
            )
            .show(ctx, |ui| {
                ui.horizontal_centered(|ui| {
                    theme::logo(ui);
                    let title = ui.add(
                        egui::Button::new(
                            egui::RichText::new("viewMosch")
                                .size(20.0)
                                .strong()
                                .color(theme::color(ctx, theme::TEXT)),
                        )
                        .frame(false),
                    );
                    egui::Popup::menu(&title).show(|ui| {
                        if ui.button("New file").clicked() {
                            self.workspace.new_tab();
                            ui.close();
                        }
                        if ui.button("Save As").clicked() {
                            self.save_active(true, ctx);
                            ui.close();
                        }
                        let mut editor = self.workspace.show_editor;
                        if ui.checkbox(&mut editor, "Editor").changed() {
                            self.workspace.show_editor = editor;
                            if !editor {
                                self.preview_visible = true;
                            }
                        }
                        if ui.button("Theme").clicked() {
                            theme::apply(ctx, !ctx.style().visuals.dark_mode);
                            ui.close();
                        }
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let saving = self
                            .io
                            .as_ref()
                            .is_some_and(|io| io.saving.contains(&self.workspace.active_id));
                        let response = ui
                            .add_enabled_ui(!saving, |ui| {
                                theme::action(
                                    ui,
                                    "Save",
                                    Some(theme::Icon::Save),
                                    Some("Ctrl+S"),
                                    false,
                                )
                            })
                            .inner;
                        if response.clicked() {
                            self.save_active(false, ctx);
                        }
                        response.context_menu(|ui| {
                            if ui.button("Save As").clicked() {
                                self.save_active(true, ctx);
                                ui.close();
                            }
                        });
                        if theme::action(ui, "Open file", Some(theme::Icon::Folder), None, false)
                            .clicked()
                            && let Some(io) = &self.io
                        {
                            io.open(ctx);
                        }
                    });
                });
            });
        ctx.layer_painter(header.response.layer_id).hline(
            header.response.rect.x_range(),
            header.response.rect.bottom() - 0.5,
            egui::Stroke::new(1.0_f32, theme::color(ctx, theme::DIVIDER)),
        );
        egui::TopBottomPanel::top("ide_search")
            .exact_height(if self.replace.is_some() { 96.0 } else { 56.0 })
            .frame(
                theme::frame(theme::color(ctx, theme::HEADER))
                    .inner_margin(egui::Margin::symmetric(20, 10)),
            )
            .show(ctx, |ui| self.search_bar(ui));
    }

    fn search_bar(&mut self, ui: &mut egui::Ui) {
        let focus_search = std::mem::take(&mut self.focus_search);
        let tab = self.workspace.active_mut();
        ui.horizontal(|ui| {
            let search_width = (ui.available_width() - 610.0).clamp(150.0, 420.0);
            let input = egui::Frame::new()
                .fill(theme::color(ui.ctx(), theme::BAR))
                .stroke(egui::Stroke::new(
                    1.0_f32,
                    theme::color(ui.ctx(), theme::BORDER),
                ))
                .corner_radius(6)
                .inner_margin(egui::Margin::symmetric(10, 6))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        let (rect, _) =
                            ui.allocate_exact_size(egui::vec2(18.0, 18.0), egui::Sense::hover());
                        theme::paint_icon(
                            ui,
                            rect.center(),
                            theme::Icon::Search,
                            theme::color(ui.ctx(), theme::SECONDARY),
                        );
                        let search_id = egui::Id::new("ide_search_input");
                        if focus_search {
                            ui.memory_mut(|memory| memory.request_focus(search_id));
                        }
                        ui.add(
                            egui::TextEdit::singleline(&mut tab.query)
                                .id(search_id)
                                .hint_text("test")
                                .desired_width(search_width)
                                .frame(false)
                                .margin(0),
                        )
                    })
                    .inner
                })
                .inner;
            tab.prepare_preview();
            if theme::action(ui, "Find", None, None, true).clicked()
                || (input.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)))
            {
                tab.active_match = 0;
                tab.jump_to_match = true;
            }
            if tab.format.is_structured() {
                egui::ComboBox::from_id_salt("search_mode")
                    .width(82.0)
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
            if tab.search_mode == SearchMode::Text {
                if theme::icon_button(ui, "Previous", theme::Icon::Previous).clicked() {
                    tab.move_match(false);
                }
                if theme::icon_button(ui, "Next", theme::Icon::Next).clicked() {
                    tab.move_match(true);
                }
                let count = tab.cache.matches.len();
                ui.label(
                    egui::RichText::new(format!(
                        "{} / {count}",
                        if count == 0 { 0 } else { tab.active_match + 1 }
                    ))
                    .size(11.0)
                    .color(theme::color(ui.ctx(), theme::SECONDARY)),
                );
                if ui
                    .add(
                        egui::Button::new(
                            egui::RichText::new("Replace")
                                .size(11.0)
                                .color(theme::color(ui.ctx(), theme::MUTED)),
                        )
                        .frame(false),
                    )
                    .clicked()
                {
                    self.replace = if self.replace.is_some() {
                        None
                    } else {
                        Some(String::new())
                    };
                }
            }
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let (rect, response) =
                    ui.allocate_exact_size(egui::vec2(98.0, 32.0), egui::Sense::click());
                response.widget_info(|| {
                    egui::WidgetInfo::selected(
                        egui::WidgetType::Checkbox,
                        ui.is_enabled(),
                        self.preview_visible,
                        "PREVIEW",
                    )
                });
                let color = if self.preview_visible {
                    theme::color(ui.ctx(), theme::MUTED)
                } else {
                    theme::color(ui.ctx(), theme::SECONDARY)
                };
                theme::paint_icon(
                    ui,
                    egui::pos2(rect.left() + 12.0, rect.center().y),
                    theme::Icon::Split,
                    color,
                );
                ui.painter().text(
                    egui::pos2(rect.left() + 30.0, rect.center().y),
                    egui::Align2::LEFT_CENTER,
                    "PREVIEW",
                    egui::FontId::proportional(11.0),
                    color,
                );
                if response.on_hover_text("Toggle preview").clicked() {
                    self.preview_visible = !self.preview_visible;
                }
            });
        });
        if let Some(replacement) = &mut self.replace {
            ui.horizontal(|ui| {
                ui.add(
                    egui::TextEdit::singleline(replacement)
                        .hint_text("replacement")
                        .desired_width(300.0),
                );
                if ui.button("Replace All").clicked() && !tab.query.is_empty() {
                    tab.content =
                        crate::formats::replace_matches(&tab.content, &tab.query, replacement);
                    tab.changed(false);
                }
            });
        }
        if !self.preview_visible {
            self.workspace.show_editor = true;
        }
        theme::bottom_border(ui, ui.max_rect().expand2(egui::vec2(20.0, 10.0)));
    }

    fn tabs(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("ide_tabs")
            .exact_height(44.0)
            .frame(theme::frame(theme::color(ctx, theme::BAR)))
            .show(ctx, |ui| {
                theme::bottom_border(ui, ui.max_rect());
                ui.spacing_mut().item_spacing = egui::Vec2::ZERO;
                egui::ScrollArea::horizontal()
                    .id_salt("tab_scroll")
                    .scroll_bar_visibility(egui::scroll_area::ScrollBarVisibility::AlwaysHidden)
                    .show(ui, |ui| {
                        ui.horizontal(|ui| {
                            let mut closing = None;
                            for tab in &mut self.workspace.tabs {
                                let active = tab.id == self.workspace.active_id;
                                let font = egui::FontId::proportional(13.0);
                                let filename = ui.painter().layout_no_wrap(
                                    tab.name.clone(),
                                    font,
                                    if active {
                                        theme::color(ctx, theme::TEXT)
                                    } else {
                                        theme::color(ctx, theme::SECONDARY)
                                    },
                                );
                                let extension = tab.name.rsplit('.').next().unwrap_or("txt");
                                let badge_text = format!(".{extension}");
                                let badge = ui.painter().layout_no_wrap(
                                    badge_text,
                                    egui::FontId::monospace(10.0),
                                    theme::color(ctx, theme::MUTED),
                                );
                                let width = (filename.size().x.min(190.0)
                                    + badge.size().x.min(65.0)
                                    + 82.0)
                                    .max(170.0);
                                let (rect, response) = ui.allocate_exact_size(
                                    egui::vec2(width, 44.0),
                                    egui::Sense::click(),
                                );
                                response.widget_info(|| {
                                    egui::WidgetInfo::selected(
                                        egui::WidgetType::SelectableLabel,
                                        ui.is_enabled(),
                                        active,
                                        &tab.name,
                                    )
                                });
                                if active {
                                    ui.painter().rect_filled(
                                        rect,
                                        0,
                                        theme::color(ctx, theme::ACTIVE_TAB),
                                    );
                                }
                                if response.hovered() && !active {
                                    ui.painter().rect_filled(
                                        rect,
                                        0,
                                        theme::color(ctx, theme::HEADER),
                                    );
                                }
                                let badge_rect = egui::Rect::from_center_size(
                                    egui::pos2(
                                        rect.right() - 51.0 - badge.size().x.min(65.0) / 2.0,
                                        rect.center().y,
                                    ),
                                    egui::vec2(badge.size().x.min(65.0) + 10.0, 19.0),
                                );
                                let text_clip = egui::Rect::from_min_max(
                                    rect.min + egui::vec2(14.0, 0.0),
                                    egui::pos2(badge_rect.left() - 8.0, rect.bottom()),
                                );
                                ui.painter().with_clip_rect(text_clip).galley(
                                    egui::pos2(
                                        rect.left() + 14.0,
                                        rect.center().y - filename.size().y / 2.0,
                                    ),
                                    filename,
                                    theme::color(ctx, theme::TEXT),
                                );
                                ui.painter().rect_filled(
                                    badge_rect,
                                    4,
                                    theme::color(ctx, theme::CONTROL),
                                );
                                ui.painter().with_clip_rect(badge_rect).galley(
                                    badge_rect.min + egui::vec2(5.0, 3.0),
                                    badge,
                                    theme::color(ctx, theme::MUTED),
                                );
                                let badge_response = ui.interact(
                                    badge_rect,
                                    ui.id().with(("format", tab.id)),
                                    egui::Sense::click(),
                                );
                                badge_response.widget_info(|| {
                                    egui::WidgetInfo::labeled(
                                        egui::WidgetType::Button,
                                        true,
                                        "File format",
                                    )
                                });
                                egui::Popup::menu(&badge_response).show(|ui| {
                                    let mut format = tab.format;
                                    for candidate in Format::ALL {
                                        if ui
                                            .selectable_value(
                                                &mut format,
                                                candidate,
                                                candidate.name(),
                                            )
                                            .clicked()
                                        {
                                            ui.close();
                                        }
                                    }
                                    if format != tab.format {
                                        tab.set_format(format);
                                    }
                                });
                                if tab.is_dirty() {
                                    ui.painter().circle_filled(
                                        egui::pos2(rect.right() - 35.0, rect.center().y),
                                        2.5,
                                        theme::color(ctx, theme::ACCENT),
                                    );
                                }
                                let close_rect = egui::Rect::from_center_size(
                                    egui::pos2(rect.right() - 15.0, rect.center().y),
                                    egui::vec2(22.0, 26.0),
                                );
                                let close = ui.interact(
                                    close_rect,
                                    ui.id().with(("close", tab.id)),
                                    egui::Sense::click(),
                                );
                                close.widget_info(|| {
                                    egui::WidgetInfo::labeled(
                                        egui::WidgetType::Button,
                                        true,
                                        format!("Close {}", tab.name),
                                    )
                                });
                                if close.hovered() {
                                    ui.painter().rect_filled(
                                        close_rect,
                                        4,
                                        theme::color(ctx, theme::CONTROL),
                                    );
                                }
                                ui.painter().text(
                                    close_rect.center(),
                                    egui::Align2::CENTER_CENTER,
                                    "×",
                                    egui::FontId::proportional(17.0),
                                    theme::color(ctx, theme::SECONDARY),
                                );
                                if close.clicked() {
                                    closing = Some(tab.id);
                                }
                                ui.painter().vline(
                                    rect.right() - 0.5,
                                    rect.y_range().shrink(10.0),
                                    egui::Stroke::new(1.0_f32, theme::color(ctx, theme::DIVIDER)),
                                );
                                if active {
                                    ui.painter().hline(
                                        rect.x_range(),
                                        rect.bottom() - 1.0,
                                        egui::Stroke::new(
                                            2.0_f32,
                                            theme::color(ctx, theme::ACCENT),
                                        ),
                                    );
                                }
                                if response.clicked()
                                    && !badge_response.clicked()
                                    && !close.clicked()
                                {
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
                            }
                            if let Some(id) = closing {
                                self.request_close(id);
                            }
                            let response = ui.add_sized(
                                [44.0, 44.0],
                                egui::Button::new(
                                    egui::RichText::new("+")
                                        .size(22.0)
                                        .color(theme::color(ctx, theme::SECONDARY)),
                                )
                                .frame(false),
                            );
                            if response.on_hover_text("New file").clicked() {
                                self.workspace.new_tab();
                            }
                        });
                    });
            });
    }

    fn footer(&self, ctx: &egui::Context) {
        egui::TopBottomPanel::bottom("ide_status")
            .exact_height(24.0)
            .frame(
                theme::frame(theme::color(ctx, theme::BAR))
                    .inner_margin(egui::Margin::symmetric(16, 0)),
            )
            .show(ctx, |ui| {
                ui.painter().hline(
                    ui.max_rect().x_range().expand(16.0),
                    ui.max_rect().top() + 0.5,
                    egui::Stroke::new(1.0_f32, theme::color(ctx, theme::DIVIDER)),
                );
                ui.horizontal_centered(|ui| {
                    let tab = self.workspace.active();
                    let size = if tab.content.len() < 1024 {
                        format!("{} B", tab.content.len())
                    } else {
                        format!("{:.1} KB", tab.content.len() as f64 / 1024.0)
                    };
                    ui.label(
                        egui::RichText::new(format!(
                            "{}  •  {size}  •  {}",
                            tab.name,
                            tab.format.name()
                        ))
                        .monospace()
                        .size(11.0)
                        .color(theme::color(ctx, theme::SECONDARY)),
                    );
                    let (message, color) = if !self.status.is_empty() {
                        (self.status.as_str(), egui::Color32::LIGHT_RED)
                    } else if let Some(error) = &tab.cache.error {
                        (error.as_str(), egui::Color32::LIGHT_RED)
                    } else if tab.status.is_empty() {
                        ("ready", theme::color(ctx, theme::GREEN))
                    } else {
                        (tab.status.as_str(), theme::color(ctx, theme::GREEN))
                    };
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.add(
                            egui::Label::new(
                                egui::RichText::new(message)
                                    .size(11.0)
                                    .color(theme::color(ctx, theme::MUTED)),
                            )
                            .truncate(),
                        )
                        .on_hover_text(message);
                        let (rect, _) =
                            ui.allocate_exact_size(egui::vec2(7.0, 8.0), egui::Sense::hover());
                        ui.painter().circle_filled(rect.center(), 3.0, color);
                    });
                });
            });
    }

    fn workspace(&mut self, ctx: &egui::Context) {
        self.workspace.active_mut().prepare_preview();
        self.footer(ctx);
        if self.preview_visible && self.workspace.show_editor {
            let width = ctx.available_rect().width();
            let panel_id = egui::Id::new("ide_preview_panel");
            let width_id = egui::Id::new("ide_workspace_width");
            let previous_width = ctx.data_mut(|data| data.get_persisted::<f32>(width_id));
            if let Some(previous) =
                previous_width.filter(|previous| *previous > 0.0 && (*previous - width).abs() > 0.5)
                && let Some(mut state) = egui::containers::panel::PanelState::load(ctx, panel_id)
            {
                let scaled = (state.rect.width() * width / previous)
                    .clamp(260.0, (width - 260.0).max(260.0));
                state.rect.max.x = state.rect.min.x + scaled;
                ctx.data_mut(|data| data.insert_persisted(panel_id, state));
            }
            ctx.data_mut(|data| data.insert_persisted(width_id, width));
            let panel = egui::SidePanel::left("ide_preview_panel")
                .default_width(width / 2.0)
                .width_range(260.0..=(width - 260.0).max(260.0))
                .resizable(true)
                .show_separator_line(false)
                .frame(theme::frame(theme::color(ctx, theme::CANVAS)))
                .show(ctx, |ui| {
                    crate::preview::show(ui, self.workspace.active_mut(), &mut self.markdown);
                });
            ctx.layer_painter(panel.response.layer_id).vline(
                panel.response.rect.right() - 0.5,
                panel.response.rect.y_range(),
                egui::Stroke::new(1.0_f32, theme::color(ctx, theme::DIVIDER)),
            );
            egui::CentralPanel::default()
                .frame(theme::frame(theme::color(ctx, theme::CANVAS)))
                .show(ctx, |ui| {
                    crate::preview::editor(ui, self.workspace.active_mut());
                });
        } else if self.preview_visible {
            egui::CentralPanel::default()
                .frame(theme::frame(theme::color(ctx, theme::CANVAS)))
                .show(ctx, |ui| {
                    crate::preview::show(ui, self.workspace.active_mut(), &mut self.markdown);
                });
        } else {
            egui::CentralPanel::default()
                .frame(theme::frame(theme::color(ctx, theme::CANVAS)))
                .show(ctx, |ui| {
                    crate::preview::editor(ui, self.workspace.active_mut());
                });
        }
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
        self.workspace(ctx);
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
