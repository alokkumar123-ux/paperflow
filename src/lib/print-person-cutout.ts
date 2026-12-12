
import sharp from "sharp";
import { maskSize, unpackPersonMask } from "@/lib/person-mask";

export async function makePersonCutout(source: Uint8Array, mask: string) {
  const image = sharp(source, { limitInputPixels: 60_000_000 });
  const metadata = await image.metadata();
  const original = metadata.autoOrient;
  const { data, info } = await image.autoOrient()
    .resize(3600, 3600, { fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });

  const { width, height } = info;
  const size = maskSize(mask);
  const alpha = await sharp(unpackPersonMask(mask), { raw: { width: size, height: size, channels: 1 } })
    .resize(width, height, { fit: "fill", kernel: "linear" }).toColourspace("b-w").raw().toBuffer();
  const stencil = Buffer.alloc(width * height * 4);
  for (let index = 0; index < alpha.length; index++) stencil[index * 4 + 3] = alpha[index];
  const png = await sharp(data)
    .composite([{ input: stencil, raw: { width, height, channels: 4 }, blend: "dest-in" }])
    .png().toBuffer();
  return { png, width: original.width, height: original.height };
}
