mod app;
pub mod formats;
mod platform;
mod preview;
mod theme;
pub mod workspace;

pub use app::ViewerApp;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub async fn start(
    canvas: web_sys::HtmlCanvasElement,
    snapshot: Option<String>,
) -> Result<(), wasm_bindgen::JsValue> {
    eframe::WebRunner::new()
        .start(
            canvas,
            eframe::WebOptions::default(),
            Box::new(move |cc| Ok(Box::new(ViewerApp::from_snapshot(cc, snapshot)))),
        )
        .await
}
