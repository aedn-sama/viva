use crate::{
    formats::{self, Cell, Format, NodeKind, Selection},
    workspace::{SearchMode, Tab},
};
use eframe::egui::{self, Color32, FontId, RichText};
use egui_commonmark::{CommonMarkCache, CommonMarkViewer};

const ROW_HEIGHT: f32 = 26.0;

pub fn show(ui: &mut egui::Ui, tab: &mut Tab, markdown: &mut CommonMarkCache) {
    ui.push_id(tab.id, |ui| {
        ui.horizontal(|ui| {
            ui.strong(if tab.format.is_structured() {
                "Structure"
            } else {
                tab.format.name()
            });
            if tab.format == Format::Csv {
                let previous = tab.delimiter;
                egui::ComboBox::from_id_salt("delimiter")
                    .selected_text(delimiter_name(tab.delimiter))
                    .show_ui(ui, |ui| {
                        for delimiter in *b",;|\t" {
                            ui.selectable_value(
                                &mut tab.delimiter,
                                delimiter,
                                delimiter_name(delimiter),
                            );
                        }
                    });
                if tab.delimiter != previous {
                    tab.changed(false);
                    tab.prepare_preview();
                }
                if ui.button("Copy").clicked()
                    && let (Some(table), Some(selection)) = (&tab.cache.csv, tab.selection)
                {
                    ui.ctx().copy_text(formats::copy_cells(table, selection));
                }
            }
            if tab.cache.tree.is_some() {
                if ui.small_button("Expand").clicked() {
                    if let Some(tree) = &tab.cache.tree {
                        tab.expanded = (0..tree.nodes.len()).collect();
                    }
                    tab.cache.rows_dirty = true;
                }
                if ui.small_button("Collapse").clicked() {
                    tab.expanded.clear();
                    tab.expanded.insert(0);
                    tab.cache.rows_dirty = true;
                }
            }
        });
        ui.separator();
        if let Some(error) = &tab.cache.error {
            ui.colored_label(Color32::LIGHT_RED, error);
            return;
        }
        match tab.format {
            Format::Csv => csv(ui, tab),
            Format::Markdown => CommonMarkViewer::new().show_scrollable(
                ("markdown", tab.id),
                ui,
                markdown,
                &tab.content,
            ),
            Format::Text | Format::Sql => source(ui, tab),
            _ => tree(ui, tab),
        }
    });
}

fn delimiter_name(delimiter: u8) -> &'static str {
    match delimiter {
        b';' => "Semicolon",
        b'|' => "Pipe",
        b'\t' => "Tab",
        _ => "Comma",
    }
}

fn tree(ui: &mut egui::Ui, tab: &mut Tab) {
    let Some(tree) = &tab.cache.tree else {
        ui.label("No data");
        return;
    };
    if tab.cache.rows_dirty {
        let query = if tab.search_mode == SearchMode::Text {
            tab.query.as_str()
        } else {
            ""
        };
        tab.cache.rows = tree.visible(&tab.expanded, query);
        tab.cache.rows_dirty = false;
    }
    let rows = &tab.cache.rows;
    if rows.is_empty() {
        ui.label("0 results");
        return;
    }
    egui::ScrollArea::both()
        .id_salt(("tree", tab.id))
        .auto_shrink([false, false])
        .show_rows(ui, ROW_HEIGHT, rows.len(), |ui, range| {
            ui.spacing_mut().item_spacing.y = 0.0;
            for row in range {
                let (index, depth) = rows[row];
                let node = &tree.nodes[index];
                ui.horizontal(|ui| {
                    ui.set_height(ROW_HEIGHT);
                    ui.add_space(depth as f32 * 18.0);
                    if !node.children.is_empty() {
                        let open = tab.expanded.contains(&index);
                        if ui
                            .add_sized(
                                [18.0, 22.0],
                                egui::Button::new(if open { "−" } else { "+" }),
                            )
                            .clicked()
                        {
                            if open {
                                tab.expanded.remove(&index);
                            } else {
                                tab.expanded.insert(index);
                            }
                            tab.cache.rows_dirty = true;
                        }
                    } else {
                        ui.add_space(26.0);
                    }
                    ui.label(
                        RichText::new(&node.key)
                            .monospace()
                            .color(Color32::from_rgb(132, 197, 225)),
                    );
                    let color = match node.kind {
                        NodeKind::String => Color32::from_rgb(162, 202, 137),
                        NodeKind::Number => Color32::from_rgb(223, 178, 117),
                        NodeKind::Boolean => Color32::from_rgb(192, 155, 218),
                        _ => ui.visuals().text_color(),
                    };
                    let value = truncate(&node.value, 500);
                    let response = ui.add(
                        egui::Label::new(RichText::new(value).monospace().color(color)).truncate(),
                    );
                    response.context_menu(|ui| {
                        if ui.button("Copy value").clicked() {
                            ui.ctx().copy_text(node.value.clone());
                            ui.close();
                        }
                        if ui.button("Copy key").clicked() {
                            ui.ctx().copy_text(node.key.clone());
                            ui.close();
                        }
                    });
                });
            }
        });
}

