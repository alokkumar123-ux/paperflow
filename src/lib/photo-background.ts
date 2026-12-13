
export const backgroundPresets = [
  ["", "Transparent"], ["#ffffff", "White"], ["#cce7ff", "Light blue"],
  ["#163f77", "Dark blue"], ["#c82027", "Red"], ["#e0e0e0", "Grey"],
] as const;

export function isPhotoBackground(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 180_000) return false;
  if (/^#[a-f0-9]{6}$/i.test(value)) return true;
  const encoded = value.startsWith("data:image/jpeg;base64,") ? value.slice(23) : "";
  return !!encoded && encoded.length % 4 === 0 && /^[a-z0-9+/]+={0,2}$/i.test(encoded) && !encoded.includes("\n");
}

// At soft edges, recover some foreground color from neighboring opaque pixels.
// Leave fully opaque subject pixels untouched, including skin and hair texture.
export function applyPhotoMatte(data: Uint8Array | Uint8ClampedArray, matte: Uint8Array, width: number, height: number) {
  const stride = Math.max(1, Math.round(Math.max(width, height) / 1200));
  const steps = [stride, -stride, stride * width, -stride * width,
    stride * (width + 1), -stride * (width + 1), stride * (width - 1), -stride * (width - 1)];
  for (let pixel = 0; pixel < matte.length; pixel++) {
    const index = pixel * 4;
    let alpha = matte[pixel];
    if (alpha < 12 || alpha >= 245 || pixel % width < stride || pixel % width >= width - stride) {
      data[index + 3] = Math.round(data[index + 3] * alpha / 255);
      continue;
    }

    let nearest = -1, foregroundDistance = Infinity, backgroundDistance = Infinity;
    for (const step of steps) {
      const neighbor = pixel + step;
      if (neighbor < 0 || neighbor >= matte.length || (matte[neighbor] > 10 && matte[neighbor] < 245)) continue;
      const start = neighbor * 4;
      const difference = Math.abs(data[index] - data[start]) +
        Math.abs(data[index + 1] - data[start + 1]) + Math.abs(data[index + 2] - data[start + 2]);
      if (matte[neighbor] <= 10) {
        backgroundDistance = Math.min(backgroundDistance, difference);
      } else if (data[start + 3] >= 220 && difference < foregroundDistance) {
        nearest = start;
        foregroundDistance = difference;
      }
    }
    // Use the full-resolution photo as a guide wherever the interpolated mask is uncertain.
    if (nearest >= 0 && Number.isFinite(backgroundDistance)) {
      const evidence = Math.max(-1, Math.min(1, (backgroundDistance - foregroundDistance) / 110));
      alpha += Math.round(Math.min(alpha, 255 - alpha) * 0.3 * evidence);
    }
    data[index + 3] = Math.round(data[index + 3] * alpha / 255);
    if (nearest < 0) continue;
    const mix = Math.min(0.68, (255 - alpha) / 320);
    for (let channel = 0; channel < 3; channel++) {
      data[index + channel] = Math.round(data[index + channel] * (1 - mix) + data[nearest + channel] * mix);
    }
  }
}
