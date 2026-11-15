use eframe::egui::{self, Align2, Color32, FontId, Pos2, Rect, Response, Stroke, Vec2};

pub const CANVAS: Color32 = Color32::BLACK;
pub const HEADER: Color32 = Color32::from_rgb(16, 18, 22);
pub const BAR: Color32 = Color32::from_rgb(13, 15, 18);
pub const CONTROL: Color32 = Color32::from_rgb(25, 28, 34);
pub const BORDER: Color32 = Color32::from_rgb(38, 42, 51);
pub const DIVIDER: Color32 = Color32::from_rgb(31, 35, 43);
pub const ACTIVE_TAB: Color32 = Color32::from_rgb(20, 23, 29);
pub const ACCENT: Color32 = Color32::from_rgb(56, 189, 248);
pub const PRIMARY: Color32 = Color32::from_rgb(2, 132, 199);
pub const TEXT: Color32 = Color32::from_rgb(243, 244, 246);
pub const MUTED: Color32 = Color32::from_rgb(156, 163, 175);
pub const SECONDARY: Color32 = Color32::from_rgb(107, 114, 128);
pub const LINE_NUMBER: Color32 = Color32::from_rgb(75, 85, 99);
pub const GREEN: Color32 = Color32::from_rgb(34, 197, 94);
pub const PANE_HEADER_HEIGHT: f32 = 28.0;
pub const CODE_LINE_HEIGHT: f32 = 22.0;

pub fn apply(ctx: &egui::Context, dark: bool) {
    ctx.set_theme(if dark {
        egui::ThemePreference::Dark
    } else {
        egui::ThemePreference::Light
    });
    let mut visuals = if dark {
        egui::Visuals::dark()
    } else {
        egui::Visuals::light()
    };
    if dark {
        visuals.extreme_bg_color = CANVAS;
        visuals.panel_fill = BAR;
        visuals.window_fill = HEADER;
        visuals.faint_bg_color = BAR;
        visuals.override_text_color = Some(TEXT);
        visuals.selection.bg_fill = Color32::from_rgb(15, 57, 77);
        visuals.selection.stroke = Stroke::new(1.0_f32, ACCENT);
        visuals.widgets.noninteractive.bg_stroke = Stroke::NONE;
        visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, MUTED);
        for widget in [
            &mut visuals.widgets.inactive,
            &mut visuals.widgets.hovered,
            &mut visuals.widgets.active,
            &mut visuals.widgets.open,
        ] {
            widget.bg_fill = CONTROL;
            widget.weak_bg_fill = CONTROL;
            widget.bg_stroke = Stroke::new(1.0_f32, BORDER);
            widget.fg_stroke = Stroke::new(1.0_f32, TEXT);
            widget.corner_radius = egui::CornerRadius::same(6);
        }
        visuals.widgets.hovered.bg_fill = Color32::from_rgb(32, 37, 46);
        visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, SECONDARY);
        visuals.widgets.active.bg_stroke = Stroke::new(1.0_f32, ACCENT);
        visuals.text_cursor.stroke = Stroke::new(1.5_f32, ACCENT);
    }
    ctx.set_visuals(visuals);
    ctx.style_mut(|style| {
        style.spacing.item_spacing = egui::vec2(8.0, 6.0);
        style.spacing.button_padding = egui::vec2(10.0, 5.0);
        style.spacing.interact_size.y = 26.0;
        style.spacing.scroll.bar_width = 6.0;
        for text_style in [
            egui::TextStyle::Body,
            egui::TextStyle::Button,
            egui::TextStyle::Monospace,
        ] {
            if let Some(font) = style.text_styles.get_mut(&text_style) {
                font.size = 13.0;
            }
        }
    });
}

