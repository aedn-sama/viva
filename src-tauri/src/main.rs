#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod edits;
mod model;
mod query;
mod spans;

use model::{CsvIndex, Format, Result, Tree};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Instant,
};
use tauri::{async_runtime::spawn_blocking, State};

enum View {
    Tree(Tree),
    Csv(Arc<CsvIndex>),
    Markdown(Arc<Vec<model::MarkdownPage>>),
    Text,
}

struct Document {
    revision: u32,
    source: Arc<str>,
    format: Format,
    lines: Arc<Vec<usize>>,
    utf16: Vec<usize>,
    view: View,
}

#[derive(Default)]
struct Workspace {
    documents: HashMap<u32, Document>,
    jobs: HashMap<u32, (u32, Arc<AtomicBool>)>,
    diffs: HashMap<u32, Arc<query::Diff>>,
    searches: HashMap<u32, SearchJob>,
}

struct SearchJob {
    token: u32,
    cancel: Arc<AtomicBool>,
    index: Option<Arc<query::SearchIndex>>,
}

#[derive(Default)]
struct Shared(Arc<Mutex<Workspace>>);

fn lock(workspace: &Mutex<Workspace>) -> Result<MutexGuard<'_, Workspace>> {
    workspace.lock().map_err(|e| e.to_string())
}

async fn worker<T: Send + 'static>(job: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    spawn_blocking(job).await.map_err(|e| e.to_string())?
}

#[derive(Clone, Copy, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Encoding {
    #[default]
    Utf8,
    Utf16Le,
    Utf16Be,
}

#[derive(Serialize)]
struct Loaded {
    path: PathBuf,
    name: String,
    source: String,
    encoding: Encoding,
}

