import test from 'node:test';
import assert from 'node:assert/strict';
import { TrackClearanceIndex } from '../src/scene/trackClearance.js';
import { WORLD_SCALE, ELEV_SCALE } from '../src/scene/units.js';

test('E01: TrackClearanceIndex preserves slope elevation, surface vs tunnel filtering, and meter adapters', () => {
  const idx = new TrackClearanceIndex();

  // Sloped surface viaduct from (0,0)@10m to (100,0)@20m
  const stakes = [
    { x: 0, z: 0, tx: 1, tz: 0, designY: 10, struct: 'bridge' },
    { x: 100, z: 0, tx: 1, tz: 0, designY: 20, struct: 'bridge' }
  ];
  const stake3DY = (s, off) => s.designY * ELEV_SCALE + off;
  idx.registerStakes(stakes, 0, 1, 0, 0.046, 0.022, 0.030, 'line_surf', stake3DY, 'auto');

  // Tunnel segment at (0, 50) -> (100, 50) at -10m
  const tunStakes = [
    { x: 0, z: 50, tx: 1, tz: 0, designY: -10, struct: 'tunnel' },
    { x: 100, z: 50, tx: 1, tz: 0, designY: -10, struct: 'tunnel' }
  ];
  idx.registerStakes(tunStakes, 0, 1, 0, 0.046, 0.022, 0.030, 'line_tun', stake3DY, 'tunnel');

  // Midpoint of sloped viaduct (x=50m -> ux=0.5) should have railY = 15 * ELEV_SCALE + 0.022
  const expectedMidY = 15 * ELEV_SCALE + 0.022;
  const sampledY = idx.sampleCorridorRailY('line_surf', 50 * WORLD_SCALE, 0, 0);
  assert.ok(Math.abs(sampledY - expectedMidY) < 1e-6);

  // Surface footprint check blocks surface track, ignores tunnel track!
  assert.equal(idx.isFootprintClearOfSurfaceMeters(50, 0, 1.0), false);
  assert.equal(idx.isFootprintClearOfSurfaceMeters(50, 50, 1.0), true);

  // 3D box check blocks inside train gauge, passes above or below gauge
  assert.equal(idx.isBoxClear(0.5, 0, 0.01, expectedMidY + 0.01, expectedMidY + 0.03), false);
  assert.equal(idx.isBoxClear(0.5, 0, 0.01, expectedMidY + 0.06, expectedMidY + 0.10), true);
  assert.equal(idx.isBoxClear(0.5, 0, 0.01, 0, expectedMidY - 0.01), true);
  assert.equal(idx.isBoxClear(0.5, 0, 0.01, expectedMidY + 0.01, expectedMidY + 0.03, 'line_surf'), true);

  // Tunnel check catches tunnel track only
  const tunY = -10 * ELEV_SCALE + 0.022;
  assert.equal(idx.isBoxClearOfTunnel(0.5, 0.5, 0.01, tunY + 0.01, tunY + 0.03), false);
  assert.equal(idx.isBoxClearOfTunnel(0.5, 0, 0.01, expectedMidY + 0.01, expectedMidY + 0.03), true);

  // maxRailYInRadius matches surface viaduct height and ignores tunnel
  assert.ok(Math.abs(idx.maxRailYInRadius(0.5, 0, 0.02) - expectedMidY) < 1e-6);
  assert.equal(idx.maxRailYInRadius(0.5, 0.5, 0.02), -Infinity);
});
