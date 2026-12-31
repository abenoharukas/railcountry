/**
 * Core spatial footprint conventions in pure meters (zero Three.js / scene dependencies).
 *
 * Orientation conventions matching the existing RailCountry codebase:
 * - Normal building (`urban.js` obbToSegDist & `RailwayScene` _buildChunkInstancedBuildings):
 *     width axis  = ( sin(angle),  cos(angle))  [extent ±w/2]
 *     depth axis  = (-cos(angle),  sin(angle))  [extent ±d/2]
 * - Station structure (`urban.js` registerStationBox & `RailwayScene` terminal sd/sw swap):
 *     depth axis  = ( sin(angle),  cos(angle))  [extent ±d/2]
 *     width axis  = ( cos(angle), -sin(angle))  [extent ±w/2]
 */

function assertFiniteMeters(val, name) {
  if (!Number.isFinite(val)) {
    throw new TypeError(`Expected finite meter value for "${name}", got ${val}`);
  }
}

export function buildingLocalAxes(angle = 0) {
  assertFiniteMeters(angle, 'angle');
  const sa = Math.sin(angle);
  const ca = Math.cos(angle);
  return {
    widthAxis: { x: sa, z: ca },
    depthAxis: { x: -ca, z: sa }
  };
}

export function stationLocalAxes(angle = 0) {
  assertFiniteMeters(angle, 'angle');
  const sa = Math.sin(angle);
  const ca = Math.cos(angle);
  return {
    depthAxis: { x: sa, z: ca },
    widthAxis: { x: ca, z: -sa }
  };
}

function computeCornersAndBounds(x, z, widthAxis, depthAxis, halfW, halfD) {
  const rawCorners = [
    [
      x - widthAxis.x * halfW - depthAxis.x * halfD,
      z - widthAxis.z * halfW - depthAxis.z * halfD
    ],
    [
      x + widthAxis.x * halfW - depthAxis.x * halfD,
      z + widthAxis.z * halfW - depthAxis.z * halfD
    ],
    [
      x + widthAxis.x * halfW + depthAxis.x * halfD,
      z + widthAxis.z * halfW + depthAxis.z * halfD
    ],
    [
      x - widthAxis.x * halfW + depthAxis.x * halfD,
      z - widthAxis.z * halfW + depthAxis.z * halfD
    ]
  ];

  // Ensure consistent positive signed area (CCW in XZ plane)
  let signed2 = 0;
  for (let i = 0; i < 4; i++) {
    const p = rawCorners[i];
    const q = rawCorners[(i + 1) % 4];
    signed2 += p[0] * q[1] - q[0] * p[1];
  }
  const corners = signed2 >= 0 ? rawCorners : rawCorners.reverse();

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < 4; i++) {
    const px = corners[i][0];
    const pz = corners[i][1];
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }

  return { corners, minX, maxX, minZ, maxZ };
}

export function createBuildingFootprint({ x, z, w, d, angle = 0 }) {
  assertFiniteMeters(x, 'x');
  assertFiniteMeters(z, 'z');
  assertFiniteMeters(w, 'w');
  assertFiniteMeters(d, 'd');
  assertFiniteMeters(angle, 'angle');
  if (w < 0 || d < 0) throw new RangeError(`Footprint width/depth must be non-negative (w=${w}, d=${d})`);

  const { widthAxis, depthAxis } = buildingLocalAxes(angle);
  const halfW = w * 0.5;
  const halfD = d * 0.5;
  const boundR = Math.hypot(halfW, halfD);
  const { corners, minX, maxX, minZ, maxZ } = computeCornersAndBounds(x, z, widthAxis, depthAxis, halfW, halfD);

  return {
    kind: 'building',
    unit: 'meters',
    x,
    z,
    w,
    d,
    halfW,
    halfD,
    angle,
    widthAxis,
    depthAxis,
    boundR,
    minX,
    maxX,
    minZ,
    maxZ,
    corners
  };
}

export function createStationFootprint({ x, z, w, d, angle = 0, padM = 0 }) {
  assertFiniteMeters(x, 'x');
  assertFiniteMeters(z, 'z');
  assertFiniteMeters(w, 'w');
  assertFiniteMeters(d, 'd');
  assertFiniteMeters(angle, 'angle');
  assertFiniteMeters(padM, 'padM');
  if (w < 0 || d < 0) throw new RangeError(`Station width/depth must be non-negative (w=${w}, d=${d})`);

  const { widthAxis, depthAxis } = stationLocalAxes(angle);
  const halfW = w * 0.5 + padM;
  const halfD = d * 0.5 + padM;
  const boundR = Math.hypot(halfW, halfD);
  const { corners, minX, maxX, minZ, maxZ } = computeCornersAndBounds(x, z, widthAxis, depthAxis, halfW, halfD);

  return {
    kind: 'station',
    unit: 'meters',
    x,
    z,
    w,
    d,
    padM,
    halfW,
    halfD,
    angle,
    widthAxis,
    depthAxis,
    boundR,
    minX,
    maxX,
    minZ,
    maxZ,
    corners
  };
}

export function footprintLocalToWorld(fp, localW, localD) {
  return {
    x: fp.x + fp.widthAxis.x * localW + fp.depthAxis.x * localD,
    z: fp.z + fp.widthAxis.z * localW + fp.depthAxis.z * localD
  };
}

export function worldToFootprintLocal(fp, wx, wz) {
  const dx = wx - fp.x;
  const dz = wz - fp.z;
  return {
    localW: dx * fp.widthAxis.x + dz * fp.widthAxis.z,
    localD: dx * fp.depthAxis.x + dz * fp.depthAxis.z
  };
}
