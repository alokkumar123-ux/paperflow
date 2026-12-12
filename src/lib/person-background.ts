
import type { ImageSegmenter } from "@mediapipe/tasks-vision";
import { cleanPersonMask, maskSize, packPersonMask, personMaskSize, unpackPersonMask } from "@/lib/person-mask";

let segmenter: Promise<ImageSegmenter> | undefined;

function loadSegmenter() {
  segmenter ??= import("@mediapipe/tasks-vision").then(async ({ FilesetResolver, ImageSegmenter }) => {
    const vision = await FilesetResolver.forVisionTasks("/vision-runtime");
    return ImageSegmenter.createFromOptions(vision, {
      baseOptions: { modelAssetPath: "/vision-models/selfie_segmenter.tflite", delegate: "CPU" },
      runningMode: "IMAGE",
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    });
  }).catch((error: unknown) => {
    segmenter = undefined;
    throw error;
  });
  return segmenter;
}

export function photoCanvas(width: number, height: number) {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  const context = element.getContext("2d");
  if (!context) throw new Error("This browser could not open the photo editor.");
  return { element, context };
}

function segmentPerson(model: ImageSegmenter, image: ImageBitmap) {
  // Use the model's square input. The alpha mask is expanded back to the photo's aspect ratio.
  const input = photoCanvas(256, 256);
  input.context.fillStyle = "#fff";
  input.context.fillRect(0, 0, 256, 256);
  input.context.drawImage(image, 0, 0, 256, 256);
  let packed: string | undefined;
  model.segment(input.element, ({ confidenceMasks }) => {
    const foreground = confidenceMasks?.at(-1);
    if (!foreground) return;
    const values = foreground.getAsFloat32Array();
    const alpha = new Uint8Array(personMaskSize ** 2);
    for (let y = 0; y < personMaskSize; y++) {
      const row = Math.floor((y + 0.5) * foreground.height / personMaskSize) * foreground.width;
      for (let x = 0; x < personMaskSize; x++) {
        const confidence = values[row + Math.floor((x + 0.5) * foreground.width / personMaskSize)];
        alpha[y * personMaskSize + x] = 255 * Math.min(1, Math.max(0, (confidence - 0.42) / 0.38));
      }
    }
    const cleaned = cleanPersonMask(alpha, personMaskSize);
    if (cleaned.some((pixel) => pixel > 170)) packed = packPersonMask(cleaned);
  });
  if (!packed) throw new Error("No clear person was detected. Try a photo with the person clearly visible.");
  return packed;
}

export function makeMaskCanvas(mask: string) {
  const size = maskSize(mask);
  const alpha = unpackPersonMask(mask);
  const stencil = photoCanvas(size, size);
  const pixels = stencil.context.createImageData(size, size);
  for (let index = 0; index < alpha.length; index++) pixels.data[index * 4 + 3] = alpha[index];
  stencil.context.putImageData(pixels, 0, 0);
  return stencil;
}

export function drawPersonCutout(context: CanvasRenderingContext2D, image: ImageBitmap, mask: HTMLCanvasElement) {
  const { width, height } = context.canvas;
  context.clearRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  context.globalCompositeOperation = "destination-in";
  context.drawImage(mask, 0, 0, width, height);
  context.globalCompositeOperation = "source-over";
}

export async function removePersonBackground(photo: Blob) {
  const image = await createImageBitmap(photo);
  try {
    const mask = segmentPerson(await loadSegmenter(), image);
    const stencil = makeMaskCanvas(mask);
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const preview = photoCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    drawPersonCutout(preview.context, image, stencil.element);
    return { mask, url: preview.element.toDataURL("image/png") };
  } finally {
    image.close();
  }
}
