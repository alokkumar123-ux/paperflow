
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const directory = new URL("../public/vision-runtime/", import.meta.url);
await mkdir(directory, { recursive: true });

await Promise.all(["vision_wasm_internal.js", "vision_wasm_internal.wasm"].map((name) =>
  copyFile(require.resolve("@mediapipe/tasks-vision/" + name), new URL(name, directory)),
));
await Promise.all(["LICENSE", "NOTICE"].map((name) =>
  copyFile(new URL("../node_modules/@mediapipe/tasks-vision/" + name, import.meta.url), new URL(name, directory)),
));

const ortFiles = [
  "ort.wasm.min.mjs", "ort.webgpu.min.mjs",
  "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm",
  "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm",
];
await Promise.all(ortFiles.map((name) =>
  copyFile(new URL("../node_modules/onnxruntime-web/dist/" + name, import.meta.url), new URL(name, directory)),
));

execFileSync(process.execPath, [
  "build", fileURLToPath(new URL("../src/lib/cutout-worker.ts", import.meta.url)),
  "--outfile", fileURLToPath(new URL("cutout-worker.js", directory)), "--target=browser", "--format=esm", "--minify",
], { stdio: "inherit" });
