import * as THREE from 'three';
import { buildTopographicCanvas } from './mapTexture.js';
import { TrainSimulator } from '../core/trains.js';

/**
 * Pure Orthographic 2D Digital & Railway Cartography Map Renderer (Three.js WebGL)
 * Zero 3D perspective distortion, cursor-centered 2D map zooming, vector rivers,
 * cased OSM/Google-style roads & highways, flat outlined 2D building footprints,
 * OpenRailwayMap Single/Double/Quadruple track symbology, and 2D articulated moving trains.
 *
 * World scale: 1 Three.js unit = 100 meters (80km x 50km = 800 x 500 units)
 */
export const WORLD_SCALE = 0.01;

export class RailwayScene {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.terrain = null;
    this.urbanData = null;
    this.stations = [];
    this.lines = [];
    this.selectedLineId = null;
    this.followedTrainId = null;
    this.showTrainBadges = true;
    this.showContours = true;
    this.interactionMode = 'inspect'; // 'inspect' | 'add_station'

    // True 2D Orthographic Map Viewport State
    this.mapCenter = { x: 0, z: 0 };
    this.targetCenter = { x: 0, z: 0 };
    this.viewHeight = 540;       // vertical span in world units (540 = 54km)
    this.targetViewHeight = 540;
    this.minViewHeight = 4.5;    // 450m street-level closeup!
    this.maxViewHeight = 1150;   // 115km regional atlas overview

    // Progressive automated construction animation state
    this.constructionSpeed = 3.5;
    this.buildProgress = 1.0;
    this.isConstructing = false;
    this.activeBuildLineIdx = -1;

    // Physics-based train simulator
    this.trainSim = new TrainSimulator();
    this.trainVisuals = [];

    // 2D Map Layer Groups
    this.terrainMesh = null;
    this.frameGroup = new THREE.Group();
    this.hydroGroup = new THREE.Group();
    this.urbanGroup = new THREE.Group();
    this.railwayGroup = new THREE.Group();
    this.stationGroup = new THREE.Group();
    this.trainGroup = new THREE.Group();
    this.surveyCursorMesh = null;

    this.lineRenderRecords = [];
    this.labelElements = [];

    // Panning & input state
    this._isDragging = false;
    this._dragStartClient = { x: 0, y: 0 };
    this._dragPrevClient = { x: 0, y: 0 };
    this._dummy = new THREE.Object3D();
    this._clock = new THREE.Clock();

