# viewMosch egui

Windows desktop and browser builds share the Rust application in this directory. The desktop build uses egui/eframe with OpenGL and native file dialogs. It does not embed a browser or require WebView2, Node.js, Docker, or WSL to run. The browser build compiles the same UI, parsers, workspace state and search logic to WebAssembly.

The existing React web deployment and Tauri build remain available. They are separate distributions during this migration. Their drafts are not imported into the egui workspace.

## Controls

Open one or more files with **Open file**, drag and drop, or pass paths to the Windows executable. Double-click a tab to rename it. Click its extension badge to select a format. The **viewMosch** title opens the application menu with **New file**, **Save As**, editor visibility and theme switching. **Save As** is also available from the Save button context menu. **PREVIEW** toggles the preview pane; the initial workspace is split equally and remains resizable. Code panes have line-number gutters that scroll with their content. Structured data has a virtualized tree, CSV has a table virtualized in both axes with resizable columns and rectangular selection, Markdown has a rendered preview, and SQL/plain text have source previews. The editor supports syntax highlighting, undo and redo. Invalid documents remain editable and show the parser error.

Text search highlights source matches. **Next** / **Previous** select the match in the editor. Tree search also filters the structure. Structured formats support JSONPath; XML supports XPath, including namespace prefixes declared on the root element. **Replace All** replaces literal matches, case-insensitively. CSV supports comma, semicolon, pipe and tab delimiters. Use **Copy** or the cell context menu to copy a selection as TSV.

| Shortcut | Action |
| --- | --- |
| Ctrl+O | Open |
| Ctrl+S | Save |
| Ctrl+Shift+S | Save As |
| Ctrl+N | New tab |
| Ctrl+W | Close tab |
| Ctrl+Tab / Ctrl+Shift+Tab | Cycle tabs |
| Ctrl+F | Focus search |
| F3 / Shift+F3 | Next / previous match |

Desktop saves overwrite the opened file; **Save As** chooses a destination. Browser saves download the document. Unsaved tab closures require confirmation. The desktop exit dialog can keep drafts for the next launch. Recovery stores tabs, names, content, formats, delimiters, queries and expansion state. Desktop recovery uses eframe's application storage, and browser recovery uses IndexedDB. Local files are not uploaded. The two environments have independent storage.

## Migration differences

The editor is egui's text editor rather than CodeMirror. The **Column select** chip is disabled to reflect the existing limitation. Rectangular **text editor** selection and recovery of undo history/cursor position across restarts have not been ported. CSV rectangular selection is supported. Markdown search currently searches source, and remote Markdown images are disabled. Browser saves download files rather than overwriting previously opened browser file handles. TOML/JSON5 formatting removes comments. XML formatting preserves mixed-content and `xml:space="preserve"` documents without adding indentation.

The source editor and source/Markdown previews lay out the full document. Tree rows and CSV cells are virtualized; large-file memory use still depends on document size and on whether the editor is visible.

## Build on Windows

Install Rust stable (1.88 or later), Visual Studio C++ Build Tools and a Windows SDK. From the repository root:

```powershell
rustup target add x86_64-pc-windows-msvc
npm run build:egui:windows
```

Output: `native/target/x86_64-pc-windows-msvc/release/view-mosch-egui.exe`. The Windows configuration links the C runtime statically. The portable executable needs a working OpenGL graphics driver, but no separate browser or Visual C++ runtime installation.

Node.js is needed only for the npm command aliases. The equivalent build is:

```powershell
cargo build --locked --config native/.cargo/config.toml --manifest-path native/Cargo.toml --release --target x86_64-pc-windows-msvc --bin view-mosch-egui
```

To create a per-user installer, install NSIS, put `makensis` on PATH and run:

```powershell
npm run package:egui:windows
```

Installer: `native/target/x86_64-pc-windows-msvc/release/bundle/viewMosch-egui_0.2.0_x64-setup.exe`. It installs a Start menu shortcut under the current user and does not install WebView2. Builds are unsigned.

## Cross-build from WSL

Use the existing cargo-xwin setup documented in the root README. `clang-cl`, `llvm-rc` and `lld-link` must be on PATH. NSIS is required for the installer.

```bash
npm run build:egui:windows:linux
npm run package:egui:windows
```

## Browser build

Install the WebAssembly target and the matching wasm-bindgen CLI:

```bash
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.105
npm run build:egui:web
python3 -m http.server 1430 --bind 127.0.0.1 --directory native/web-dist
```

Open `http://127.0.0.1:1430`. Deploy the entire `native/web-dist/` directory, including its `snippets/` subdirectory, on any static server with the WebAssembly MIME type. Serve from HTTP(S), not `file://`. The existing Docker deployment is unchanged and continues to serve the React application.

## Checks

```bash
npm run test:egui
npm run check:egui
cargo clippy --locked --manifest-path native/Cargo.toml --target wasm32-unknown-unknown --lib -- -D warnings
npm run build:egui:web
node native/browser-smoke.mjs
```

The browser smoke test uses the repository's Playwright dependency and installed Chromium. It starts its own local static server and tests WASM startup, UTF-8 file open/save, tabs, paste detection, Markdown, recovery, header file actions, search focus, preview toggling and editing, and IndexedDB snapshots larger than 5 MiB. It also captures SQL, compact-window and scrolled-code layouts. Screenshots are written under the ignored `test-results/egui/` directory. Rust tests cover parsers, formatting, JSONPath/XPath, CSV selection, virtual tree rows, asynchronous save ownership and recovery validation.