fn truncate(value: &str, limit: usize) -> String {
    let mut chars = value.chars();
    let text: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        format!("{text}…")
    } else {
        text
    }
}

fn csv(ui: &mut egui::Ui, tab: &mut Tab) {
    let Some(table) = &tab.cache.csv else {
        ui.label("No data");
        return;
    };
    if table.rows.is_empty() {
        ui.label("No data");
        return;
    }
    let widths_id = egui::Id::new(("csv_widths", tab.id, tab.delimiter));
    let mut widths = ui
        .ctx()
        .data_mut(|d| d.get_temp::<Vec<f32>>(widths_id))
        .unwrap_or_default();
    if widths.len() != table.columns {
        widths = (0..table.columns)
            .map(|column| {
                let length = table
                    .rows
                    .iter()
                    .take(100)
                    .filter_map(|row| row.get(column))
                    .map(|cell| cell.chars().take(48).count())
                    .max()
                    .unwrap_or(0);
                (length as f32 * 8.0 + 24.0).clamp(80.0, 400.0)
            })
            .collect();
    }
    let selection_before = tab.selection;
    let mut offsets = Vec::with_capacity(widths.len() + 1);
    offsets.push(48.0);
    for &width in &widths {
        offsets.push(offsets.last().copied().unwrap_or(48.0) + width);
    }
    let total_width = offsets.last().copied().unwrap_or(48.0);
    let needle = tab.query.to_lowercase();
    egui::ScrollArea::both()
        .id_salt(("csv", tab.id))
        .auto_shrink([false, false])
        .show_viewport(ui, |ui, viewport| {
            let (response, painter) = ui.allocate_painter(
                egui::vec2(total_width, (table.rows.len() + 1) as f32 * ROW_HEIGHT),
                egui::Sense::hover(),
            );
            let origin = response.rect.min;
            let first_row = (viewport.min.y / ROW_HEIGHT).floor().max(0.0) as usize;
            let last_row =
                ((viewport.max.y / ROW_HEIGHT).ceil() as usize + 1).min(table.rows.len() + 1);
            let first_column = offsets
                .partition_point(|x| *x < viewport.min.x)
                .saturating_sub(1)
                .min(table.columns);
            let last_column = offsets
                .partition_point(|x| *x < viewport.max.x)
                .min(table.columns);
            for row in first_row..last_row {
                let y = origin.y + row as f32 * ROW_HEIGHT;
                if origin.x + 48.0 >= ui.clip_rect().left() {
                    painter.text(
                        egui::pos2(origin.x + 7.0, y + 6.0),
                        egui::Align2::LEFT_TOP,
                        if row == 0 {
                            String::new()
                        } else {
                            row.to_string()
                        },
                        FontId::monospace(13.0),
                        Color32::GRAY,
                    );
                }
                for column in first_column..last_column {
                    let rect = egui::Rect::from_min_size(
                        egui::pos2(origin.x + offsets[column], y),
                        egui::vec2(widths[column], ROW_HEIGHT),
                    );
                    let cell = if row == 0 {
                        formats::column_label(column)
                    } else {
                        table.rows[row - 1].get(column).cloned().unwrap_or_default()
                    };
                    let selected =
                        row > 0 && tab.selection.is_some_and(|s| s.contains(row - 1, column));
                    let matching = !needle.is_empty() && cell.to_lowercase().contains(&needle);
                    let fill = if selected {
                        ui.visuals().selection.bg_fill
                    } else if matching {
                        Color32::from_rgb(93, 76, 29)
                    } else if row == 0 || row % 2 == 0 {
                        ui.visuals().faint_bg_color
                    } else {
                        Color32::TRANSPARENT
                    };
                    painter.rect_filled(rect, 0.0, fill);
                    painter.line_segment(
                        [rect.right_top(), rect.right_bottom()],
                        egui::Stroke::new(
                            1.0_f32,
                            ui.visuals().widgets.noninteractive.bg_stroke.color,
                        ),
                    );
                    painter.with_clip_rect(rect.intersect(ui.clip_rect())).text(
                        rect.min + egui::vec2(8.0, 6.0),
                        egui::Align2::LEFT_TOP,
                        truncate(&cell.replace(['\r', '\n'], " ↵ "), 500),
                        FontId::monospace(13.0),
                        ui.visuals().text_color(),
                    );
                    let interaction = ui.interact(
                        rect,
                        ui.id().with((row, column)),
                        egui::Sense::click_and_drag(),
                    );
                    if interaction.clicked() || interaction.drag_started() {
                        let focus = Cell {
                            row: row.saturating_sub(1),
                            column,
                        };
                        let anchor = if ui.input(|i| i.modifiers.shift) {
                            tab.selection.map_or(focus, |s| s.anchor)
                        } else {
                            focus
                        };
                        tab.selection = Some(if row == 0 {
                            Selection {
                                anchor: Cell { row: 0, column },
                                focus: Cell {
                                    row: table.rows.len() - 1,
                                    column,
                                },
                            }
                        } else {
                            Selection { anchor, focus }
                        });
                    }
                    if row > 0
                        && ui.input(|i| i.pointer.primary_down())
                        && let Some(position) = ui.input(|i| i.pointer.hover_pos())
                        && rect.contains(position)
                        && let Some(selection) = &mut tab.selection
                    {
                        selection.focus = Cell {
                            row: row - 1,
                            column,
                        };
                    }
                    if row == 0 {
                        let edge = egui::Rect::from_min_max(
                            rect.right_top() - egui::vec2(4.0, 0.0),
                            rect.right_bottom() + egui::vec2(4.0, 0.0),
                        );
                        let resize = ui
                            .interact(edge, ui.id().with(("resize", column)), egui::Sense::drag())
                            .on_hover_cursor(egui::CursorIcon::ResizeHorizontal);
                        if resize.dragged() {
                            widths[column] = (widths[column] + ui.input(|i| i.pointer.delta().x))
                                .clamp(50.0, 2000.0);
                        }
                    }
                    interaction.context_menu(|ui| {
                        if ui.button("Copy").clicked() {
                            if let Some(selection) = tab.selection {
                                ui.ctx().copy_text(formats::copy_cells(table, selection));
                            }
                            ui.close();
                        }
                    });
                }
            }
        });
    if tab.selection != selection_before {
        ui.ctx().request_repaint();
    }
    ui.ctx().data_mut(|d| d.insert_temp(widths_id, widths));
    if !ui.ctx().wants_keyboard_input()
        && ui.input_mut(|i| {
            i.consume_shortcut(&egui::KeyboardShortcut::new(
                egui::Modifiers::COMMAND,
                egui::Key::C,
            ))
        })
        && let Some(selection) = tab.selection
    {
        ui.ctx().copy_text(formats::copy_cells(table, selection));
    }
}

