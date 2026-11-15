use eframe::egui;
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::mpsc::{self, Receiver, Sender},
};

pub struct SaveRequest {
    pub id: u64,
    pub name: String,
    pub content: String,
    #[cfg(not(target_arch = "wasm32"))]
    pub path: Option<PathBuf>,
}

pub enum FileMessage {
    Opened {
        name: String,
        content: String,
        path: Option<PathBuf>,
    },
    Saved {
        request: SaveRequest,
        name: String,
        path: Option<PathBuf>,
    },
    #[cfg(not(target_arch = "wasm32"))]
    Cancelled(u64),
    Failed {
        id: Option<u64>,
        error: String,
    },
}

pub struct FileIo {
    sender: Sender<FileMessage>,
    pub receiver: Receiver<FileMessage>,
    pub saving: HashSet<u64>,
    #[cfg(target_arch = "wasm32")]
    picker: browser::Picker,
}

impl FileIo {
    #[cfg(target_arch = "wasm32")]
    pub fn persist(&self, snapshot: String) {
        let sender = self.sender.clone();
        wasm_bindgen_futures::spawn_local(async move {
            if let Err(error) = browser::save_workspace(snapshot).await {
                let _ = sender.send(FileMessage::Failed {
                    id: None,
                    error: format!("Draft save failed: {error:?}"),
                });
            }
        });
    }

    pub fn new(ctx: &egui::Context) -> Result<Self, String> {
        let (sender, receiver) = mpsc::channel();
        #[cfg(not(target_arch = "wasm32"))]
        let _ = ctx;
        Ok(Self {
            #[cfg(target_arch = "wasm32")]
            picker: browser::Picker::new(sender.clone(), ctx.clone())?,
            sender,
            receiver,
            saving: HashSet::new(),
        })
    }

