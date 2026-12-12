
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const directory = new URL("../public/vision-runtime/", import.meta.url);
await mkdir(directory, { recursive: true });

await Promise.all(["vision_wasm_internal.js", "vision_wasm_internal.wasm"].map((name) =>
  copyFile(require.resolve("@mediapipe/tasks-vision/" + name), new URL(name, directory)),
));
await Promise.all(["LICENSE", "NOTICE"].map((name) =>
  copyFile(new URL("../node_modules/@mediapipe/tasks-vision/" + name, import.meta.url), new URL(name, directory)),
));
