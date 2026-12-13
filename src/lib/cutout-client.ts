
import type { CutoutMode, CutoutProgress, CutoutWorkerReply } from "@/lib/cutout-models";

export type CutoutProgressListener = (progress: CutoutProgress, notice?: string) => void;
type WorkerResult = Extract<CutoutWorkerReply, { type: "result" }>;
let worker: Worker | undefined;
let idleTimer: number | undefined;

function closeWorker() {
  worker?.terminate();
  worker = undefined;
}

export function runCutoutWorker(photo: Blob, mode: CutoutMode, signal: AbortSignal, onProgress: CutoutProgressListener) {
  return new Promise<WorkerResult>((resolve, reject) => {
    signal.throwIfAborted();
    if (!("OffscreenCanvas" in window)) throw new Error("Canvas workers are unavailable.");
    window.clearTimeout(idleTimer);
    const active = worker ??= new Worker("/vision-runtime/cutout-worker.js", { type: "module", name: "PaperFlow background removal" });

    function cleanup() {
      signal.removeEventListener("abort", cancel);
      active.removeEventListener("message", receive);
      active.removeEventListener("error", fail);
      window.clearTimeout(timeout);
    }
    function cancel() {
      cleanup();
      closeWorker();
      reject(signal.reason);
    }
    function fail() {
      cleanup();
      closeWorker();
      reject(new Error("The background worker could not complete processing."));
    }
    function receive(event: MessageEvent<CutoutWorkerReply>) {
      const reply = event.data;
      if (reply.type === "progress") {
        onProgress(reply.progress, reply.notice);
        return;
      }
      cleanup();
      if (reply.type === "result") {
        idleTimer = window.setTimeout(closeWorker, 180_000);
        resolve(reply);
      } else {
        closeWorker();
        reject(new Error(reply.message));
      }
    }

    const timeout = window.setTimeout(fail, 360_000);
    signal.addEventListener("abort", cancel, { once: true });
    active.addEventListener("message", receive);
    active.addEventListener("error", fail);
    active.postMessage({ photo, mode });
  });
}
