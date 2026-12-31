// Vite dev-only entry. No WebGPU code is imported by the production railway page.
import * as THREE from 'three';
import { createArchitecturalGeometries } from '../src/scene/archGeometries.js';
import { buildInstancedBuildingsBatch } from '../src/scene/buildings/instancing.js';
import { createAuditWorld, CASES, collectChunkBuildings } from './audit/world.mjs';

const out = document.querySelector('output');
const query = new URLSearchParams(location.search);
const requested = query.get('mode') || 'gl';
const tick = () => new Promise((resolve) => requestAnimationFrame(resolve));

function sample() {
  const { urbanData, terrain } = createAuditWorld(CASES[0], { includeUrban: true });
  const { buildings, stationStructures } = collectChunkBuildings(urbanData, 2, -2);
  const groups = new Map();
  const add = (b, terminal) => {
    const shape = terminal ? 'euro_chateau' : b.shape;
    if (!groups.has(shape)) groups.set(shape, []);
    groups.get(shape).push({
      ux: (b.x - 14337.5) * 0.01,
      uz: (b.z + 9862.5) * 0.01,
      baseY: terrain.sampleElevationWorld(b.x, b.z) * 0.0128,
      rotY: b.angle + Math.PI / 2,
      sw: (terminal ? b.d : b.w) * 0.01,
      sd: (terminal ? b.w : b.d) * 0.01,
      h: b.h * 0.01,
      colorHex: b.colorHex,
      roofColorHex: b.roofColorHex ?? b.towerColorHex ?? 0x49535b
    });
  };
  for (const b of buildings) add(b.building, false);
  for (const t of stationStructures.terminals) add(t.structure, true);
  return { groups, terminals: stationStructures.terminals.length, count: buildings.length };
}

// Match roof tint and wall color across backends using the same simplified
// opaque material. Production window shaders, terrain and traffic are excluded.
async function setup(mode) {
  if (mode === 'gl') {
    const material = new THREE.MeshLambertMaterial();
    material.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'attribute vec3 aRoofColor; attribute float aPartMask;\n' +
        shader.vertexShader.replace(
          '#include <color_vertex>',
          '#include <color_vertex>\n if (aPartMask > 0.99) vColor.xyz = aRoofColor;'
        );
    };
    return { renderer: new THREE.WebGLRenderer({ antialias: true }), material };
  }
  if (!navigator.gpu || query.has('noGPU')) throw new Error('当前环境没有可用的 WebGPU');
  const { WebGPURenderer, MeshLambertNodeMaterial } = await import('three/webgpu');
  const { attribute, float, mix, step } = await import('three/tsl');
  const renderer = new WebGPURenderer({ antialias: true, logarithmicDepthBuffer: false });
  await renderer.init();
  if (!renderer.backend.isWebGPUBackend) {
    renderer.dispose();
    throw new Error('未获得 WebGPU 后端');
  }
  if (mode === 'meshlet') {
    const { MeshletDrawingPipeline } = await import('three/addons/pipelines/MeshletDrawingPipeline.js');
    renderer.drawingPipeline = new MeshletDrawingPipeline({ lodThreshold: 1 });
  }
  const material = new MeshLambertNodeMaterial();
  material.colorNode = mix(
    attribute('aWallColor', 'vec3'),
    attribute('aRoofColor', 'vec3'),
    step(float(0.99), attribute('aPartMask', 'float'))
  );
  return { renderer, material };
}

async function run(sample, mode, reason = '') {
  const start = performance.now();
  const { renderer, material } = await setup(mode);
  const useGPU = mode !== 'gl';
  let lost = false;
  if (useGPU)
    renderer.onDeviceLost = () => {
      lost = true;
    };

  renderer.setSize(1280, 720, false);
  document.querySelector('canvas')?.remove();
  document.body.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdae7ee);
  const camera = new THREE.PerspectiveCamera(44, 1280 / 720, 0.02, 120);
  const light = new THREE.DirectionalLight(0xfff5de, 2.1);
  light.position.set(4, 9, 5);
  scene.add(light, new THREE.HemisphereLight(0xf2f9ff, 0xadb09c, 1.7));
  const geos = createArchitecturalGeometries();
  for (const [key, items] of sample.groups) {
    const mesh = buildInstancedBuildingsBatch({ items, baseGeo: geos[key] || geos.ikkodate_gable, material });
    if (useGPU) {
      mesh.geometry.setAttribute('aWallColor', mesh.instanceColor);
      mesh.instanceColor = null;
    }
    scene.add(mesh);
  }
  const position = (a) => {
    camera.position.set(14 * Math.sin(a), 12, 14 * Math.cos(a) + 5);
    camera.lookAt(0, 0, 5);
  };
  position(0);
  if (mode === 'meshlet') await renderer.drawingPipeline.prepareAsync(scene, camera);
  const prepared = performance.now() - start;
  renderer.render(scene, camera);
  await tick();
  const first = performance.now() - start;
  const times = [];
  let prev;
  for (let i = -60; i < 300; i++) {
    if (useGPU && i === 10 && query.has('simulateLoss')) renderer.onDeviceLost();
    if (lost) {
      renderer.dispose();
      throw new Error('WebGPU 设备丢失');
    }
    position((Math.max(0, i) * Math.PI) / 150);
    renderer.render(scene, camera);
    const t = await tick();
    if (i >= 0) times.push(t - prev);
    prev = t;
  }
  const sorted = times.slice().sort((a, b) => a - b);
  const pipeline = renderer.drawingPipeline;
  const result = {
    requested,
    mode,
    reason,
    buildings: sample.count,
    terminals: sample.terminals,
    prepared,
    first,
    median: sorted[150],
    p95: sorted[285],
    callsPerFrame: useGPU ? renderer.info.render.calls / 361 : renderer.info.render.calls,
    memory: { ...renderer.info.memory },
    meshlets: pipeline?.info ?? null
  };
  out.textContent = [
    mode.toUpperCase(),
    sample.count + ' 栋建筑',
    sample.terminals + ' 座站房',
    '首帧 ' + first.toFixed(1) + ' ms',
    '中位数 ' + result.median.toFixed(1) + ' ms',
    'P95 ' + result.p95.toFixed(1) + ' ms',
    result.meshlets ? result.meshlets.clusters + ' 个可见簇' : '',
    reason
  ]
    .filter(Boolean)
    .join('  ·  ');
  window.labResult = { ...result, times };
}

try {
  await tick();
  const data = sample();
  try {
    await run(data, requested);
  } catch (err) {
    if (requested === 'gl') throw err;
    await run(data, 'gl', String(err));
  }
} catch (err) {
  out.textContent = String(err);
  window.labResult = { error: String(err) };
  console.error(err);
}
