#!/usr/bin/env bash
set -euo pipefail
project_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
command -v wasm-bindgen >/dev/null || { echo 'Missing wasm-bindgen-cli 0.2.105' >&2; exit 1; }
cargo build --locked --manifest-path "$project_root/native/Cargo.toml" --release --target wasm32-unknown-unknown --lib
wasm-bindgen --target web --out-name viewer --out-dir "$project_root/native/web-dist" "$project_root/native/target/wasm32-unknown-unknown/release/view_mosch_core.wasm"
cp "$project_root/native/index.html" "$project_root/native/web-bridge.js" "$project_root/native/web-dist/"