fn source(ui: &mut egui::Ui, tab: &Tab) {
    egui::ScrollArea::both()
        .id_salt(("source", tab.id))
        .auto_shrink([false, false])
        .show(ui, |ui| {
            let job = highlighted(
                ui,
                &tab.content,
                tab.format,
                &tab.cache.matches,
                tab.active_match,
            );
            ui.add(
                egui::Label::new(job)
                    .selectable(true)
                    .wrap_mode(egui::TextWrapMode::Extend),
            );
        });
}

pub fn editor(ui: &mut egui::Ui, tab: &mut Tab) {
    ui.horizontal(|ui| {
        ui.strong("Editor");
        ui.label(tab.format.name());
    });
    ui.separator();
    let editor_id = egui::Id::new(("editor", tab.id));
    let jump = tab
        .jump_to_match
        .then(|| tab.cache.matches.get(tab.active_match).cloned())
        .flatten();
    if let Some(range) = &jump {
        let mut state = egui::TextEdit::load_state(ui.ctx(), editor_id).unwrap_or_default();
        state
            .cursor
            .set_char_range(Some(egui::text::CCursorRange::two(
                egui::text::CCursor::new(tab.content[..range.start].chars().count()),
                egui::text::CCursor::new(tab.content[..range.end].chars().count()),
            )));
        state.store(ui.ctx(), editor_id);
    }
    let pasted = ui.input(|i| i.events.iter().any(|e| matches!(e, egui::Event::Paste(_))));
    let format = tab.format;
    let matches = &tab.cache.matches;
    let active_match = tab.active_match;
    let mut layouter = |ui: &egui::Ui, text: &dyn egui::TextBuffer, _width| {
        let job = highlighted(ui, text.as_str(), format, matches, active_match);
        ui.fonts_mut(|fonts| fonts.layout_job(job))
    };
    let changed = egui::ScrollArea::both()
        .id_salt(("editor_scroll", tab.id))
        .auto_shrink([false, false])
        .show(ui, |ui| {
            let output = egui::TextEdit::multiline(&mut tab.content)
                .id(editor_id)
                .code_editor()
                .font(FontId::monospace(14.0))
                .desired_width(f32::INFINITY)
                .desired_rows(30)
                .layouter(&mut layouter)
                .show(ui);
            if jump.is_some() {
                output.response.request_focus();
                if let Some(range) = output.cursor_range {
                    let rect = output
                        .galley
                        .pos_from_cursor(range.primary)
                        .translate(output.galley_pos.to_vec2());
                    ui.scroll_to_rect(rect, Some(egui::Align::Center));
                }
            }
            output.response.changed()
        })
        .inner;
    tab.jump_to_match = false;
    if changed {
        tab.changed(pasted);
    }
}

