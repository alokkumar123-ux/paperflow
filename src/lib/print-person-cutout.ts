
import sharp from "sharp";
import { maskSize, unpackPersonMask } from "@/lib/person-mask";
import { applyPhotoMatte } from "@/lib/photo-background";

export async function makePersonCutout(source: Uint8Array, mask: string, background?: string) {
  const { data, info } = await sharp(source, { limitInputPixels: 60_000_000 })
    .autoOrient().toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });

  const { width, height } = info;
  const size = maskSize(mask);
  const alpha = await sharp(unpackPersonMask(mask), { raw: { width: size, height: size, channels: 1 } })
    .resize(width, height, { fit: "fill", kernel: "linear" }).toColourspace("b-w").raw().toBuffer();
  applyPhotoMatte(data, alpha, width, height);

  const foreground = sharp(data, { raw: { width, height, channels: 4 } });
  if (background?.startsWith("#")) {
    return { png: await foreground.flatten({ background }).png().toBuffer(), width, height };
  }
  if (background) {
    const base = await sharp(Buffer.from(background.slice(23), "base64"), { limitInputPixels: 2_000_000 })
      .resize(width, height, { fit: "cover" }).png().toBuffer();
    const person = await foreground.png().toBuffer();
    return { png: await sharp(base).composite([{ input: person }]).png().toBuffer(), width, height };
  }
  return { png: await foreground.png().toBuffer(), width, height };
}
