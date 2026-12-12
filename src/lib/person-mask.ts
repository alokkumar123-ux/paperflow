
export const personMaskSize = 256;
const legacyMaskSize = 128;
const encodedLength = (size: number) => Math.ceil(size ** 2 / 6) * 4;

export function maskSize(mask: string) {
  return mask.length === encodedLength(legacyMaskSize) ? legacyMaskSize : personMaskSize;
}

export function isPersonMask(input: unknown): input is string {
  return typeof input === "string" &&
    (input.length === encodedLength(legacyMaskSize) || input.length === encodedLength(personMaskSize)) &&
    input.endsWith("=") && /^[A-Za-z0-9+/]+=$/.test(input);
}

// Four bits per pixel preserve soft edges while keeping the mask small enough for a print attempt.
export function packPersonMask(alpha: Uint8Array) {
  let packed = "";
  for (let i = 0; i < alpha.length; i += 2) {
    packed += String.fromCharCode(Math.round(alpha[i] / 17) * 16 + Math.round(alpha[i + 1] / 17));
  }
  return btoa(packed);
}

export function unpackPersonMask(mask: string) {
  const packed = atob(mask);
  const alpha = new Uint8Array(packed.length * 2);
  for (let i = 0; i < packed.length; i++) {
    const value = packed.charCodeAt(i);
    alpha[2 * i] = (value >> 4) * 17;
    alpha[2 * i + 1] = (value & 15) * 17;
  }
  return alpha;
}

export function cleanPersonMask(alpha: Uint8Array, size: number) {
  const labels = new Uint32Array(alpha.length);
  const queue = new Uint32Array(alpha.length);
  let label = 0, bestLabel = 0, largest = 0;
  for (let start = 0; start < alpha.length; start++) {
    if (labels[start] || alpha[start] < 34) continue;
    label++;
    let tail = 1;
    labels[start] = label;
    queue[0] = start;

    function visit(next: number) {
      if (labels[next] || alpha[next] < 34) return;
      labels[next] = label;
      queue[tail++] = next;
    }
    for (let head = 0; head < tail; head++) {
      const pixel = queue[head];
      const x = pixel % size;
      if (x > 0) visit(pixel - 1);
      if (x < size - 1) visit(pixel + 1);
      if (pixel >= size) visit(pixel - size);
      if (pixel + size < alpha.length) visit(pixel + size);
    }
    if (tail > largest) {
      largest = tail;
      bestLabel = label;
    }
  }

  const cleaned = new Uint8Array(alpha.length);
  if (largest < alpha.length / 200) return cleaned;
  for (let pixel = 0; pixel < alpha.length; pixel++) {
    if (labels[pixel] !== bestLabel) continue;
    const x = pixel % size;
    // Pull the partially transparent outline inward to reduce color left from the old background.
    const edge = Math.min(
      x > 0 ? alpha[pixel - 1] : alpha[pixel],
      x < size - 1 ? alpha[pixel + 1] : alpha[pixel],
      pixel >= size ? alpha[pixel - size] : alpha[pixel],
      pixel + size < alpha.length ? alpha[pixel + size] : alpha[pixel],
    );
    cleaned[pixel] = Math.round(0.55 * alpha[pixel] + 0.45 * Math.min(edge, alpha[pixel]));
  }
  return cleaned;
}