#[tauri::command]
async fn read_file(path: PathBuf) -> Result<Loaded> {
    worker(move || {
        let bytes = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let (source, encoding) = if let Some(data) = bytes
            .strip_prefix(&[0xff, 0xfe])
            .or_else(|| bytes.strip_prefix(&[0xfe, 0xff]))
        {
            if data.len() % 2 != 0 {
                return Err("Incomplete UTF-16 code unit".into());
            }
            let little = bytes.starts_with(&[0xff, 0xfe]);
            let units: Vec<_> = data
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(|p| {
                    if little {
                        u16::from_le_bytes(p)
                    } else {
                        u16::from_be_bytes(p)
                    }
                })
                .collect();
            let text = String::from_utf16(&units).map_err(|e| e.to_string())?;
            (
                text,
                if little {
                    Encoding::Utf16Le
                } else {
                    Encoding::Utf16Be
                },
            )
        } else {
            (
                String::from_utf8(bytes).map_err(|e| format!("{}: {e}", path.display()))?,
                Encoding::Utf8,
            )
        };
        let name = path
            .file_name()
            .ok_or("File path has no name")?
            .to_string_lossy()
            .into_owned();
        Ok(Loaded {
            path,
            name,
            source,
            encoding,
        })
    })
    .await
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path.parent().ok_or("Missing destination directory")?;
    let mut temporary = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    temporary.write_all(bytes).map_err(|e| e.to_string())?;
    temporary
        .persist(path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(())
}

#[tauri::command]
async fn write_file(path: PathBuf, source: String, encoding: Option<Encoding>) -> Result<()> {
    worker(move || match encoding.unwrap_or_default() {
        Encoding::Utf8 => write_atomic(&path, source.as_bytes()),
        encoding => {
            let little = matches!(encoding, Encoding::Utf16Le);
            let mut bytes = if little {
                vec![0xff, 0xfe]
            } else {
                vec![0xfe, 0xff]
            };
            for unit in source.encode_utf16() {
                bytes.extend(if little {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
            write_atomic(&path, &bytes)
        }
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Metadata {
    format: Format,
    units: usize,
    columns: usize,
    delimiter: Option<char>,
    bytes: usize,
    elapsed: f64,
    error: Option<String>,
}

#[tauri::command]
fn invalidate(state: State<'_, Shared>, id: u32, revision: u32) -> Result<()> {
    let mut shared = lock(&state.0)?;
    if let Some((latest, cancel)) = shared.jobs.get(&id) {
        if *latest >= revision {
            return Ok(());
        }
        cancel.store(true, Ordering::Relaxed);
    }
    shared
        .jobs
        .insert(id, (revision, Arc::new(AtomicBool::new(false))));
    if let Some(search) = shared.searches.remove(&id) {
        search.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
fn release(state: State<'_, Shared>, id: u32) -> Result<()> {
    let mut shared = lock(&state.0)?;
    if let Some((_, cancel)) = shared.jobs.remove(&id) {
        cancel.store(true, Ordering::Relaxed);
    }
    shared.documents.remove(&id);
    shared.diffs.remove(&id);
    if let Some(search) = shared.searches.remove(&id) {
        search.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
async fn parse(
    state: State<'_, Shared>,
    id: u32,
    revision: u32,
    name: String,
    input: edits::Input,
    delimiter: Option<u8>,
    format_override: Option<Format>,
) -> Result<Metadata> {
    let shared = state.0.clone();
    let cancel = {
        let mut workspace = lock(&shared)?;
        if let Some((latest, previous)) = workspace.jobs.get(&id) {
            if *latest > revision {
                return Err("Cancelled".into());
            }
            previous.store(true, Ordering::Relaxed);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        workspace.jobs.insert(id, (revision, cancel.clone()));
        cancel
    };
    worker(move || {
        let start = Instant::now();
        let source: Arc<str> = match input {
            edits::Input::Full { text } => text.into(),
            edits::Input::Patch { base, edits } => {
                let (previous, lines) = {
                    let workspace = lock(&shared)?;
                    let doc = document(&workspace, id, base)?;
                    (doc.source.clone(), doc.lines.clone())
                };
                if edits.is_empty() {
                    previous
                } else {
                    edits::apply(&previous, &lines, edits, &cancel)?.into()
                }
            }
        };
        let format = format_override.unwrap_or_else(|| Format::detect(&name, &source));
        model::check(&cancel)?;
        let parsed = if source.trim().is_empty() {
            Ok(View::Text)
        } else {
            match format {
                Format::Json | Format::Json5 | Format::Jsonl | Format::Xml => {
                    Tree::build(&source, format, &cancel).map(View::Tree)
                }
                Format::Csv => CsvIndex::build(&source, delimiter, &cancel)
                    .map(|index| View::Csv(Arc::new(index))),
                Format::Md => {
                    model::markdown(&source, &cancel).map(|pages| View::Markdown(Arc::new(pages)))
                }
                _ => Ok(View::Text),
            }
        };
        let (view, error) = match parsed {
            Ok(view) => (view, None),
            Err(error) => (View::Text, Some(error)),
        };
        let (units, columns, delimiter) = match &view {
            View::Tree(tree) => (tree.len(), 0, None),
            View::Csv(csv) => (csv.rows.len(), csv.columns, Some(char::from(csv.delimiter))),
            _ => (
                memchr::memchr_iter(b'\n', source.as_bytes()).count() + 1,
                0,
                None,
            ),
        };
        let bytes = source.len();
        let lines = Arc::new(edits::line_starts(&source));
        let utf16 = if matches!(view, View::Tree(_)) {
            edits::utf16_checkpoints(&source)
        } else {
            Vec::new()
        };
        let mut workspace = lock(&shared)?;
        model::check(&cancel)?;
        let previous = workspace.documents.insert(
            id,
            Document {
                revision,
                source,
                format,
                lines,
                utf16,
                view,
            },
        );
        drop(workspace);
        drop(previous);
        Ok(Metadata {
            format,
            units,
            columns,
            delimiter,
            bytes,
            elapsed: start.elapsed().as_secs_f64() * 1000.0,
            error,
        })
    })
    .await
}

fn document(workspace: &Workspace, id: u32, revision: u32) -> Result<&Document> {
    workspace
        .documents
        .get(&id)
        .filter(|document| document.revision == revision)
        .ok_or("Document is being updated".into())
}

fn snapshot(shared: &Shared, id: u32, revision: u32) -> Result<(Arc<str>, Format)> {
    let workspace = lock(&shared.0)?;
    let document = document(&workspace, id, revision)?;
    Ok((document.source.clone(), document.format))
}

#[tauri::command]
fn tree_slice(
    state: State<'_, Shared>,
    id: u32,
    revision: u32,
    start: usize,
    count: usize,
) -> Result<serde_json::Value> {
    let workspace = lock(&state.0)?;
    let document = document(&workspace, id, revision)?;
    let View::Tree(tree) = &document.view else {
        return Err("No tree".into());
    };
    serde_json::to_value(tree.slice(start, count.min(256), |byte| {
        edits::utf16_at(&document.source, &document.utf16, byte)
    }))
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn tree_toggle(
    state: State<'_, Shared>,
    id: u32,
    revision: u32,
    index: usize,
) -> Result<usize> {
    let shared = state.0.clone();
    worker(move || {
        let mut workspace = lock(&shared)?;
        let document = workspace
            .documents
            .get_mut(&id)
            .filter(|doc| doc.revision == revision)
            .ok_or("Document is being updated")?;
        let View::Tree(tree) = &mut document.view else {
            return Err("No tree".into());
        };
        tree.toggle(index, &document.source)
    })
    .await
}

fn csv_snapshot(state: &Shared, id: u32, revision: u32) -> Result<(Arc<str>, Arc<CsvIndex>)> {
    let workspace = lock(&state.0)?;
    let document = document(&workspace, id, revision)?;
    let View::Csv(csv) = &document.view else {
        return Err("No CSV table".into());
    };
    Ok((document.source.clone(), csv.clone()))
}

#[tauri::command]
async fn csv_slice(
    state: State<'_, Shared>,
    id: u32,
    revision: u32,
    rows: [usize; 2],
    columns: [usize; 2],
) -> Result<Vec<Vec<String>>> {
    if rows[1]
        .saturating_sub(rows[0])
        .saturating_mul(columns[1].saturating_sub(columns[0]))
        > 4000
    {
        return Err("CSV viewport is too large".into());
    }
    let (source, csv) = csv_snapshot(&state, id, revision)?;
    worker(move || {
        if columns[0] > columns[1] || columns[1] > csv.columns {
            return Err("CSV column range is out of bounds".into());
        }
        csv.slice(&source, rows[0]..rows[1], columns[0]..columns[1])
    })
    .await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum CsvOutput {
    Html,
    Clipboard,
}

#[tauri::command]
async fn csv_export(
    state: State<'_, Shared>,
    id: u32,
    revision: u32,
    rows: [usize; 2],
    columns: [usize; 2],
    output: CsvOutput,
) -> Result<String> {
    let (source, csv) = csv_snapshot(&state, id, revision)?;
    worker(move || {
        let column_range = columns[0]..columns[1];
        if columns[0] > columns[1]
            || columns[1] > csv.columns
            || rows[0] > rows[1]
            || rows[1] > csv.rows.len()
        {
            return Err("CSV selection is out of bounds".into());
        }
        let html = matches!(output, CsvOutput::Html);
        let mut content = if html {
            String::from("<table class=\"export-csv\"><tbody>")
        } else {
            String::new()
        };
        for start in (rows[0]..rows[1]).step_by(256) {
            for row in csv.slice(
                &source,
                start..(start + 256).min(rows[1]),
                column_range.clone(),
            )? {
                if html {
                    content.push_str("<tr>");
                    for cell in row {
                        content.push_str("<td>");
                        content.push_str(&escape_html(&cell));
                        content.push_str("</td>");
                    }
                    content.push_str("</tr>");
                } else {
                    for (i, cell) in row.iter().enumerate() {
                        if i > 0 {
                            content.push('\t');
                        }
                        if cell.contains(['\t', '\r', '\n', '"']) {
                            content.push('"');
                            content.push_str(&cell.replace('"', "\"\""));
                            content.push('"');
                        } else {
                            content.push_str(cell);
                        }
                    }
                    content.push('\n');
                }
            }
        }
        if html {
            content.push_str("</tbody></table>");
            Ok(content)
        } else {
            content.pop();
            let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
            clipboard.set_text(content).map_err(|e| e.to_string())?;
            Ok(String::new())
        }
    })
    .await
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn markdown_snapshot(
    state: &Shared,
    id: u32,
    revision: u32,
) -> Result<Option<Arc<Vec<model::MarkdownPage>>>> {
    let shared = lock(&state.0)?;
    match &document(&shared, id, revision)?.view {
        View::Markdown(pages) => Ok(Some(pages.clone())),
        _ => Ok(None),
    }
}

#[tauri::command]
fn markdown_index(state: State<'_, Shared>, id: u32, revision: u32) -> Result<serde_json::Value> {
    markdown_snapshot(&state, id, revision)?.map_or_else(
        || Ok(serde_json::json!([])),
        |pages| serde_json::to_value(pages.as_ref()).map_err(|e| e.to_string()),
    )
}

#[tauri::command]
fn markdown_page(state: State<'_, Shared>, id: u32, revision: u32, index: usize) -> Result<String> {
    markdown_snapshot(&state, id, revision)?
        .and_then(|pages| pages.get(index).map(|page| page.html.clone()))
        .ok_or("Markdown page is out of bounds".into())
}

#[tauri::command]
async fn markdown_html(state: State<'_, Shared>, id: u32, revision: u32) -> Result<String> {
    let pages = markdown_snapshot(&state, id, revision)?;
    worker(move || {
        Ok(pages.map_or_else(String::new, |pages| {
            pages.iter().map(|page| page.html.as_str()).collect()
        }))
    })
    .await
}

#[derive(Serialize)]
struct SearchPage {
    count: usize,
    hits: Vec<query::Hit>,
}

#[tauri::command]
async fn search(
    state: State<'_, Shared>,
    id: u32,
    revision: u32,
    token: u32,
    mode: String,
    pattern: String,
) -> Result<SearchPage> {
    let (source, format) = snapshot(&state, id, revision)?;
    let shared = state.0.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut workspace = lock(&shared)?;
        if let Some(previous) = workspace.searches.get(&id) {
            if previous.token > token {
                return Err("Cancelled".into());
            }
            previous.cancel.store(true, Ordering::Relaxed);
        }
        workspace.searches.insert(
            id,
            SearchJob {
                token,
                cancel: cancel.clone(),
                index: None,
            },
        );
    }
    worker(move || {
        let index = query::search(source, format, &mode, &pattern, &cancel)?;
        let result = SearchPage {
            count: index.count,
            hits: index.page(0),
        };
        let mut workspace = lock(&shared)?;
        model::check(&cancel)?;
        let job = workspace
            .searches
            .get_mut(&id)
            .filter(|job| job.token == token)
            .ok_or("Cancelled")?;
        job.index = Some(Arc::new(index));
        Ok(result)
    })
    .await
}

#[tauri::command]
async fn search_page(
    state: State<'_, Shared>,
    id: u32,
    token: u32,
    start: usize,
) -> Result<Vec<query::Hit>> {
    let index = {
        let workspace = lock(&state.0)?;
        workspace
            .searches
            .get(&id)
            .filter(|job| job.token == token)
            .and_then(|job| job.index.clone())
            .ok_or("Search has changed")?
    };
    worker(move || Ok(index.page(start))).await
}

#[tauri::command]
async fn replace(
    state: State<'_, Shared>,
    id: u32,
    revision: u32,
    pattern: String,
    replacement: String,
    selection: Option<[usize; 2]>,
) -> Result<String> {
    let (source, _) = snapshot(&state, id, revision)?;
    worker(move || query::replace(&source, &pattern, &replacement, selection)).await
}

#[tauri::command]
async fn copy_log_text(text: String) -> Result<()> {
    worker(move || {
        let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
        clipboard.set_text(text).map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
async fn pretty_print(state: State<'_, Shared>, id: u32, revision: u32) -> Result<String> {
    let (source, format) = snapshot(&state, id, revision)?;
    worker(move || model::pretty(&source, format)).await
}

#[derive(Serialize)]
struct DiffMetadata {
    rows: usize,
    changes: usize,
    elapsed: f64,
}

#[tauri::command]
async fn compare(
    state: State<'_, Shared>,
    id: u32,
    left: ArcInput,
    right: ArcInput,
) -> Result<DiffMetadata> {
    let read = |input| match input {
        ArcInput::Text { text } => Ok(Arc::<str>::from(text)),
        ArcInput::Document { id, revision } => snapshot(&state, id, revision).map(|(text, _)| text),
    };
    let left = read(left)?;
    let right = read(right)?;
    let shared = state.0.clone();
    worker(move || {
        let start = Instant::now();
        let diff = query::diff(left, &right);
        let result = DiffMetadata {
            rows: diff.len(true),
            changes: diff.change_count(),
            elapsed: start.elapsed().as_secs_f64() * 1000.0,
        };
        lock(&shared)?.diffs.insert(id, Arc::new(diff));
        Ok(result)
    })
    .await
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum ArcInput {
    Text { text: String },
    Document { id: u32, revision: u32 },
}

#[tauri::command]
fn diff_metadata(state: State<'_, Shared>, id: u32, collapsed: bool) -> Result<DiffMetadata> {
    let shared = lock(&state.0)?;
    let diff = shared.diffs.get(&id).ok_or("Comparison is closed")?;
    Ok(DiffMetadata {
        rows: diff.len(collapsed),
        changes: diff.change_count(),
        elapsed: 0.0,
    })
}

#[tauri::command]
fn diff_change(state: State<'_, Shared>, id: u32, collapsed: bool, index: usize) -> Result<usize> {
    let shared = lock(&state.0)?;
    shared
        .diffs
        .get(&id)
        .ok_or("Comparison is closed")?
        .change_at(index, collapsed)
}

#[tauri::command]
fn diff_slice(
    state: State<'_, Shared>,
    id: u32,
    collapsed: bool,
    start: usize,
    count: usize,
) -> Result<Vec<serde_json::Value>> {
    let diff = lock(&state.0)?
        .diffs
        .get(&id)
        .cloned()
        .ok_or("Comparison is closed")?;
    diff.slice(collapsed, start, count.min(256))
}

#[tauri::command]
async fn open_html(source: String) -> Result<()> {
    worker(move || {
        let directory = tempfile::Builder::new()
            .prefix("viewmosch-preview-")
            .tempdir()
            .map_err(|e| e.to_string())?;
        let path = directory.path().join("preview.html");
        fs::write(&path, source).map_err(|e| e.to_string())?;
        open::that(&path).map_err(|e| e.to_string())?;
        // The default browser may need to reopen the file after the app exits.
        let _persisted_path = directory.keep();
        Ok(())
    })
    .await
}

#[cfg(windows)]
fn print_pdf(destination: &Path, source: &str) -> Result<()> {
    use std::{os::windows::process::CommandExt, process::Command, thread, time::Duration};
    let browser = ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|base| PathBuf::from(base).join("Microsoft/Edge/Application/msedge.exe"))
        .find(|path| path.is_file())
        .ok_or("Microsoft Edge is required for PDF export")?;
    let directory = tempfile::tempdir().map_err(|e| e.to_string())?;
    let html = directory.path().join("document.html");
    let pdf = directory.path().join("document.pdf");
    fs::write(&html, source).map_err(|e| e.to_string())?;
    let mut profile = std::ffi::OsString::from("--user-data-dir=");
    profile.push(directory.path().join("profile"));
    let mut print = std::ffi::OsString::from("--print-to-pdf=");
    print.push(&pdf);
    let mut child = Command::new(browser)
        .args([
            "--headless",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--no-pdf-header-footer",
        ])
        .arg(profile)
        .arg(print)
        .arg(&html)
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(60);
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if Instant::now() >= deadline {
            child.kill().map_err(|e| e.to_string())?;
            child.wait().map_err(|e| e.to_string())?;
            return Err("PDF rendering timed out".into());
        }
        thread::sleep(Duration::from_millis(100));
    }
    let data = fs::read(pdf).map_err(|e| format!("PDF rendering failed: {e}"))?;
    if !data.starts_with(b"%PDF-") {
        return Err("Browser did not return a PDF".into());
    }
    write_atomic(destination, &data)
}

#[tauri::command]
async fn save_pdf(path: PathBuf, source: String) -> Result<()> {
    worker(move || {
        #[cfg(windows)]
        {
            print_pdf(&path, &source)
        }
        #[cfg(not(windows))]
        {
            let _ = (path, source);
            Err("PDF export requires Windows".into())
        }
    })
    .await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Shared::default())
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            invalidate,
            release,
            parse,
            tree_slice,
            tree_toggle,
            csv_slice,
            csv_export,
            markdown_html,
            markdown_index,
            markdown_page,
            search,
            search_page,
            replace,
            pretty_print,
            copy_log_text,
            compare,
            diff_metadata,
            diff_change,
            diff_slice,
            open_html,
            save_pdf
        ])
        .run(tauri::generate_context!())
        .expect("viewMosch could not start");
}
