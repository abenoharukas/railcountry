// Only transport fields consumed by the scene. Keep RNGs, spatial indices,
// neighbor candidates and road closures on the producer side.
const fields = ['x', 'z', 'w', 'd', 'h', 'angle', 'colorHex', 'roofColorHex', 'towerColorHex'];
export function encodeDetail(detail) {
  const { buildings, trees } = detail;
  const blocks = new Float64Array(buildings.length * fields.length);
  const labels = [];
  buildings.forEach((b, i) => {
    fields.forEach((k, j) => {
      blocks[i * fields.length + j] = b[k] ?? NaN;
    });
    labels.push(b.shape, b.category, b.isLandmarkPeak);
  });
  const forest = new Float64Array(trees.length * 5);
  trees.forEach((t, i) =>
    forest.set([t.x, t.z, t.scale, t.tone ?? NaN, t.kind === 'conifer' ? 1 : 0], i * 5)
  );
  return { blocks, labels, forest };
}

export function decodeDetail({ blocks, labels, forest }) {
  const buildings = [],
    trees = [];
  for (let i = 0; i < labels.length; i += 3) {
    const b = { shape: labels[i], category: labels[i + 1], isLandmarkPeak: labels[i + 2] };
    const base = buildings.length * fields.length;
    for (let j = 0; j < fields.length; j++) {
      const v = blocks[base + j];
      if (!Number.isNaN(v)) b[fields[j]] = v;
    }
    buildings.push(b);
  }
  for (let i = 0; i < forest.length; i += 5) {
    trees.push({
      x: forest[i],
      z: forest[i + 1],
      scale: forest[i + 2],
      tone: Number.isNaN(forest[i + 3]) ? undefined : forest[i + 3],
      kind: forest[i + 4] ? 'conifer' : 'broadleaf'
    });
  }
  return { buildings, trees };
}
