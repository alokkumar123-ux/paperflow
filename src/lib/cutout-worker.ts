
import type * as Ort from "onnxruntime-web";
import { renderPhoto } from "./photo-composite";
import { cutoutModels, type CutoutMode, type CutoutModel, type CutoutWorkerReply } from "./cutout-models";
import { guideAlpha, removeSmallIslands } from "./cutout-refinement";
import { packHdMask } from "./person-mask";

const origin = self.location.origin;
const runtime = origin + "/vision-runtime/";
let current: { model: CutoutModel; session: Ort.InferenceSession; ort: typeof Ort } | undefined;
const send = (reply: CutoutWorkerReply) => self.postMessage(reply);
const status = (text: string, fraction?: number, notice?: string) => send({ type: "progress", progress: { text, fraction }, notice });

async function readModel(model: CutoutModel) {
  let cache: Cache | undefined;
  try { cache = await self.caches?.open("paperflow-cutout-v1"); } catch { /* Cache Storage can be disabled. */ }
  const match = await cache?.match(model.url);
  if (match) {
    status("Loading cached AI model");
    return new Uint8Array(await match.arrayBuffer());
  }

  status("Downloading AI model", 0);
  const response = await fetch(model.url, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(240_000) });
  if (!response.ok || !response.body) throw new Error("The AI model could not be downloaded.");
  const reader = response.body.getReader();
  const data = new Uint8Array(model.bytes);
  let received = 0, reported = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (received + next.value.byteLength > data.length) throw new Error("Unexpected model size.");
      data.set(next.value, received);
      received += next.value.byteLength;
      if (received - reported >= 1024 * 1024) {
        status("Downloading AI model", received / data.length);
        reported = received;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (received !== data.length) throw new Error("The model download was incomplete.");
  void cache?.put(model.url, new Response(data)).catch(() => {});
  return data;
}

async function engine(model: CutoutModel) {
  if (current?.model === model) return current;
  await current?.session.release();
  current = undefined;
  const variant = model.provider === "webgpu" ? "webgpu" : "wasm";
  const ort = await import(runtime + "ort." + variant + ".min.mjs") as typeof Ort;
  ort.env.wasm.wasmPaths = runtime;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? 2 : 1;
  const bytes = await readModel(model);
  status("Initializing AI engine");
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: [model.provider],
    graphOptimizationLevel: "basic",
  });
  return current = { model, session, ort };
}