    pub fn open(&self, ctx: &egui::Context) {
        #[cfg(not(target_arch = "wasm32"))]
        {
            let sender = self.sender.clone();
            let ctx = ctx.clone();
            std::thread::spawn(move || {
                if let Some(paths) = rfd::FileDialog::new()
                    .add_filter(
                        "Documents",
                        &[
                            "json", "json5", "jsonl", "xml", "yaml", "yml", "toml", "md",
                            "markdown", "csv", "sql", "txt",
                        ],
                    )
                    .pick_files()
                {
                    for path in paths {
                        load_file(&sender, path);
                    }
                    ctx.request_repaint();
                }
            });
        }
        #[cfg(target_arch = "wasm32")]
        {
            let _ = ctx;
            self.picker.open();
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn load_paths(&self, paths: Vec<PathBuf>, ctx: &egui::Context) {
        let sender = self.sender.clone();
        let ctx = ctx.clone();
        std::thread::spawn(move || {
            for path in paths {
                load_file(&sender, path);
            }
            ctx.request_repaint();
        });
    }

    pub fn open_bytes(&self, name: String, bytes: &[u8]) {
        let message = match std::str::from_utf8(bytes) {
            Ok(content) => FileMessage::Opened {
                name,
                content: content.to_owned(),
                path: None,
            },
            Err(error) => FileMessage::Failed {
                id: None,
                error: format!("{name}: invalid UTF-8: {error}"),
            },
        };
        let _ = self.sender.send(message);
    }

    pub fn save(&mut self, request: SaveRequest, ctx: &egui::Context) {
        if !self.saving.insert(request.id) {
            return;
        }
        let sender = self.sender.clone();
        let ctx = ctx.clone();
        #[cfg(not(target_arch = "wasm32"))]
        std::thread::spawn(move || {
            let existing = request.path.clone();
            let destination = existing.or_else(|| {
                rfd::FileDialog::new()
                    .set_file_name(&request.name)
                    .save_file()
            });
            let message = if let Some(path) = destination {
                match std::fs::write(&path, request.content.as_bytes()) {
                    Ok(()) => {
                        let name = path
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_else(|| request.name.clone());
                        FileMessage::Saved {
                            request,
                            name,
                            path: Some(path),
                        }
                    }
                    Err(error) => FileMessage::Failed {
                        id: Some(request.id),
                        error: format!("Save failed: {error}"),
                    },
                }
            } else {
                FileMessage::Cancelled(request.id)
            };
            // A disconnected receiver means the application has closed.
            let _ = sender.send(message);
            ctx.request_repaint();
        });
        #[cfg(target_arch = "wasm32")]
        {
            let result = browser::download(&request.name, request.content.as_bytes());
            let message = match result {
                Ok(()) => FileMessage::Saved {
                    name: request.name.clone(),
                    request,
                    path: None,
                },
                Err(error) => FileMessage::Failed {
                    id: Some(request.id),
                    error,
                },
            };
            let _ = sender.send(message);
            ctx.request_repaint();
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn load_file(sender: &Sender<FileMessage>, path: PathBuf) {
    let message = match std::fs::read_to_string(&path) {
        Ok(content) => FileMessage::Opened {
            name: path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "document.txt".into()),
            content,
            path: Some(path),
        },
        Err(error) => FileMessage::Failed {
            id: None,
            error: format!("{}: {error}", path.display()),
        },
    };
    let _ = sender.send(message);
}

#[cfg(target_arch = "wasm32")]
mod browser {
    use super::*;
    use wasm_bindgen::{JsCast, JsValue, closure::Closure};

    #[wasm_bindgen::prelude::wasm_bindgen(module = "/web-bridge.js")]
    extern "C" {
        #[wasm_bindgen(catch, js_name = saveWorkspace)]
        pub async fn save_workspace(snapshot: String) -> Result<JsValue, JsValue>;
    }

    fn js_error(error: JsValue) -> String {
        format!("File operation failed: {error:?}")
    }

    pub struct Picker {
        input: web_sys::HtmlInputElement,
        changed: Closure<dyn FnMut()>,
    }

    impl Picker {
        pub fn new(sender: Sender<FileMessage>, ctx: egui::Context) -> Result<Self, String> {
            let document = web_sys::window()
                .and_then(|w| w.document())
                .ok_or("No document")?;
            let input: web_sys::HtmlInputElement = document
                .create_element("input")
                .map_err(js_error)?
                .dyn_into()
                .map_err(|_| "Invalid file input element")?;
            input.set_type("file");
            input.set_multiple(true);
            input.set_hidden(true);
            document
                .body()
                .ok_or("No document body")?
                .append_child(&input)
                .map_err(js_error)?;
            let picker_input = input.clone();
            let changed = Closure::<dyn FnMut()>::new(move || {
                let Some(files) = picker_input.files() else {
                    return;
                };
                let sender = sender.clone();
                let ctx = ctx.clone();
                wasm_bindgen_futures::spawn_local(async move {
                    for index in 0..files.length() {
                        let Some(file) = files.item(index) else {
                            continue;
                        };
                        let name = file.name();
                        let message =
                            match wasm_bindgen_futures::JsFuture::from(file.array_buffer()).await {
                                Ok(buffer) => {
                                    let bytes = js_sys::Uint8Array::new(&buffer).to_vec();
                                    match String::from_utf8(bytes) {
                                        Ok(content) => FileMessage::Opened {
                                            name,
                                            content,
                                            path: None,
                                        },
                                        Err(error) => FileMessage::Failed {
                                            id: None,
                                            error: format!("{name}: {error}"),
                                        },
                                    }
                                }
                                Err(error) => FileMessage::Failed {
                                    id: None,
                                    error: js_error(error),
                                },
                            };
                        let _ = sender.send(message);
                    }
                    ctx.request_repaint();
                });
            });
            input.set_onchange(Some(changed.as_ref().unchecked_ref()));
            Ok(Self { input, changed })
        }

        pub fn open(&self) {
            self.input.set_value("");
            self.input.click();
        }
    }

    impl Drop for Picker {
        fn drop(&mut self) {
            self.input.set_onchange(None);
            self.input.remove();
            let _ = &self.changed;
        }
    }

    pub fn download(name: &str, content: &[u8]) -> Result<(), String> {
        let document = web_sys::window()
            .and_then(|w| w.document())
            .ok_or("No document")?;
        let bytes = js_sys::Uint8Array::from(content);
        let parts = js_sys::Array::new();
        parts.push(&bytes);
        let blob = web_sys::Blob::new_with_u8_array_sequence(&parts).map_err(js_error)?;
        let url = web_sys::Url::create_object_url_with_blob(&blob).map_err(js_error)?;
        let result = (|| {
            let link: web_sys::HtmlElement = document
                .create_element("a")
                .map_err(js_error)?
                .dyn_into()
                .map_err(|_| "Invalid download element")?;
            link.set_attribute("href", &url).map_err(js_error)?;
            link.set_attribute("download", name).map_err(js_error)?;
            document
                .body()
                .ok_or("No document body")?
                .append_child(&link)
                .map_err(js_error)?;
            link.click();
            link.remove();
            Ok(())
        })();
        web_sys::Url::revoke_object_url(&url).map_err(js_error)?;
        result
    }
}
