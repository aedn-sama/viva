# viewMosch

Desktop and browser viewer and editor for JSON, JSON5, JSONL, XML, YAML, TOML, Markdown, SQL (`.sql`), and plain text (`.txt`) files. Structured documents use a virtualized tree that renders only the viewport. Markdown files show a rendered preview on the left and editable source on the right. Plain text files show their literal content with whitespace preserved.

Open files through the file picker or drag and drop. Save with **Ctrl+S**. The desktop app opens a native save dialog; the browser downloads the current document using its original filename. Structured documents support text search and JSONPath (XPath for XML). Markdown supports text search over rendered content, highlighted matches, and previous/next navigation, including headings, tables, task lists, and code blocks.

Click a JSON or XML structure node to reveal and select its source in the editor. This also works for JSONPath and XPath results. The expand/collapse arrows keep focus in the structure panel.

Fenced `mermaid` blocks in Markdown render as diagrams, including flowcharts (`flowchart TD`), sequence, class, state, ER, Gantt, pie, mindmap, timeline, Git graph, and journey diagrams. Diagram labels participate in preview search. Invalid diagrams show their source and parsing error. The bundled renderer loads on demand; diagrams update as the source changes.

Plain text supports text search, highlighted matches, and previous/next navigation. Edit its source on the right and save as `.txt`. Path search and Pretty Print are hidden for plain text. Like Markdown, the plain text preview renders the full document, which costs more memory for large files than the virtualized tree.

SQL files use syntax highlighting in both the preview and editor, with text search, match navigation, and `.sql` saving. Pasted SQL is detected from common statement patterns, including leading comments. Select SQL manually for incomplete statements or dialect-specific scripts that detection does not recognize. SQL uses a source preview, so path search and Pretty Print are hidden. The SQL preview renders the full document.

CSV files open as tables with automatic comma, semicolon, tab, or pipe separator detection. Quoted separators and multiline cells are supported. Use the separator selector to override detection; the selection is preserved per tab and across draft recovery. If no separator can be determined, comma is used.

**Pretty Print** formats the current structured document; invalid input stays unchanged. JSONL keeps one JSON record per line, and errors identify the failing line. JSON5 and TOML formatting normalizes layout and removes comments. TOML preserves integer precision and date/time types. XML formatting preserves mixed content and `xml:space`. Markdown renders the full document, so very large Markdown files cost more memory and rendering time than the virtualized tree.

## Development

```bash
npm install
npm run tauri dev
```

## Desktop and web builds

Both versions use the same React/TypeScript application in `src/`. Tauri adds native file dialogs and filesystem access for the desktop build; the browser build uses browser file APIs. Desktop and browser drafts are stored separately.

Build a release desktop application on the target operating system after installing its [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/):

```bash
npm ci
npm run tauri build
```

The installed application includes the compiled frontend and runs without Docker, Node.js, or a development server. It uses the system WebView. Build tools are needed only to develop or package the application. See the Windows section below for `.exe` builds, including cross-building from Linux / WSL.

Build the web version separately:

```bash
npm run build
```

Serve `dist/` using a static web server, or use the existing Docker deployment below. Packaging the desktop application does not change the web deployment. Rebuild each distribution to include source changes.

## Verification

```bash
npm run typecheck
npm run lint
npm test
npx playwright install chromium
npm run test:e2e
npm run build
```

## Docker / Dockge

From the project root, build and start the browser version:

```bash
npm run docker:up
# Equivalent: docker compose up -d --build --wait
```

Open **https://viewer.home** (also **https://viewer-facettes-la-mochi.home**). The workspace's `home-proxy` Dockge stack reaches the container on its Docker network; Viewer no longer publishes a host port. Configure the hostname on your browser computer and trust the proxy's local CA so clipboard actions work. The public root certificate is at `~/workspace/dockge/home-proxy-root.crt`.

The image builds the frontend in a Node stage and serves the compiled assets through unprivileged Nginx. Documents are parsed and edited in your browser, with no document uploads or server-side file storage. A container health check uses `/health`. `VIEWER_PORT` no longer changes the deployment.

Your existing `~/workspace/dockge/compose.yaml` mounts `~/workspace/opencode_projects` at the same absolute path inside Dockge and uses it as `DOCKGE_STACKS_DIR`. This project is an immediate child of that directory, and its root `compose.yaml` is the stack entry point. In Dockge at **http://localhost:5001**, use **Scan Stacks Folder**, open **viewer-facettes-la-mochi**, and deploy or rebuild it. No changes to the Dockge deployment are required. Keep the Compose project name equal to the directory name when starting it outside Dockge.

```bash
docker compose config -q
docker compose ps
docker compose logs --tail 100
# With hostname resolution and the local CA trusted by the test browser:
VIEWER_TEST_URL=https://viewer.home npm run test:e2e
npm run docker:down
```

The Docker image contains static assets and no Rust toolchain. Rebuild after source changes. [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/) and [Dockge stack management](https://github.com/louislam/dockge) describe the underlying deployment model.

## Windows `.exe` build

On Windows, install Node.js 22, Rust, and Visual Studio Build Tools with **Desktop development with C++** and a Windows SDK, then run:

```bash
npm ci
rustup target add x86_64-pc-windows-msvc
npm run build:windows
```

On Linux / WSL, use the MSVC cross-build with `cargo-xwin`. Install the prerequisites once:

```bash
sudo apt update
sudo apt install clang clang-tools lld llvm nsis
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
npm ci
npm run build:windows:linux
```

`clang-cl`, `llvm-rc`, `lld-link`, and `makensis` must be on `PATH`. The first cross-build downloads and caches the Windows SDK and MSVC libraries.

Both commands produce:

- Application: `src-tauri/target/x86_64-pc-windows-msvc/release/view-mosch.exe`
- Installer: `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*-setup.exe`

The installer provides WebView2 setup when needed. The application executable needs WebView2 installed on the destination machine. The builds are unsigned. See [Tauri Windows installer and cross-build prerequisites](https://v2.tauri.app/distribute/windows-installer/).

Run the installer on Windows to install the desktop app. You can also copy `view-mosch.exe` to a Windows folder and launch it directly when WebView2 is already installed. The Windows app runs independently of WSL and the web deployment.
