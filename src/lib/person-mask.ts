
import { deflateSync, inflateSync } from "fflate";

export const personMaskSize = 256;
export const hdMaskSize = 512;
const hdPrefix = "v3:";
const fullPrefix = "v4:";
const maxHdLength = 210_000;
const legacyMaskSize = 128;
const encodedLength = (size: number) => Math.ceil(size ** 2 / 6) * 4;

export function maskSize(mask: string) {
  if (mask.startsWith(fullPrefix)) return 1024;
  if (mask.startsWith(hdPrefix)) return hdMaskSize;
  return mask.length === encodedLength(legacyMaskSize) ? legacyMaskSize : personMaskSize;
}

export function isPersonMask(input: unknown): input is string {
  if (typeof input !== "string") return false;
  if (input.startsWith(hdPrefix) || input.startsWith(fullPrefix)) {
    if (input.length > maxHdLength || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.slice(hdPrefix.length))) return false;
    try { return unpackPersonMask(input).length === maskSize(input) ** 2; } catch { return false; }
  }
  return (input.length === encodedLength(legacyMaskSize) || input.length === encodedLength(personMaskSize)) &&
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

function binaryOf(encoded: Uint8Array) {
  let binary = "";
  for (let i = 0; i < encoded.length; i += 8192) binary += String.fromCharCode(...encoded.subarray(i, i + 8192));
  return binary;
}

export function packHdMask(alpha: Uint8Array) {
  const encoded = deflateSync(alpha, { level: 4 });
  const isFull = alpha.length === 1024 ** 2;
  if (isFull && 3 + Math.ceil(encoded.length / 3) * 4 > maxHdLength) {
    const smaller = new Uint8Array(hdMaskSize ** 2);
    for (let y = 0; y < hdMaskSize; y++) for (let x = 0; x < hdMaskSize; x++) {
      const index = 2 * y * 1024 + 2 * x;
      smaller[y * hdMaskSize + x] = Math.round((alpha[index] + alpha[index + 1] + alpha[index + 1024] + alpha[index + 1025]) / 4);
    }
    return packHdMask(smaller);
  }
  if (!isFull && 3 + Math.ceil(encoded.length / 3) * 4 > maxHdLength) {
    return hdPrefix + btoa(binaryOf(deflateSync(Uint8Array.from(alpha, (value) => Math.round(value / 17) * 17), { level: 4 })));
  }
  return (isFull ? fullPrefix : hdPrefix) + btoa(binaryOf(encoded));
}

export function unpackPersonMask(mask: string) {
  if (mask.startsWith(hdPrefix) || mask.startsWith(fullPrefix)) {
    const data = Uint8Array.from(atob(mask.slice(hdPrefix.length)), (character) => character.charCodeAt(0));
    return inflateSync(data, { out: new Uint8Array(maskSize(mask) ** 2) });
  }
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