pub fn color(ctx: &egui::Context, value: Color32) -> Color32 {
    if ctx.style().visuals.dark_mode {
        return value;
    }
    match value {
        CANVAS | ACTIVE_TAB => Color32::WHITE,
        HEADER => Color32::from_rgb(243, 244, 246),
        BAR => Color32::from_rgb(248, 250, 252),
        CONTROL => Color32::from_rgb(229, 231, 235),
        BORDER => Color32::from_rgb(203, 213, 225),
        DIVIDER => Color32::from_rgb(226, 232, 240),
        TEXT => Color32::from_rgb(17, 24, 39),
        MUTED => Color32::from_rgb(71, 85, 105),
        SECONDARY => Color32::from_rgb(100, 116, 139),
        LINE_NUMBER => Color32::from_rgb(148, 163, 184),
        _ => value,
    }
}

pub fn frame(fill: Color32) -> egui::Frame {
    egui::Frame::new().fill(fill).inner_margin(0)
}

pub fn bottom_border(ui: &egui::Ui, rect: Rect) {
    ui.painter().hline(
        rect.x_range(),
        rect.bottom() - 0.5,
        Stroke::new(1.0_f32, color(ui.ctx(), DIVIDER)),
    );
}

pub fn logo(ui: &mut egui::Ui) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(28.0, 28.0), egui::Sense::hover());
    ui.painter().rect_filled(rect, 7, ACCENT);
    let stroke = Stroke::new(1.8_f32, HEADER);
    let center = rect.center();
    for direction in [-1.0, 1.0] {
        ui.painter().line(
            vec![
                center + egui::vec2(direction * 3.0, -5.0),
                center + egui::vec2(direction * 7.0, 0.0),
                center + egui::vec2(direction * 3.0, 5.0),
            ],
            stroke,
        );
    }
}

#[derive(Clone, Copy)]
pub enum Icon {
    Folder,
    Save,
    Search,
    Split,
    Previous,
    Next,
}

pub fn paint_icon(ui: &egui::Ui, center: Pos2, icon: Icon, color: Color32) {
    let stroke = Stroke::new(1.4_f32, color);
    let point = |x, y| center + egui::vec2(x, y);
    match icon {
        Icon::Folder => {
            ui.painter().line(
                vec![
                    point(-7.0, -4.0),
                    point(-2.0, -4.0),
                    point(0.0, -2.0),
                    point(7.0, -2.0),
                    point(7.0, 6.0),
                    point(-7.0, 6.0),
                    point(-7.0, -4.0),
                ],
                stroke,
            );
            ui.painter()
                .line_segment([point(-6.0, -1.0), point(6.0, -1.0)], stroke);
        }
        Icon::Save => {
            ui.painter().line(
                vec![
                    point(-6.0, -7.0),
                    point(3.0, -7.0),
                    point(7.0, -3.0),
                    point(7.0, 7.0),
                    point(-6.0, 7.0),
                    point(-6.0, -7.0),
                ],
                stroke,
            );
            ui.painter().rect_stroke(
                Rect::from_min_max(point(-3.0, 1.0), point(4.0, 7.0)),
                0,
                stroke,
                egui::StrokeKind::Inside,
            );
            ui.painter().line(
                vec![
                    point(-3.0, -7.0),
                    point(-3.0, -2.0),
                    point(3.0, -2.0),
                    point(3.0, -7.0),
                ],
                stroke,
            );
        }
        Icon::Search => {
            ui.painter().circle_stroke(point(-1.5, -1.5), 5.0, stroke);
            ui.painter()
                .line_segment([point(2.5, 2.5), point(7.0, 7.0)], stroke);
        }
        Icon::Split => {
            let rect = Rect::from_center_size(center, egui::vec2(15.0, 13.0));
            ui.painter()
                .rect_stroke(rect, 2, stroke, egui::StrokeKind::Inside);
            ui.painter().vline(center.x, rect.y_range(), stroke);
        }
        Icon::Previous | Icon::Next => {
            let direction = if matches!(icon, Icon::Previous) {
                -1.0
            } else {
                1.0
            };
            ui.painter().line(
                vec![
                    point(-3.0 * direction, -4.0),
                    point(2.0 * direction, 0.0),
                    point(-3.0 * direction, 4.0),
                ],
                stroke,
            );
        }
    }
}

