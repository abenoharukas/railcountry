import * as THREE from 'three';
import { buildTopographicCanvas } from './mapTexture.js';
import {
  TrainSimulator,
  THROAT_XOVER_START_M,
  THROAT_XOVER_END_M,
  SINGLE_PLAT_END_M,
  SINGLE_TURNOUT_END_M
} from '../core/trains.js';

/**
 * Pure Orthographic 2D Digital & Railway Cartography Map Renderer (Three.js WebGL)
 *
 * Key Cartographic Principle (Zoom-Invariant Schematic Symbology):
 * - When zoomed out (80km overview), railway tracks, highways, station nodes & train consists
 *   maintain a crisp minimum SCREEN-PIXEL thickness so the network is prominent and legible.
 * - When zooming in toward cities & 400m TOD station cores, tracks & trains DO NOT bloat!
 *   They hold a constant slender screen-pixel width until seamlessly reaching true physical
 *   gauge proportions (~4.5m track spacing, ~3.4m train width) at extreme street-level zoom.
 *
 * World scale: 1 Three.js unit = 100 meters (80km x 50km = 800 x 500 units)
 */
export const WORLD_SCALE = 0.01;

// Real physical vs screen-pixel constants for railway tracks
const REAL_TRACK_SPACING = 0.046;   // 4.6 meters real track center-to-center spacing
const SCREEN_TRACK_SPACING_PX = 3.1; // 3.1 pixels center-to-center on screen
const REAL_RAIL_HALF_W = 0.011;     // 2.2 meters real single track width
const SCREEN_RAIL_HALF_W_PX = 0.88; // 1.76 pixels crisp rail line width on screen

