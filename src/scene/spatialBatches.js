// Conservative coverage for the terrain and ocean cutout shaders. The extra
// texel on each edge covers CPU/GPU rounding at cell boundaries.
export function portalMask(records, width, depth, size) {
  const pixels = new Uint8Array(size * size);
  const cell = (x, span) => Math.floor((x / span + 0.5) * size);
  for (const { ox, oz, maxReachU: r } of records) {
    const left = Math.max(0, cell(ox - r, width) - 1);
    const right = Math.min(size - 1, cell(ox + r, width) + 1);
    if (left > right) continue;
    const top = Math.max(0, cell(oz - r, depth) - 1);
    const bottom = Math.min(size - 1, cell(oz + r, depth) + 1);
    for (let z = top; z <= bottom; z++) {
      pixels.fill(255, z * size + left, z * size + right + 1);
    }
  }
  return pixels;
}

// Split only dense instance sets. Small sets cost more draw calls than they save.
export function spatialBatches(items, cellSize) {
  if (!items.length) return [];
  if (items.length < 512) return [items];
  const cells = new Map();
  for (const item of items) {
    const key = Math.floor(item.ux / cellSize) + ',' + Math.floor(item.uz / cellSize);
    let batch = cells.get(key);
    if (!batch) cells.set(key, batch = []);
    batch.push(item);
  }
  return cells.values();
}