fn highlighted(
    ui: &egui::Ui,
    text: &str,
    format: Format,
    matches: &[std::ops::Range<usize>],
    active: usize,
) -> egui::text::LayoutJob {
    let mut job = if format == Format::Text {
        egui::text::LayoutJob::simple(
            text.to_owned(),
            FontId::monospace(14.0),
            ui.visuals().text_color(),
            f32::INFINITY,
        )
    } else {
        let theme = egui_extras::syntax_highlighting::CodeTheme::from_style(ui.style());
        egui_extras::syntax_highlighting::highlight(
            ui.ctx(),
            ui.style(),
            &theme,
            text,
            format.extension(),
        )
    };
    job.wrap.max_width = f32::INFINITY;
    if matches.is_empty() {
        return job;
    }
    let mut sections = Vec::new();
    let mut match_index = 0;
    for section in &job.sections {
        let mut cursor = section.byte_range.start;
        while cursor < section.byte_range.end {
            while match_index < matches.len() && matches[match_index].end <= cursor {
                match_index += 1;
            }
            let hit = matches
                .get(match_index)
                .filter(|range| range.start < section.byte_range.end);
            let mut part = section.clone();
            part.byte_range.start = cursor;
            if let Some(range) = hit {
                if cursor < range.start {
                    part.byte_range.end = range.start;
                } else {
                    part.byte_range.end = range.end.min(section.byte_range.end);
                    part.format.background = if match_index == active {
                        Color32::from_rgb(173, 111, 29)
                    } else {
                        Color32::from_rgb(98, 83, 26)
                    };
                }
            }
            cursor = part.byte_range.end;
            sections.push(part);
        }
    }
    job.sections = sections;
    job
}