    this._initThree();
    this._initLabelsOverlay();
    this._bindEvents();
    this._animate = this._animate.bind(this);
    requestAnimationFrame(this._animate);
  }

  _initThree() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const aspect = w / h;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xc8dce8); // Soft atlas margin sea-grey

    const halfH = this.viewHeight * 0.5;
    const halfW = halfH * aspect;
    this.camera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, 200);
    // Pure straight-down 2D map orientation: +X East, +Z South (screen down)
    this.camera.position.set(0, 50, 0);
    this.camera.up.set(0, 0, -1);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.cursor = 'grab';

    this.scene.add(this.frameGroup);
    this.scene.add(this.hydroGroup);
    this.scene.add(this.urbanGroup);
    this.scene.add(this.railwayGroup);
    this.scene.add(this.stationGroup);
    this.scene.add(this.trainGroup);

    const cursorGeo = new THREE.RingGeometry(1.2, 2.6, 28);
    cursorGeo.rotateX(-Math.PI / 2);
    const cursorMat = new THREE.MeshBasicMaterial({
      color: 0xe53e3e,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      depthTest: false
    });
    this.surveyCursorMesh = new THREE.Mesh(cursorGeo, cursorMat);
    this.surveyCursorMesh.visible = false;
    this.surveyCursorMesh.renderOrder = 50;
    this.scene.add(this.surveyCursorMesh);
  }

  _initLabelsOverlay() {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'scene-labels-layer';
    this.container.appendChild(this.overlayEl);
  }

  _syncOrthoFrustum() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const aspect = w / Math.max(1, h);
    const halfH = this.viewHeight * 0.5;
    const halfW = halfH * aspect;

    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.position.set(this.mapCenter.x, 50, this.mapCenter.z);
    this.camera.lookAt(this.mapCenter.x, 0, this.mapCenter.z);
    this.camera.updateProjectionMatrix();
  }

  screenToWorld2D(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    const aspect = rect.width / Math.max(1, rect.height);
    const halfH = this.viewHeight * 0.5;
    const halfW = halfH * aspect;
    return {
      ux: this.mapCenter.x + ndcX * halfW,
      uz: this.mapCenter.z - ndcY * halfH,
      wx: (this.mapCenter.x + ndcX * halfW) / WORLD_SCALE,
      wz: (this.mapCenter.z - ndcY * halfH) / WORLD_SCALE
    };
  }

  worldToScreen2D(ux, uz) {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const aspect = w / Math.max(1, h);
    const halfH = this.viewHeight * 0.5;
    const halfW = halfH * aspect;
    const ndcX = (ux - this.mapCenter.x) / halfW;
    const ndcY = -(uz - this.mapCenter.z) / halfH;
    return {
      sx: (ndcX * 0.5 + 0.5) * w,
      sy: (-ndcY * 0.5 + 0.5) * h,
      visible: ndcX >= -1.08 && ndcX <= 1.08 && ndcY >= -1.08 && ndcY <= 1.08
    };
  }

  zoomByFactor(factor, pivotClientX = null, pivotClientY = null) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const cx = pivotClientX ?? rect.left + rect.width * 0.5;
    const cy = pivotClientY ?? rect.top + rect.height * 0.5;

    const before = this.screenToWorld2D(cx, cy);
    const newH = Math.max(this.minViewHeight, Math.min(this.maxViewHeight, this.targetViewHeight * factor));
    const ratio = newH / this.viewHeight;

    this.targetViewHeight = newH;
    if (!this.followedTrainId) {
      this.targetCenter.x = before.ux - (before.ux - this.mapCenter.x) * ratio;
      this.targetCenter.z = before.uz - (before.uz - this.mapCenter.z) * ratio;
    }
  }

  resetCameraOverview() {
    if (!this.terrain) return;
    this.followTrain(null);
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const aspect = w / Math.max(1, h);

    const mapW = this.terrain.widthM * WORLD_SCALE;
    const mapH = this.terrain.heightM * WORLD_SCALE;
    const fitH = Math.max(mapH * 1.06, (mapW / aspect) * 1.06);

    this.maxViewHeight = Math.max(900, fitH * 1.35);
    this.targetCenter.x = 0;
    this.targetCenter.z = 0;
    this.targetViewHeight = fitH;
    this.mapCenter.x = 0;
    this.mapCenter.z = 0;
    this.viewHeight = fitH;
    this._syncOrthoFrustum();
  }

  setContoursVisible(show) {
    this.showContours = show;
    if (this.terrain && this.terrainMesh) {
      const canvas = buildTopographicCanvas(this.terrain, this.urbanData, { showContours: show });
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      this.terrainMesh.material.map?.dispose();
      this.terrainMesh.material.map = tex;
      this.terrainMesh.material.needsUpdate = true;
    }
  }

  followTrain(trainId) {
    this.followedTrainId = trainId;
    if (trainId) {
      const tv = this.trainVisuals.find(v => v.simTrain.id === trainId);
      if (tv) {
        const hw = tv.simTrain.headWorld;
        this.targetCenter.x = hw.x;
        this.targetCenter.z = hw.z;
        // Zoom smoothly to neighborhood 2D map scale (~3.6 km tall) so houses, streets & multi-car train are super clear!
        this.targetViewHeight = Math.min(this.targetViewHeight, 36);
      }
    }
    if (this.callbacks.onSelectTrain) {
      const found = this.trainVisuals.find(v => v.simTrain.id === trainId)?.simTrain || null;
      this.callbacks.onSelectTrain(found);
    }
  }

  setTrainTimeMultiplier(mult) {
    this.trainSim.simTimeMultiplier = mult;
  }

  setShowTrainBadges(show) {
    this.showTrainBadges = show;
  }

  setInteractionMode(mode) {
    this.interactionMode = mode;
    this.renderer.domElement.style.cursor = mode === 'add_station' ? 'crosshair' : 'grab';
  }

  setConstructionSpeed(speed) {
    this.constructionSpeed = speed;
    if (speed >= 100 && this.isConstructing) {
      this.finishConstructionImmediately();
    }
  }

  finishConstructionImmediately() {
    this.buildProgress = 1.0;
    this.isConstructing = false;
    this.surveyCursorMesh.visible = false;
    this._applyConstructionDrawRanges(1.0);
    if (this.callbacks.onConstructionProgress) {
      this.callbacks.onConstructionProgress({ done: true, ratio: 1.0, activeLine: null });
    }
  }

  setWorld(terrain, stations, lines, urbanData, opts = { animateConstruction: true }) {
    this.terrain = terrain;
    this.stations = stations;
    this.lines = lines;
    this.urbanData = urbanData;

    this._buildFlat2DBaseMap(terrain, urbanData);
    this._buildVectorRivers(terrain);
    this._build2DUrbanAndRoads(urbanData);
    this.setNetwork(stations, lines, opts);
  }

  _buildFlat2DBaseMap(terrain, urbanData) {
    if (this.terrainMesh) {
      this.terrainMesh.geometry.dispose();
      this.terrainMesh.material.map?.dispose();
      this.terrainMesh.material.dispose();
      this.scene.remove(this.terrainMesh);
    }
    this._clearGroup(this.frameGroup);

    const wUnits = terrain.widthM * WORLD_SCALE;
    const hUnits = terrain.heightM * WORLD_SCALE;

    // Pure flat 2D map plane (MeshBasicMaterial = crisp unlit true cartographic colors!)
    const geo = new THREE.PlaneGeometry(wUnits, hUnits, 1, 1);
    geo.rotateX(-Math.PI / 2);

    const topoCanvas = buildTopographicCanvas(terrain, urbanData, { showContours: this.showContours });
    const tex = new THREE.CanvasTexture(topoCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;

    const mat = new THREE.MeshBasicMaterial({ map: tex });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.position.y = 0.0;
    this.terrainMesh.renderOrder = 0;
    this.scene.add(this.terrainMesh);

    // Subtle 2D atlas border frame around map sheet
    const borderPts = [
      new THREE.Vector3(-wUnits / 2, 0.5, -hUnits / 2),
      new THREE.Vector3(wUnits / 2, 0.5, -hUnits / 2),
      new THREE.Vector3(wUnits / 2, 0.5, hUnits / 2),
      new THREE.Vector3(-wUnits / 2, 0.5, hUnits / 2),
      new THREE.Vector3(-wUnits / 2, 0.5, -hUnits / 2)
    ];
    const borderGeo = new THREE.BufferGeometry().setFromPoints(borderPts);
    const borderLine = new THREE.Line(borderGeo, new THREE.LineBasicMaterial({ color: 0x516878 }));
    borderLine.renderOrder = 45;
    this.frameGroup.add(borderLine);
  }

  /**
   * True 2D vector river ribbons (stay razor-sharp at 400m street zoom!)
   */
  _buildVectorRivers(terrain) {
    this._clearGroup(this.hydroGroup);
    for (const river of terrain.rivers) {
      if (river.length < 3) continue;
      const stakes = river.map((pt, i) => {
        const prev = river[Math.max(0, i - 1)];
        const next = river[Math.min(river.length - 1, i + 1)];
        const dx = next.x - prev.x;
        const dz = next.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        return {
          x: pt.x,
          z: pt.z,
          tx: dx / len,
          tz: dz / len,
          halfW: Math.max(0.14, pt.flux * 0.42)
        };
      });

      const bankGeo = this._createVariableWidth2DRibbon(stakes, 0.06, 0.03);
      const bankMesh = new THREE.Mesh(bankGeo, new THREE.MeshBasicMaterial({ color: 0x6ba2c7, side: THREE.DoubleSide }));
      bankMesh.renderOrder = 2;

      const waterGeo = this._createVariableWidth2DRibbon(stakes, 0.0, 0.035);
      const waterMesh = new THREE.Mesh(waterGeo, new THREE.MeshBasicMaterial({ color: 0x96c7e8, side: THREE.DoubleSide }));
      waterMesh.renderOrder = 3;

      this.hydroGroup.add(bankMesh, waterMesh);
    }
  }

  _createVariableWidth2DRibbon(stakes, extraHalfW, yLevel) {
    const positions = [];
    const indices = [];
    for (let i = 0; i < stakes.length; i++) {
      const s = stakes[i];
      const nx = -s.tz;
      const nz = s.tx;
      const hw = s.halfW + extraHalfW;
      const cx = s.x * WORLD_SCALE;
      const cz = s.z * WORLD_SCALE;
      positions.push(cx - nx * hw, yLevel, cz - nz * hw);
      positions.push(cx + nx * hw, yLevel, cz + nz * hw);
      if (i < stakes.length - 1) {
        const b = i * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
  }

  /**
   * Build pure 2D Map Vector Streets, Cased Highways, Outlined 2D Building Footprints & Parkland Patches
   */
  _build2DUrbanAndRoads(urbanData) {
    this._clearGroup(this.urbanGroup);
    if (!urbanData) return;

    // 1. Flat 2D Woodland / Parkland circles on foothills (subtle 2D cartographic green dots)
    if (urbanData.trees && urbanData.trees.length > 0) {
      const dotGeo = new THREE.CircleGeometry(0.24, 10);
      dotGeo.rotateX(-Math.PI / 2);
      const dotMat = new THREE.MeshBasicMaterial({
        color: 0xbed8b4,
        transparent: true,
        opacity: 0.55
      });
      const inst = new THREE.InstancedMesh(dotGeo, dotMat, urbanData.trees.length);
      for (let i = 0; i < urbanData.trees.length; i++) {
        const t = urbanData.trees[i];
        this._dummy.position.set(t.x * WORLD_SCALE, 0.02, t.z * WORLD_SCALE);
        this._dummy.rotation.set(0, 0, 0);
        const s = t.scale * 1.15;
        this._dummy.scale.set(s, 1, s);
        this._dummy.updateMatrix();
        inst.setMatrixAt(i, this._dummy.matrix);
      }
      inst.renderOrder = 1;
      this.urbanGroup.add(inst);
    }

    // 2. Vector Winding Back-Alleys & Neighborhood Streets (路地・生活道路)
    if (urbanData.localStreets.length > 0) {
      const casingMesh = this._buildBatchedSegmentQuads(urbanData.localStreets, 0.058, 0.06, 0xc9c2b5, 4);
      const fillMesh = this._buildBatchedSegmentQuads(urbanData.localStreets, 0.038, 0.065, 0xffffff, 5);
      this.urbanGroup.add(casingMesh, fillMesh);
    }

    // 3. Vector Radial Arterial Spokes & Ekimae Rotaries (駅前ロータリー・放射線状幹線道路)
    if (urbanData.avenues.length > 0) {
      const casingMesh = this._buildBatchedSegmentQuads(urbanData.avenues, 0.112, 0.07, 0xb8b0a1, 6);
      const fillMesh = this._buildBatchedSegmentQuads(urbanData.avenues, 0.080, 0.075, 0xffffff, 7);
      this.urbanGroup.add(casingMesh, fillMesh);
    }

    // 4. Intercity National Highways (classic 2D map amber-gold fill #fbd38d with dark-ochre casing #c98a2c!)
    for (const hwy of urbanData.highways) {
      if (hwy.points.length < 2) continue;
      const roadStakes = hwy.points.map((p, idx) => {
        const prev = hwy.points[Math.max(0, idx - 1)];
        const next = hwy.points[Math.min(hwy.points.length - 1, idx + 1)];
        const dx = next.x - prev.x;
        const dz = next.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        return { x: p.x, z: p.z, tx: dx / len, tz: dz / len };
      });

      const caseGeo = this._create2DRibbonGeometry(roadStakes, 0, roadStakes.length - 1, 0, 0.19, 0.085);
      const caseMesh = new THREE.Mesh(caseGeo, new THREE.MeshBasicMaterial({ color: 0xc78c32, side: THREE.DoubleSide }));
      caseMesh.renderOrder = 8;

      const fillGeo = this._create2DRibbonGeometry(roadStakes, 0, roadStakes.length - 1, 0, 0.135, 0.09);
      const fillMesh = new THREE.Mesh(fillGeo, new THREE.MeshBasicMaterial({ color: 0xfbe09c, side: THREE.DoubleSide }));
      fillMesh.renderOrder = 9;

      this.urbanGroup.add(caseMesh, fillMesh);
    }

    // 4b. 400m Station TOD Core Catchment Dashed Rings (400m 站前 TOD 核心圈标识线)
    if (urbanData.todCircles && urbanData.todCircles.length > 0) {
      for (const tc of urbanData.todCircles) {
        const rUnits = tc.radiusM * WORLD_SCALE; // 400m = 4.0 units
        const segs = 64;
        const dashPts = [];
        for (let s = 0; s < segs; s += 2) {
          const a0 = (s / segs) * Math.PI * 2;
          const a1 = ((s + 1) / segs) * Math.PI * 2;
          dashPts.push(
            new THREE.Vector3(tc.x * WORLD_SCALE + Math.cos(a0) * rUnits, 0.15, tc.z * WORLD_SCALE + Math.sin(a0) * rUnits),
            new THREE.Vector3(tc.x * WORLD_SCALE + Math.cos(a1) * rUnits, 0.15, tc.z * WORLD_SCALE + Math.sin(a1) * rUnits)
          );
        }
        const ringGeo = new THREE.BufferGeometry().setFromPoints(dashPts);
        const ringMat = new THREE.LineBasicMaterial({
          color: 0xc9533b,
          transparent: true,
          opacity: 0.48
        });
        const ringLines = new THREE.LineSegments(ringGeo, ringMat);
        ringLines.renderOrder = 13;
        this.urbanGroup.add(ringLines);
      }
    }

    // 5. Flat Outlined 2D Architectural Building Footprints + 400m High-Rise 2D Cartographic Cast Shadows & Tower Cores!
    const allFootprints = [
      ...urbanData.buildings,
      ...urbanData.stationStructures
    ];

    if (allFootprints.length > 0) {
      const planeGeo = new THREE.PlaneGeometry(1, 1);
      planeGeo.rotateX(-Math.PI / 2);

      // Count high-rises (inside 400m TOD core) for 2D cartographic drop-shadows & rooftop tower cores
      const highRises = allFootprints.filter(b => b.isHighRise);

      if (highRises.length > 0) {
        const shadowMat = new THREE.MeshBasicMaterial({
          color: 0x263542,
          transparent: true,
          opacity: 0.24
        });
        const shadowInst = new THREE.InstancedMesh(planeGeo, shadowMat, highRises.length);
        shadowInst.renderOrder = 9;

        const towerMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
        const towerInst = new THREE.InstancedMesh(planeGeo, towerMat, highRises.length);
        towerInst.renderOrder = 12;

        const tCol = new THREE.Color();
        for (let i = 0; i < highRises.length; i++) {
          const b = highRises[i];
          const wx = b.x * WORLD_SCALE;
          const wz = b.z * WORLD_SCALE;
          const sw = b.w * WORLD_SCALE;
          const sd = b.d * WORLD_SCALE;
          // Height-proportional SE cartographic 2D shadow offset (makes 400m skyscrapers pop on a 2D map!)
          const shOff = Math.min(0.42, b.h * 0.0028);

          this._dummy.position.set(wx + shOff, 0.096, wz + shOff);
          this._dummy.rotation.set(0, b.angle, 0);
          this._dummy.scale.set(sw + 0.02, 1, sd + 0.02);
          this._dummy.updateMatrix();
          shadowInst.setMatrixAt(i, this._dummy.matrix);

          // Inset rooftop tower core (podium + tower 2D architectural plan detail)
          this._dummy.position.set(wx, 0.112, wz);
          this._dummy.scale.set(sw * 0.58, 1, sd * 0.58);
          this._dummy.updateMatrix();
          towerInst.setMatrixAt(i, this._dummy.matrix);
          tCol.setHex(b.towerColorHex || b.colorHex);
          towerInst.setColorAt(i, tCol);
        }
        if (towerInst.instanceColor) towerInst.instanceColor.needsUpdate = true;
        this.urbanGroup.add(shadowInst, towerInst);
      }

      // Layer A: Crisp 1px-style architectural outline border
      const borderMat = new THREE.MeshBasicMaterial({ color: 0xa8a093 });
      const borderInst = new THREE.InstancedMesh(planeGeo, borderMat, allFootprints.length);
      borderInst.renderOrder = 10;

      // Layer B: Colored flat 2D building roof fill
      const fillMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const fillInst = new THREE.InstancedMesh(planeGeo, fillMat, allFootprints.length);
      fillInst.renderOrder = 11;

      const col = new THREE.Color();
      for (let i = 0; i < allFootprints.length; i++) {
        const b = allFootprints[i];
        const wx = b.x * WORLD_SCALE;
        const wz = b.z * WORLD_SCALE;
        const sw = b.w * WORLD_SCALE;
        const sd = b.d * WORLD_SCALE;
        const isCanopy = b.kind === 'canopy';
        const yBase = isCanopy ? 0.29 : 0.10;
        const borderPad = b.isHighRise ? 0.042 : 0.026;

        this._dummy.position.set(wx, yBase, wz);
        this._dummy.rotation.set(0, b.angle, 0);
        this._dummy.scale.set(sw + borderPad, 1, sd + borderPad);
        this._dummy.updateMatrix();
        borderInst.setMatrixAt(i, this._dummy.matrix);

        this._dummy.position.set(wx, yBase + 0.004, wz);
        this._dummy.scale.set(sw, 1, sd);
        this._dummy.updateMatrix();
        fillInst.setMatrixAt(i, this._dummy.matrix);

        col.setHex(b.colorHex);
        fillInst.setColorAt(i, col);
      }
      if (fillInst.instanceColor) fillInst.instanceColor.needsUpdate = true;

      this.urbanGroup.add(borderInst, fillInst);
    }
  }

  _buildBatchedSegmentQuads(segments, halfWidth, yLevel, colorHex, renderOrder) {
    const positions = new Float32Array(segments.length * 12);
    const indices = new Uint32Array(segments.length * 6);

    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const x0 = s.x0 * WORLD_SCALE;
      const z0 = s.z0 * WORLD_SCALE;
      const x1 = s.x1 * WORLD_SCALE;
      const z1 = s.z1 * WORLD_SCALE;
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz) || 1;
      const nx = (-dz / len) * halfWidth;
      const nz = (dx / len) * halfWidth;
      // Slightly extend ends by halfWidth*0.6 for seamless street intersections
      const ex = (dx / len) * halfWidth * 0.6;
      const ez = (dz / len) * halfWidth * 0.6;

      const p = i * 12;
      positions[p]     = x0 - ex - nx; positions[p + 1]  = yLevel; positions[p + 2]  = z0 - ez - nz;
      positions[p + 3] = x0 - ex + nx; positions[p + 4]  = yLevel; positions[p + 5]  = z0 - ez + nz;
      positions[p + 6] = x1 + ex - nx; positions[p + 7]  = yLevel; positions[p + 8]  = z1 + ez - nz;
      positions[p + 9] = x1 + ex + nx; positions[p + 10] = yLevel; positions[p + 11] = z1 + ez + nz;

      const vc = i * 4;
      const ic = i * 6;
      indices[ic]     = vc;
      indices[ic + 1] = vc + 1;
      indices[ic + 2] = vc + 2;
      indices[ic + 3] = vc + 1;
      indices[ic + 4] = vc + 3;
      indices[ic + 5] = vc + 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide }));
    mesh.renderOrder = renderOrder;
    return mesh;
  }

  setNetwork(stations, lines, opts = { animateConstruction: true }) {
    this.stations = stations;
    this.lines = lines;

    this._clearGroup(this.stationGroup);
    this._clearGroup(this.railwayGroup);
    this._clearGroup(this.trainGroup);
    this._clearLabels();

    this.lineRenderRecords = [];
    this.trainVisuals = [];

    this._build2DStationSymbols(stations);
    this._build2DRailwayLines(lines);
    this._build2DTrains(lines);

    if (opts.animateConstruction && this.constructionSpeed < 100 && lines.length > 0) {
      this.buildProgress = 0.0;
      this.isConstructing = true;
      this._applyConstructionDrawRanges(0.0);
    } else {
      this.finishConstructionImmediately();
    }
  }

  selectLine(lineId) {
    this.selectedLineId = lineId;
    for (const rec of this.lineRenderRecords) {
      const isSelected = rec.line.id === lineId;
      const hasSelection = Boolean(lineId);
      rec.highlightMesh.visible = isSelected;
      for (const mat of rec.dimmableMaterials) {
        mat.opacity = !hasSelection ? mat.userData.baseOpacity : isSelected ? 1.0 : 0.38;
      }
    }
  }

  _build2DStationSymbols(stations) {
    for (const st of stations) {
      const x = st.x * WORLD_SCALE;
      const z = st.z * WORLD_SCALE;
      const isHub = st.tier === '特等枢纽';
      const isMajor = st.tier === '一等干线站';
      const radius = isHub ? 1.95 : isMajor ? 1.50 : 1.12;

      const holder = new THREE.Group();
      holder.position.set(x, 0.38, z);

      const outerGeo = new THREE.CircleGeometry(radius, 28);
      outerGeo.rotateX(-Math.PI / 2);
      const outer = new THREE.Mesh(outerGeo, new THREE.MeshBasicMaterial({ color: 0x1a252e, depthTest: false }));
      outer.renderOrder = 36;
      holder.add(outer);

      const innerGeo = new THREE.CircleGeometry(radius * 0.68, 28);
      innerGeo.rotateX(-Math.PI / 2);
      const inner = new THREE.Mesh(innerGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
      inner.renderOrder = 37;
      holder.add(inner);

      if (isHub || isMajor) {
        const coreGeo = new THREE.CircleGeometry(radius * 0.36, 20);
        coreGeo.rotateX(-Math.PI / 2);
        const core = new THREE.Mesh(
          coreGeo,
          new THREE.MeshBasicMaterial({ color: isHub ? 0xd93829 : 0x7a2048, depthTest: false })
        );
        core.renderOrder = 38;
        holder.add(core);
      }

      this.stationGroup.add(holder);

      const el = document.createElement('div');
      el.className = `map-station-label ${isHub ? 'tier-hub' : isMajor ? 'tier-major' : 'tier-local'}`;
      el.innerHTML = `<span class="st-dot"></span><span class="st-name">${st.name}</span><span class="st-elev">${st.populationWan}万</span>`;
      this.overlayEl.appendChild(el);
      this.labelElements.push({ el, type: 'station', x, z });
    }

    // Add zoom-responsive 400m TOD Functional Facility POI badges (商业 / 办公 / ✚医院 / 消防 / 市役所)
    if (this.urbanData && this.urbanData.todPois) {
      for (const poi of this.urbanData.todPois) {
        const pel = document.createElement('div');
        pel.className = `map-tod-poi poi-${poi.funcType}`;
        pel.textContent = poi.shortTag;
        this.overlayEl.appendChild(pel);
        this.labelElements.push({
          el: pel,
          type: 'poi',
          x: poi.x * WORLD_SCALE,
          z: poi.z * WORLD_SCALE
        });
      }
    }
  }

  /**
   * Authentic 2D OpenRailwayMap / JR Cartographic Track Symbology:
   * - Single track: Cased slate-teal line with alternating black & white 2D railway dashes + diamond passing loops!
   * - Double track: White right-of-way casing + 2 crisp parallel vermilion-crimson tracks!
   * - Quadruple track: Wide railway corridor + 4 crisp parallel tracks (2 inner express + 2 outer local)!
   */
  _build2DRailwayLines(lines) {
    for (const line of lines) {
      const group = new THREE.Group();
      const dimmableMaterials = [];
      const progressiveGeometries = [];

      const stakes = line.stakes;
      const trackCount = line.trackSpec.trackCount;

      const bedHalfWidth = trackCount === 4 ? 1.56 : trackCount === 2 ? 0.92 : 0.44;
      const trackOffsets =
        trackCount === 4 ? [-1.10, -0.37, 0.37, 1.10] :
        trackCount === 2 ? [-0.42, 0.42] :
        [0.0];
      const railHalfWidth = trackCount === 4 ? 0.14 : trackCount === 2 ? 0.16 : 0.20;

      const primaryColor = new THREE.Color(line.trackSpec.colorHex);
      const expressColor = new THREE.Color(0xd93829);

      // Selection yellow highlight halo
      const haloGeo = this._create2DRibbonGeometry(stakes, 0, stakes.length - 1, 0, bedHalfWidth + 0.85, 0.16);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffc107,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide
      });
      const highlightMesh = new THREE.Mesh(haloGeo, haloMat);
      highlightMesh.visible = false;
      highlightMesh.renderOrder = 14;
      group.add(highlightMesh);

      for (const seg of line.segments) {
        const i0 = seg.startIndex;
        const i1 = seg.endIndex;
        if (i1 <= i0) continue;

        const stakeStartRatio = i0 / Math.max(1, stakes.length - 1);
        const stakeEndRatio = i1 / Math.max(1, stakes.length - 1);

        if (seg.type === 'tunnel') {
          // 2D Map Tunnel: crisp dashed alignment + ][ portal symbols
          for (let ti = 0; ti < trackOffsets.length; ti++) {
            const tunnelGeo = this._create2DRibbonGeometry(stakes, i0, i1, trackOffsets[ti], railHalfWidth * 0.95, 0.21, true);
            const tunnelMat = new THREE.MeshBasicMaterial({
              color: primaryColor,
              transparent: true,
              opacity: 0.48,
              side: THREE.DoubleSide
            });
            tunnelMat.userData.baseOpacity = 0.48;
            dimmableMaterials.push(tunnelMat);
            const tunnelMesh = new THREE.Mesh(tunnelGeo, tunnelMat);
            tunnelMesh.renderOrder = 19;
            group.add(tunnelMesh);
            progressiveGeometries.push({ geo: tunnelGeo, startR: stakeStartRatio, endR: stakeEndRatio });
          }

          if (seg.lengthM >= 150) {
            this._add2DTunnelPortal(group, stakes[i0], bedHalfWidth + 0.45, 1);
            this._add2DTunnelPortal(group, stakes[i1], bedHalfWidth + 0.45, -1);
          }
        } else {
          const isBridge = seg.type === 'bridge';

          // Outer dark casing (extra bold steel girder casing on bridges!)
          const outerCaseGeo = this._create2DRibbonGeometry(
            stakes,
            i0,
            i1,
            0,
            bedHalfWidth + (isBridge ? 0.36 : 0.14),
            0.18
          );
          const outerCaseMat = new THREE.MeshBasicMaterial({
            color: isBridge ? 0x1e2d38 : 0x8f887d,
            transparent: true,
            opacity: isBridge ? 0.95 : 0.65,
            side: THREE.DoubleSide
          });
          outerCaseMat.userData.baseOpacity = isBridge ? 0.95 : 0.65;
          dimmableMaterials.push(outerCaseMat);
          const outerCaseMesh = new THREE.Mesh(outerCaseGeo, outerCaseMat);
          outerCaseMesh.renderOrder = 15;
          group.add(outerCaseMesh);
          progressiveGeometries.push({ geo: outerCaseGeo, startR: stakeStartRatio, endR: stakeEndRatio });

          // Crisp white / light map railway corridor fill
          const bedGeo = this._create2DRibbonGeometry(stakes, i0, i1, 0, bedHalfWidth, 0.19);
          const bedMat = new THREE.MeshBasicMaterial({
            color: isBridge ? 0xf2f6f9 : 0xfaf8f2,
            transparent: true,
            opacity: 0.96,
            side: THREE.DoubleSide
          });
          bedMat.userData.baseOpacity = 0.96;
          dimmableMaterials.push(bedMat);
          const bedMesh = new THREE.Mesh(bedGeo, bedMat);
          bedMesh.renderOrder = 16;
          group.add(bedMesh);
          progressiveGeometries.push({ geo: bedGeo, startR: stakeStartRatio, endR: stakeEndRatio });

          // Parallel vector tracks (1, 2, or 4 tracks!)
          for (let ti = 0; ti < trackOffsets.length; ti++) {
            const offset = trackOffsets[ti];
            const isInnerExpress = trackCount === 4 && (ti === 1 || ti === 2);
            const tGeo = this._create2DRibbonGeometry(stakes, i0, i1, offset, railHalfWidth, 0.21);
            const tMat = new THREE.MeshBasicMaterial({
              color: isInnerExpress ? expressColor : primaryColor,
              transparent: true,
              opacity: 0.98,
              side: THREE.DoubleSide
            });
            tMat.userData.baseOpacity = 0.98;
            dimmableMaterials.push(tMat);
            const tMesh = new THREE.Mesh(tGeo, tMat);
            tMesh.renderOrder = 20;
            group.add(tMesh);
            progressiveGeometries.push({ geo: tGeo, startR: stakeStartRatio, endR: stakeEndRatio });
          }

          // Classic 2D map alternating white ticks on Single Track (classic JR / 国铁黑白单线符号!)
          if (trackCount === 1) {
            const whiteDashesGeo = this._create2DRibbonGeometry(stakes, i0, i1, 0, railHalfWidth * 0.66, 0.22, true);
            const whiteDashesMat = new THREE.MeshBasicMaterial({
              color: 0xffffff,
              transparent: true,
              opacity: 0.95,
              side: THREE.DoubleSide
            });
            whiteDashesMat.userData.baseOpacity = 0.95;
            dimmableMaterials.push(whiteDashesMat);
            const whiteDashesMesh = new THREE.Mesh(whiteDashesGeo, whiteDashesMat);
            whiteDashesMesh.renderOrder = 21;
            group.add(whiteDashesMesh);
            progressiveGeometries.push({ geo: whiteDashesGeo, startR: stakeStartRatio, endR: stakeEndRatio });
          }
        }
      }

      // 2D Passing Sidings (会让站侧线) on single-track corridors
      for (const siding of line.passingSidings) {
        this._add2DPassingSiding(group, line, siding, primaryColor, dimmableMaterials);
      }

      const midStake = stakes[Math.floor(stakes.length * 0.5)];
      if (midStake) {
        const badge = document.createElement('div');
        badge.className = `map-line-badge spec-${line.trackType}`;
        badge.innerHTML = `<span class="badge-tag">${line.trackSpec.shortLabel.split(' ')[0]}</span><span>${line.name.split(' ')[0]}</span>`;
        badge.addEventListener('click', e => {
          e.stopPropagation();
          if (this.callbacks.onSelectLine) this.callbacks.onSelectLine(line.id);
        });
        this.overlayEl.appendChild(badge);
        this.labelElements.push({
          el: badge,
          type: 'line',
          lineId: line.id,
          x: midStake.x * WORLD_SCALE,
          z: midStake.z * WORLD_SCALE
        });
      }

      this.railwayGroup.add(group);
      this.lineRenderRecords.push({
        line,
        group,
        highlightMesh,
        dimmableMaterials,
        progressiveGeometries
      });
    }
  }

  /**
   * Build crisp flat 2D Top-Down Articulated Multi-Car Trains!
   * Every car is a clean 2D outlined capsule/rectangle with pointed cab nose on lead cars & colored freight containers.
   */
  _build2DTrains(lines) {
    const simFleet = this.trainSim.buildFleet(lines);

    const outlineGeo = new THREE.PlaneGeometry(0.50, 1.32);
    outlineGeo.rotateX(-Math.PI / 2);

    const bodyGeo = new THREE.PlaneGeometry(0.38, 1.18);
    bodyGeo.rotateX(-Math.PI / 2);

    const stripeGeo = new THREE.PlaneGeometry(0.16, 1.04);
    stripeGeo.rotateX(-Math.PI / 2);

    // Pointed aerodynamic 2D cab nose triangle (+Z forward)
    const noseShape = new THREE.Shape();
    noseShape.moveTo(-0.19, -0.58);
    noseShape.lineTo(0.19, -0.58);
    noseShape.lineTo(0.0, -0.92);
    noseShape.closePath();
    const noseGeo = new THREE.ShapeGeometry(noseShape);
    noseGeo.rotateX(Math.PI / 2);

    for (const simTrain of simFleet) {
      const cls = simTrain.cls;
      const cars = [];
      const materials = [];

      for (let ci = 0; ci < cls.carCount; ci++) {
        const carHolder = new THREE.Group();

        // Dark 2D cartographic outline casing
        const outMat = new THREE.MeshBasicMaterial({
          color: 0x18222a,
          transparent: true,
          opacity: 0.96,
          depthTest: false
        });
        materials.push(outMat);
        const outMesh = new THREE.Mesh(outlineGeo, outMat);
        outMesh.position.y = 0.31;
        outMesh.renderOrder = 30;
        carHolder.add(outMesh);

        // Main 2D car color fill
        const fillHex =
          cls.isFreight && ci > 0
            ? cls.wagonColors[(ci + simTrain.lineIndex) % cls.wagonColors.length]
            : cls.bodyColor;
        const bodyMat = new THREE.MeshBasicMaterial({
          color: fillHex,
          transparent: true,
          opacity: 0.98,
          depthTest: false
        });
        materials.push(bodyMat);
        const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
        bodyMesh.position.y = 0.32;
        bodyMesh.renderOrder = 31;
        carHolder.add(bodyMesh);

        // Center livery stripe on passenger trains & lead locomotive
        if (!cls.isFreight || ci === 0) {
          const stMat = new THREE.MeshBasicMaterial({
            color: cls.stripeColor,
            transparent: true,
            opacity: 0.98,
            depthTest: false
          });
          materials.push(stMat);
          const stMesh = new THREE.Mesh(stripeGeo, stMat);
          stMesh.position.y = 0.33;
          stMesh.renderOrder = 32;
          carHolder.add(stMesh);
        }

        // Aerodynamic directional nose pointer on lead car (ci === 0)
        if (ci === 0) {
          const noseMat = new THREE.MeshBasicMaterial({
            color: cls.stripeColor,
            transparent: true,
            opacity: 0.98,
            side: THREE.DoubleSide,
            depthTest: false
          });
          materials.push(noseMat);
          const noseMesh = new THREE.Mesh(noseGeo, noseMat);
          noseMesh.position.y = 0.33;
          noseMesh.renderOrder = 32;
          carHolder.add(noseMesh);
        }

        this.trainGroup.add(carHolder);
        cars.push(carHolder);
      }

      const badgeEl = document.createElement('div');
      badgeEl.className = `map-train-badge cls-${cls.code}`;
      badgeEl.innerHTML = `<span class="tr-no">${simTrain.trainNo}</span><span class="tr-spd">0km/h</span>`;
      badgeEl.title = '点击锁定 2D 地图视角跟随该列车';
      badgeEl.addEventListener('click', e => {
        e.stopPropagation();
        this.followTrain(this.followedTrainId === simTrain.id ? null : simTrain.id);
      });
      this.overlayEl.appendChild(badgeEl);

      this.trainVisuals.push({
        simTrain,
        cars,
        materials,
        badgeEl,
        spdSpan: badgeEl.querySelector('.tr-spd')
      });
    }
  }

  _create2DRibbonGeometry(stakes, i0, i1, lateralOffset, halfWidth, yLevel, dashed = false) {
    const positions = [];
    const indices = [];

    if (dashed) {
      let vertCount = 0;
      for (let i = i0; i < i1; i++) {
        if (i % 2 === 1) continue;
        const sA = stakes[i];
        const sB = stakes[i + 1];
        for (const s of [sA, sB]) {
          const nx = -s.tz;
          const nz = s.tx;
          const cx = s.x * WORLD_SCALE + nx * lateralOffset;
          const cz = s.z * WORLD_SCALE + nz * lateralOffset;
          positions.push(cx - nx * halfWidth, yLevel, cz - nz * halfWidth);
          positions.push(cx + nx * halfWidth, yLevel, cz + nz * halfWidth);
        }
        indices.push(vertCount, vertCount + 1, vertCount + 2, vertCount + 1, vertCount + 3, vertCount + 2);
        vertCount += 4;
      }
    } else {
      for (let i = i0; i <= i1; i++) {
        const s = stakes[i];
        const nx = -s.tz;
        const nz = s.tx;
        const cx = s.x * WORLD_SCALE + nx * lateralOffset;
        const cz = s.z * WORLD_SCALE + nz * lateralOffset;
        positions.push(cx - nx * halfWidth, yLevel, cz - nz * halfWidth);
        positions.push(cx + nx * halfWidth, yLevel, cz + nz * halfWidth);
        if (i < i1) {
          const base = (i - i0) * 2;
          indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.userData = { totalIndices: indices.length };
    return geo;
  }

  _add2DTunnelPortal(group, stake, halfSpan, dirSign) {
    const nx = -stake.tz;
    const nz = stake.tx;
    const tx = stake.tx * dirSign;
    const tz = stake.tz * dirSign;
    const cx = stake.x * WORLD_SCALE;
    const cz = stake.z * WORLD_SCALE;
    const wing = 0.68;

    const pts = [
      new THREE.Vector3(cx - nx * halfSpan + tx * wing, 0.26, cz - nz * halfSpan + tz * wing),
      new THREE.Vector3(cx - nx * halfSpan, 0.26, cz - nz * halfSpan),
      new THREE.Vector3(cx + nx * halfSpan, 0.26, cz + nz * halfSpan),
      new THREE.Vector3(cx + nx * halfSpan + tx * wing, 0.26, cz + nz * halfSpan + tz * wing)
    ];
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: 0x1f2d38, depthTest: false });
    const portalLine = new THREE.Line(geo, mat);
    portalLine.renderOrder = 25;
    group.add(portalLine);
  }

  _add2DPassingSiding(group, line, siding, color, dimmableMaterials) {
    const stakes = line.stakes;
    const i0 = Math.max(1, siding.stakeIndex - 4);
    const i1 = Math.min(stakes.length - 2, siding.stakeIndex + 4);
    if (i1 - i0 < 4) return;

    const positions = [];
    const indices = [];
    const maxOffset = 0.72;
    const hw = 0.16;

    for (let i = i0; i <= i1; i++) {
      const t = (i - i0) / (i1 - i0);
      const env = Math.sin(t * Math.PI);
      const lat = maxOffset * Math.min(1, env * 1.65);
      const s = stakes[i];
      const nx = -s.tz;
      const nz = s.tx;
      const cx = s.x * WORLD_SCALE + nx * lat;
      const cz = s.z * WORLD_SCALE + nz * lat;

      positions.push(cx - nx * hw, 0.21, cz - nz * hw);
      positions.push(cx + nx * hw, 0.21, cz + nz * hw);

      if (i < i1) {
        const b = (i - i0) * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);

    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide
    });
    mat.userData.baseOpacity = 0.96;
    dimmableMaterials.push(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 20;
    group.add(mesh);
  }

  _applyConstructionDrawRanges(globalRatio) {
    const nLines = this.lineRenderRecords.length;
    if (nLines === 0) return;

    const scaled = globalRatio * nLines;
    const activeIdx = Math.min(nLines - 1, Math.floor(scaled));
    this.activeBuildLineIdx = activeIdx;

    for (let i = 0; i < nLines; i++) {
      const rec = this.lineRenderRecords[i];
      const lineRatio = i < activeIdx ? 1.0 : i > activeIdx ? 0.0 : scaled - activeIdx;

      for (const item of rec.progressiveGeometries) {
        const total = item.geo.userData.totalIndices;
        if (!total) continue;
        let segRatio = 0;
        if (lineRatio >= item.endR) segRatio = 1;
        else if (lineRatio <= item.startR) segRatio = 0;
        else segRatio = (lineRatio - item.startR) / Math.max(0.001, item.endR - item.startR);

        const count = Math.min(total, Math.floor((total * segRatio) / 6) * 6);
        item.geo.setDrawRange(0, count);
      }

      if (i === activeIdx && globalRatio < 1.0) {
        const stakes = rec.line.stakes;
        const sIdx = Math.min(stakes.length - 1, Math.floor(lineRatio * (stakes.length - 1)));
        const st = stakes[sIdx];
        this.surveyCursorMesh.visible = true;
        this.surveyCursorMesh.position.set(st.x * WORLD_SCALE, 0.45, st.z * WORLD_SCALE);

        if (this.callbacks.onConstructionProgress) {
          this.callbacks.onConstructionProgress({
            done: false,
            ratio: globalRatio,
            lineRatio,
            activeLine: rec.line,
            currentStake: st
          });
        }
      }
    }
  }

  _updateTrains(dt) {
    const isBuiltFn = lineIdx => !this.isConstructing || lineIdx < this.activeBuildLineIdx;
    this.trainSim.update(dt, isBuiltFn);

    // Adaptive 2D map icon scaling: 1:1 true track-gauge when zoomed in (viewHeight <= 45),
    // gently enlarged up to 2.1x at full 80km atlas overview so moving trains are crisp & legible!
    const visualScale = Math.max(0.95, Math.min(2.15, 0.80 + this.viewHeight / 320));
    const carSpacingM = 142 * visualScale;

    for (const tv of this.trainVisuals) {
      const tr = tv.simTrain;
      const built = isBuiltFn(tr.lineIndex);

      if (!built) {
        for (const c of tv.cars) c.visible = false;
        tv.badgeEl.style.display = 'none';
        continue;
      }

      for (let ci = 0; ci < tv.cars.length; ci++) {
        const car = tv.cars[ci];
        const d = Math.max(0, Math.min(tr.totalM, tr.posM - tr.dir * ci * carSpacingM));
        const s = this.trainSim.sampleStake(tr.line.stakes, d);

        const nx = -s.tz;
        const nz = s.tx;
        // Adjust lateral offset slightly with track spacing
        const lat = tr.currentLateral * (tr.line.trackSpec.trackCount === 4 ? 0.93 : 0.92);
        const wx = s.x * WORLD_SCALE + nx * lat;
        const wz = s.z * WORLD_SCALE + nz * lat;

        car.visible = true;
        car.position.set(wx, 0, wz);
        car.scale.set(visualScale, 1, visualScale);
        car.rotation.y = Math.atan2(s.tx * tr.dir, s.tz * tr.dir);

        if (ci === 0) {
          tr.headWorld.x = wx;
          tr.headWorld.y = 0;
          tr.headWorld.z = wz;
          tr.headWorld.tx = s.tx * tr.dir;
          tr.headWorld.tz = s.tz * tr.dir;
        }
      }

      const targetOpacity = tr.inTunnel ? 0.34 : 0.98;
      for (const m of tv.materials) m.opacity = targetOpacity;

      const isFollowed = this.followedTrainId === tr.id;
      if (!this.showTrainBadges && !isFollowed) {
        tv.badgeEl.style.display = 'none';
      } else {
        const scr = this.worldToScreen2D(tr.headWorld.x, tr.headWorld.z);
        if (!scr.visible) {
          tv.badgeEl.style.display = 'none';
        } else {
          tv.badgeEl.style.display = '';
          tv.badgeEl.style.transform = `translate(-50%, -100%) translate(${scr.sx.toFixed(1)}px, ${(scr.sy - 10).toFixed(1)}px)`;
          tv.badgeEl.classList.toggle('is-followed', isFollowed);
          tv.spdSpan.textContent =
            tr.state === 'dwelling' ? '停站' :
            tr.state === 'siding_wait' ? '会让' :
            `${Math.round(tr.speedKmh)}km/h`;
        }
      }
    }

    // Lock 2D map center onto followed train!
    if (this.followedTrainId) {
      const followed = this.trainVisuals.find(v => v.simTrain.id === this.followedTrainId)?.simTrain;
      if (followed) {
        this.targetCenter.x = followed.headWorld.x;
        this.targetCenter.z = followed.headWorld.z;
      }
    }
  }

  _updateLabels() {
    // Reveal 400m TOD functional POI labels (医院/消防/商业/办公) when zoomed in to <= 9.5km height!
    const showTodPois = this.viewHeight <= 95;

    for (const item of this.labelElements) {
      if (item.type === 'poi' && !showTodPois) {
        item.el.style.display = 'none';
        continue;
      }
      if (item.type === 'line' && this.isConstructing) {
        const idx = this.lines.findIndex(l => l.id === item.lineId);
        if (idx > this.activeBuildLineIdx) {
          item.el.style.display = 'none';
          continue;
        }
      }

      const scr = this.worldToScreen2D(item.x, item.z);
      if (!scr.visible) {
        item.el.style.display = 'none';
      } else {
        item.el.style.display = '';
        const yOff = item.type === 'poi' ? -3 : -8;
        item.el.style.transform = `translate(-50%, -100%) translate(${scr.sx.toFixed(1)}px, ${(scr.sy + yOff).toFixed(1)}px)`;
        if (item.type === 'line') {
          item.el.classList.toggle('is-selected', item.lineId === this.selectedLineId);
        }
      }
    }
  }

  _animate() {
    requestAnimationFrame(this._animate);
    const dt = Math.min(0.05, this._clock.getDelta());

    this._updateTrains(dt);

    // Smooth inertial 2D map pan & zoom interpolation
    const lerpAlpha = this.followedTrainId ? 0.25 : 0.22;
    this.mapCenter.x += (this.targetCenter.x - this.mapCenter.x) * lerpAlpha;
    this.mapCenter.z += (this.targetCenter.z - this.mapCenter.z) * lerpAlpha;
    this.viewHeight += (this.targetViewHeight - this.viewHeight) * 0.22;
    this._syncOrthoFrustum();

    if (this.isConstructing && this.lineRenderRecords.length > 0) {
      const step = (dt / 5.5) * this.constructionSpeed;
      this.buildProgress = Math.min(1.0, this.buildProgress + step);
      this._applyConstructionDrawRanges(this.buildProgress);

      const pulse = 1.0 + Math.sin(performance.now() * 0.012) * 0.28;
      this.surveyCursorMesh.scale.set(pulse, 1, pulse);

      if (this.buildProgress >= 1.0) {
        this.finishConstructionImmediately();
      }
    }

    this._updateLabels();
    this.renderer.render(this.scene, this.camera);
  }

  _bindEvents() {
    const dom = this.renderer.domElement;

    window.addEventListener('resize', () => {
      const w = this.container.clientWidth || window.innerWidth;
      const h = this.container.clientHeight || window.innerHeight;
      this.renderer.setSize(w, h);
      this._syncOrthoFrustum();
    });

    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.followedTrainId) {
        this.followTrain(null);
      }
    });

    // Cursor-centered 2D Map Wheel Zoom (just like Google Maps / Apple Maps!)
    dom.addEventListener(
      'wheel',
      e => {
        e.preventDefault();
        const factor = Math.exp(e.deltaY * 0.0012);
        this.zoomByFactor(factor, e.clientX, e.clientY);
      },
      { passive: false }
    );

    dom.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.button !== 2) return;
      this._isDragging = true;
      this._dragStartClient = { x: e.clientX, y: e.clientY };
      this._dragPrevClient = { x: e.clientX, y: e.clientY };
      dom.setPointerCapture(e.pointerId);
      if (this.interactionMode !== 'add_station') {
        dom.style.cursor = 'grabbing';
      }
    });

    dom.addEventListener('pointermove', e => {
      if (this._isDragging && this.terrain) {
        const dxPx = e.clientX - this._dragPrevClient.x;
        const dyPx = e.clientY - this._dragPrevClient.y;
        this._dragPrevClient = { x: e.clientX, y: e.clientY };

        if (Math.hypot(e.clientX - this._dragStartClient.x, e.clientY - this._dragStartClient.y) > 4 && this.followedTrainId) {
          // Dragging map manually releases train camera lock smoothly
          this.followTrain(null);
        }

        const rect = dom.getBoundingClientRect();
        const unitsPerPixel = this.viewHeight / Math.max(1, rect.height);
        this.mapCenter.x -= dxPx * unitsPerPixel;
        this.mapCenter.z -= dyPx * unitsPerPixel;
        this.targetCenter.x = this.mapCenter.x;
        this.targetCenter.z = this.mapCenter.z;
      }

      if (this.terrain && this.callbacks.onHoverCoords) {
        const pt = this.screenToWorld2D(e.clientX, e.clientY);
        if (Math.abs(pt.wx) <= this.terrain.widthM * 0.5 && Math.abs(pt.wz) <= this.terrain.heightM * 0.5) {
          const elev = this.terrain.sampleElevationWorld(pt.wx, pt.wz);
          const { c, r } = this.terrain.worldToGrid(pt.wx, pt.wz);
          const slope = this.terrain.slope[this.terrain.idx(c, r)];
          this.callbacks.onHoverCoords({
            kmX: (pt.wx + this.terrain.widthM * 0.5) / 1000,
            kmZ: (pt.wz + this.terrain.heightM * 0.5) / 1000,
            elev: Math.round(elev),
            slope: Math.round(slope),
            viewSpanKm: (this.viewHeight * 100) / 1000
          });
        }
      }
    });

    dom.addEventListener('pointerup', e => {
      if (this._isDragging) {
        this._isDragging = false;
        dom.releasePointerCapture(e.pointerId);
        dom.style.cursor = this.interactionMode === 'add_station' ? 'crosshair' : 'grab';
      }

      const moved = Math.hypot(e.clientX - this._dragStartClient.x, e.clientY - this._dragStartClient.y);
      if (moved > 5 || e.button !== 0 || !this.terrain) return;

      const { wx, wz } = this.screenToWorld2D(e.clientX, e.clientY);
      if (Math.abs(wx) > this.terrain.widthM * 0.5 || Math.abs(wz) > this.terrain.heightM * 0.5) return;

      if (this.interactionMode === 'add_station') {
        if (this.callbacks.onAddStationClick) {
          this.callbacks.onAddStationClick(wx, wz);
        }
        return;
      }

      // Pick tolerance adapts to current 2D map zoom level!
      const pickRadiusM = Math.max(180, this.viewHeight * 2.4);

      let nearestTrain = null;
      let bestTrainDistM = pickRadiusM;
      for (const tv of this.trainVisuals) {
        const tx = tv.simTrain.headWorld.x / WORLD_SCALE;
        const tz = tv.simTrain.headWorld.z / WORLD_SCALE;
        const d = Math.hypot(tx - wx, tz - wz);
        if (d < bestTrainDistM) {
          bestTrainDistM = d;
          nearestTrain = tv.simTrain;
        }
      }
      if (nearestTrain) {
        this.followTrain(nearestTrain.id);
        return;
      }

      let bestLine = null;
      let bestDistM = pickRadiusM * 1.25;
      for (const line of this.lines) {
        for (let i = 0; i < line.stakes.length; i += 2) {
          const d = Math.hypot(line.stakes[i].x - wx, line.stakes[i].z - wz);
          if (d < bestDistM) {
            bestDistM = d;
            bestLine = line;
          }
        }
      }
      if (this.callbacks.onSelectLine) {
        this.callbacks.onSelectLine(bestLine ? bestLine.id : null);
      }
    });

    dom.addEventListener('contextmenu', e => e.preventDefault());
  }

  _clearLabels() {
    if (this.overlayEl) this.overlayEl.innerHTML = '';
    this.labelElements = [];
  }

  _clearGroup(group) {
    while (group.children.length > 0) {
      const obj = group.children.pop();
      this._disposeObject(obj);
    }
  }

  _disposeObject(obj) {
    for (const c of obj.children) this._disposeObject(c);
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
      else obj.material.dispose();
    }
  }
}
