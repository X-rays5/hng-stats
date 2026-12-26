import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const sourceDir = path.join(root, "node_modules", "@huggingface", "transformers", "dist");
const targetDir = path.join(root, "public", "ort");
const files = ["ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.jsep.wasm"];

mkdirSync(targetDir, { recursive: true });
for (const name of files) {
  const source = path.join(sourceDir, name);
  if (!existsSync(source)) {
    throw new Error(`Missing Transformers.js runtime asset: ${source}`);
  }
  copyFileSync(source, path.join(targetDir, name));
}

// Kokoro's standalone browser bundle includes Transformers.js and the espeak
// phonemizer (~2 MB). Keep it as a static lazy asset instead of a Vite chunk so
// it is only fetched when Kokoro TTS is actually enabled.
const kokoroSource = path.join(root, "node_modules", "kokoro-js", "dist", "kokoro.web.js");
const kokoroTargetDir = path.join(root, "public", "kokoro");
if (!existsSync(kokoroSource)) {
  throw new Error(`Missing Kokoro browser bundle: ${kokoroSource}`);
}
mkdirSync(kokoroTargetDir, { recursive: true });
copyFileSync(kokoroSource, path.join(kokoroTargetDir, "kokoro.web.js"));
