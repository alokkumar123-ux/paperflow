
import { maskSize, unpackPersonMask } from "./person-mask";
import { applyPhotoMatte } from "./photo-background";

function newCanvas(width: number, height: number) {
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function contextFor(canvas: OffscreenCanvas | HTMLCanvasElement) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser could not open the photo editor.");
  return context as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

export async function renderPhoto(photo: Blob, mask: string, background: string, format: "image/png" | "image/jpeg", maxEdge?: number) {
  const image = await createImageBitmap(photo);
  try {
    if (image.width * image.height > 60_000_000) throw new Error("The photo exceeds the 60 megapixel limit.");
    const scale = maxEdge ? Math.min(1, maxEdge / Math.max(image.width, image.height)) : 1;
    const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale));
    const foreground = newCanvas(width, height);
    const context = contextFor(foreground);
    const size = maskSize(mask);
    const stencil = newCanvas(size, size);
    const stencilContext = contextFor(stencil);
    const level = unpackPersonMask(mask);
    const maskPixels = stencilContext.createImageData(size, size);
    for (let i = 0; i < level.length; i++) maskPixels.data[i * 4 + 3] = level[i];
    stencilContext.putImageData(maskPixels, 0, 0);
    context.drawImage(stencil, 0, 0, width, height);
    const maskScaled = context.getImageData(0, 0, width, height).data;
    const matte = Uint8Array.from({ length: width * height }, (_, i) => maskScaled[4 * i + 3]);
    context.clearRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    applyPhotoMatte(pixels.data, matte, width, height);
    context.putImageData(pixels, 0, 0);

    context.globalCompositeOperation = "destination-over";
    if (background.startsWith("data:")) {
      const blob = await (await fetch(background)).blob();
      const backdrop = await createImageBitmap(blob);
      try {
        const factor = Math.max(width / backdrop.width, height / backdrop.height);
        const drawWidth = backdrop.width * factor, drawHeight = backdrop.height * factor;
        context.drawImage(backdrop, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
      } finally {
        backdrop.close();
      }
    } else if (background || format === "image/jpeg") {
      context.fillStyle = background || "#ffffff";
      context.fillRect(0, 0, width, height);
    }

    const quality = format === "image/jpeg" ? 0.97 : undefined;
    if ("convertToBlob" in foreground) return await foreground.convertToBlob({ type: format, quality });
    return await new Promise<Blob>((resolve, reject) => foreground.toBlob((blob) =>
      blob ? resolve(blob) : reject(new Error("The browser could not export the photo.")), format, quality));
  } finally {
    image.close();
  }
}
