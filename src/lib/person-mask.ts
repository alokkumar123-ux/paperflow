
export const personMaskSize = 128;
const packedSize = personMaskSize ** 2 / 2;
const encodedSize = Math.ceil(packedSize / 3) * 4;

export function isPersonMask(input: unknown): input is string {
  return typeof input === "string" && input.length === encodedSize && input.endsWith("=") && /^[A-Za-z0-9+/]+=$/.test(input);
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
  const alpha = new Uint8Array(packedSize * 2);
  for (let i = 0; i < packedSize; i++) {
    const value = packed.charCodeAt(i);
    alpha[2 * i] = (value >> 4) * 17;
    alpha[2 * i + 1] = (value & 15) * 17;
  }
  return alpha;
}