async function infer(photo: Blob, model: CutoutModel) {
  const { session, ort } = await engine(model);
  status("Analyzing photograph");
  const bitmap = await createImageBitmap(photo);
  try {
    // Keep the photo geometry intact. Inference padding is discarded when projecting the mask back.
    const size = model.size, scale = size / Math.max(bitmap.width, bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const x = Math.floor((size - width) / 2), y = Math.floor((size - height) / 2);
    const input = new OffscreenCanvas(size, size);
    const context = input.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("The browser could not prepare the photo.");
    context.fillStyle = "#808080";
    context.fillRect(0, 0, size, size);
    context.drawImage(bitmap, x, y, width, height);
    const pixels = context.getImageData(0, 0, size, size).data;
    const area = size ** 2;
    const data = new Float32Array(area * 3);
    const mean = model.logits ? [0.485, 0.456, 0.406] : [0.5, 0.5, 0.5];
    const deviation = model.logits ? [0.229, 0.224, 0.225] : [0.5, 0.5, 0.5];
    for (let c = 0; c < 3; c++) for (let i = 0; i < area; i++) data[c * area + i] = (pixels[i * 4 + c] / 255 - mean[c]) / deviation[c];
    const tensor = new ort.Tensor("float32", data, [1, 3, size, size]);
    const start = performance.now();
    status("Removing background");
    let output: Awaited<ReturnType<typeof session.run>>;
    try {
      output = await session.run({ [session.inputNames[0]]: tensor });
    } finally {
      tensor.dispose();
    }
    const inferenceMs = Math.round(performance.now() - start);
    try {
      status("Refining edges");
      const logits = output[session.outputNames[0]].data;
      if (!(logits instanceof Float32Array) || logits.length !== area) throw new Error("The model returned an unexpected alpha mask.");
      const matte = context.createImageData(size, size);
      for (let i = 0; i < area; i++) {
        const alpha = model.logits ? 1 / (1 + Math.exp(-logits[i])) : logits[i];
        matte.data[i * 4 + 3] = 255 * Math.min(1, Math.max(0, alpha));
      }
      context.putImageData(matte, 0, 0);
      const mask = new OffscreenCanvas(size, size);
      const maskContext = mask.getContext("2d", { willReadFrequently: true })!;
      maskContext.drawImage(input, x, y, width, height, 0, 0, size, size);
      const raw = maskContext.getImageData(0, 0, size, size).data;
      const alpha = Uint8Array.from({ length: size ** 2 }, (_, i) => raw[i * 4 + 3]);
      removeSmallIslands(alpha, size);
      maskContext.clearRect(0, 0, size, size);
      maskContext.drawImage(bitmap, 0, 0, size, size);
      const guide = maskContext.getImageData(0, 0, size, size).data;
      const cleaned = guideAlpha(alpha, guide, size);
      if (!cleaned.some((pixel) => pixel > 180)) throw new Error("No clear subject was detected.");
      for (let i = 0; i < cleaned.length; i++) {
        if (cleaned[i] < 3) cleaned[i] = 0;
        if (cleaned[i] > 252) cleaned[i] = 255;
      }
      return { mask: packHdMask(cleaned), inferenceMs };
    } finally {
      for (const value of Object.values(output)) value.dispose();
    }
  } finally {
    bitmap.close();
  }
}

self.onmessage = async (event: MessageEvent<{ photo: Blob; mode: CutoutMode } |
  { photo: Blob; mask: string; background: string; format: "image/png" | "image/jpeg"; maxEdge?: number }>) => {
  if ("mask" in event.data) {
    const { photo, mask, background, format, maxEdge } = event.data;
    try {
      self.postMessage({ type: "photo", blob: await renderPhoto(photo, mask, background, format, maxEdge) });
    } catch (error) {
      send({ type: "error", message: error instanceof Error ? error.message : "Could not prepare the photo." });
    }
    return;
  }
  const { photo, mode } = event.data;
  let notice: string | undefined;
  try {
    const capabilities = navigator as Navigator & {
      deviceMemory?: number;
      gpu?: { requestAdapter(): Promise<{ features: Set<string>; limits: { maxStorageBufferBindingSize: number } } | null> };
    };
    const adapter = mode === "hd" ? await capabilities.gpu?.requestAdapter().catch(() => null) : null;
    const gpu = !!adapter?.features.has("shader-f16") && adapter.limits.maxStorageBufferBindingSize >= 128 * 1024 ** 2;
    const options = mode === "portrait" ? [cutoutModels.portrait]
      : [...(gpu ? [cutoutModels.hdGpu] : []), ...(capabilities.deviceMemory !== undefined && capabilities.deviceMemory <= 2 ? [] : [cutoutModels.hdCpu])];
    if (!gpu && mode === "hd" && options.length) {
      notice = "WebGPU is unavailable. HD will use the 512 px CPU model.";
      status("Preparing HD on CPU", undefined, notice);
    }
    for (const model of options) {
      try {
        const result = await infer(photo, model);
        send({ type: "result", model: model.label, notice, ...result });
        return;
      } catch (error) {
        if (current) await current.session.release().catch(() => {});
        current = undefined;
        if (model.provider === "webgpu") {
          console.warn("PaperFlow WebGPU inference failed:", error instanceof Error ? error.message : "Unknown error");
          notice = "WebGPU could not complete HD. Switching to the 512 px CPU model.";
          status("Switching to HD on CPU", undefined, notice);
        } else throw error;
      }
    }
    throw new Error("The device could not run the selected HD model.");
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : "The selected model failed." });
  }
};
