// Shared woodland / meadow vegetation field.
// Used both by the urban generator (to scatter 3D trees) and by the map texture
// (to paint darker forest canopy under those trees), so the two always agree.

import { SimplexNoise2D } from './noise.js';

function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Returns forestDensity(x, z, elevM) -> 0..1 (world metres).
 * Lowlands get scattered copses & woods, foothills are mostly forested,
 * the tree line fades out towards bare alpine rock.
 */
export function createForestField(seed = 1) {
  const n = new SimplexNoise2D((seed | 0) + 9127);
  const detail = new SimplexNoise2D((seed | 0) + 4441);
  return function forestDensity(x, z, elevM) {
    if (elevM < 2.5 || elevM > 960) return 0;
    const v = n.fbm(x / 2400, z / 2400, 3) * 0.5 + 0.5;
    const d2 = detail.noise2D(x / 520, z / 520) * 0.08;
    const hill = smoothstep(35, 240, elevM);
    const lo = 0.6 - 0.24 * hill;
    let d = smoothstep(lo, lo + 0.12, v + d2);
    d *= smoothstep(2.5, 9, elevM);
    d *= 1 - smoothstep(760, 960, elevM);
    return d;
  };
}
