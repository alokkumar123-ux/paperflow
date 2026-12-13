
// Discard only small disconnected islands. Larger subjects can be a second person.
export function removeSmallIslands(alpha: Uint8Array, size: number) {
  const labels = new Uint32Array(alpha.length);
  const queue = new Uint32Array(alpha.length);
  const counts = [0];
  let largest = 0;
  for (let start = 0; start < alpha.length; start++) {
    if (labels[start] || alpha[start] < 12) continue;
    const label = counts.length;
    labels[start] = label;
    queue[0] = start;
    let tail = 1;
    const visit = (next: number) => {
      if (labels[next] || alpha[next] < 12) return;
      labels[next] = label;
      queue[tail++] = next;
    };
    for (let head = 0; head < tail; head++) {
      const index = queue[head], x = index % size;
      if (x > 0) visit(index - 1);
      if (x + 1 < size) visit(index + 1);
      if (index >= size) visit(index - size);
      if (index + size < alpha.length) visit(index + size);
    }
    counts.push(tail);
    largest = Math.max(largest, tail);
  }
  if (!largest) return;
  const limit = Math.min(Math.floor(alpha.length * 0.0005), Math.floor(largest * 0.006));
  for (let index = 0; index < alpha.length; index++) {
    if (labels[index] && counts[labels[index]] < limit) alpha[index] = 0;
  }
}

// A joint bilateral pass moves uncertain alpha toward nearby pixels of similar color.
export function guideAlpha(alpha: Uint8Array, rgba: Uint8ClampedArray, size: number) {
  const refined = alpha.slice();
  for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
    const index = y * size + x;
    if (alpha[index] <= 1 || alpha[index] >= 254) continue;
    let sum = 0, weight = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const neighbor = index + dy * size + dx;
      let distance = 0;
      for (let channel = 0; channel < 3; channel++) {
        const change = rgba[index * 4 + channel] - rgba[neighbor * 4 + channel];
        distance += change * change;
      }
      const factor = Math.exp(-distance / 2400) / (1 + dx * dx + dy * dy);
      weight += factor;
      sum += factor * alpha[neighbor];
    }
    refined[index] = Math.round(sum / weight);
  }
  return refined;
}
