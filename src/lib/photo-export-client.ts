
import { photoCanvas } from "@/lib/person-background";

export function preparePhoto(photo: Blob, mask: string, background: string, format: "image/png" | "image/jpeg", maxEdge?: number) {
  if (!("OffscreenCanvas" in window)) {
    return import("@/lib/photo-composite").then(({ renderPhoto }) => renderPhoto(photo, mask, background, format, maxEdge));
  }
  return new Promise<Blob>((resolve, reject) => {
    const worker = new Worker("/vision-runtime/cutout-worker.js", { type: "module" });
    const finish = (error?: Error, blob?: Blob) => {
      window.clearTimeout(timer);
      worker.terminate();
      if (blob) resolve(blob);
      else reject(error ?? new Error("Could not prepare the photo."));
    };
    const timer = window.setTimeout(() => finish(new Error("Photo preparation timed out.")), 60_000);
    worker.onmessage = ({ data }) => finish(data.type === "error" ? new Error(data.message) : undefined, data.blob);
    worker.onerror = () => finish(new Error("The browser could not open the photo renderer."));
    worker.postMessage({ photo, mask, background, format, maxEdge });
  });
}

export function photoDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function encodePhotoBackground(file: File) {
  if (file.size > 20 * 1024 ** 2) throw new Error("Choose a background image under 20 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    for (const maxEdge of [1200, 960, 720]) {
      const ratio = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
      const { context, element } = photoCanvas(Math.max(1, Math.round(bitmap.width * ratio)), Math.max(1, Math.round(bitmap.height * ratio)));
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, element.width, element.height);
      context.drawImage(bitmap, 0, 0, element.width, element.height);
      const value = element.toDataURL("image/jpeg", 0.8);
      if (value.length <= 170_000) return value;
    }
    throw new Error("Choose a smaller background image.");
  } finally {
    bitmap.close();
  }
}
