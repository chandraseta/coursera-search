/**
 * Build the unpacked Chrome extension into dist/course-compass.
 *
 * Cross-platform and dependency-free: it only copies runtime files.
 * Load the output folder via chrome://extensions > Load unpacked.
 */
import { cpSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------- Constants ----------
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = path.join(PROJECT_ROOT, "dist", "course-compass");
// Everything the extension needs at runtime; scripts and docs stay out.
const RUNTIME_ENTRIES = ["manifest.json", "icons", "src"];

// Start from an empty folder so files removed from src/ never linger in the build.
rmSync(OUTPUT_DIR, { recursive: true, force: true });

for (const entry of RUNTIME_ENTRIES) {
  cpSync(path.join(PROJECT_ROOT, entry), path.join(OUTPUT_DIR, entry), { recursive: true });
  console.log(`Copied ${entry}`);
}

console.log(`Extension ready: ${OUTPUT_DIR}`);
console.log("Load it via chrome://extensions > Developer mode > Load unpacked.");
