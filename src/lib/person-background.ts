
import type { ImageSegmenter } from "@mediapipe/tasks-vision";
import { packPersonMask, personMaskSize, unpackPersonMask } from "@/lib/person-mask";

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

function canvas(width: number, height: number) {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  const context = element.getContext("2d");
  if (!context) throw new Error("This browser could not open the photo editor.");
  return { element, context };
}

function segmentPerson(model: ImageSegmenter, image: ImageBitmap) {
  // Use the model's square input. The alpha mask is expanded back to the photo's aspect ratio.
  const input = canvas(256, 256);
  input.context.fillStyle = "#fff";
  input.context.fillRect(0, 0, 256, 256);
  input.context.drawImage(image, 0, 0, 256, 256);
  let packed: string | undefined;
  model.segment(input.element, ({ confidenceMasks }) => {
    const foreground = confidenceMasks?.at(-1);
    if (!foreground) return;
    const values = foreground.getAsFloat32Array();
    const alpha = new Uint8Array(personMaskSize ** 2);
    let detectedPixels = 0;
    for (let y = 0; y < personMaskSize; y++) {
      const row = Math.floor((y + 0.5) * foreground.height / personMaskSize) * foreground.width;
      for (let x = 0; x < personMaskSize; x++) {
        const confidence = values[row + Math.floor((x + 0.5) * foreground.width / personMaskSize)];
        if (confidence > 0.6) detectedPixels++;
        alpha[y * personMaskSize + x] = 255 * Math.min(1, Math.max(0, (confidence - 0.25) / 0.55));
      }
    }
    if (detectedPixels >= alpha.length / 200) packed = packPersonMask(alpha);
  });
  if (!packed) throw new Error("No clear person was detected. Try a photo with the person clearly visible.");
  return packed;
}

export async function removePersonBackground(photo: Blob) {
  const image = await createImageBitmap(photo);
  try {
    const mask = segmentPerson(await loadSegmenter(), image);
    const alpha = unpackPersonMask(mask);
    const stencil = canvas(personMaskSize, personMaskSize);
    const pixels = stencil.context.createImageData(personMaskSize, personMaskSize);
    for (let index = 0; index < alpha.length; index++) pixels.data[index * 4 + 3] = alpha[index];
    stencil.context.putImageData(pixels, 0, 0);

    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const preview = canvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    preview.context.drawImage(image, 0, 0, preview.element.width, preview.element.height);
    preview.context.globalCompositeOperation = "destination-in";
    preview.context.drawImage(stencil.element, 0, 0, preview.element.width, preview.element.height);
    return { mask, url: preview.element.toDataURL("image/png") };
  } finally {
    image.close();
  }
}
