import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(root, "native/target/x86_64-pc-windows-msvc/release/bundle");
mkdirSync(output, { recursive: true });
const flag = process.platform === "win32" ? "/D" : "-D";
const result = spawnSync("makensis", [
  `${flag}PROJECT_ROOT=${root}`,
  `${flag}OUTPUT_DIR=${output}`,
  resolve(root, "scripts/egui-windows.nsi"),
], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