const ZOOM_RIBBON_VERT = /* glsl */ `
  uniform float uUnitsPerPixel;
  uniform float uPhysSpacing;
  uniform float uPxSpacing;
  uniform float uPhysHalfW;
  uniform float uPxHalfW;
  attribute vec2 aNormal2D;
  attribute vec2 aLaneEdge;

  void main() {
    float spacing = max(uPhysSpacing, uPxSpacing * uUnitsPerPixel);
    float halfW   = max(uPhysHalfW,   uPxHalfW   * uUnitsPerPixel);
    float offset  = aLaneEdge.x * spacing + aLaneEdge.y * halfW;
    vec3 displaced = vec3(position.x + aNormal2D.x * offset, position.y, position.z + aNormal2D.y * offset);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const ZOOM_RIBBON_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  void main() {
    gl_FragColor = vec4(uColor, uOpacity);
    #include <colorspace_fragment>
  }
`;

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
    this.interactionMode = 'inspect';

    // True 2D Orthographic Map Viewport State
    this.mapCenter = { x: 0, z: 0 };
    this.targetCenter = { x: 0, z: 0 };
    this.viewHeight = 540;
    this.targetViewHeight = 540;
    this.minViewHeight = 1.8;    // Zoom seamlessly down to 180m street-level closeup!
    this.maxViewHeight = 1150;

    // Shared GPU uniform updated every frame with current world-units-per-screen-pixel
    this.sharedUnitsPerPixel = { value: 0.6 };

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
    this.urbanRailGroup = new THREE.Group();
    this.railwayGroup = new THREE.Group();
    this.stationGroup = new THREE.Group();
    this.trainGroup = new THREE.Group();
    this.surveyCursorMesh = null;

    this.urbanRailData = null;
    this.stationMarkerHolders = [];
    this.wardMarkerHolders = [];
    this.lineRenderRecords = [];
    this.labelElements = [];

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
    this.scene.background = new THREE.Color(0xc8dce8);

    const halfH = this.viewHeight * 0.5;
    const halfW = halfH * aspect;
    this.camera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, 200);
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
    this.scene.add(this.urbanRailGroup);
    this.scene.add(this.railwayGroup);
    this.scene.add(this.stationGroup);
    this.scene.add(this.trainGroup);

    const cursorGeo = new THREE.RingGeometry(0.5, 1.0, 28);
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

  _createZoomRibbonMaterial({
    colorHex,
    opacity = 1.0,
    physSpacing = REAL_TRACK_SPACING,
    pxSpacing = SCREEN_TRACK_SPACING_PX,
    physHalfW = REAL_RAIL_HALF_W,
    pxHalfW = SCREEN_RAIL_HALF_W_PX
  }) {
    const col = new THREE.Color(colorHex);
    // Convert sRGB hex to linear if Three.js ShaderMaterial outputs raw to sRGB framebuffer
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uUnitsPerPixel: this.sharedUnitsPerPixel,
        uPhysSpacing: { value: physSpacing },
        uPxSpacing: { value: pxSpacing },
        uPhysHalfW: { value: physHalfW },
        uPxHalfW: { value: pxHalfW },
        uColor: { value: col },
        uOpacity: { value: opacity }
      },
      vertexShader: ZOOM_RIBBON_VERT,
      fragmentShader: ZOOM_RIBBON_FRAG,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    mat.userData.baseOpacity = opacity;
    return mat;
  }

  /**
   * Builds a centerline-anchored zoom-adaptive 2D ribbon geometry driven by ZOOM_RIBBON_VERT
   */
  _createZoomRibbonGeometry(stakes, i0, i1, laneLeft, laneRight, yLevel, dashed = false) {
    const positions = [];
    const normals = [];
    const laneEdges = [];
    const indices = [];

    if (dashed) {
      let vc = 0;
      for (let i = i0; i < i1; i++) {
        if (i % 2 === 1) continue;
        const sA = stakes[i];
        const sB = stakes[i + 1];
        for (const s of [sA, sB]) {
          const cx = s.x * WORLD_SCALE;
          const cz = s.z * WORLD_SCALE;
          const nx = -s.tz;
          const nz = s.tx;
          positions.push(cx, yLevel, cz, cx, yLevel, cz);
          normals.push(nx, nz, nx, nz);
          laneEdges.push(laneLeft, -1.0, laneRight, +1.0);
        }
        indices.push(vc, vc + 1, vc + 2, vc + 1, vc + 3, vc + 2);
        vc += 4;
      }
    } else {
      for (let i = i0; i <= i1; i++) {
        const s = stakes[i];
        const cx = s.x * WORLD_SCALE;
        const cz = s.z * WORLD_SCALE;
        const nx = -s.tz;
        const nz = s.tx;

        positions.push(cx, yLevel, cz, cx, yLevel, cz);
        normals.push(nx, nz, nx, nz);
        laneEdges.push(laneLeft, -1.0, laneRight, +1.0);

        if (i < i1) {
          const b = (i - i0) * 2;
          indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aNormal2D', new THREE.Float32BufferAttribute(normals, 2));
    geo.setAttribute('aLaneEdge', new THREE.Float32BufferAttribute(laneEdges, 2));
    geo.setIndex(indices);
    geo.userData = { totalIndices: indices.length };
    return geo;
  }

  _syncOrthoFrustum() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const aspect = w / h;
    const halfH = this.viewHeight * 0.5;
    const halfW = halfH * aspect;

    this.sharedUnitsPerPixel.value = this.viewHeight / h;

    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.position.set(this.mapCenter.x, 50, this.mapCenter.z);
    this.camera.lookAt(this.mapCenter.x, 0, this.mapCenter.z);
    this.camera.updateProjectionMatrix();

    // Keep station circle markers at a neat constant screen radius until street closeup!
    const upp = this.sharedUnitsPerPixel.value;
    for (const item of this.stationMarkerHolders) {
      const pxRad = item.isHub ? 7.5 : item.isMajor ? 6.0 : 4.8;
      const r = Math.max(0.09, pxRad * upp);
      item.holder.scale.set(r, 1, r);
    }
    for (const wItem of this.wardMarkerHolders) {
      const maxVH =
        wItem.isTransfer || wItem.tier === 'commuter_town' ? 390 :
        wItem.tier === 'subcenter' || wItem.tier === 'ward' ? 270 :
        175;
      const vis = this.viewHeight <= maxVH;
      wItem.holder.visible = vis;
      if (vis) {
        const pxRad =
          wItem.isTransfer ? 4.9 :
          wItem.tier === 'commuter_town' ? 4.4 :
          wItem.tier === 'subcenter' ? 4.2 :
          wItem.tier === 'ward' ? 3.5 : 2.9;
        const minPhys = wItem.isTransfer ? 0.072 : 0.054;
        const r = Math.max(minPhys, pxRad * upp);
        wItem.holder.scale.set(r, 1, r);
      }
    }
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
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const aspect = w / h;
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
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const aspect = w / h;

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

  focusPoint(wx, wz, targetViewH = 38) {
    this.followTrain(null);
    this.targetCenter.x = wx * WORLD_SCALE;
    this.targetCenter.z = wz * WORLD_SCALE;
    this.targetViewHeight = Math.max(this.minViewHeight, Math.min(this.maxViewHeight, targetViewH));
  }

  followTrain(trainId) {
    this.followedTrainId = trainId;
    if (trainId) {
      const tv = this.trainVisuals.find(v => v.simTrain.id === trainId);
      if (tv) {
        const hw = tv.simTrain.headWorld;
        this.targetCenter.x = hw.x;
        this.targetCenter.z = hw.z;
        this.targetViewHeight = Math.min(this.targetViewHeight, 24);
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

  setWorld(terrain, stations, lines, urbanData, urbanRailData = null, opts = { animateConstruction: true }) {
    this.terrain = terrain;
    this.stations = stations;
    this.lines = lines;
    this.urbanData = urbanData;
    this.urbanRailData = urbanRailData;

    this._buildFlat2DBaseMap(terrain, urbanData);
    this._buildVectorRiversAndCoastline(terrain);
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
   * True 2D vector river ribbons (natural width ~12m-45m) + Marching-Squares vector coastline stroke!
   */
  _buildVectorRiversAndCoastline(terrain) {
    this._clearGroup(this.hydroGroup);

    // 1. Marching-Squares 0m elevation vector shoreline stroke (razor-sharp coastline at any zoom!)
    const cols = terrain.cols;
    const rows = terrain.rows;
    const elev = terrain.elevation;
    const coastVerts = [];

    const interpPt = (cA, rA, hA, cB, rB, hB) => {
      const denom = hA - hB;
      const t = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, hA / denom)) : 0.5;
      const wx = ((cA + (cB - cA) * t + 0.5) * terrain.cellSizeM - terrain.widthM * 0.5) * WORLD_SCALE;
      const wz = ((rA + (rB - rA) * t + 0.5) * terrain.cellSizeM - terrain.heightM * 0.5) * WORLD_SCALE;
      return [wx, 0.025, wz];
    };

    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const h00 = elev[r * cols + c];
        const h10 = elev[r * cols + c + 1];
        const h11 = elev[(r + 1) * cols + c + 1];
        const h01 = elev[(r + 1) * cols + c];

        const mask =
          (h00 >= 0 ? 1 : 0) |
          (h10 >= 0 ? 2 : 0) |
          (h11 >= 0 ? 4 : 0) |
          (h01 >= 0 ? 8 : 0);
        if (mask === 0 || mask === 15) continue;

        const top    = (mask & 1) !== ((mask >> 1) & 1) ? interpPt(c, r, h00, c + 1, r, h10) : null;
        const right  = ((mask >> 1) & 1) !== ((mask >> 2) & 1) ? interpPt(c + 1, r, h10, c + 1, r + 1, h11) : null;
        const bottom = ((mask >> 3) & 1) !== ((mask >> 2) & 1) ? interpPt(c, r + 1, h01, c + 1, r + 1, h11) : null;
        const left   = (mask & 1) !== ((mask >> 3) & 1) ? interpPt(c, r, h00, c, r + 1, h01) : null;

        const addSeg = (p, q) => {
          if (p && q) coastVerts.push(p[0], p[1], p[2], q[0], q[1], q[2]);
        };

        switch (mask) {
          case 1: case 14: addSeg(top, left); break;
          case 2: case 13: addSeg(top, right); break;
          case 3: case 12: addSeg(left, right); break;
          case 4: case 11: addSeg(right, bottom); break;
          case 6: case 9:  addSeg(top, bottom); break;
          case 7: case 8:  addSeg(left, bottom); break;
          case 5: addSeg(top, right); addSeg(left, bottom); break;
          case 10: addSeg(top, left); addSeg(right, bottom); break;
        }
      }
    }

    if (coastVerts.length > 0) {
      const coastGeo = new THREE.BufferGeometry();
      coastGeo.setAttribute('position', new THREE.Float32BufferAttribute(coastVerts, 3));
      const coastLines = new THREE.LineSegments(
        coastGeo,
        new THREE.LineBasicMaterial({ color: 0x5c94ba, transparent: true, opacity: 0.72 })
      );
      coastLines.renderOrder = 2;
      this.hydroGroup.add(coastLines);
    }

    // 2. Smooth 2D Vector Rivers (proportional ~16m-48m natural river channel width + smooth mouth)
    for (const river of terrain.rivers) {
      if (river.length < 3) continue;
      // Trim points extending deep into open ocean so river mouths blend naturally into bays
      const trimmed = [];
      for (const pt of river) {
        trimmed.push(pt);
        if (terrain.sampleElevationWorld(pt.x, pt.z) < -1.2) break;
      }
      if (trimmed.length < 3) continue;

      const stakes = trimmed.map((pt, i) => {
        const prev = trimmed[Math.max(0, i - 1)];
        const next = trimmed[Math.min(trimmed.length - 1, i + 1)];
        const dx = next.x - prev.x;
        const dz = next.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        return {
          x: pt.x,
          z: pt.z,
          tx: dx / len,
          tz: dz / len,
          halfW: Math.max(0.06, pt.flux * 0.21)
        };
      });

      const bankGeo = this._createVariableWidth2DRibbon(stakes, 0.025, 0.03);
      const bankMesh = new THREE.Mesh(bankGeo, new THREE.MeshBasicMaterial({ color: 0x6ba2c7, side: THREE.DoubleSide }));
      bankMesh.renderOrder = 2;

      const waterGeo = this._createVariableWidth2DRibbon(stakes, 0.0, 0.035);
      const waterMesh = new THREE.Mesh(waterGeo, new THREE.MeshBasicMaterial({ color: 0x9acae9, side: THREE.DoubleSide }));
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
   * Build pure 2D Map Vector Streets, Zoom-Adaptive Cased Highways, 400m TOD Rings & Building Footprints
   */
  _build2DUrbanAndRoads(urbanData) {
    this._clearGroup(this.urbanGroup);
    if (!urbanData) return;

    // 1. Flat 2D Woodland / Parkland circles on foothills
    if (urbanData.trees && urbanData.trees.length > 0) {
      const dotGeo = new THREE.CircleGeometry(0.22, 10);
      dotGeo.rotateX(-Math.PI / 2);
      const dotMat = new THREE.MeshBasicMaterial({
        color: 0xbed8b4,
        transparent: true,
        opacity: 0.52
      });
      const inst = new THREE.InstancedMesh(dotGeo, dotMat, urbanData.trees.length);
      for (let i = 0; i < urbanData.trees.length; i++) {
        const t = urbanData.trees[i];
        this._dummy.position.set(t.x * WORLD_SCALE, 0.02, t.z * WORLD_SCALE);
        this._dummy.rotation.set(0, 0, 0);
        const s = t.scale * 1.1;
        this._dummy.scale.set(s, 1, s);
        this._dummy.updateMatrix();
        inst.setMatrixAt(i, this._dummy.matrix);
      }
      inst.renderOrder = 1;
      this.urbanGroup.add(inst);
    }

    // 2. Vector Winding Back-Alleys & Neighborhood Streets (路地・生活道路: ~7.5m true physical width)
    if (urbanData.localStreets.length > 0) {
      const casingMesh = this._buildBatchedSegmentQuads(urbanData.localStreets, 0.052, 0.06, 0xc9c2b5, 4);
      const fillMesh = this._buildBatchedSegmentQuads(urbanData.localStreets, 0.036, 0.065, 0xffffff, 5);
      this.urbanGroup.add(casingMesh, fillMesh);
    }

    // 3. Vector Radial Arterial Spokes & Ekimae Rotaries (駅前大通り: ~15m true physical width)
    if (urbanData.avenues.length > 0) {
      const casingMesh = this._buildBatchedSegmentQuads(urbanData.avenues, 0.098, 0.07, 0xb8b0a1, 6);
      const fillMesh = this._buildBatchedSegmentQuads(urbanData.avenues, 0.072, 0.075, 0xffffff, 7);
      this.urbanGroup.add(casingMesh, fillMesh);
    }

    // 4. Zoom-Adaptive Intercity National Highways (crisp ~3px line at 80km overview, true ~11m highway when zoomed in!)
    const hwyCaseMat = this._createZoomRibbonMaterial({
      colorHex: 0xc78c32,
      opacity: 0.96,
      physSpacing: 0,
      pxSpacing: 0,
      physHalfW: 0.074,
      pxHalfW: 1.85
    });
    const hwyFillMat = this._createZoomRibbonMaterial({
      colorHex: 0xfbe09c,
      opacity: 0.98,
      physSpacing: 0,
      pxSpacing: 0,
      physHalfW: 0.052,
      pxHalfW: 1.25
    });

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

      const caseGeo = this._createZoomRibbonGeometry(roadStakes, 0, roadStakes.length - 1, 0, 0, 0.085);
      const caseMesh = new THREE.Mesh(caseGeo, hwyCaseMat);
      caseMesh.renderOrder = 8;

      const fillGeo = this._createZoomRibbonGeometry(roadStakes, 0, roadStakes.length - 1, 0, 0, 0.09);
      const fillMesh = new THREE.Mesh(fillGeo, hwyFillMat);
      fillMesh.renderOrder = 9;

      this.urbanGroup.add(caseMesh, fillMesh);
    }

    // 4b. Station TOD Core Catchment Dashed Rings (400m Main Hub Core & 280-300m Subcenter/Town Core)
    if (urbanData.todCircles && urbanData.todCircles.length > 0) {
      for (const tc of urbanData.todCircles) {
        const isMain = tc.tier === 'main_city';
        const rUnits = tc.radiusM * WORLD_SCALE;
        const segs = isMain ? 64 : 44;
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
          color: isMain ? 0xc9533b : 0xb86b52,
          transparent: true,
          opacity: isMain ? 0.46 : 0.22
        });
        const ringLines = new THREE.LineSegments(ringGeo, ringMat);
        ringLines.renderOrder = 13;
        this.urbanGroup.add(ringLines);
      }
    }

    // 5. Flat Outlined 2D Architectural Building Footprints + 400m High-Rise 2D Cast Shadows & Tower Cores
    const allFootprints = [
      ...urbanData.buildings,
      ...urbanData.stationStructures
    ];

    if (allFootprints.length > 0) {
      const planeGeo = new THREE.PlaneGeometry(1, 1);
      planeGeo.rotateX(-Math.PI / 2);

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
          const shOff = Math.min(0.38, b.h * 0.0026);

          this._dummy.position.set(wx + shOff, 0.096, wz + shOff);
          this._dummy.rotation.set(0, b.angle, 0);
          this._dummy.scale.set(sw + 0.02, 1, sd + 0.02);
          this._dummy.updateMatrix();
          shadowInst.setMatrixAt(i, this._dummy.matrix);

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

      const borderMat = new THREE.MeshBasicMaterial({ color: 0xa8a093 });
      const borderInst = new THREE.InstancedMesh(planeGeo, borderMat, allFootprints.length);
      borderInst.renderOrder = 10;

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
        const yBase = isCanopy ? 0.12 : 0.10;
        const borderPad = b.isHighRise ? 0.036 : 0.022;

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
    this._clearGroup(this.urbanRailGroup);
    this._clearGroup(this.railwayGroup);
    this._clearGroup(this.trainGroup);
    this._clearLabels();

    this.stationMarkerHolders = [];
    this.wardMarkerHolders = [];
    this.lineRenderRecords = [];
    this.trainVisuals = [];

    this._build2DStationSymbols(stations);
    this._build2DUrbanRailways(this.urbanRailData);
    this._buildZoomInvariant2DRailways(lines);
    this._build2DTrains(lines);
    this._syncOrthoFrustum();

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
        const targetOp = !hasSelection ? mat.userData.baseOpacity : isSelected ? 1.0 : 0.34;
        if (mat.uniforms && mat.uniforms.uOpacity) {
          mat.uniforms.uOpacity.value = targetOp;
        } else {
          mat.opacity = targetOp;
        }
      }
    }
  }

  _build2DStationSymbols(stations) {
    // Unit circle (radius = 1.0), dynamically scaled in _syncOrthoFrustum() so station dots stay ~6-8px on screen!
    const outerGeo = new THREE.CircleGeometry(1.0, 28);
    outerGeo.rotateX(-Math.PI / 2);
    const innerGeo = new THREE.CircleGeometry(0.68, 28);
    innerGeo.rotateX(-Math.PI / 2);
    const coreGeo = new THREE.CircleGeometry(0.36, 20);
    coreGeo.rotateX(-Math.PI / 2);

    for (const st of stations) {
      const x = st.x * WORLD_SCALE;
      const z = st.z * WORLD_SCALE;
      const isHub = st.tier === '特等枢纽';
      const isMajor = st.tier === '一等干线站';

      const holder = new THREE.Group();
      holder.position.set(x, 0.38, z);

      const outer = new THREE.Mesh(outerGeo, new THREE.MeshBasicMaterial({ color: 0x1a252e, depthTest: false }));
      outer.renderOrder = 36;
      holder.add(outer);

      const inner = new THREE.Mesh(innerGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
      inner.renderOrder = 37;
      holder.add(inner);

      if (isHub || isMajor) {
        const core = new THREE.Mesh(
          coreGeo,
          new THREE.MeshBasicMaterial({ color: isHub ? 0xd93829 : 0x7a2048, depthTest: false })
        );
        core.renderOrder = 38;
        holder.add(core);
      }

      this.stationGroup.add(holder);
      this.stationMarkerHolders.push({ holder, isHub, isMajor });

      const el = document.createElement('div');
      el.className = `map-station-label ${isHub ? 'tier-hub' : isMajor ? 'tier-major' : 'tier-local'}`;
      el.innerHTML = `<span class="st-dot"></span><span class="st-name">${st.name}</span><span class="st-elev">${st.populationWan}万</span>`;
      el.style.pointerEvents = 'auto';
      el.style.cursor = 'pointer';
      el.title = '点击放大查看该城市市内轨道网与 1km TOD 街区';
      el.addEventListener('click', e => {
        e.stopPropagation();
        this.focusPoint(st.x, st.z, 34);
      });
      this.overlayEl.appendChild(el);
      this.labelElements.push({ el, type: 'station', priority: 100, approxW: 96, approxH: 22, x, z });
    }

    if (this.urbanData && this.urbanData.todPois) {
      for (const poi of this.urbanData.todPois) {
        const pel = document.createElement('div');
        pel.className = `map-tod-poi poi-${poi.funcType}`;
        pel.textContent = poi.shortTag;
        this.overlayEl.appendChild(pel);
        this.labelElements.push({
          el: pel,
          type: 'poi',
          priority: 15,
          approxW: 34,
          approxH: 15,
          x: poi.x * WORLD_SCALE,
          z: poi.z * WORLD_SCALE
        });
      }
    }
  }

  /**
   * GPU Zoom-Invariant 2D Railway Symbology + Authentic Station Throat Turnouts,
   * Scissors Crossovers (交叉渡线), Single-Track 2-Track Station Loops & Terminal Buffer Stubs!
   */
  _buildZoomInvariant2DRailways(lines) {
    // 1. Analyze station throat track counts so 4-to-2 transitions & dead-end terminal stubs connect seamlessly
    const throatStats = new Map();
    const ensureStat = st => {
      if (!throatStats.has(st.id)) {
        throatStats.set(st.id, { st, posMaxTc: 0, negMaxTc: 0, maxTc: 0, colorHex: 0xb83a28 });
      }
      return throatStats.get(st.id);
    };

    for (const line of lines) {
      const tc = line.trackSpec.trackCount;
      const sA = ensureStat(line.fromStation);
      if (line.throatSignA >= 0) sA.posMaxTc = Math.max(sA.posMaxTc, tc);
      else sA.negMaxTc = Math.max(sA.negMaxTc, tc);
      if (tc >= sA.maxTc) {
        sA.maxTc = tc;
        sA.colorHex = line.trackSpec.colorHex;
      }

      const sB = ensureStat(line.toStation);
      if (line.throatSignB >= 0) sB.posMaxTc = Math.max(sB.posMaxTc, tc);
      else sB.negMaxTc = Math.max(sB.negMaxTc, tc);
      if (tc >= sB.maxTc) {
        sB.maxTc = tc;
        sB.colorHex = line.trackSpec.colorHex;
      }
    }

    // Render full-platform continuation tracks + buffer stops at dead-end terminal stations!
    this._buildDeadEndStationPlatformStubs(throatStats);

    for (const line of lines) {
      const group = new THREE.Group();
      const dimmableMaterials = [];
      const progressiveGeometries = [];

      const stakes = line.stakes;
      const totalM = stakes[stakes.length - 1].distM;
      const trackCount = line.trackSpec.trackCount;
      const laneIndices =
        trackCount === 4 ? [-1.5, -0.5, 0.5, 1.5] :
        trackCount === 2 ? [-0.5, 0.5] :
        [0.0];
      const minLane = trackCount === 1 ? -0.5 : laneIndices[0];
      const maxLane = trackCount === 1 ? 0.5 : laneIndices[laneIndices.length - 1];

      // Check whether 4-track outer slow rails (+-1.5) should converge into +-0.5 before a <4-track through-station
      const statA = throatStats.get(line.fromStation.id);
      const oppTcA = line.throatSignA >= 0 ? statA.negMaxTc : statA.posMaxTc;
      const sameTcA = line.throatSignA >= 0 ? statA.posMaxTc : statA.negMaxTc;
      const taperQuadOuterA = trackCount === 4 && oppTcA > 0 && oppTcA < 4 && sameTcA === 4 && totalM > 1100;

      const statB = throatStats.get(line.toStation.id);
      const oppTcB = line.throatSignB >= 0 ? statB.negMaxTc : statB.posMaxTc;
      const sameTcB = line.throatSignB >= 0 ? statB.posMaxTc : statB.negMaxTc;
      const taperQuadOuterB = trackCount === 4 && oppTcB > 0 && oppTcB < 4 && sameTcB === 4 && totalM > 1100;

      const hasSingleStationLoops = trackCount === 1 && totalM > 800;

      // Selection yellow highlight halo (zoom-invariant)
      const haloGeo = this._createZoomRibbonGeometry(stakes, 0, stakes.length - 1, minLane, maxLane, 0.16);
      const haloMat = this._createZoomRibbonMaterial({
        colorHex: 0xffc107,
        opacity: 0.65,
        physHalfW: 0.065,
        pxHalfW: 4.8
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
          for (let ti = 0; ti < laneIndices.length; ti++) {
            const lane = laneIndices[ti];
            const tunnelGeo = this._createZoomRibbonGeometry(stakes, i0, i1, lane, lane, 0.21, true);
            const tunnelMat = this._createZoomRibbonMaterial({
              colorHex: line.trackSpec.colorHex,
              opacity: 0.52,
              physHalfW: REAL_RAIL_HALF_W,
              pxHalfW: SCREEN_RAIL_HALF_W_PX
            });
            dimmableMaterials.push(tunnelMat);
            const tunnelMesh = new THREE.Mesh(tunnelGeo, tunnelMat);
            tunnelMesh.renderOrder = 19;
            group.add(tunnelMesh);
            progressiveGeometries.push({ geo: tunnelGeo, startR: stakeStartRatio, endR: stakeEndRatio });
          }
        } else {
          const isBridge = seg.type === 'bridge';

          // For single-track lines with 2-track station loops, clamp the 1-track middle span outside [290m, totalM-290m]
          const s0 = hasSingleStationLoops ? Math.max(i0, 4) : i0;
          const s1 = hasSingleStationLoops ? Math.min(i1, stakes.length - 5) : i1;

          if (s1 > s0) {
            const bedMinL = trackCount === 1 ? 0.0 : laneIndices[0];
            const bedMaxL = trackCount === 1 ? 0.0 : laneIndices[laneIndices.length - 1];
            // If quad outer lanes taper at station ends, keep outer bed inside [5, len-6] and let throat geometry taper bed
            const b0 = trackCount === 4 && taperQuadOuterA ? Math.max(s0, 5) : s0;
            const b1 = trackCount === 4 && taperQuadOuterB ? Math.min(s1, stakes.length - 6) : s1;

            if (b1 > b0) {
              const outerCaseGeo = this._createZoomRibbonGeometry(stakes, b0, b1, bedMinL, bedMaxL, 0.18);
              const outerCaseMat = this._createZoomRibbonMaterial({
                colorHex: isBridge ? 0x1e2d38 : 0x8a8277,
                opacity: isBridge ? 0.96 : 0.68,
                physHalfW: isBridge ? 0.040 : 0.024,
                pxHalfW: isBridge ? 2.95 : 1.85
              });
              dimmableMaterials.push(outerCaseMat);
              const outerCaseMesh = new THREE.Mesh(outerCaseGeo, outerCaseMat);
              outerCaseMesh.renderOrder = 15;
              group.add(outerCaseMesh);
              progressiveGeometries.push({ geo: outerCaseGeo, startR: stakeStartRatio, endR: stakeEndRatio });

              const bedGeo = this._createZoomRibbonGeometry(stakes, b0, b1, bedMinL, bedMaxL, 0.19);
              const bedMat = this._createZoomRibbonMaterial({
                colorHex: isBridge ? 0xf2f6f9 : 0xfaf8f2,
                opacity: 0.96,
                physHalfW: 0.019,
                pxHalfW: 1.42
              });
              dimmableMaterials.push(bedMat);
              const bedMesh = new THREE.Mesh(bedGeo, bedMat);
              bedMesh.renderOrder = 16;
              group.add(bedMesh);
              progressiveGeometries.push({ geo: bedGeo, startR: stakeStartRatio, endR: stakeEndRatio });
            }

            // Parallel vector tracks (1, 2, or 4 tracks!)
            for (let ti = 0; ti < laneIndices.length; ti++) {
              const lane = laneIndices[ti];
              const isOuterQuad = trackCount === 4 && Math.abs(lane) > 1.0;
              const r0 = isOuterQuad && taperQuadOuterA ? Math.max(s0, 5) : s0;
              const r1 = isOuterQuad && taperQuadOuterB ? Math.min(s1, stakes.length - 6) : s1;
              if (r1 <= r0) continue;

              const isInnerExpress = trackCount === 4 && (ti === 1 || ti === 2);
              const tGeo = this._createZoomRibbonGeometry(stakes, r0, r1, lane, lane, 0.21);
              const tMat = this._createZoomRibbonMaterial({
                colorHex: isInnerExpress ? 0xd93829 : line.trackSpec.colorHex,
                opacity: 0.98,
                physHalfW: REAL_RAIL_HALF_W,
                pxHalfW: SCREEN_RAIL_HALF_W_PX
              });
              dimmableMaterials.push(tMat);
              const tMesh = new THREE.Mesh(tGeo, tMat);
              tMesh.renderOrder = 20;
              group.add(tMesh);
              progressiveGeometries.push({ geo: tGeo, startR: stakeStartRatio, endR: stakeEndRatio });
            }
          }
        }
      }

      // 2. Render Station Throat Turnouts, Scissors Crossovers (交叉渡线) & Single-Track Station Loops!
      this._addStationThroatTurnouts(
        group,
        line,
        { hasSingleStationLoops, taperQuadOuterA, taperQuadOuterB },
        dimmableMaterials,
        progressiveGeometries
      );

      // 3. Zoom-Invariant 2D Passing Sidings (会让站侧线) on single-track corridors
      for (const siding of line.passingSidings) {
        this._addZoomInvariantPassingSiding(group, line, siding, dimmableMaterials);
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
          priority: 90,
          approxW: 84,
          approxH: 20,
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
   * Extend straight platform tracks + buffer-stop crossbars across the dead-end half of terminal stations
   * so arriving trains stop symmetrically on visible platform rails instead of hanging past the end of track.
   */
  _buildDeadEndStationPlatformStubs(throatStats) {
    for (const info of throatStats.values()) {
      const hasPos = info.posMaxTc > 0;
      const hasNeg = info.negMaxTc > 0;
      if (hasPos === hasNeg) continue; // Either 0 lines or true through-station with lines on both ends

      const st = info.st;
      const stubSign = hasPos ? -1 : 1; // Point into the empty half of the station platform!
      const dx = (st.axisDirX ?? 0) * stubSign;
      const dz = (st.axisDirZ ?? 1) * stubSign;
      const stubLenM = st.tier === '特等枢纽' ? 165 : st.tier === '一等干线站' ? 140 : 112;

      const stubStakes = [
        { x: st.x, z: st.z, distM: 0, tx: dx, tz: dz },
        { x: st.x + dx * (stubLenM * 0.5), z: st.z + dz * (stubLenM * 0.5), distM: stubLenM * 0.5, tx: dx, tz: dz },
        { x: st.x + dx * stubLenM, z: st.z + dz * stubLenM, distM: stubLenM, tx: dx, tz: dz }
      ];

      // Even single-track stations have 2 platform tracks (-0.5, +0.5) inside the station canopy!
      const lanes = info.maxTc === 4 ? [-1.5, -0.5, 0.5, 1.5] : [-0.5, 0.5];
      const minL = lanes[0];
      const maxL = lanes[lanes.length - 1];

      const stubGroup = new THREE.Group();

      const caseGeo = this._createZoomRibbonGeometry(stubStakes, 0, 2, minL, maxL, 0.18);
      const caseMat = this._createZoomRibbonMaterial({
        colorHex: 0x8a8277,
        opacity: 0.68,
        physHalfW: 0.024,
        pxHalfW: 1.85
      });
      const caseMesh = new THREE.Mesh(caseGeo, caseMat);
      caseMesh.renderOrder = 15;
      stubGroup.add(caseMesh);

      const bedGeo = this._createZoomRibbonGeometry(stubStakes, 0, 2, minL, maxL, 0.19);
      const bedMat = this._createZoomRibbonMaterial({
        colorHex: 0xfaf8f2,
        opacity: 0.96,
        physHalfW: 0.019,
        pxHalfW: 1.42
      });
      const bedMesh = new THREE.Mesh(bedGeo, bedMat);
      bedMesh.renderOrder = 16;
      stubGroup.add(bedMesh);

      for (let ti = 0; ti < lanes.length; ti++) {
        const lane = lanes[ti];
        const isInnerExpress = info.maxTc === 4 && (ti === 1 || ti === 2);
        const rGeo = this._createZoomRibbonGeometry(stubStakes, 0, 2, lane, lane, 0.21);
        const rMat = this._createZoomRibbonMaterial({
          colorHex: isInnerExpress ? 0xd93829 : info.colorHex,
          opacity: 0.98,
          physHalfW: REAL_RAIL_HALF_W,
          pxHalfW: SCREEN_RAIL_HALF_W_PX
        });
        const rMesh = new THREE.Mesh(rGeo, rMat);
        rMesh.renderOrder = 20;
        stubGroup.add(rMesh);
      }

      // Crisp dark perpendicular buffer-stop bar (尽头车挡) at the end of the platform stub
      const endStakes = [
        { x: st.x + dx * (stubLenM - 5), z: st.z + dz * (stubLenM - 5), distM: 0, tx: dx, tz: dz },
        { x: st.x + dx * (stubLenM + 2), z: st.z + dz * (stubLenM + 2), distM: 7, tx: dx, tz: dz }
      ];
      const stopGeo = this._createZoomRibbonGeometry(endStakes, 0, 1, minL - 0.15, maxL + 0.15, 0.23);
      const stopMat = this._createZoomRibbonMaterial({
        colorHex: 0x1e2933,
        opacity: 0.95,
        physHalfW: 0.016,
        pxHalfW: 1.25
      });
      const stopMesh = new THREE.Mesh(stopGeo, stopMat);
      stopMesh.renderOrder = 22;
      stubGroup.add(stopMesh);

      this.railwayGroup.add(stubGroup);
    }
  }

  /**
   * Build smooth S-curve turnout / scissors crossover ribbons at both station throats of a corridor
   */
  _addStationThroatTurnouts(group, line, flags, dimmableMaterials, progressiveGeometries) {
    const stakes = line.stakes;
    const totalM = stakes[stakes.length - 1].distM;
    if (totalM < 800) return;

    const tc = line.trackSpec.trackCount;
    const baseHex = line.trackSpec.colorHex;

    const addCurvedSpan = (d0, d1, laneFnLeft, laneFnRight, yLevel, matOpts, renderOrder) => {
      const steps = 14;
      const positions = [];
      const normals = [];
      const laneEdges = [];
      const indices = [];

      for (let k = 0; k <= steps; k++) {
        const u = k / steps;
        const d = d0 + (d1 - d0) * u;
        const s = this.trainSim.sampleStake(stakes, d);
        const tLen = Math.hypot(s.tx, s.tz) || 1;
        const nx = -s.tz / tLen;
        const nz = s.tx / tLen;
        const cx = s.x * WORLD_SCALE;
        const cz = s.z * WORLD_SCALE;

        const lLeft = laneFnLeft(u, d);
        const lRight = laneFnRight(u, d);

        positions.push(cx, yLevel, cz, cx, yLevel, cz);
        normals.push(nx, nz, nx, nz);
        laneEdges.push(lLeft, -1.0, lRight, +1.0);

        if (k < steps) {
          const b = k * 2;
          indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('aNormal2D', new THREE.Float32BufferAttribute(normals, 2));
      geo.setAttribute('aLaneEdge', new THREE.Float32BufferAttribute(laneEdges, 2));
      geo.setIndex(indices);
      geo.userData = { totalIndices: indices.length };

      const mat = this._createZoomRibbonMaterial(matOpts);
      dimmableMaterials.push(mat);

      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = renderOrder;
      group.add(mesh);

      const startR = Math.min(d0, d1) / totalM;
      const endR = Math.max(d0, d1) / totalM;
      progressiveGeometries.push({ geo, startR, endR });
    };

    const addSingleTurnoutRail = (dStart, laneStart, dEnd, laneEnd, colorHex) => {
      const fn = u => {
        const sm = u * u * (3 - 2 * u);
        return laneStart + (laneEnd - laneStart) * sm;
      };
      addCurvedSpan(
        dStart,
        dEnd,
        fn,
        fn,
        0.215,
        {
          colorHex,
          opacity: 0.96,
          physHalfW: REAL_RAIL_HALF_W * 0.92,
          pxHalfW: SCREEN_RAIL_HALF_W_PX * 0.92
        },
        20
      );
    };

    if (tc === 1 && flags.hasSingleStationLoops) {
      // Single-Track Station 2-Track Passing/Platform Loop + Y-Turnouts ([0..150..290m] at both ends!)
      const buildSingleEnd = isStart => {
        const dPlat0 = isStart ? 0 : totalM;
        const dPlat1 = isStart ? SINGLE_PLAT_END_M : totalM - SINGLE_PLAT_END_M;
        const dTurn1 = isStart ? SINGLE_TURNOUT_END_M : totalM - SINGLE_TURNOUT_END_M;
        const dOuter = isStart ? 305 : totalM - 305;

        const envFn = (_, d) => {
          const distFromSt = isStart ? d : totalM - d;
          if (distFromSt <= SINGLE_PLAT_END_M) return 0.5;
          if (distFromSt >= SINGLE_TURNOUT_END_M) return 0.0;
          const u = (distFromSt - SINGLE_PLAT_END_M) / (SINGLE_TURNOUT_END_M - SINGLE_PLAT_END_M);
          return 0.5 * (1 - u * u * (3 - 2 * u));
        };

        const dMin = Math.min(dPlat0, dOuter);
        const dMax = Math.max(dPlat0, dOuter);

        addCurvedSpan(
          dMin,
          dMax,
          (u, d) => -envFn(u, d),
          (u, d) => +envFn(u, d),
          0.18,
          { colorHex: 0x8a8277, opacity: 0.68, physHalfW: 0.024, pxHalfW: 1.85 },
          15
        );
        addCurvedSpan(
          dMin,
          dMax,
          (u, d) => -envFn(u, d),
          (u, d) => +envFn(u, d),
          0.19,
          { colorHex: 0xfaf8f2, opacity: 0.96, physHalfW: 0.019, pxHalfW: 1.42 },
          16
        );

        // Straight platform tracks [-0.5, +0.5] across 0..150m + Y-turnout S-curves 150..290m -> 0.0
        const pMin = Math.min(dPlat0, dPlat1);
        const pMax = Math.max(dPlat0, dPlat1);
        addSingleTurnoutRail(pMin, -0.5, pMax, -0.5, baseHex);
        addSingleTurnoutRail(pMin, +0.5, pMax, +0.5, baseHex);
        addSingleTurnoutRail(dPlat1, -0.5, dTurn1, 0.0, baseHex);
        addSingleTurnoutRail(dPlat1, +0.5, dTurn1, 0.0, baseHex);
        // Tie 290..305m cleanly into stake 4 (300m)
        addSingleTurnoutRail(Math.min(dTurn1, dOuter), 0.0, Math.max(dTurn1, dOuter), 0.0, baseHex);
      };

      buildSingleEnd(true);
      buildSingleEnd(false);
    } else if (tc === 2) {
      // Double-Track Throat Scissors Crossovers (X形交叉渡线 at [175m..365m] outside both stations!)
      const buildDoubleXover = (dA, dB) => {
        if (this.trainSim.sampleStake(stakes, (dA + dB) * 0.5).struct === 'tunnel') return;
        addSingleTurnoutRail(dA, -0.5, dB, +0.5, baseHex);
        addSingleTurnoutRail(dA, +0.5, dB, -0.5, baseHex);
      };
      buildDoubleXover(THROAT_XOVER_START_M, THROAT_XOVER_END_M);
      buildDoubleXover(totalM - THROAT_XOVER_END_M, totalM - THROAT_XOVER_START_M);
    } else if (tc === 4) {
      // Quadruple-Track Throat Crossover Ladder + Optional 4-to-2 Tapered Roadbed & Turnouts!
      const buildQuadThroat = (isStart, taperOuter) => {
        const dIn = isStart ? THROAT_XOVER_START_M : totalM - THROAT_XOVER_START_M;
        const dOut = isStart ? THROAT_XOVER_END_M : totalM - THROAT_XOVER_END_M;
        const dMin = Math.min(dIn, dOut);
        const dMax = Math.max(dIn, dOut);

        if (taperOuter) {
          // Tapered roadbed from 2-track (+-0.5 at station) flaring smoothly to 4-track (+-1.5 at 375m)
          const dEdge0 = isStart ? 0 : totalM - 380;
          const dEdge1 = isStart ? 380 : totalM;
          const quadEnv = (_, d) => {
            const distFromSt = isStart ? d : totalM - d;
            if (distFromSt <= THROAT_XOVER_START_M) return 0.5;
            if (distFromSt >= THROAT_XOVER_END_M) return 1.5;
            const u = (distFromSt - THROAT_XOVER_START_M) / (THROAT_XOVER_END_M - THROAT_XOVER_START_M);
            return 0.5 + 1.0 * (u * u * (3 - 2 * u));
          };
          addCurvedSpan(
            dEdge0,
            dEdge1,
            (u, d) => -quadEnv(u, d),
            (u, d) => +quadEnv(u, d),
            0.18,
            { colorHex: 0x8a8277, opacity: 0.68, physHalfW: 0.024, pxHalfW: 1.85 },
            15
          );
          addCurvedSpan(
            dEdge0,
            dEdge1,
            (u, d) => -quadEnv(u, d),
            (u, d) => +quadEnv(u, d),
            0.19,
            { colorHex: 0xfaf8f2, opacity: 0.96, physHalfW: 0.019, pxHalfW: 1.42 },
            16
          );
          // Tie outer rails from 365m to 380m (stake 5 = 375m)
          const dTie0 = isStart ? THROAT_XOVER_END_M : totalM - 380;
          const dTie1 = isStart ? 380 : totalM - THROAT_XOVER_END_M;
          addSingleTurnoutRail(dTie0, -1.5, dTie1, -1.5, baseHex);
          addSingleTurnoutRail(dTie0, +1.5, dTie1, +1.5, baseHex);
        }

        if (this.trainSim.sampleStake(stakes, (dMin + dMax) * 0.5).struct === 'tunnel') return;

        // Center Express X-Scissors Crossover (-0.5 <-> +0.5)
        addSingleTurnoutRail(dIn, -0.5, dOut, +0.5, 0xd93829);
        addSingleTurnoutRail(dIn, +0.5, dOut, -0.5, 0xd93829);

        // Fast-to-Slow Outer Turnouts (+-0.5 -> +-1.5)
        addSingleTurnoutRail(dIn, -0.5, dOut, -1.5, baseHex);
        addSingleTurnoutRail(dIn, +0.5, dOut, +1.5, baseHex);

        // Complementary Slow-to-Fast Turnouts (+-1.5 -> +-0.5) when all 4 tracks continue into station
        if (!taperOuter) {
          addSingleTurnoutRail(dIn, -1.5, dOut, -0.5, baseHex);
          addSingleTurnoutRail(dIn, +1.5, dOut, +0.5, baseHex);
        }
      };

      buildQuadThroat(true, flags.taperQuadOuterA);
      buildQuadThroat(false, flags.taperQuadOuterB);
    }
  }

  _addZoomInvariantPassingSiding(group, line, siding, dimmableMaterials) {
    const stakes = line.stakes;
    const i0 = Math.max(1, siding.stakeIndex - 4);
    const i1 = Math.min(stakes.length - 2, siding.stakeIndex + 4);
    if (i1 - i0 < 4) return;

    const positions = [];
    const normals = [];
    const laneEdges = [];
    const indices = [];

    for (let i = i0; i <= i1; i++) {
      const t = (i - i0) / (i1 - i0);
      const env = Math.sin(t * Math.PI);
      const lane = 1.15 * Math.min(1, env * 1.65);
      const s = stakes[i];
      const cx = s.x * WORLD_SCALE;
      const cz = s.z * WORLD_SCALE;
      const nx = -s.tz;
      const nz = s.tx;

      positions.push(cx, 0.21, cz, cx, 0.21, cz);
      normals.push(nx, nz, nx, nz);
      laneEdges.push(lane, -1.0, lane, +1.0);

      if (i < i1) {
        const b = (i - i0) * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aNormal2D', new THREE.Float32BufferAttribute(normals, 2));
    geo.setAttribute('aLaneEdge', new THREE.Float32BufferAttribute(laneEdges, 2));
    geo.setIndex(indices);

    const mat = this._createZoomRibbonMaterial({
      colorHex: line.trackSpec.colorHex,
      opacity: 0.96,
      physHalfW: REAL_RAIL_HALF_W * 0.9,
      pxHalfW: SCREEN_RAIL_HALF_W_PX * 0.9
    });
    dimmableMaterials.push(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 20;
    group.add(mesh);
  }

  /**
   * Build crisp flat 2D Top-Down Articulated Multi-Car Trains (unit normalized size, scaled zoom-invariantly!)
   */
  _build2DUrbanRailways(urbanRailData) {
    if (!urbanRailData) return;
    const { urbanLines = [], wardStations = [] } = urbanRailData;

    // 1. Render intra-city loops, subways, coastal scenic railways & short branch lines at true rail gauge proportions
    for (const uLine of urbanLines) {
      const stakes = uLine.stakes;
      if (!stakes || stakes.length < 3) continue;
      const isTram = uLine.spec.code === 'urban_tram';
      const isLoop = uLine.spec.code === 'urban_loop';
      const isCoastal = uLine.spec.code === 'coastal_rail';
      const isBranch = Boolean(uLine.isBranch);
      const physSpacing = isTram ? 0.034 : isCoastal ? 0.042 : 0.040;
      const pxSpacing = isTram || isBranch ? 2.25 : isCoastal ? 2.85 : 2.65;
      const lanes = uLine.trackCount >= 2 ? [-0.5, 0.5] : [0.0];
      const minL = lanes[0];
      const maxL = lanes[lanes.length - 1];

      // Open-air ballast edge casing for coastal scenic lines, elevated loops & surface tramways
      if (isLoop || isTram || isCoastal) {
        const caseGeo = this._createZoomRibbonGeometry(stakes, 0, stakes.length - 1, minL, maxL, 0.140);
        const caseMat = this._createZoomRibbonMaterial({
          colorHex: isCoastal ? 0x4b6b82 : 0x7d868f,
          opacity: isCoastal ? 0.78 : 0.72,
          physSpacing,
          pxSpacing,
          physHalfW: isTram || isBranch ? 0.019 : 0.023,
          pxHalfW: isTram || isBranch ? 1.55 : 1.92
        });
        const caseMesh = new THREE.Mesh(caseGeo, caseMat);
        caseMesh.renderOrder = 12;
        this.urbanRailGroup.add(caseMesh);
      }

      const bedGeo = this._createZoomRibbonGeometry(stakes, 0, stakes.length - 1, minL, maxL, 0.146);
      const bedMat = this._createZoomRibbonMaterial({
        colorHex: 0xfaf8f2,
        opacity: 0.95,
        physSpacing,
        pxSpacing,
        physHalfW: isTram || isBranch ? 0.015 : 0.019,
        pxHalfW: isTram || isBranch ? 1.24 : 1.54
      });
      const bedMesh = new THREE.Mesh(bedGeo, bedMat);
      bedMesh.renderOrder = 13;
      this.urbanRailGroup.add(bedMesh);

      for (const lane of lanes) {
        const tGeo = this._createZoomRibbonGeometry(stakes, 0, stakes.length - 1, lane, lane, 0.156);
        const tMat = this._createZoomRibbonMaterial({
          colorHex: uLine.colorHex,
          opacity: 0.98,
          physSpacing,
          pxSpacing,
          physHalfW: isTram ? 0.0088 : 0.0102,
          pxHalfW: isTram || isBranch ? 0.74 : isCoastal ? 0.88 : 0.82
        });
        const tMesh = new THREE.Mesh(tGeo, tMat);
        tMesh.renderOrder = 14;
        this.urbanRailGroup.add(tMesh);
      }

      // Map callout badge for Coastal Scenic Trunk Lines so seaside corridors are clearly labeled along bays!
      if (isCoastal && !isBranch) {
        const midS = stakes[Math.floor(stakes.length * 0.52)];
        if (midS) {
          const cBadge = document.createElement('div');
          cBadge.className = 'map-line-badge spec-coastal';
          cBadge.innerHTML = `<span class="badge-tag">海岸线</span><span>${uLine.name}</span>`;
          cBadge.title = '点击放大查看海岸观光铁道与海滨站点';
          cBadge.addEventListener('click', e => {
            e.stopPropagation();
            this.focusPoint(midS.x, midS.z, 36);
          });
          this.overlayEl.appendChild(cBadge);
          this.labelElements.push({
            el: cBadge,
            type: 'coastal_line',
            priority: 85,
            approxW: 112,
            approxH: 20,
            x: midS.x * WORLD_SCALE,
            z: midS.z * WORLD_SCALE
          });
        }
      }
    }

    // 2. Render Tokyo-style Interchange Bullseyes (◎), Suburban Town Rings & Ward Station Nodes
    const xferRimGeo = new THREE.CircleGeometry(1.26, 24);
    xferRimGeo.rotateX(-Math.PI / 2);
    const xferMidGeo = new THREE.CircleGeometry(0.92, 24);
    xferMidGeo.rotateX(-Math.PI / 2);
    const xferCoreGeo = new THREE.CircleGeometry(0.52, 20);
    xferCoreGeo.rotateX(-Math.PI / 2);

    const townRimGeo = new THREE.CircleGeometry(1.08, 22);
    townRimGeo.rotateX(-Math.PI / 2);
    const outerGeo = new THREE.CircleGeometry(1.0, 20);
    outerGeo.rotateX(-Math.PI / 2);
    const innerGeo = new THREE.CircleGeometry(0.62, 20);
    innerGeo.rotateX(-Math.PI / 2);

    for (const w of wardStations) {
      const x = w.x * WORLD_SCALE;
      const z = w.z * WORLD_SCALE;
      const isXfer = Boolean(w.isTransfer);
      const isTown = w.tier === 'commuter_town';
      const holder = new THREE.Group();
      holder.position.set(x, isXfer ? 0.36 : 0.34, z);

      if (isXfer) {
        const rim = new THREE.Mesh(
          xferRimGeo,
          new THREE.MeshBasicMaterial({ color: 0x1a252e, depthTest: false })
        );
        rim.renderOrder = 34;
        holder.add(rim);

        const mid = new THREE.Mesh(
          xferMidGeo,
          new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false })
        );
        mid.renderOrder = 35;
        holder.add(mid);

        const core = new THREE.Mesh(
          xferCoreGeo,
          new THREE.MeshBasicMaterial({ color: w.colorHex, depthTest: false })
        );
        core.renderOrder = 36;
        holder.add(core);
      } else if (isTown) {
        const rim = new THREE.Mesh(
          townRimGeo,
          new THREE.MeshBasicMaterial({ color: 0x24333f, depthTest: false })
        );
        rim.renderOrder = 33;
        holder.add(rim);

        const mid = new THREE.Mesh(
          innerGeo,
          new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false })
        );
        mid.renderOrder = 34;
        holder.add(mid);

        const core = new THREE.Mesh(
          xferCoreGeo,
          new THREE.MeshBasicMaterial({ color: w.colorHex, depthTest: false })
        );
        core.renderOrder = 35;
        holder.add(core);
      } else {
        const outer = new THREE.Mesh(
          outerGeo,
          new THREE.MeshBasicMaterial({ color: w.colorHex, depthTest: false })
        );
        outer.renderOrder = 33;
        holder.add(outer);

        const inner = new THREE.Mesh(
          innerGeo,
          new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false })
        );
        inner.renderOrder = 34;
        holder.add(inner);
      }

      this.urbanRailGroup.add(holder);
      this.wardMarkerHolders.push({ holder, tier: w.tier, isTransfer: isXfer });

      const isCoastSt = Boolean(w.isCoastal);
      const wel = document.createElement('div');
      const extraCls = `${isXfer ? ' ward-transfer' : ''}${isCoastSt && !isXfer ? ' ward-coastal' : ''}`;
      wel.className = `map-ward-label ward-${w.tier}${extraCls}`;
      const lineCount = w.lineIds ? w.lineIds.length : 1;
      if (isXfer) {
        const xferTxt = lineCount >= 3 ? `${lineCount}线` : '换乘';
        wel.innerHTML = `<span class="wd-xfer-icon" style="border-color:${w.colorHex}"></span><span>${w.name}</span><span class="wd-xfer-tag">${xferTxt}</span>`;
      } else if (isTown) {
        wel.innerHTML = `<span class="wd-dot" style="background:${w.colorHex}"></span><span>${w.name}</span><span class="wd-pop">${w.populationWan || 12}万</span>`;
      } else {
        wel.innerHTML = `<span class="wd-dot" style="background:${w.colorHex}"></span><span>${w.name}</span>`;
      }
      wel.addEventListener('click', e => {
        e.stopPropagation();
        this.focusPoint(w.x, w.z, isXfer || isTown ? 18 : 13);
      });
      this.overlayEl.appendChild(wel);

      const priority =
        isXfer ? 76 :
        isTown ? 72 :
        isCoastSt ? 62 :
        w.tier === 'subcenter' ? 58 :
        w.tier === 'ward' ? 42 : 28;
      const approxW = isXfer ? 78 : isTown ? 74 : isCoastSt ? 64 : 56;
      this.labelElements.push({
        el: wel,
        type: 'ward',
        wardTier: w.tier,
        isTransfer: isXfer,
        isCoastal: isCoastSt,
        priority,
        approxW,
        approxH: 18,
        x,
        z
      });
    }
  }

  _build2DTrains(lines) {
    const simFleet = this.trainSim.buildFleet(lines, this.urbanRailData?.urbanLines || []);

    // Normalized unit car: width = 1.0, length = 2.65
    const outlineGeo = new THREE.PlaneGeometry(1.0, 2.65);
    outlineGeo.rotateX(-Math.PI / 2);

    const bodyGeo = new THREE.PlaneGeometry(0.76, 2.38);
    bodyGeo.rotateX(-Math.PI / 2);

    const stripeGeo = new THREE.PlaneGeometry(0.32, 2.10);
    stripeGeo.rotateX(-Math.PI / 2);

    const urbanStripeGeo = new THREE.PlaneGeometry(0.58, 2.28);
    urbanStripeGeo.rotateX(-Math.PI / 2);

    const noseShape = new THREE.Shape();
    noseShape.moveTo(-0.38, -1.18);
    noseShape.lineTo(0.38, -1.18);
    noseShape.lineTo(0.0, -1.84);
    noseShape.closePath();
    const noseGeo = new THREE.ShapeGeometry(noseShape);
    noseGeo.rotateX(-Math.PI / 2);

    for (const simTrain of simFleet) {
      const cls = simTrain.cls;
      const cars = [];
      const materials = [];

      for (let ci = 0; ci < cls.carCount; ci++) {
        const carHolder = new THREE.Group();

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

        if (!cls.isFreight || ci === 0) {
          const stMat = new THREE.MeshBasicMaterial({
            color: cls.stripeColor,
            transparent: true,
            opacity: 0.98,
            depthTest: false
          });
          materials.push(stMat);
          const stMesh = new THREE.Mesh(simTrain.isUrban ? urbanStripeGeo : stripeGeo, stMat);
          stMesh.position.y = 0.33;
          stMesh.renderOrder = 32;
          carHolder.add(stMesh);
        }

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

    const upp = this.sharedUnitsPerPixel.value;
    // Match exact GPU track spacing & true physical car widths (3.6m intercity, 3.0m metro/loop, 2.5m tram)
    const trackSpacing = Math.max(REAL_TRACK_SPACING, SCREEN_TRACK_SPACING_PX * upp);
    const urbanTrackSpacing = Math.max(0.040, 2.65 * upp);
    const tramTrackSpacing = Math.max(0.034, 2.25 * upp);
    const carWidthUnits = Math.min(0.45, Math.max(0.036, 2.9 * upp));
    const urbanCarWidthUnits = Math.min(0.42, Math.max(0.030, 2.75 * upp));
    const tramCarWidthUnits = Math.min(0.36, Math.max(0.025, 2.45 * upp));
    const carSpacingM = (2.82 * carWidthUnits) / WORLD_SCALE;
    const urbanCarSpacingM = (2.78 * urbanCarWidthUnits) / WORLD_SCALE;
    const tramCarSpacingM = (2.74 * tramCarWidthUnits) / WORLD_SCALE;

    // Sync current visual consist half-span before stepping physics so terminal turnbacks have 0.00mm jump
    for (const tv of this.trainVisuals) {
      const isTram = tv.simTrain.cls.code === 'urban_tram';
      const spM = isTram ? tramCarSpacingM : tv.simTrain.isUrban ? urbanCarSpacingM : carSpacingM;
      tv.simTrain.visualHalfSpanM = 0.5 * (tv.cars.length - 1) * spM;
    }

    this.trainSim.update(dt, isBuiltFn);

    const showUrbanTrainBadges = this.viewHeight <= 145;
    const showCoastalTrainBadges = this.viewHeight <= 310;

    for (const tv of this.trainVisuals) {
      const tr = tv.simTrain;
      const built = tr.isUrban ? !this.isConstructing : isBuiltFn(tr.lineIndex);

      if (!built) {
        for (const c of tv.cars) c.visible = false;
        tv.badgeEl.style.display = 'none';
        continue;
      }

      const isTram = tr.cls.code === 'urban_tram';
      const isCoastalTrain = tr.cls.code === 'coastal_scenic';
      const activeSpacing = isTram ? tramTrackSpacing : tr.isUrban ? urbanTrackSpacing : trackSpacing;
      const activeCarW = isTram ? tramCarWidthUnits : tr.isUrban ? urbanCarWidthUnits : carWidthUnits;
      const activeCarSpacingM = isTram ? tramCarSpacingM : tr.isUrban ? urbanCarSpacingM : carSpacingM;
      const halfSpanM = 0.5 * (tv.cars.length - 1) * activeCarSpacingM;
      let headInTunnel = false;

      for (let ci = 0; ci < tv.cars.length; ci++) {
        const car = tv.cars[ci];
        const sCar = tr.centerS + tr.routeDir * (halfSpanM - ci * activeCarSpacingM);
        const pMid = this.trainSim.sampleRouteRailPoint(tr, sCar, activeSpacing, WORLD_SCALE);
        const pBack = this.trainSim.sampleRouteRailPoint(tr, sCar - tr.routeDir * 3.0, activeSpacing, WORLD_SCALE);
        const pFwd = this.trainSim.sampleRouteRailPoint(tr, sCar + tr.routeDir * 3.0, activeSpacing, WORLD_SCALE);

        const hdx = pFwd.wx - pBack.wx;
        const hdz = pFwd.wz - pBack.wz;

        car.visible = true;
        car.position.set(pMid.wx, 0, pMid.wz);
        car.scale.set(activeCarW, 1, activeCarW);
        car.rotation.y = Math.atan2(hdx, hdz);

        if (ci === 0) {
          headInTunnel = pMid.struct === 'tunnel';
          const hLen = Math.hypot(hdx, hdz) || 1;
          tr.headWorld.x = pMid.wx;
          tr.headWorld.y = 0;
          tr.headWorld.z = pMid.wz;
          tr.headWorld.tx = hdx / hLen;
          tr.headWorld.tz = hdz / hLen;
        }
      }

      const targetOpacity = headInTunnel ? 0.34 : 0.98;
      for (const m of tv.materials) m.opacity = targetOpacity;

      const isFollowed = this.followedTrainId === tr.id;
      const badgeAllowed = isCoastalTrain ? showCoastalTrainBadges : showUrbanTrainBadges;
      const hideUrbanBadge = tr.isUrban && !badgeAllowed && !isFollowed;
      if ((!this.showTrainBadges && !isFollowed) || hideUrbanBadge) {
        tv.badgeEl.style.display = 'none';
      } else {
        const scr = this.worldToScreen2D(tr.headWorld.x, tr.headWorld.z);
        if (!scr.visible) {
          tv.badgeEl.style.display = 'none';
        } else {
          tv.badgeEl.style.display = '';
          tv.badgeEl.style.transform = `translate(-50%, -100%) translate(${scr.sx.toFixed(1)}px, ${(scr.sy - 8).toFixed(1)}px)`;
          tv.badgeEl.classList.toggle('is-followed', isFollowed);
          tv.spdSpan.textContent =
            tr.state === 'dwelling' ? '停站' :
            tr.state === 'siding_wait' ? '会让' :
            `${Math.round(tr.speedKmh)}km/h`;
        }
      }
    }

    if (this.followedTrainId) {
      const followed = this.trainVisuals.find(v => v.simTrain.id === this.followedTrainId)?.simTrain;
      if (followed) {
        this.targetCenter.x = followed.headWorld.x;
        this.targetCenter.z = followed.headWorld.z;
      }
    }
  }

  _updateLabels() {
    if (!this._labelsSorted) {
      this.labelElements.sort((a, b) => (b.priority || 0) - (a.priority || 0));
      this._labelsSorted = true;
    }

    const vh = this.viewHeight;
    const closeStreetZoom = vh <= 26;
    const placedBoxes = [];

    for (const item of this.labelElements) {
      let allow = true;
      if (item.type === 'poi') {
        allow = vh <= 82;
      } else if (item.type === 'coastal_line') {
        allow = vh <= 480;
      } else if (item.type === 'ward') {
        const maxVH =
          item.isTransfer ? 245 :
          item.wardTier === 'commuter_town' ? 260 :
          item.isCoastal ? 195 :
          item.wardTier === 'subcenter' ? 175 :
          item.wardTier === 'ward' ? 135 : 88;
        allow = vh <= maxVH;
      } else if (item.type === 'line' && this.isConstructing) {
        const idx = this.lines.findIndex(l => l.id === item.lineId);
        if (idx > this.activeBuildLineIdx) allow = false;
      }

      if (!allow) {
        item.el.style.display = 'none';
        continue;
      }

      const scr = this.worldToScreen2D(item.x, item.z);
      if (!scr.visible) {
        item.el.style.display = 'none';
        continue;
      }

      const yOff = item.type === 'poi' ? -3 : -8;
      const halfW = (item.approxW || 64) * 0.5;
      const boxH = item.approxH || 18;
      const x0 = scr.sx - halfW;
      const x1 = scr.sx + halfW;
      const y1 = scr.sy + yOff;
      const y0 = y1 - boxH;

      let collided = false;
      if (item.type !== 'station' && !(closeStreetZoom && item.type === 'ward')) {
        for (let i = 0; i < placedBoxes.length; i++) {
          const b = placedBoxes[i];
          if (x0 < b.x1 && x1 > b.x0 && y0 < b.y1 && y1 > b.y0) {
            collided = true;
            break;
          }
        }
      }

      if (collided) {
        item.el.style.display = 'none';
        continue;
      }

      placedBoxes.push({ x0, y0, x1, y1 });
      item.el.style.display = '';
      item.el.style.transform = `translate(-50%, -100%) translate(${scr.sx.toFixed(1)}px, ${y1.toFixed(1)}px)`;
      if (item.type === 'line') {
        item.el.classList.toggle('is-selected', item.lineId === this.selectedLineId);
      }
    }
  }

  _animate() {
    requestAnimationFrame(this._animate);
    const dt = Math.min(0.05, this._clock.getDelta());

    const lerpAlpha = this.followedTrainId ? 0.25 : 0.22;
    this.mapCenter.x += (this.targetCenter.x - this.mapCenter.x) * lerpAlpha;
    this.mapCenter.z += (this.targetCenter.z - this.mapCenter.z) * lerpAlpha;
    this.viewHeight += (this.targetViewHeight - this.viewHeight) * 0.22;
    this._syncOrthoFrustum();

    this._updateTrains(dt);

    if (this.isConstructing && this.lineRenderRecords.length > 0) {
      const step = (dt / 5.5) * this.constructionSpeed;
      this.buildProgress = Math.min(1.0, this.buildProgress + step);
      this._applyConstructionDrawRanges(this.buildProgress);

      const upp = this.sharedUnitsPerPixel.value;
      const pulse = (1.0 + Math.sin(performance.now() * 0.012) * 0.25) * Math.max(0.4, 9 * upp);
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
            slope: Math.round(slope)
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

      // Screen-pixel-consistent picking radius (~14px on screen!)
      const pickRadiusM = Math.max(40, (this.sharedUnitsPerPixel.value * 14) / WORLD_SCALE);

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
      let bestDistM = pickRadiusM * 1.4;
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
    this._labelsSorted = false;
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