pub fn action(
    ui: &mut egui::Ui,
    label: &str,
    icon: Option<Icon>,
    badge: Option<&str>,
    primary: bool,
) -> Response {
    let label_text = egui::RichText::new(label).size(13.0).color(if primary {
        TEXT
    } else {
        color(ui.ctx(), TEXT)
    });
    let label_text = if primary {
        label_text.strong()
    } else {
        label_text
    };
    let text = egui::WidgetText::from(label_text).into_galley(
        ui,
        Some(egui::TextWrapMode::Extend),
        f32::INFINITY,
        egui::TextStyle::Button,
    );
    let icon_width = if icon.is_some() { 24.0 } else { 0.0 };
    let badge_width = if badge.is_some() { 52.0 } else { 0.0 };
    let size = Vec2::new(text.size().x + icon_width + badge_width + 22.0, 32.0);
    let (rect, response) = ui.allocate_exact_size(size, egui::Sense::click());
    response.widget_info(|| {
        egui::WidgetInfo::labeled(egui::WidgetType::Button, ui.is_enabled(), label)
    });
    let fill = if primary {
        color(ui.ctx(), PRIMARY)
    } else if response.hovered() {
        color(ui.ctx(), ACTIVE_TAB)
    } else {
        color(ui.ctx(), CONTROL)
    };
    let stroke = if primary {
        Stroke::NONE
    } else {
        Stroke::new(1.0_f32, color(ui.ctx(), BORDER))
    };
    ui.painter()
        .rect(rect, 6, fill, stroke, egui::StrokeKind::Inside);
    let mut x = rect.left() + 11.0;
    if let Some(icon) = icon {
        paint_icon(
            ui,
            egui::pos2(x + 7.0, rect.center().y),
            icon,
            color(ui.ctx(), MUTED),
        );
        x += icon_width;
    }
    ui.painter().galley(
        egui::pos2(x, rect.center().y - text.size().y / 2.0),
        text,
        color(ui.ctx(), TEXT),
    );
    if let Some(badge) = badge {
        let badge_rect = Rect::from_center_size(
            egui::pos2(rect.right() - 29.0, rect.center().y),
            egui::vec2(44.0, 19.0),
        );
        ui.painter()
            .rect_filled(badge_rect, 4, color(ui.ctx(), BAR));
        ui.painter().text(
            badge_rect.center(),
            Align2::CENTER_CENTER,
            badge,
            FontId::proportional(10.0),
            color(ui.ctx(), SECONDARY),
        );
    }
    response
}

pub fn icon_button(ui: &mut egui::Ui, label: &str, icon: Icon) -> Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(26.0, 28.0), egui::Sense::click());
    response.widget_info(|| {
        egui::WidgetInfo::labeled(egui::WidgetType::Button, ui.is_enabled(), label)
    });
    if response.hovered() {
        ui.painter().rect_filled(rect, 5, color(ui.ctx(), CONTROL));
    }
    paint_icon(ui, rect.center(), icon, color(ui.ctx(), MUTED));
    response.on_hover_text(label)
}

pub fn pill(ui: &mut egui::Ui, label: &str) -> Response {
    ui.scope(|ui| {
        ui.spacing_mut().interact_size.y = 19.0;
        ui.spacing_mut().button_padding.y = 2.0;
        ui.add(
            egui::Button::new(
                egui::RichText::new(label)
                    .size(10.0)
                    .color(color(ui.ctx(), MUTED)),
            )
            .fill(color(ui.ctx(), CONTROL))
            .stroke(Stroke::new(1.0_f32, color(ui.ctx(), BORDER)))
            .corner_radius(4)
            .min_size(egui::vec2(0.0, 19.0)),
        )
    })
    .inner
}
