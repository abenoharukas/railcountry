import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildTopographicCanvas } from './mapTexture.js';
import {
  MODEL_UNITS_PER_M,
  carBogieHalfM,
  carLengthM,
  getConsistLayoutUnits,
  getCarGeometry,
  getTrainMaterial
} from './trainModels.js';
import { buildBroadleafGeometry, buildConiferGeometry } from './treeModels.js';
import {
  hasTransportSimulatorModel,
  getTransportConsistLayoutUnits,
  createBakedTransportCarGroup,
  createFullTransportCarGroup,
  createFarTrainCarGeometry,
  createFarTrainCarMaterial,
  setTransportNightGlow
} from './transportVehicleAdapter.js';
import {
  createArchitecturalGeometries,
  createBuildingEnvUniforms,
  createArchitecturalBuildingMaterial,
  createLodBuildingBoxGeometry,
  createLodBuildingMaterial,
  buildMultiTrackStationComplexGeometry
} from './archGeometries.js';
import {
  createTunnelMaterials,
  buildTunnelPortalGroup,
  buildTunnelBoreFromPoints
} from './tunnelModels.js';
import { WeatherSky, WEATHER_PRESETS } from './weatherSky.js';
import { createCanopyMaterials, buildPlatformCanopyGroup } from './stationCanopies.js';
import {
  createTrackBedMaterial,
  build3DTrackBedGeometry,
  partitionBridgeWaterSpans,
  buildWarrenTrussBridgeGeometry,
  buildJapanesePlatformGeometry,
  TrackDetailChunkSystem
} from './trackDetails.js';
import { TrainSoundEngine } from '../audio/TrainSoundEngine.js';
import {
  TrainSimulator,
  THROAT_XOVER_START_M,
  THROAT_XOVER_END_M,
  SINGLE_PLAT_END_M,
  SINGLE_TURNOUT_END_M,
  SIDING_HALF_LEN_M,
  PASSING_PLAT_HALF_M,
  PASSING_TURNOUT_HALF_M,
  computeLinePassingZones
} from '../core/trains.js';

/**
 * 3D Mountain-Sea Terrain, Japanese TOD City & Railway Renderer with Google Earth Navigation
 *
 * World scale:
 * - Horizontal: 1 Three.js unit = 100 meters (WORLD_SCALE = 0.01; 80km x 50km = 800 x 500 units)
 * - Vertical relief: ELEV_SCALE = 0.0128
 * - Multi-Tier Spatial Chunking (8km x 8km) + 3D Frustum Culling (`THREE.Frustum` + tight `THREE.Sphere`)
 *   + 3-Tier Distance LOD for 500k+ buildings, 58k+ trees, 100k+ streets, station sheds, canopies & portals
 * - 3-Tier Rolling Stock LOD + Frustum Culling + Single-Draw-Call Far Fleet `InstancedMesh`
 * - 3-Draw-Call GPU Zoom-Adaptive Station & Ward Bullseye (`◎`) `InstancedMesh`es
 * - Zero Synchronous DOM Layout Thrashing (cached viewport metrics + quantized dirty-checked DOM writes)
 */
export const WORLD_SCALE = 0.01;
export const ELEV_SCALE = 0.0128;
const BLDG_H_SCALE = 0.0115;

// Spatial Chunking & Distance LOD Thresholds (1 unit = 100m -> 80 units = 8km)
const CHUNK_SIZE_U = 80;
const CHUNK_LOD0_DIST_3D = 95;   // < 9.5 km: full 11 architectural typologies + full trees + street casings + sheds
const CHUNK_LOD1_DIST_3D = 235;  // 9.5 - 23.5 km: 10-tri two-tone box LOD1 + street fill + thinned trees
const CHUNK_LOD0_DIST_2D = 78;
const CHUNK_LOD1_DIST_2D = 195;
const CHUNK_HYST_U = 6;          // ±600m hysteresis prevents boundary popping

// Rolling-stock 3-Tier LOD distances (units; 1 unit = 100m)
const TRAIN_LOD0_DIST = 5.8;     // < 580m: full merged-by-material PBR hierarchy (followed + up to 2 nearest)
const TRAIN_LOD1_DIST = 24.0;    // 580m - 2.4km: 2-mesh exterior baked car model; > 2.4km: 1-draw-call InstancedMesh

// Real physical vs minimum screen-pixel constants for railway tracks
const REAL_TRACK_SPACING = 0.046;   // 4.6m center-to-center track spacing
const SCREEN_TRACK_SPACING_PX = 2.85;
const REAL_RAIL_HALF_W = 0.0128;    // 2.56m PC sleeper bed width (±0.735m rails sit at |vAcross|=0.575)
const SCREEN_RAIL_HALF_W_PX = 0.84;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function packChunkKey(cx, cz) {
  return ((cx + 16384) << 16) | ((cz + 16384) & 0xffff);
}

const ZOOM_RIBBON_VERT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform float uTanHalfFov;
  uniform float uViewportH;
  uniform float uPhysSpacing;
  uniform float uPxSpacing;
  uniform float uPhysHalfW;
  uniform float uPxHalfW;
  attribute vec2 aNormal2D;
  attribute vec2 aLaneEdge;
  attribute float aDistM;
  varying float vViewDepth;
  varying float vAcross;
  varying float vDistM;

  void main() {
    vec4 mvCenter = modelViewMatrix * vec4(position, 1.0);
    float viewDepth = max(0.35, -mvCenter.z);
    vViewDepth = viewDepth;
    vAcross = aLaneEdge.y;
    vDistM = aDistM;
    float localUPP = (2.0 * viewDepth * uTanHalfFov) / max(1.0, uViewportH);

    float spacing = max(uPhysSpacing, uPxSpacing * localUPP);
    float halfW   = max(uPhysHalfW,   uPxHalfW   * localUPP);
    float offset  = aLaneEdge.x * spacing + aLaneEdge.y * halfW;

    vec3 displaced = vec3(
      position.x + aNormal2D.x * offset,
      position.y,
      position.z + aNormal2D.y * offset
    );
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

const ZOOM_RIBBON_FRAG = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  uniform vec3 uColor;
  uniform vec3 uFogColor;
  uniform float uOpacity;
  uniform float uTrackStyle;
  uniform float uMacroOnly;
  uniform float uOpenDeck;
  uniform float uSleeperStyle;
  varying float vViewDepth;
  varying float vAcross;
  varying float vDistM;

  void main() {
    if (uMacroOnly > 0.5 && vViewDepth < 35.0) {
      discard;
    }
    if (uOpenDeck > 0.5 && vViewDepth < 28.0) {
      discard;
    }

    vec3 baseCol = uColor;
    if (uTrackStyle > 0.5) {
      float detailVis = 1.0 - smoothstep(32.0, 52.0, vViewDepth);
      if (detailVis > 0.01) {
        float absX = abs(vAcross);
        float fwX = max(0.010, fwidth(absX));
        float fwD = max(0.012, fwidth(vDistM));

        // Individual Japanese PC concrete sleepers (PCマクラギ, 0.62m pitch) or creosote timber sleepers
        float tiePitch = 0.62;
        float tieCycle = fract(vDistM / tiePitch);
        float tieAA = clamp(fwD / tiePitch, 0.018, 0.24);
        float tieLong = smoothstep(0.20 - tieAA, 0.20 + tieAA, tieCycle)
                      * (1.0 - smoothstep(0.58 - tieAA, 0.58 + tieAA, tieCycle));
        float tieLat = 1.0 - smoothstep(0.91 - fwX, 0.95 + fwX, absX);
        float tieFade = 1.0 - smoothstep(0.20, 0.46, fwD / tiePitch);
        float tieMask = tieLong * tieLat * tieFade;

        // Below 1.9 km, cut out inter-sleeper gaps so real 3D granite ballast / viaduct PC slab shows cleanly!
        float fillVis = smoothstep(18.5, 25.5, vViewDepth);
        if (max(tieMask, fillVis) < 0.22) {
          discard;
        }

        float grain = fract(sin(floor(vDistM * 5.2) * 12.9898 + floor(vAcross * 10.0) * 78.233) * 43758.5453);
        vec3 ballast = vec3(0.65, 0.62, 0.58) + (grain - 0.5) * 0.06;

        // Beveled PC concrete sleeper with subtle center waist shadow vs dark creosote timber sleeper
        float waistShade = 1.0 - 0.08 * (1.0 - smoothstep(0.10, 0.36, absX));
        float tieBevel = smoothstep(0.20, 0.28, tieCycle) * (1.0 - smoothstep(0.50, 0.58, tieCycle));
        vec3 pcCol = vec3(0.78, 0.77, 0.74) * waistShade * mix(0.86, 1.03, tieBevel);
        vec3 timberCol = vec3(0.30, 0.24, 0.19) * mix(0.88, 1.04, tieBevel);
        vec3 sleeperCol = mix(pcCol, timberCol, step(0.5, uSleeperStyle));

        // Cast-iron Pandrol rail fastener baseplates & clips at exact 3D rail gauge |vAcross| = 0.576
        float railDist = abs(absX - 0.576);
        float clipMask = tieMask * (1.0 - smoothstep(0.085 - fwX, 0.115 + fwX, railDist));
        sleeperCol = mix(sleeperCol, vec3(0.20, 0.19, 0.18), clipMask * 0.92);

        vec3 trackCol = mix(ballast, sleeperCol, clamp(tieMask * 1.15, 0.0, 1.0));

        // Seamless mid-distance shader steel rails (cross-fade in 2.2-2.9 km right as 3D steel rails LOD out)
        float shaderRailVis = smoothstep(21.0, 28.5, vViewDepth);
        if (shaderRailVis > 0.01) {
          float railShadow = 1.0 - smoothstep(0.110 - fwX, 0.135 + fwX, railDist);
          float railHead   = 1.0 - smoothstep(0.052 - fwX, 0.074 + fwX, railDist);
          float railGlint  = 1.0 - smoothstep(0.015 - fwX, 0.032 + fwX, railDist);
          vec3 rCol = mix(trackCol, vec3(0.18, 0.20, 0.23), railShadow * 0.85);
          rCol = mix(rCol, vec3(0.83, 0.87, 0.92), railHead);
          rCol = mix(rCol, vec3(0.96, 0.98, 1.00), railGlint * 0.65);
          trackCol = mix(trackCol, rCol, shaderRailVis);
        }

        baseCol = mix(uColor, trackCol, detailVis);
      }
    }
    float haze = clamp((vViewDepth - 260.0) * 0.00042, 0.0, 0.36);
    vec3 finalCol = mix(baseCol, uFogColor, haze);
    gl_FragColor = vec4(finalCol, uOpacity);
    #include <logdepthbuf_fragment>
    #include <colorspace_fragment>
  }
`;

const GPU_MARKER_VERT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform float uTanHalfFov;
  uniform float uViewportH;
  attribute vec3 aMarkerParams; // x = minPhysRad, y = pxRad, z = maxVisDist
  varying vec3 vMarkerColor;

  void main() {
    #ifdef USE_INSTANCING_COLOR
      vMarkerColor = instanceColor;
    #else
      vMarkerColor = vec3(1.0);
    #endif

    vec4 worldCenter = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float dist = distance(cameraPosition, worldCenter.xyz);
    if (dist > aMarkerParams.z || dist < 8.5) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float upp = (2.0 * max(0.4, dist) * uTanHalfFov) / max(1.0, uViewportH);
    float r = max(aMarkerParams.x, aMarkerParams.y * upp);
    vec3 scaledLocal = vec3(position.x * r, position.y, position.z * r);
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(scaledLocal, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

const GPU_MARKER_FRAG = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  varying vec3 vMarkerColor;

  void main() {
    gl_FragColor = vec4(vMarkerColor, 1.0);
    #include <logdepthbuf_fragment>
    #include <colorspace_fragment>
  }
`;

export class RailwayScene {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.terrain = null;
    this.urbanData = null;
    this.urbanRailData = null;
    this.stations = [];
    this.lines = [];
    this._lineIndexById = new Map();
    this.selectedLineId = null;
    this.followedTrainId = null;
    this.followMode = 'track';
    this.rideSeat = 'front';
    this.rideYawOffset = 0;
    this.ridePitchOffset = -0.03;
    this.rideFovDeg = 52;
    this._ridePos = new THREE.Vector3();
    this._rideDir = new THREE.Vector3(0, 0, 1);
    this._rideInited = false;
    this._trailPoints = [];
    this._trailTrainId = null;
    this._trailLine = null;
    this._trailOriginRing = null;
    this.showTrainBadges = true;
    this.showContours = true;
    this.interactionMode = 'inspect';

    // Cached DOM viewport metrics (eliminates 1,000+ synchronous forced layout reflows per frame!)
    this._viewW = 1280;
    this._viewH = 800;
    this._canvasLeft = 0;
    this._canvasTop = 0;
    this._canvasWidth = 1280;
    this._canvasHeight = 800;
    this._lastHoverRaycastMs = 0;

    // Exact rendered 3D terrain mesh heightfield cache for zero-pokethrough barycentric draping
    this._meshSegX = 0;
    this._meshSegZ = 0;
    this._meshWUnits = 800;
    this._meshHUnits = 500;
    this._meshHeights = null;

    // Google Earth 3D Spherical Ground-Pivot Camera State
    this.fovDeg = 44;
    this.camTarget = { x: 0, y: 0, z: 0 };
    this.desiredTarget = { x: 0, y: 0, z: 0 };
    this.camDistance = 620;
    this.desiredDistance = 620;
    this.minDistance = 0.12;
    this.maxDistance = 1280;
    this.camPitch = 50 * DEG2RAD;
    this.desiredPitch = 50 * DEG2RAD;
    this.minPitch = 11.5 * DEG2RAD;
    this.maxPitch = 89.2 * DEG2RAD;
    this.saved3DPitch = 48 * DEG2RAD;
    this.camYaw = 0;
    this.desiredYaw = 0;

    // 3D Frustum Culling & Spatial Chunk Registries
    this._frustum = new THREE.Frustum();
    this._projScreenMatrix = new THREE.Matrix4();
    this._worldChunks = [];
    this._netChunks = [];
    this._trackDetailChunks = [];
    this._shedArmGrid = new Map();
    this.tunnelBoreGroup = new THREE.Group();

    // Shared GPU uniforms for perspective zoom-adaptive track, highway & station marker shaders
    this.sharedTanHalfFov = { value: Math.tan((this.fovDeg * 0.5) * DEG2RAD) };
    this.sharedViewportH = { value: 900 };
    this.sharedFogColor = { value: new THREE.Color(0xeae3d9) };

    // 24h Time-of-Day & Multi-Mode Weather Atmosphere State
    this.timeHours = 14.5;
    this.weatherMode = 'clear';
    this.timeCycleSpeed = 0;
    this._currentNightFactor = 0;
    this._currentBgColor = new THREE.Color(0xd5e5ee);
    this._currentFogColor = new THREE.Color(0xdae7ee);
    this._atmColorA = new THREE.Color();
    this._atmColorB = new THREE.Color();

    // Progressive automated construction animation state
    this.constructionSpeed = 1.0;
    this.buildProgress = 1.0;
    this.isConstructing = false;
    this.activeBuildLineIdx = -1;

    // Physics-based train simulator, Onboard Alstom VVVF Sound Engine & Far-LOD Fleet InstancedMesh
    this.trainSim = new TrainSimulator();
    this.soundEngine = new TrainSoundEngine();
    this.trainVisuals = [];
    this._trainVisualById = new Map();
    this._farTrainInstMesh = null;
    this._farTrainStripeAttr = null;
    this._trainSphere = new THREE.Sphere();

    // 3D World Scene Groups
    this.terrainMesh = null;
    this.seaMesh = null;
    this.frameGroup = new THREE.Group();
    this.hydroGroup = new THREE.Group();
    this.urbanGroup = new THREE.Group();
    this.structureGroup = new THREE.Group();
    this.urbanRailGroup = new THREE.Group();
    this.railwayGroup = new THREE.Group();
    this.stationGroup = new THREE.Group();
    this.trainGroup = new THREE.Group();
    this.trainTrailGroup = new THREE.Group();
    this.rideCabinGroup = new THREE.Group();
    this._cabinSeatMat = null;
    this._cabinAccentMat = null;
    this._cabinTrainId = null;
    this.surveyCursorMesh = null;

    this.stationMarkerHolders = [];
    this.wardMarkerHolders = [];
    this._pendingWardMarkerSpecs = [];
    this.lineRenderRecords = [];
    this.labelElements = [];
    this._treeMeshes = [];
    this._detailedTrainVisual = null;
    this._wasInTunnelRide = false;

    // Pointer & Keyboard Navigation State
    this._dragMode = null;
    this._dragStartClient = { x: 0, y: 0 };
    this._dragPrevClient = { x: 0, y: 0 };
    this._panAnchorWorld = null;
    this._panPlaneY = 0;
    this._keysDown = new Set();

    this._dummy = new THREE.Object3D();
    this._dummy.rotation.order = 'YXZ';
    this._projVec = new THREE.Vector3();
    this._scrOut = { sx: 0, sy: 0, distUnits: 0, visible: false };
    this._raycaster = new THREE.Raycaster();
    this._ndcVec = new THREE.Vector2();
    this._clock = new THREE.Clock();
    this._lastHudEmit = 0;

    this._initThree();
    this._initLabelsOverlay();
    this._bindEvents();
    this._animate = this._animate.bind(this);
    requestAnimationFrame(this._animate);
  }

  elevToY(elevM) {
    return elevM * ELEV_SCALE;
  }

  _refreshViewportMetrics() {
    const w = this.container.clientWidth || window.innerWidth || 1280;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight || 800);
    this._viewW = w;
    this._viewH = h;
    this.sharedViewportH.value = h;
    if (this.renderer?.domElement) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      this._canvasLeft = rect.left;
      this._canvasTop = rect.top;
      this._canvasWidth = Math.max(1, rect.width || w);
      this._canvasHeight = Math.max(1, rect.height || h);
    } else {
      this._canvasLeft = 0;
      this._canvasTop = 0;
      this._canvasWidth = w;
      this._canvasHeight = h;
    }
  }

  _initThree() {
    this._refreshViewportMetrics();
    const w = this._viewW;
    const h = this._viewH;
    const aspect = w / h;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd5e5ee);
    this.scene.fog = new THREE.FogExp2(0xdae7ee, 0.00032);

    this.camera = new THREE.PerspectiveCamera(this.fovDeg, aspect, 0.2, 3500);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.cursor = 'grab';
    this._refreshViewportMetrics();

    // Warm Sunlit Architectural Miniature Illumination (Golden Daylight -> Sunset -> Midnight City Lights — Zero Bloom!)
    const hemiLight = new THREE.HemisphereLight(0xf4f7fa, 0xa9b49a, 1.12);
    hemiLight.position.set(0, 300, 0);
    this.scene.add(hemiLight);
    this._hemiLight = hemiLight;

    const sunLight = new THREE.DirectionalLight(0xfff5e4, 1.42);
    sunLight.position.set(-290, 370, 230);
    this.scene.add(sunLight);
    this._sunLight = sunLight;

    const fillLight = new THREE.DirectionalLight(0xdce7f2, 0.46);
    fillLight.position.set(250, 220, -260);
    this.scene.add(fillLight);
    this._fillLight = fillLight;

    this.weatherSky = new WeatherSky(this.scene, sunLight.position);
    this._tunnelMaterials = createTunnelMaterials();
    this._canopyMaterials = createCanopyMaterials();

    // Shared building & tree materials reused across all spatial chunks (compiles shader once!)
    this._bldgEnvUniforms = createBuildingEnvUniforms();
    this._archGeos = createArchitecturalGeometries();
    this._archMat = createArchitecturalBuildingMaterial({ envUniforms: this._bldgEnvUniforms });
    this._lodBoxGeo = createLodBuildingBoxGeometry();
    this._lodArchMat = createLodBuildingMaterial(this._bldgEnvUniforms);
    this._treeMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this._broadTreeGeo = buildBroadleafGeometry();
    this._conifTreeGeo = buildConiferGeometry();
    this._wardShedFrameMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.36,
      metalness: 0.62
    });
    this._wardShedGlassMat = new THREE.MeshStandardMaterial({
      color: 0xcbe8f7,
      transparent: true,
      opacity: 0.22,
      roughness: 0.06,
      metalness: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this._streetCaseMat = new THREE.MeshBasicMaterial({
      color: 0xa8aeb3,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    this._streetFillMat = new THREE.MeshBasicMaterial({
      color: 0x7b8288,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
    this._avenueCaseMat = new THREE.MeshBasicMaterial({
      color: 0x9aa2a9,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
    this._avenueFillMat = new THREE.MeshBasicMaterial({
      color: 0x5c646c,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3
    });
    this._coastLineMat = new THREE.LineBasicMaterial({
      color: 0x4f88b0,
      transparent: true,
      opacity: 0.76
    });
    this._riverBankMat = new THREE.MeshBasicMaterial({
      color: 0x5c96bd,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    this._riverWaterMat = new THREE.MeshPhongMaterial({
      color: 0x8cc2e6,
      specular: 0xd8f0ff,
      shininess: 50,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
    this._hwyCaseMat = null;
    this._hwyFillMat = null;

    // Shared A-Train 9 3D trackbed, Warren steel truss bridge, Japanese tactile platform & chunked rail/catenary materials
    this._trackBedMat = createTrackBedMaterial(this.sharedFogColor);
    this._trussMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this._jpPlatformMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this._trackDetailSystem = new TrackDetailChunkSystem({
      worldScale: WORLD_SCALE,
      nightFactorUniform: this._bldgEnvUniforms.uNightFactor
    });

    this.scene.add(this.frameGroup);
    this.scene.add(this.hydroGroup);
    this.scene.add(this.urbanGroup);
    this.scene.add(this.structureGroup);
    this.scene.add(this.urbanRailGroup);
    this.scene.add(this.railwayGroup);
    this.scene.add(this.stationGroup);
    this.scene.add(this.trainGroup);
    this.scene.add(this.trainTrailGroup);
    this._initRideCabinInterior();
    this.rideCabinGroup.visible = false;
    this.scene.add(this.rideCabinGroup);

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

    this.setAtmosphere(this.timeHours, this.weatherMode);
    this._syncCameraTransform();
  }

  _initRideCabinInterior() {
    const g = this.rideCabinGroup;
    g.rotation.order = 'YXZ';

    const floorMat = new THREE.MeshLambertMaterial({ color: 0xcad1d8 });
    const aisleMat = new THREE.MeshLambertMaterial({ color: 0x8a95a0 });
    const wallMat = new THREE.MeshLambertMaterial({ color: 0xe6eaee });
    const ceilingMat = new THREE.MeshLambertMaterial({ color: 0xf1f3f5 });
    const pillarMat = new THREE.MeshLambertMaterial({ color: 0xd4dbe2 });
    const sillMat = new THREE.MeshLambertMaterial({ color: 0x5d6772 });
    const consoleMat = new THREE.MeshLambertMaterial({ color: 0x2e3944 });
    const metalMat = new THREE.MeshLambertMaterial({ color: 0xb0bac4 });
    const lightStripMat = new THREE.MeshBasicMaterial({ color: 0xfff8e8 });
    const dashDisplayMat = new THREE.MeshBasicMaterial({ color: 0x4fd1c5 });
    const glassMat = new THREE.MeshBasicMaterial({
      color: 0xcce8f7,
      transparent: true,
      opacity: 0.11,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const windshieldMat = new THREE.MeshBasicMaterial({
      color: 0xd6eefc,
      transparent: true,
      opacity: 0.08,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this._cabinSeatMat = new THREE.MeshLambertMaterial({ color: 0x2b5d8a });
    this._cabinAccentMat = new THREE.MeshLambertMaterial({ color: 0xc93829 });
    const headrestMat = new THREE.MeshLambertMaterial({ color: 0xf4f2ec });

    const addBox = (w, h, d, x, y, z, mat, rx = 0) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      mesh.position.set(x, y, z);
      if (rx !== 0) mesh.rotation.x = rx;
      g.add(mesh);
      return mesh;
    };

    addBox(0.92, 0.03, 6.20, 0, 0.16, 0, floorMat);
    addBox(0.30, 0.034, 6.14, 0, 0.162, 0, aisleMat);

    addBox(0.92, 0.04, 6.20, 0, 0.96, 0, ceilingMat);
    addBox(0.055, 0.012, 5.80, -0.17, 0.936, -0.04, lightStripMat);
    addBox(0.055, 0.012, 5.80, +0.17, 0.936, -0.04, lightStripMat);
    for (const sx of [-1, 1]) {
      addBox(0.11, 0.014, 5.40, sx * 0.36, 0.855, -0.18, metalMat);
      addBox(0.016, 0.016, 5.30, sx * 0.21, 0.84, -0.18, metalMat);
    }

    for (const sx of [-1, 1]) {
      addBox(0.032, 0.30, 6.16, sx * 0.455, 0.31, 0, wallMat);
      addBox(0.052, 0.022, 6.16, sx * 0.445, 0.462, 0, sillMat);
      addBox(0.036, 0.11, 6.16, sx * 0.455, 0.895, 0, wallMat);
      addBox(0.012, 0.024, 6.04, sx * 0.436, 0.415, 0, this._cabinAccentMat);

      for (const pz of [-2.95, -1.96, -0.98, 0.0, 0.98, 1.96, 2.92]) {
        addBox(0.038, 0.39, 0.068, sx * 0.455, 0.652, pz, pillarMat);
      }

      const sideGlass = new THREE.Mesh(new THREE.PlaneGeometry(5.96, 0.38), glassMat);
      sideGlass.position.set(sx * 0.462, 0.652, -0.02);
      sideGlass.rotation.y = Math.PI * 0.5;
      sideGlass.renderOrder = 45;
      g.add(sideGlass);
    }

    addBox(0.90, 0.30, 0.06, 0, 0.31, 3.02, consoleMat);
    addBox(0.86, 0.04, 0.28, 0, 0.445, 2.89, consoleMat, 0.16);
    addBox(0.24, 0.028, 0.04, -0.14, 0.478, 2.92, dashDisplayMat, -0.35);
    addBox(0.022, 0.065, 0.022, +0.16, 0.48, 2.86, metalMat, -0.25);
    addBox(0.90, 0.10, 0.05, 0, 0.90, 3.02, wallMat);
    addBox(0.048, 0.40, 0.05, -0.44, 0.655, 3.02, pillarMat);
    addBox(0.048, 0.40, 0.05, +0.44, 0.655, 3.02, pillarMat);
    const frontGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.40), windshieldMat);
    frontGlass.position.set(0, 0.655, 3.025);
    frontGlass.renderOrder = 45;
    g.add(frontGlass);

    addBox(0.29, 0.78, 0.045, -0.315, 0.56, -3.05, wallMat);
    addBox(0.29, 0.78, 0.045, +0.315, 0.56, -3.05, wallMat);
    addBox(0.36, 0.13, 0.045, 0, 0.885, -3.05, wallMat);
    addBox(0.022, 0.66, 0.052, -0.17, 0.49, -3.05, metalMat);
    addBox(0.022, 0.66, 0.052, +0.17, 0.49, -3.05, metalMat);

    for (const sz of [-2.45, -1.55, -0.65, 0.25, 1.15]) {
      for (const sx of [-1, 1]) {
        addBox(0.24, 0.065, 0.24, sx * 0.29, 0.285, sz, this._cabinSeatMat);
        addBox(0.16, 0.10, 0.14, sx * 0.30, 0.21, sz, consoleMat);
        addBox(0.24, 0.23, 0.05, sx * 0.29, 0.405, sz - 0.11, this._cabinSeatMat, -0.14);
        addBox(0.22, 0.07, 0.054, sx * 0.29, 0.515, sz - 0.125, headrestMat, -0.14);
      }
    }
    for (const sx of [-1, 1]) {
      addBox(0.016, 0.76, 0.016, sx * 0.21, 0.55, 2.25, metalMat);
      addBox(0.016, 0.76, 0.016, sx * 0.21, 0.55, -2.75, metalMat);
    }
  }

  _initLabelsOverlay() {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'scene-labels-layer';
    this.container.appendChild(this.overlayEl);
  }

  _sampleTerrainMeshY(ux, uz) {
    if (!this._meshHeights) {
      if (!this.terrain) return 0;
      return this.elevToY(this.terrain.sampleElevationWorld(ux / WORLD_SCALE, uz / WORLD_SCALE));
    }
    const halfW = this._meshWUnits * 0.5;
    const halfH = this._meshHUnits * 0.5;
    const gx = ((ux + halfW) / this._meshWUnits) * this._meshSegX;
    const gz = ((uz + halfH) / this._meshHUnits) * this._meshSegZ;

    const ix = Math.max(0, Math.min(this._meshSegX - 1, Math.floor(gx)));
    const iz = Math.max(0, Math.min(this._meshSegZ - 1, Math.floor(gz)));
    const fx = Math.max(0, Math.min(1, gx - ix));
    const fz = Math.max(0, Math.min(1, gz - iz));

    const stride = this._meshSegX + 1;
    const ha = this._meshHeights[iz * stride + ix];
    const hb = this._meshHeights[(iz + 1) * stride + ix];
    const hc = this._meshHeights[(iz + 1) * stride + (ix + 1)];
    const hd = this._meshHeights[iz * stride + (ix + 1)];

    if (fx + fz <= 1.0) {
      return ha + fx * (hd - ha) + fz * (hb - ha);
    }
    return hc + (1.0 - fx) * (hb - hc) + (1.0 - fz) * (hd - hc);
  }

  _unitsPerPixelAtDist(distUnits) {
    const h = Math.max(1, this.sharedViewportH.value);
    return (2.0 * Math.max(0.4, distUnits) * this.sharedTanHalfFov.value) / h;
  }

  /**
   * 3D Frustum Culling (`THREE.Frustum` + tight `THREE.Sphere`) & Hysteresis 3-Tier LOD
   * across all 8km x 8km world chunks and railway infrastructure chunks.
   */
  _updateChunkVisibilityAndLod() {
    const camPos = this.camera.position;
    const frustum = this._frustum;
    const inRide = Boolean(this.followedTrainId && this.followMode === 'ride');
    const topDown = !inRide && this.is2DTopDown();
    const lod0Max = topDown ? CHUNK_LOD0_DIST_2D : CHUNK_LOD0_DIST_3D;
    const lod1Max = topDown ? CHUNK_LOD1_DIST_2D : CHUNK_LOD1_DIST_3D;

    // 1. Urban buildings, trees, local streets & ward station sheds
    for (let i = 0; i < this._worldChunks.length; i++) {
      const ch = this._worldChunks[i];
      if (!frustum.intersectsSphere(ch.sphere)) {
        if (ch.root.visible) ch.root.visible = false;
        continue;
      }
      if (!ch.root.visible) ch.root.visible = true;

      const centerDist = camPos.distanceTo(ch.sphere.center);
      const effDist = Math.max(0, centerDist - ch.horizRadius * 0.55);

      let nextLod = ch.currentLod;
      if (nextLod < 0) {
        nextLod = effDist < lod0Max ? 0 : effDist < lod1Max ? 1 : 2;
      } else if (nextLod === 0) {
        if (effDist > lod1Max + CHUNK_HYST_U) nextLod = 2;
        else if (effDist > lod0Max + CHUNK_HYST_U) nextLod = 1;
      } else if (nextLod === 1) {
        if (effDist < lod0Max - CHUNK_HYST_U) nextLod = 0;
        else if (effDist > lod1Max + CHUNK_HYST_U) nextLod = 2;
      } else {
        if (effDist < lod0Max - CHUNK_HYST_U) nextLod = 0;
        else if (effDist < lod1Max - CHUNK_HYST_U) nextLod = 1;
      }

      if (nextLod !== ch.currentLod) {
        ch.currentLod = nextLod;
        ch.lod0Group.visible = nextLod === 0;
        if (ch.lod1Group) ch.lod1Group.visible = nextLod === 1 || (nextLod === 2 && !ch.lod2Group);
        if (ch.lod2Group) ch.lod2Group.visible = nextLod === 2;
        if (ch.localFillMesh) ch.localFillMesh.visible = nextLod <= 1;
      }

      // Ward station glass/steel sheds: visible in LOD 0 & near-half of LOD 1 (< 17.5 km)
      if (ch.wardShedGroup) {
        const wantShed = effDist < 175;
        if (ch.wardShedGroup.visible !== wantShed) ch.wardShedGroup.visible = wantShed;
      }

      // Woodland & boulevard trees: full count in LOD 0, 42% thinned in LOD 1 (< 18.5 km), culled beyond
      if (ch.treeMeshes.length > 0) {
        const treeBand = effDist < lod0Max ? 0 : effDist < 185 ? 1 : 2;
        if (treeBand !== ch.treeBand) {
          ch.treeBand = treeBand;
          for (let ti = 0; ti < ch.treeMeshes.length; ti++) {
            const tm = ch.treeMeshes[ti];
            if (treeBand === 2) {
              tm.visible = false;
            } else {
              tm.visible = true;
              tm.count = treeBand === 0 ? tm.userData.fullCount : tm.userData.midCount;
            }
          }
        }
      }
    }

    // 2. Network detail chunks (passing-station platform canopies & concrete tunnel portals)
    for (let i = 0; i < this._netChunks.length; i++) {
      const nch = this._netChunks[i];
      if (!frustum.intersectsSphere(nch.sphere)) {
        if (nch.root.visible) nch.root.visible = false;
        continue;
      }
      const effDist = Math.max(0, camPos.distanceTo(nch.sphere.center) - nch.horizRadius * 0.55);
      const wantVis = effDist < 185;
      if (nch.root.visible !== wantVis) nch.root.visible = wantVis;
    }

    // 3. Close-up A-Train 9 3D Steel Rails, Switches, Catenary Portals, Wires & Wayside Signals (8x8 km chunks)
    for (let i = 0; i < this._trackDetailChunks.length; i++) {
      const dch = this._trackDetailChunks[i];
      if (this.isConstructing || !frustum.intersectsSphere(dch.sphere)) {
        if (dch.root.visible) dch.root.visible = false;
        continue;
      }
      const effDist = Math.max(0, camPos.distanceTo(dch.sphere.center) - dch.horizRadius * 0.58);
      const showChunk = inRide || effDist < 34.0;
      if (dch.root.visible !== showChunk) dch.root.visible = showChunk;
      if (showChunk) {
        const showRail = inRide || effDist < 29.0;
        const showWire = inRide || effDist < 21.5;
        if (dch.railMesh && dch.railMesh.visible !== showRail) dch.railMesh.visible = showRail;
        if (dch.wireMesh && dch.wireMesh.visible !== showWire) dch.wireMesh.visible = showWire;
      }
    }

    // 4. Underground tunnel interior bores, luminaires & wall cables: only render onboard or ultra-close (< 1.8 km)
    const showTunnelInteriors = inRide || this.camDistance < 18;
    if (this.tunnelBoreGroup.visible !== showTunnelInteriors) {
      this.tunnelBoreGroup.visible = showTunnelInteriors;
    }
  }

  _syncCameraTransform() {
    const w = this._viewW;
    const h = this._viewH;
    this.sharedViewportH.value = h;
    this.camera.aspect = w / h;

    if (this.followedTrainId && this.followMode === 'ride' && this._rideInited) {
      const tv = this._trainVisualById.get(this.followedTrainId);
      const tr = tv?.simTrain;
      const carW = tr?.headWorld?.carW || 0.036;

      const dir = this._rideDir;
      const horizLen = Math.hypot(dir.x, dir.z) || 1e-4;
      const nfx = dir.x / horizLen;
      const nfz = dir.z / horizLen;
      const trackYaw = Math.atan2(nfx, nfz);
      const trackPitch = Math.asin(Math.max(-0.5, Math.min(0.5, dir.y)));

      this.rideCabinGroup.visible = true;
      this.rideCabinGroup.position.copy(this._ridePos);
      this.rideCabinGroup.scale.set(carW, carW, carW);
      this.rideCabinGroup.rotation.set(-Math.atan2(dir.y, horizLen), trackYaw, 0);
      this.rideCabinGroup.updateMatrixWorld(true);

      if (tr && this._cabinTrainId !== tr.id) {
        this._cabinTrainId = tr.id;
        if (this._cabinAccentMat) this._cabinAccentMat.color.setHex(tr.cls.stripeColor || 0xc93829);
        if (this._cabinSeatMat) {
          const seatCol =
            tr.cls.code === 'express_emu' ? 0x26547c :
            tr.cls.code === 'coastal_scenic' ? 0x2a7b88 :
            tr.cls.code === 'metro_loop' ? 0x3b7a47 :
            tr.cls.code === 'urban_tram' ? 0x6b4c8a :
            0x2d5e80;
          this._cabinSeatMat.color.setHex(seatCol);
        }
      }

      const localEye = this._projVec;
      if (this.rideSeat === 'left') {
        localEye.set(+0.14, 0.65, -0.25);
      } else if (this.rideSeat === 'right') {
        localEye.set(-0.14, 0.65, -0.25);
      } else {
        localEye.set(0.0, 0.70, +2.38);
      }
      this.rideCabinGroup.localToWorld(localEye);

      const seatYaw =
        this.rideSeat === 'left' ? Math.PI * 0.5 :
        this.rideSeat === 'right' ? -Math.PI * 0.5 :
        0;
      const yaw = trackYaw + seatYaw + this.rideYawOffset;
      const pitch = Math.max(-0.62, Math.min(0.55, trackPitch + this.ridePitchOffset));
      const cosP = Math.cos(pitch);
      const lx = Math.sin(yaw) * cosP;
      const ly = Math.sin(pitch);
      const lz = Math.cos(yaw) * cosP;

      if (Math.abs(this.camera.fov - this.rideFovDeg) > 1e-3) {
        this.camera.fov = this.rideFovDeg;
        this.sharedTanHalfFov.value = Math.tan((this.rideFovDeg * 0.5) * DEG2RAD);
      }
      this.camera.near = 0.0025;
      this.camera.far = 2200;
      this.camera.position.copy(localEye);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(localEye.x + lx * 10, localEye.y + ly * 10, localEye.z + lz * 10);
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();

      const inTunnelNow = Boolean(tr && tr.inTunnel);
      if (inTunnelNow !== this._wasInTunnelRide) {
        this._wasInTunnelRide = inTunnelNow;
        this.weatherSky?.setTunnelSuppressed(inTunnelNow);
        if (inTunnelNow) {
          this.scene.background.setHex(0x12171d);
          if (this.scene.fog) this.scene.fog.color.setHex(0x12171d);
        } else {
          this.scene.background.copy(this._currentBgColor);
          if (this.scene.fog) this.scene.fog.color.copy(this._currentFogColor);
        }
      }
    } else {
      if (this._wasInTunnelRide) {
        this._wasInTunnelRide = false;
        this.weatherSky?.setTunnelSuppressed(false);
        this.scene.background.copy(this._currentBgColor);
        if (this.scene.fog) this.scene.fog.color.copy(this._currentFogColor);
      }
      this.rideCabinGroup.visible = false;
      if (Math.abs(this.camera.fov - this.fovDeg) > 1e-3) {
        this.camera.fov = this.fovDeg;
        this.sharedTanHalfFov.value = Math.tan((this.fovDeg * 0.5) * DEG2RAD);
      }

      this.camera.near = Math.max(0.003, Math.min(6.0, this.camDistance * 0.012));
      this.camera.far = Math.max(1900, this.camDistance * 8.2);

      const cosP = Math.cos(this.camPitch);
      const sinP = Math.sin(this.camPitch);
      const sinY = Math.sin(this.camYaw);
      const cosY = Math.cos(this.camYaw);

      const cx = this.camTarget.x + this.camDistance * cosP * sinY;
      const cy = this.camTarget.y + this.camDistance * sinP;
      const cz = this.camTarget.z + this.camDistance * cosP * cosY;

      const localFloorY = Math.max(0.08, this._sampleTerrainMeshY(cx, cz) + 0.14);
      this.camera.position.set(cx, Math.max(localFloorY, cy), cz);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.camTarget.x, this.camTarget.y, this.camTarget.z);
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();
    }

    // Update 3D Camera Frustum & Spatial Chunk LODs
    this._projScreenMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._projScreenMatrix);
    this._updateChunkVisibilityAndLod();
  }

  screenToWorld3D(clientX, clientY, fallbackPlaneY = null) {
    this._ndcVec.x = ((clientX - this._canvasLeft) / this._canvasWidth) * 2 - 1;
    this._ndcVec.y = -((clientY - this._canvasTop) / this._canvasHeight) * 2 + 1;
    this._raycaster.setFromCamera(this._ndcVec, this.camera);

    const origin = this._raycaster.ray.origin;
    const dir = this._raycaster.ray.direction;

    if (fallbackPlaneY !== null) {
      if (dir.y < -0.015) {
        const t = Math.min(this.camDistance * 5.5, (fallbackPlaneY - origin.y) / dir.y);
        if (t > 0) {
          const ux = origin.x + dir.x * t;
          const uz = origin.z + dir.z * t;
          return { ux, uy: fallbackPlaneY, uz, wx: ux / WORLD_SCALE, wz: uz / WORLD_SCALE };
        }
      }
      const tClamp = this.camDistance * 2.2;
      const ux = origin.x + dir.x * tClamp;
      const uz = origin.z + dir.z * tClamp;
      return { ux, uy: fallbackPlaneY, uz, wx: ux / WORLD_SCALE, wz: uz / WORLD_SCALE };
    }

    if (this._meshHeights && dir.y < -0.004) {
      const tSea = dir.y < -1e-4 ? Math.max(0, -origin.y / dir.y) : this.camDistance * 3;
      const maxT = Math.min(this.camera.far * 0.9, Math.max(tSea * 1.25, this.camDistance * 3.5));
      const steps = 68;
      let prevT = 0;

      for (let i = 1; i <= steps; i++) {
        const t = (i / steps) * maxT;
        const px = origin.x + dir.x * t;
        const py = origin.y + dir.y * t;
        const pz = origin.z + dir.z * t;
        const terrY = Math.max(0, this._sampleTerrainMeshY(px, pz));
        if (py - terrY <= 0) {
          let lo = prevT;
          let hi = t;
          for (let b = 0; b < 7; b++) {
            const mid = (lo + hi) * 0.5;
            const mx = origin.x + dir.x * mid;
            const my = origin.y + dir.y * mid;
            const mz = origin.z + dir.z * mid;
            if (my - Math.max(0, this._sampleTerrainMeshY(mx, mz)) > 0) lo = mid;
            else hi = mid;
          }
          const hitT = (lo + hi) * 0.5;
          const ux = origin.x + dir.x * hitT;
          const uz = origin.z + dir.z * hitT;
          const uy = Math.max(0, this._sampleTerrainMeshY(ux, uz));
          return { ux, uy, uz, wx: ux / WORLD_SCALE, wz: uz / WORLD_SCALE };
        }
        prevT = t;
      }
    }

    const planeY = this.camTarget.y;
    const t = dir.y < -0.01 ? Math.max(0.1, (planeY - origin.y) / dir.y) : this.camDistance;
    const ux = origin.x + dir.x * t;
    const uz = origin.z + dir.z * t;
    return { ux, uy: planeY, uz, wx: ux / WORLD_SCALE, wz: uz / WORLD_SCALE };
  }

  worldToScreen3D(ux, uy, uz, out = null) {
    const w = this._viewW;
    const h = this._viewH;

    this._projVec.set(ux, uy, uz);
    const distUnits = this.camera.position.distanceTo(this._projVec);
    this._projVec.project(this.camera);

    const inFront = this._projVec.z >= -1.0 && this._projVec.z <= 0.9992;
    const inFrame =
      inFront &&
      this._projVec.x >= -1.08 &&
      this._projVec.x <= 1.08 &&
      this._projVec.y >= -1.08 &&
      this._projVec.y <= 1.08;

    const res = out || { sx: 0, sy: 0, distUnits: 0, visible: false };
    res.sx = (this._projVec.x * 0.5 + 0.5) * w;
    res.sy = (-this._projVec.y * 0.5 + 0.5) * h;
    res.distUnits = distUnits;
    res.visible = inFrame;
    return res;
  }

  zoomByFactor(factor, pivotClientX = null, pivotClientY = null) {
    const newDist = Math.max(
      this.minDistance,
      Math.min(this.maxDistance, this.desiredDistance * factor)
    );
    const actualRatio = newDist / Math.max(0.01, this.desiredDistance);
    this.desiredDistance = newDist;

    if (pivotClientX !== null && pivotClientY !== null && !this.followedTrainId && this.terrain) {
      const hit = this.screenToWorld3D(pivotClientX, pivotClientY);
      const blend = Math.max(-0.55, Math.min(0.65, 1.0 - actualRatio));
      const halfW = this._meshWUnits * 0.54;
      const halfH = this._meshHUnits * 0.54;
      this.desiredTarget.x = Math.max(-halfW, Math.min(halfW, this.desiredTarget.x + (hit.ux - this.desiredTarget.x) * blend));
      this.desiredTarget.z = Math.max(-halfH, Math.min(halfH, this.desiredTarget.z + (hit.uz - this.desiredTarget.z) * blend));
    }
  }

  resetNorth() {
    const twoPi = Math.PI * 2;
    this.desiredYaw = Math.round(this.camYaw / twoPi) * twoPi;
  }

  is2DTopDown() {
    return this.desiredPitch >= 84 * DEG2RAD;
  }

  toggle2D3D(forceMode = null) {
    const want2D = forceMode === '2d' ? true : forceMode === '3d' ? false : !this.is2DTopDown();
    if (want2D) {
      if (this.desiredPitch < 80 * DEG2RAD) {
        this.saved3DPitch = this.desiredPitch;
      }
      this.desiredPitch = 89.0 * DEG2RAD;
      this.resetNorth();
    } else {
      this.desiredPitch = Math.max(24 * DEG2RAD, Math.min(68 * DEG2RAD, this.saved3DPitch || 47 * DEG2RAD));
    }
  }

  tiltBy(deltaRad) {
    this.desiredPitch = Math.max(this.minPitch, Math.min(this.maxPitch, this.desiredPitch + deltaRad));
    if (this.desiredPitch < 80 * DEG2RAD) {
      this.saved3DPitch = this.desiredPitch;
    }
  }

  orbitBy(deltaRad) {
    this.desiredYaw += deltaRad;
  }

  resetCameraOverview() {
    if (!this.terrain) return;
    this.followTrain(null);
    const aspect = this._viewW / this._viewH;

    const mapW = this.terrain.widthM * WORLD_SCALE;
    const mapH = this.terrain.heightM * WORLD_SCALE;
    const fitSpan = Math.max(mapH * 1.05, (mapW / aspect) * 0.95);
    const fitDist = (fitSpan * 0.5) / this.sharedTanHalfFov.value;

    this.maxDistance = Math.max(1100, fitDist * 1.48);
    this.desiredTarget.x = 0;
    this.desiredTarget.z = 0;
    this.desiredTarget.y = Math.max(0, this._sampleTerrainMeshY(0, 0));
    this.desiredDistance = fitDist * 0.96;
    this.desiredPitch = 49 * DEG2RAD;
    this.saved3DPitch = 49 * DEG2RAD;
    this.desiredYaw = 0;

    this.camTarget.x = this.desiredTarget.x;
    this.camTarget.y = this.desiredTarget.y;
    this.camTarget.z = this.desiredTarget.z;
    this.camDistance = this.desiredDistance;
    this.camPitch = this.desiredPitch;
    this.camYaw = 0;
    this._syncCameraTransform();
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

  focusPoint(wx, wz, targetSpanOrDist = 34) {
    this.followTrain(null);
    const ux = wx * WORLD_SCALE;
    const uz = wz * WORLD_SCALE;
    this.desiredTarget.x = ux;
    this.desiredTarget.z = uz;
    this.desiredTarget.y = Math.max(0, this._sampleTerrainMeshY(ux, uz));
    const dist = targetSpanOrDist * 1.22;
    this.desiredDistance = Math.max(this.minDistance, Math.min(this.maxDistance, dist));
    if (this.desiredPitch > 62 * DEG2RAD) {
      this.desiredPitch = 42 * DEG2RAD;
    }
  }

  followTrain(trainId, mode = null) {
    const prevId = this.followedTrainId;
    this.followedTrainId = trainId;

    if (mode === 'track' || mode === 'ride') {
      this.followMode = mode;
    } else if (!prevId && trainId) {
      this.followMode = 'track';
    }

    if (!trainId || trainId !== this._trailTrainId) {
      this._clearTrainTrail();
    }

    const found = trainId
      ? this._trainVisualById.get(trainId)?.simTrain || null
      : null;

    if (found) {
      if (trainId !== prevId) { this._followFlyIn = true; }
      this._trailTrainId = found.id;
      const hw = found.headWorld;
      this.desiredTarget.x = hw.x;
      this.desiredTarget.y = hw.y;
      this.desiredTarget.z = hw.z;

      if (this.followMode === 'ride') {
        this._seedRideCameraFromTrain(found);
        this.rideYawOffset = 0;
        this.ridePitchOffset = -0.03;
        this._followFlyIn = false;
      } else {
        this.desiredDistance = 0.55;
        if (this.desiredPitch > 35 * DEG2RAD) {
          this.desiredPitch = 22 * DEG2RAD;
        }
      }
      this.trainTrailGroup.visible = this.followMode === 'track';
    } else {
      this._rideInited = false;
      this._followFlyIn = false;
      this.trainTrailGroup.visible = false;
    }

    if (found) {
      this.soundEngine?.unlock();
    }
    this._syncFollowedTrainDetail();

    if (this.callbacks.onSelectTrain) {
      this.callbacks.onSelectTrain(found, this.followMode, this.rideSeat);
    }
  }

  _ensureTrainCarHolders(tv) {
    if (tv.cars) return;
    const cls = tv.simTrain.cls;
    const carGroup = new THREE.Group();
    const cars = [];
    const simpleMeshes = [];
    const trainMat = getTrainMaterial();

    for (let ci = 0; ci < cls.carCount; ci++) {
      const carHolder = new THREE.Group();
      carHolder.rotation.order = 'YXZ';

      if (tv.usesTransport) {
        const bakedGrp = createBakedTransportCarGroup(cls, ci, cls.carCount);
        carHolder.add(bakedGrp);
        simpleMeshes.push(bakedGrp);
      } else {
        const { geometry, flip } = getCarGeometry(cls, ci, cls.carCount, tv.simTrain.lineIndex);
        const carMesh = new THREE.Mesh(geometry, trainMat);
        if (flip) carMesh.rotation.y = Math.PI;
        carMesh.userData.sharedResources = true;
        carHolder.add(carMesh);
        simpleMeshes.push(carMesh);
      }
      carGroup.add(carHolder);
      cars.push(carHolder);
    }

    this.trainGroup.add(carGroup);
    tv.carGroup = carGroup;
    tv.cars = cars;
    tv.simpleMeshes = simpleMeshes;
  }

  _setTrainDetailActive(tv, active) {
    if (!tv || !tv.usesTransport) return;
    if (active) {
      this._ensureTrainCarHolders(tv);
      if (!tv.detailGroups) {
        const cls = tv.simTrain.cls;
        tv.detailGroups = [];
        for (let ci = 0; ci < tv.cars.length; ci++) {
          const grp = createFullTransportCarGroup(cls, ci, tv.cars.length);
          tv.cars[ci].add(grp);
          tv.detailGroups.push(grp);
        }
      }
      if (!tv.useDetailModel) {
        for (let i = 0; i < tv.cars.length; i++) {
          if (tv.simpleMeshes?.[i]) tv.simpleMeshes[i].visible = false;
          if (tv.detailGroups[i]) tv.detailGroups[i].visible = true;
        }
        tv.useDetailModel = true;
      }
    } else if (tv.useDetailModel) {
      for (let i = 0; i < (tv.cars?.length || 0); i++) {
        if (tv.detailGroups?.[i]) tv.detailGroups[i].visible = false;
        if (tv.simpleMeshes?.[i]) tv.simpleMeshes[i].visible = true;
      }
      tv.useDetailModel = false;
    }
  }

  _syncFollowedTrainDetail() {
    const nextTv = this.followedTrainId
      ? this._trainVisualById.get(this.followedTrainId) || null
      : null;
    if (this._detailedTrainVisual && this._detailedTrainVisual !== nextTv) {
      this._setTrainDetailActive(this._detailedTrainVisual, false);
    }
    if (nextTv) {
      this._setTrainDetailActive(nextTv, true);
    }
    this._detailedTrainVisual = nextTv;
  }

  setFollowMode(mode) {
    if (mode !== 'track' && mode !== 'ride') return;
    this.followMode = mode;
    if (!this.followedTrainId) return;

    const found = this._trainVisualById.get(this.followedTrainId)?.simTrain || null;
    if (!found) return;

    if (mode === 'ride') {
      this.soundEngine?.unlock();
      this._seedRideCameraFromTrain(found);
      this.rideYawOffset = 0;
      this.ridePitchOffset = -0.03;
      this.trainTrailGroup.visible = false;
    } else {
      this.desiredTarget.x = found.headWorld.x;
      this.desiredTarget.y = found.headWorld.y;
      this.desiredTarget.z = found.headWorld.z;
      this.desiredDistance = 0.55;
      if (this.desiredPitch > 35 * DEG2RAD) {
        this.desiredPitch = 22 * DEG2RAD;
      }
      this.trainTrailGroup.visible = true;
    }

    if (this.callbacks.onSelectTrain) {
      this.callbacks.onSelectTrain(found, this.followMode, this.rideSeat);
    }
  }

  setRideSeat(seat) {
    if (seat !== 'front' && seat !== 'left' && seat !== 'right') return;
    this.rideSeat = seat;
    this.rideYawOffset = 0;
    this.ridePitchOffset = seat === 'front' ? -0.03 : -0.04;
    if (this.followedTrainId) {
      const found = this._trainVisualById.get(this.followedTrainId)?.simTrain || null;
      if (found) {
        this._seedRideCameraFromTrain(found);
        if (this.callbacks.onSelectTrain) {
          this.callbacks.onSelectTrain(found, this.followMode, this.rideSeat);
        }
      }
    }
  }

  resetRideLook() {
    this.rideYawOffset = 0;
    this.ridePitchOffset = this.rideSeat === 'front' ? -0.03 : -0.04;
    this.rideFovDeg = 52;
  }

  /**
   * Initiates a realistic standstill pneumatic brake-release & Alstom ONIX IGBT-VVVF traction departure
   * on the currently followed train so the rider can experience the full 0 -> cruise inverter scale anytime.
   */
  triggerFollowedTrainDeparture() {
    if (!this.followedTrainId) return false;
    const tr = this._trainVisualById.get(this.followedTrainId)?.simTrain;
    if (!tr) return false;
    this.soundEngine?.unlock();
    if (tr.state === 'dwelling') {
      tr.dwellTimer = 0.05;
    } else {
      tr.speedKmh = 0.35;
      if (tr.state === 'braking' && (tr.nextStationDistM || 999) > 160) {
        tr.state = 'cruising';
      }
    }
    this.soundEngine?.triggerPneumaticRelease();
    return true;
  }

  _seedRideCameraFromTrain(simTrain) {
    const anchor = this.rideSeat === 'front'
      ? simTrain.headWorld
      : (simTrain.rideCarWorld || simTrain.headWorld);
    this._ridePos.set(anchor.x, anchor.y, anchor.z);
    this._rideDir.set(anchor.tx || 0, anchor.ty || 0, anchor.tz || 1).normalize();
    this._rideInited = true;
  }

  _clearTrainTrail() {
    this._clearGroup(this.trainTrailGroup);
    this._trailPoints = [];
    this._trailTrainId = null;
    this._trailLine = null;
    this._trailOriginRing = null;
  }

  _updateTrainTrail(simTrain) {
    if (!simTrain || !simTrain.headWorld) return;
    const hw = simTrain.headWorld;
    if (hw.x === 0 && hw.y === 0 && hw.z === 0) return;

    const ptY = hw.y + 0.045;
    const last = this._trailPoints[this._trailPoints.length - 1];
    if (!last) {
      this._trailPoints.push(new THREE.Vector3(hw.x, ptY, hw.z));
      const ringGeo = new THREE.RingGeometry(0.11, 0.21, 24);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffb300,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        depthTest: false
      });
      this._trailOriginRing = new THREE.Mesh(ringGeo, ringMat);
      this._trailOriginRing.position.set(hw.x, ptY + 0.01, hw.z);
      this._trailOriginRing.renderOrder = 41;
      this.trainTrailGroup.add(this._trailOriginRing);
    } else {
      const dist = Math.hypot(hw.x - last.x, hw.z - last.z);
      if (dist >= 0.14) {
        this._trailPoints.push(new THREE.Vector3(hw.x, ptY, hw.z));
        if (this._trailPoints.length > 420) {
          this._trailPoints.shift();
        }
        if (this._trailLine) {
          this._trailLine.geometry.dispose();
          this._trailLine.geometry = new THREE.BufferGeometry().setFromPoints(this._trailPoints);
        } else if (this._trailPoints.length >= 2) {
          const lineGeo = new THREE.BufferGeometry().setFromPoints(this._trailPoints);
          const lineMat = new THREE.LineBasicMaterial({
            color: 0xffb300,
            transparent: true,
            opacity: 0.92,
            depthTest: false
          });
          this._trailLine = new THREE.Line(lineGeo, lineMat);
          this._trailLine.renderOrder = 40;
          this.trainTrailGroup.add(this._trailLine);
        }
      }
    }
    this.trainTrailGroup.visible = this.followMode === 'track';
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
    this._updateChunkVisibilityAndLod();
    if (this.callbacks.onConstructionProgress) {
      this.callbacks.onConstructionProgress({ done: true, ratio: 1.0, activeLine: null });
    }
  }

  /**
   * Updates 24h solar/lunar lighting, volumetric cloud cover, precipitation, fog,
   * building & LOD night lights, train cabin illumination, station glass sheds, and streetlit roads.
   */
  setAtmosphere(timeHours = this.timeHours, weatherMode = this.weatherMode) {
    const h = ((Number(timeHours) % 24) + 24) % 24;
    const mode = WEATHER_PRESETS[weatherMode] ? weatherMode : 'clear';
    this.timeHours = h;
    this.weatherMode = mode;
    if (!this.weatherSky) return;

    const atm = this.weatherSky.applyAtmosphere(h, mode);
    const nf = atm.nightFactor;
    const tf = atm.twilightFactor;
    this._currentNightFactor = nf;

    // 1. Directional Sun/Moon key light + hemisphere sky/ground bounce
    if (this._sunLight) {
      this._sunLight.position.copy(atm.mainLightDir).multiplyScalar(520);
      this._sunLight.color.copy(atm.mainLightColor);
      this._sunLight.intensity = atm.mainLightIntensity;
    }
    if (this._hemiLight) {
      this._hemiLight.color.copy(atm.hemiSky);
      this._hemiLight.groundColor.copy(atm.hemiGround);
      this._hemiLight.intensity = atm.hemiIntensity;
    }
    if (this._fillLight) {
      this._fillLight.color.setHex(0xdce7f2).lerp(this._atmColorA.setHex(0x4a6994), nf);
      this._fillLight.intensity = atm.fillIntensity;
    }

    // 2. Scene background & exponential distance fog
    this._currentBgColor.copy(atm.fogColor);
    this._currentFogColor.copy(atm.fogColor);
    this.sharedFogColor.value.copy(atm.fogColor);
    if (!this._wasInTunnelRide) {
      this.scene.background.copy(this._currentBgColor);
      if (this.scene.fog) {
        this.scene.fog.color.copy(this._currentFogColor);
        this.scene.fog.density = atm.fogDensity;
      }
    } else if (this.scene.fog) {
      this.scene.fog.density = atm.fogDensity;
    }

    // 3. Building & distant LOD night window lights + curtain-wall sky tint
    if (this._bldgEnvUniforms) {
      this._bldgEnvUniforms.uNightFactor.value = nf;
      this._bldgEnvUniforms.uSkyReflectColor.value.copy(atm.skyReflectColor);
    }

    // 4. Rolling stock LOD0/1/2 passenger windows & headlights
    setTransportNightGlow(nf);

    // 5. Station glass sheds & platform canopies warm interior glow
    if (this._wardShedGlassMat) {
      this._wardShedGlassMat.color.setHex(0xcbe8f7).lerp(this._atmColorA.setHex(0xffe1ad), nf * 0.78);
      this._wardShedGlassMat.emissive.setHex(0xffc978);
      this._wardShedGlassMat.emissiveIntensity = nf * 0.74;
      this._wardShedGlassMat.opacity = 0.22 + nf * 0.26;
    }
    if (this._canopyMaterials?.glassRoof) {
      this._canopyMaterials.glassRoof.emissive.setHex(0xffcf86);
      this._canopyMaterials.glassRoof.emissiveIntensity = nf * 0.45;
    }

    // 6. Local streets, streetlit arterial avenues & national highways
    if (this._streetCaseMat) {
      this._streetCaseMat.color
        .setHex(0xa8aeb3)
        .lerp(this._atmColorA.setHex(0x2d3644), nf * 0.88)
        .lerp(this._atmColorB.setHex(0xc88f4a), nf * 0.20);
    }
    if (this._streetFillMat) {
      this._streetFillMat.color.setHex(0x7b8288).lerp(this._atmColorA.setHex(0x1b222e), nf * 0.90);
    }
    if (this._avenueCaseMat) {
      this._avenueCaseMat.color.setHex(0x9aa2a9).lerp(this._atmColorA.setHex(0xd99b4e), nf * 0.78);
    }
    if (this._avenueFillMat) {
      this._avenueFillMat.color
        .setHex(0x5c646c)
        .lerp(this._atmColorA.setHex(0x363130), nf * 0.65)
        .lerp(this._atmColorB.setHex(0xf2bc68), nf * 0.36);
    }
    if (this._hwyCaseMat?.uniforms?.uColor) {
      this._hwyCaseMat.uniforms.uColor.value.setHex(0xc4882d).lerp(this._atmColorA.setHex(0x8e5618), nf * 0.36);
    }
    if (this._hwyFillMat?.uniforms?.uColor) {
      this._hwyFillMat.uniforms.uColor.value.setHex(0xfce19c).lerp(this._atmColorA.setHex(0xffc966), nf * 0.55);
    }

    // 7. Ocean, rivers & coastline dusk/moonlight response
    if (this._coastLineMat) {
      this._coastLineMat.color.setHex(0x4f88b0).lerp(this._atmColorA.setHex(0x1e3852), nf * 0.82);
    }
    if (this._riverBankMat) {
      this._riverBankMat.color.setHex(0x5c96bd).lerp(this._atmColorA.setHex(0x182a3e), nf * 0.86);
    }
    if (this._riverWaterMat) {
      this._riverWaterMat.color
        .setHex(0x8cc2e6)
        .lerp(this._atmColorA.setHex(0xd98a5f), tf * 0.42)
        .lerp(this._atmColorB.setHex(0x1a2f49), nf * 0.84);
    }
    if (this.seaMesh?.material) {
      const sm = this.seaMesh.material;
      sm.color
        .setHex(0x91bec7)
        .lerp(this._atmColorA.setHex(0xc9886b), tf * 0.38)
        .lerp(this._atmColorB.setHex(0x12253a), nf * 0.86);
      sm.emissive.setHex(0x1e464f).lerp(this._atmColorA.setHex(0x091524), nf * 0.80);
      sm.specular
        .setHex(0xe6f2f5)
        .lerp(this._atmColorA.setHex(0xffb580), tf * 0.65)
        .lerp(this._atmColorB.setHex(0x587aa6), nf * 0.72);
    }
  }

  setTimeOfDay(hours) {
    this.setAtmosphere(hours, this.weatherMode);
  }

  setWeatherMode(mode) {
    this.setAtmosphere(this.timeHours, mode);
  }

  setTimeCycleSpeed(hoursPerSec) {
    this.timeCycleSpeed = Math.max(0, Number(hoursPerSec) || 0);
  }

  _createZoomRibbonMaterial({
    colorHex,
    opacity = 1.0,
    physSpacing = REAL_TRACK_SPACING,
    pxSpacing = SCREEN_TRACK_SPACING_PX,
    physHalfW = REAL_RAIL_HALF_W,
    pxHalfW = SCREEN_RAIL_HALF_W_PX,
    trackStyle = false,
    macroOnly = false,
    openDeck = false,
    sleeperStyle = 0.0,
    depthTest = true,
    depthWrite = false,
    polygonOffsetFactor = -1
  }) {
    const col = new THREE.Color(colorHex);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTanHalfFov: this.sharedTanHalfFov,
        uViewportH: this.sharedViewportH,
        uPhysSpacing: { value: physSpacing },
        uPxSpacing: { value: pxSpacing },
        uPhysHalfW: { value: physHalfW },
        uPxHalfW: { value: pxHalfW },
        uColor: { value: col },
        uFogColor: this.sharedFogColor,
        uOpacity: { value: opacity },
        uTrackStyle: { value: trackStyle ? 1.0 : 0.0 },
        uMacroOnly: { value: macroOnly ? 1.0 : 0.0 },
        uOpenDeck: { value: openDeck ? 1.0 : 0.0 },
        uSleeperStyle: { value: sleeperStyle }
      },
      vertexShader: ZOOM_RIBBON_VERT,
      fragmentShader: ZOOM_RIBBON_FRAG,
      transparent: opacity < 0.999 || !depthWrite,
      side: THREE.DoubleSide,
      depthTest,
      depthWrite,
      polygonOffset: polygonOffsetFactor !== 0,
      polygonOffsetFactor,
      polygonOffsetUnits: polygonOffsetFactor
    });
    mat.userData.baseOpacity = opacity;
    return mat;
  }

  _precomputeSmoothStakeY(stakes, elevMode = 'auto', flatZones = null) {
    const n = stakes.length;
    if (n === 0) return;
    const ys = new Float32Array(n);
    const isPortalZone = new Uint8Array(n);
    const isFlatZone = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      const s = stakes[i];
      const cx = s.x * WORLD_SCALE;
      const cz = s.z * WORLD_SCALE;
      const terrY = this._sampleTerrainMeshY(cx, cz);
      const rawDesignY = Number.isFinite(s.designY) ? this.elevToY(s.designY) : terrY + 0.018;
      if (elevMode === 'viaduct' || s.struct === 'bridge') {
        ys[i] = Math.max(rawDesignY, Math.max(0, terrY) + 0.048);
      } else if (s.struct === 'tunnel') {
        ys[i] = Math.min(rawDesignY, terrY - 0.035);
      } else {
        ys[i] = Math.max(rawDesignY, Math.max(0.012, terrY + 0.014));
      }
    }

    if (Array.isArray(flatZones) && flatZones.length > 0) {
      for (const fz of flatZones) {
        let maxY = -Infinity;
        for (let i = 0; i < n; i++) {
          const d = stakes[i].distM;
          if (d >= fz.startM && d <= fz.endM && stakes[i].struct !== 'tunnel') {
            if (ys[i] > maxY) maxY = ys[i];
          }
        }
        if (maxY > -Infinity) {
          for (let i = 0; i < n; i++) {
            const d = stakes[i].distM;
            if (d >= fz.startM && d <= fz.endM && stakes[i].struct !== 'tunnel') {
              ys[i] = maxY;
              isFlatZone[i] = 1;
            }
          }
        }
      }
    }

    for (let i = 1; i < n; i++) {
      if ((stakes[i - 1].struct === 'tunnel') !== (stakes[i].struct === 'tunnel')) {
        const a = Math.max(1, i - 18);
        const b = Math.min(n - 2, i + 18);
        for (let k = a; k <= b; k++) isPortalZone[k] = 1;
      }
    }

    const tmp = new Float32Array(n);
    for (let pass = 0; pass < 10; pass++) {
      tmp[0] = ys[0];
      tmp[n - 1] = ys[n - 1];
      for (let i = 1; i < n - 1; i++) {
        const isViaductStake = elevMode === 'viaduct' || stakes[i].struct === 'bridge';
        if (isFlatZone[i]) {
          tmp[i] = ys[i];
        } else if (pass < 4 || isViaductStake || isPortalZone[i]) {
          tmp[i] = 0.25 * ys[i - 1] + 0.5 * ys[i] + 0.25 * ys[i + 1];
        } else {
          tmp[i] = ys[i];
        }
      }
      ys.set(tmp);
    }

    for (let i = 0; i < n; i++) {
      stakes[i].renderY = ys[i];
    }
  }

  _stake3DY(s, yLayerOffset = 0.016, mode = 'auto') {
    if (mode === 'surface_guide') {
      const terrY = this._sampleTerrainMeshY(s.x * WORLD_SCALE, s.z * WORLD_SCALE);
      return Math.max(0.02, terrY) + yLayerOffset;
    }
    if (Number.isFinite(s.renderY)) {
      return s.renderY + yLayerOffset;
    }
    const cx = s.x * WORLD_SCALE;
    const cz = s.z * WORLD_SCALE;
    const terrY = this._sampleTerrainMeshY(cx, cz);
    const rawDesignY = Number.isFinite(s.designY) ? this.elevToY(s.designY) : terrY + 0.018;
    if (mode === 'tunnel' || s.struct === 'tunnel') {
      return Math.min(rawDesignY, terrY - 0.035) + yLayerOffset;
    }
    if (mode === 'viaduct' || s.struct === 'bridge') {
      return Math.max(rawDesignY, Math.max(0, terrY) + 0.068) + yLayerOffset;
    }
    return Math.max(rawDesignY, Math.max(0.012, terrY + 0.014)) + yLayerOffset;
  }

  _createZoomRibbonGeometry3D(stakes, i0, i1, laneLeft, laneRight, yLayerOffset, opts = {}) {
    const dashed = Boolean(opts.dashed);
    const elevMode = opts.elevMode || 'auto';
    const positions = [];
    const normals = [];
    const laneEdges = [];
    const dists = [];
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
          const cy = this._stake3DY(s, yLayerOffset, elevMode);
          const nx = -s.tz;
          const nz = s.tx;
          const dm = Number.isFinite(s.distM) ? s.distM : i * 25.0;
          positions.push(cx, cy, cz, cx, cy, cz);
          normals.push(nx, nz, nx, nz);
          laneEdges.push(laneLeft, -1.0, laneRight, +1.0);
          dists.push(dm, dm);
        }
        indices.push(vc, vc + 1, vc + 2, vc + 1, vc + 3, vc + 2);
        vc += 4;
      }
    } else {
      let cumM = Number.isFinite(stakes[i0]?.distM) ? stakes[i0].distM : 0;
      for (let i = i0; i <= i1; i++) {
        const s = stakes[i];
        if (i > i0 && !Number.isFinite(s.distM)) {
          cumM += Math.hypot(s.x - stakes[i - 1].x, s.z - stakes[i - 1].z);
        }
        const dm = Number.isFinite(s.distM) ? s.distM : cumM;
        const cx = s.x * WORLD_SCALE;
        const cz = s.z * WORLD_SCALE;
        const cy = this._stake3DY(s, yLayerOffset, elevMode);
        const nx = -s.tz;
        const nz = s.tx;

        positions.push(cx, cy, cz, cx, cy, cz);
        normals.push(nx, nz, nx, nz);
        laneEdges.push(laneLeft, -1.0, laneRight, +1.0);
        dists.push(dm, dm);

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
    geo.setAttribute('aDistM', new THREE.Float32BufferAttribute(dists, 1));
    geo.setIndex(indices);
    geo.userData = { totalIndices: indices.length };
    return geo;
  }

  setWorld(terrain, stations, lines, urbanData, urbanRailData = null, opts = { animateConstruction: true }) {
    this._refreshViewportMetrics();
    this.terrain = terrain;
    this.stations = stations;
    this.lines = lines;
    this.urbanData = urbanData;
    this.urbanRailData = urbanRailData;

    this._build3DTerrainAndOcean(terrain, urbanData);
    this._build3DRiversAndCoastline(terrain);
    this._build3DUrbanBuildingsAndRoads(urbanData);
    this.setNetwork(stations, lines, opts);
    this.setAtmosphere(this.timeHours, this.weatherMode);
  }

  _build3DTerrainAndOcean(terrain, urbanData) {
    if (this.terrainMesh) {
      this.terrainMesh.geometry.dispose();
      this.terrainMesh.material.map?.dispose();
      this.terrainMesh.material.dispose();
      this.scene.remove(this.terrainMesh);
      this.terrainMesh = null;
    }
    if (this.seaMesh) {
      this.seaMesh.geometry.dispose();
      this.seaMesh.material.dispose();
      this.scene.remove(this.seaMesh);
      this.seaMesh = null;
    }
    this._clearGroup(this.frameGroup);

    const wUnits = terrain.widthM * WORLD_SCALE;
    const hUnits = terrain.heightM * WORLD_SCALE;
    const segX = Math.min(680, terrain.cols * 2);
    const segZ = Math.min(440, terrain.rows * 2);

    this._meshWUnits = wUnits;
    this._meshHUnits = hUnits;
    this._meshSegX = segX;
    this._meshSegZ = segZ;

    const geo = new THREE.PlaneGeometry(wUnits, hUnits, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const heights = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const ux = pos.getX(i);
      const uz = pos.getZ(i);
      const rawElev = terrain.sampleElevationWorld(ux / WORLD_SCALE, uz / WORLD_SCALE);
      const clampedElev = Math.max(-42, rawElev);
      const y = this.elevToY(clampedElev);
      pos.setY(i, y);
      heights[i] = y;
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    this._meshHeights = heights;

    const topoCanvas = buildTopographicCanvas(terrain, urbanData, { showContours: this.showContours });
    const tex = new THREE.CanvasTexture(topoCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;

    const mat = new THREE.MeshLambertMaterial({
      map: tex,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2
    });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.renderOrder = 0;
    this.scene.add(this.terrainMesh);

    const seaGeo = new THREE.PlaneGeometry(wUnits, hUnits, 1, 1);
    seaGeo.rotateX(-Math.PI / 2);
    const seaMat = new THREE.MeshPhongMaterial({
      color: 0x91bec7,
      emissive: 0x1e464f,
      emissiveIntensity: 0.12,
      specular: 0xe6f2f5,
      shininess: 54,
      transparent: true,
      opacity: 0.76,
      depthWrite: false
    });
    this.seaMesh = new THREE.Mesh(seaGeo, seaMat);
    this.seaMesh.position.y = 0.0;
    this.seaMesh.renderOrder = 1;
    this.scene.add(this.seaMesh);

    this._buildTerrainSideSkirt(wUnits, hUnits, segX, segZ, heights);
  }

  _buildTerrainSideSkirt(wUnits, hUnits, segX, segZ, heights) {
    const baseDepthY = -3.4;
    const stride = segX + 1;
    const positions = [];
    const normals = [];
    const indices = [];
    let vc = 0;

    const addSkirtStrip = (count, sampleFn, nx, nz, flipWinding) => {
      const startVc = vc;
      for (let i = 0; i <= count; i++) {
        const pt = sampleFn(i);
        const topY = Math.max(baseDepthY + 0.15, Math.max(0.0, pt.y));
        positions.push(pt.x, topY, pt.z, pt.x, baseDepthY, pt.z);
        normals.push(nx, 0, nz, nx, 0, nz);
        if (i < count) {
          const b = startVc + i * 2;
          if (flipWinding) {
            indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
          } else {
            indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
          }
        }
        vc += 2;
      }
    };

    const halfW = wUnits * 0.5;
    const halfH = hUnits * 0.5;

    addSkirtStrip(segX, ix => ({ x: -halfW + (ix / segX) * wUnits, z: -halfH, y: heights[ix] }), 0, -1, true);
    addSkirtStrip(segX, ix => ({ x: -halfW + (ix / segX) * wUnits, z: halfH, y: heights[segZ * stride + ix] }), 0, 1, false);
    addSkirtStrip(segZ, iz => ({ x: -halfW, z: -halfH + (iz / segZ) * hUnits, y: heights[iz * stride] }), -1, 0, false);
    addSkirtStrip(segZ, iz => ({ x: halfW, z: -halfH + (iz / segZ) * hUnits, y: heights[iz * stride + segX] }), 1, 0, true);

    const skirtGeo = new THREE.BufferGeometry();
    skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    skirtGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    skirtGeo.setIndex(indices);

    const skirtMat = new THREE.MeshLambertMaterial({ color: 0x6f797e, side: THREE.DoubleSide });
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    this.frameGroup.add(skirtMesh);
  }

  _build3DRiversAndCoastline(terrain) {
    this._clearGroup(this.hydroGroup);

    const cols = terrain.cols;
    const rows = terrain.rows;
    const elev = terrain.elevation;
    const coastVerts = [];

    const interpPt = (cA, rA, hA, cB, rB, hB) => {
      const denom = hA - hB;
      const t = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, hA / denom)) : 0.5;
      const ux = ((cA + (cB - cA) * t + 0.5) * terrain.cellSizeM - terrain.widthM * 0.5) * WORLD_SCALE;
      const uz = ((rA + (rB - rA) * t + 0.5) * terrain.cellSizeM - terrain.heightM * 0.5) * WORLD_SCALE;
      return [ux, 0.012, uz];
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
      const coastLines = new THREE.LineSegments(coastGeo, this._coastLineMat);
      coastLines.userData.sharedMaterials = true;
      coastLines.renderOrder = 2;
      this.hydroGroup.add(coastLines);
    }

    for (const river of terrain.rivers) {
      if (river.length < 3) continue;
      const trimmed = [];
      for (const pt of river) {
        trimmed.push(pt);
        if (terrain.sampleElevationWorld(pt.x, pt.z) < -1.0) break;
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

      const bankGeo = this._createDraped3DRiverRibbon(stakes, 0.024, 0.012);
      const bankMesh = new THREE.Mesh(bankGeo, this._riverBankMat);
      bankMesh.userData.sharedMaterials = true;
      bankMesh.renderOrder = 2;

      const waterGeo = this._createDraped3DRiverRibbon(stakes, 0.0, 0.017);
      const waterMesh = new THREE.Mesh(waterGeo, this._riverWaterMat);
      waterMesh.userData.sharedMaterials = true;
      waterMesh.renderOrder = 3;

      this.hydroGroup.add(bankMesh, waterMesh);
    }
  }

  _createDraped3DRiverRibbon(stakes, extraHalfW, yLift) {
    const positions = [];
    const normals = [];
    const indices = [];
    for (let i = 0; i < stakes.length; i++) {
      const s = stakes[i];
      const nx = -s.tz;
      const nz = s.tx;
      const hw = s.halfW + extraHalfW;
      const cx = s.x * WORLD_SCALE;
      const cz = s.z * WORLD_SCALE;
      const lx = cx - nx * hw;
      const lz = cz - nz * hw;
      const rx = cx + nx * hw;
      const rz = cz + nz * hw;
      const ly = Math.max(0.004, this._sampleTerrainMeshY(lx, lz)) + yLift;
      const ry = Math.max(0.004, this._sampleTerrainMeshY(rx, rz)) + yLift;

      positions.push(lx, ly, lz, rx, ry, rz);
      normals.push(0, 1, 0, 0, 1, 0);
      if (i < stakes.length - 1) {
        const b = i * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setIndex(indices);
    return geo;
  }

  /**
   * Builds 8km x 8km Spatial Chunks with tight 3D Bounding Spheres & 3-Tier Distance LODs
   * for 500k+ buildings, 58k+ trees, 100k+ local streets & 650+ ward station sheds,
   * while keeping arterial avenues, national highways & primary city terminals globally visible.
   */
  _build3DUrbanBuildingsAndRoads(urbanData) {
    this._clearGroup(this.urbanGroup);
    this._worldChunks = [];
    this._treeMeshes = [];
    if (!urbanData) return;

    const chunkMap = new Map();
    const archGeos = this._archGeos;
    const archKeys = Object.keys(archGeos);

    const getOrCreateChunk = (ux, uz) => {
      const cx = Math.floor(ux / CHUNK_SIZE_U);
      const cz = Math.floor(uz / CHUNK_SIZE_U);
      const key = packChunkKey(cx, cz);
      let ch = chunkMap.get(key);
      if (!ch) {
        const bldgBuckets = {};
        for (let k = 0; k < archKeys.length; k++) bldgBuckets[archKeys[k]] = [];
        ch = {
          cx,
          cz,
          minX: Infinity,
          maxX: -Infinity,
          minY: Infinity,
          maxY: -Infinity,
          minZ: Infinity,
          maxZ: -Infinity,
          bldgBuckets,
          lod1Bldgs: [],
          lod2Bldgs: [],
          broadTrees: [],
          conifTrees: [],
          localStreets: [],
          wardComplexes: []
        };
        chunkMap.set(key, ch);
      }
      return ch;
    };

    const expandChunkBounds = (ch, x, y0, y1, z, pad = 0.5) => {
      if (x - pad < ch.minX) ch.minX = x - pad;
      if (x + pad > ch.maxX) ch.maxX = x + pad;
      if (y0 < ch.minY) ch.minY = y0;
      if (y1 > ch.maxY) ch.maxY = y1;
      if (z - pad < ch.minZ) ch.minZ = z - pad;
      if (z + pad > ch.maxZ) ch.maxZ = z + pad;
    };

    // 1. Partition 58k+ Woodland & Boulevard Trees into chunks
    const treeList = urbanData.trees || [];
    for (let i = 0; i < treeList.length; i++) {
      const t = treeList[i];
      const ux = t.x * WORLD_SCALE;
      const uz = t.z * WORLD_SCALE;
      const uy = this._sampleTerrainMeshY(ux, uz) - 0.004;
      const ch = getOrCreateChunk(ux, uz);
      expandChunkBounds(ch, ux, uy, uy + 0.16, uz, 0.25);
      const item = { ux, uy, uz, scale: t.scale, tone: t.tone ?? ((i * 0.618) % 1) };
      if (t.kind === 'conifer') ch.conifTrees.push(item);
      else ch.broadTrees.push(item);
    }

    // 2. Partition ~98k Local Neighborhood Streets into chunks
    const localStreets = urbanData.localStreets || [];
    for (let i = 0; i < localStreets.length; i++) {
      const s = localStreets[i];
      const mx = (s.x0 + s.x1) * 0.5 * WORLD_SCALE;
      const mz = (s.z0 + s.z1) * 0.5 * WORLD_SCALE;
      const my = this._sampleTerrainMeshY(mx, mz);
      const ch = getOrCreateChunk(mx, mz);
      const spanPad = Math.hypot(s.x1 - s.x0, s.z1 - s.z0) * 0.5 * WORLD_SCALE + 0.1;
      expandChunkBounds(ch, mx, my, my + 0.05, mz, spanPad);
      ch.localStreets.push(s);
    }

    // 3. Global Arterial Avenues (only 2 meshes map-wide — keeps road skeleton visible at all zoom levels)
    if (urbanData.avenues && urbanData.avenues.length > 0) {
      const casingMesh = this._buildDraped3DSegmentQuads(urbanData.avenues, 0.056, 0.020, 0x9aa2a9, 6, -2, this._avenueCaseMat);
      const fillMesh = this._buildDraped3DSegmentQuads(urbanData.avenues, 0.044, 0.024, 0x5c646c, 7, -3, this._avenueFillMat);
      this.urbanGroup.add(casingMesh, fillMesh);
    }

    // 4. Global 3D Intercity National Highways
    if (this._hwyCaseMat) this._hwyCaseMat.dispose();
    if (this._hwyFillMat) this._hwyFillMat.dispose();
    const hwyCaseMat = this._createZoomRibbonMaterial({
      colorHex: 0xc4882d,
      opacity: 0.96,
      physSpacing: 0,
      pxSpacing: 0,
      physHalfW: 0.074,
      pxHalfW: 1.75,
      depthWrite: true,
      polygonOffsetFactor: -2
    });
    const hwyFillMat = this._createZoomRibbonMaterial({
      colorHex: 0xfce19c,
      opacity: 0.98,
      physSpacing: 0,
      pxSpacing: 0,
      physHalfW: 0.052,
      pxHalfW: 1.20,
      depthWrite: true,
      polygonOffsetFactor: -3
    });
    this._hwyCaseMat = hwyCaseMat;
    this._hwyFillMat = hwyFillMat;

    const hwyPiers = [];
    for (const hwy of urbanData.highways || []) {
      if (hwy.points.length < 2) continue;
      const roadStakes = hwy.points.map((p, idx) => {
        const prev = hwy.points[Math.max(0, idx - 1)];
        const next = hwy.points[Math.min(hwy.points.length - 1, idx + 1)];
        const dx = next.x - prev.x;
        const dz = next.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        const struct = p.isBridge ? 'bridge' : 'ground';
        return { x: p.x, z: p.z, designY: p.y ?? 3.0, struct, tx: dx / len, tz: dz / len };
      });

      const caseGeo = this._createZoomRibbonGeometry3D(roadStakes, 0, roadStakes.length - 1, 0, 0, 0.020);
      const caseMesh = new THREE.Mesh(caseGeo, hwyCaseMat);
      caseMesh.userData.sharedMaterials = true;
      caseMesh.renderOrder = 8;

      const fillGeo = this._createZoomRibbonGeometry3D(roadStakes, 0, roadStakes.length - 1, 0, 0, 0.024);
      const fillMesh = new THREE.Mesh(fillGeo, hwyFillMat);
      fillMesh.userData.sharedMaterials = true;
      fillMesh.renderOrder = 9;
      this.urbanGroup.add(caseMesh, fillMesh);

      for (let i = 1; i < roadStakes.length - 1; i++) {
        const rs = roadStakes[i];
        if (rs.struct === 'bridge') {
          const ux = rs.x * WORLD_SCALE;
          const uz = rs.z * WORLD_SCALE;
          const yTop = this._stake3DY(rs, 0.016);
          const yBot = this._sampleTerrainMeshY(ux, uz) - 0.04;
          if (yTop - yBot > 0.05) {
            hwyPiers.push({ ux, uz, yTop, yBot, angle: Math.atan2(rs.tx, rs.tz), w: 0.045, d: 0.075, lineId: '__highway__' });
          }
        }
      }
    }
    if (hwyPiers.length > 0) {
      const clearHwyPiers = this._filterPiersClearOfTracks(hwyPiers, this.lines || [], this.urbanRailData?.urbanLines || []);
      if (clearHwyPiers.length > 0) {
        this.urbanGroup.add(this._buildInstancedPiers(clearHwyPiers, 0xb8c0c7));
      }
    }

    // 4b. Polygonal TOD Core Dashed Outlines (Primary City Hubs Only)
    if (urbanData.todCircles && urbanData.todCircles.length > 0) {
      for (const tc of urbanData.todCircles) {
        if (tc.tier !== 'main_city' || !tc.polyVertices || tc.polyVertices.length < 3) continue;
        const rUnits = tc.radiusM * WORLD_SCALE;
        const cx = tc.x * WORLD_SCALE;
        const cz = tc.z * WORLD_SCALE;
        const verts = tc.polyVertices;
        const dashPts = [];
        for (let k = 0; k < verts.length; k++) {
          const va = verts[k];
          const vb = verts[(k + 1) % verts.length];
          const ax = cx + va.x * rUnits;
          const az = cz + va.z * rUnits;
          const bx = cx + vb.x * rUnits;
          const bz = cz + vb.z * rUnits;
          const edgeU = Math.hypot(bx - ax, bz - az);
          const steps = Math.max(4, Math.floor(edgeU / 0.16) * 2);
          for (let s = 0; s < steps; s += 2) {
            const t0 = s / steps;
            const t1 = (s + 1) / steps;
            const x0 = ax + (bx - ax) * t0;
            const z0 = az + (bz - az) * t0;
            const x1 = ax + (bx - ax) * t1;
            const z1 = az + (bz - az) * t1;
            const y0 = Math.max(0.03, this._sampleTerrainMeshY(x0, z0)) + 0.042;
            const y1 = Math.max(0.03, this._sampleTerrainMeshY(x1, z1)) + 0.042;
            dashPts.push(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
          }
        }
        const ringGeo = new THREE.BufferGeometry().setFromPoints(dashPts);
        const ringMat = new THREE.LineBasicMaterial({ color: 0xc9533b, transparent: true, opacity: 0.36 });
        const ringLines = new THREE.LineSegments(ringGeo, ringMat);
        ringLines.renderOrder = 13;
        this.urbanGroup.add(ringLines);
      }
    }

    // 5. Partition 500k+ Buildings into Spatial Chunks & Build LOD 0 / LOD 1 / LOD 2 Lists
    const bldgList = urbanData.buildings || [];
    const pierItems = [];
    for (let i = 0; i < bldgList.length; i++) {
      const b = bldgList[i];
      const ux = b.x * WORLD_SCALE;
      const uz = b.z * WORLD_SCALE;
      if (b.category === 'pier') {
        pierItems.push({ ux, uz, sw: b.w * WORLD_SCALE, sd: b.d * WORLD_SCALE, h: Math.max(0.04, b.h * BLDG_H_SCALE), rotY: b.angle, colorHex: b.colorHex });
        continue;
      }
      const baseY = Math.max(0.005, this._sampleTerrainMeshY(ux, uz));
      const sw = b.w * WORLD_SCALE;
      const sd = b.d * WORLD_SCALE;
      const fullH = Math.max(0.058, b.h * BLDG_H_SCALE);
      const rotY = b.angle + Math.PI * 0.5;
      const shapeKey = archGeos[b.shape] ? b.shape : 'ikkodate_gable';
      const item = {
        ux,
        uz,
        baseY,
        sw,
        sd,
        h: fullH,
        rotY,
        colorHex: b.colorHex,
        roofColorHex: b.roofColorHex ?? b.towerColorHex ?? 0x767f88
      };

      const ch = getOrCreateChunk(ux, uz);
      expandChunkBounds(ch, ux, baseY, baseY + fullH, uz, Math.max(sw, sd));
      ch.bldgBuckets[shapeKey].push(item);

      const isUrbanCoreBldg = b.category !== 'house' || b.h >= 10.5;
      if (isUrbanCoreBldg) {
        ch.lod1Bldgs.push(item);
        ch.lod2Bldgs.push(item);
      } else if (b.h >= 7.2 || (((i * 2654435761) >>> 0) % 100) < 55) {
        ch.lod1Bldgs.push(item);
      }
    }

    if (pierItems.length > 0) {
      const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
      unitBoxGeo.translate(0, 0.5, 0);
      const pierMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
      const pierInst = new THREE.InstancedMesh(unitBoxGeo, pierMat, pierItems.length);
      const wallCol = new THREE.Color();
      for (let i = 0; i < pierItems.length; i++) {
        const it = pierItems[i];
        this._dummy.position.set(it.ux, 0.0, it.uz);
        this._dummy.rotation.set(0, it.rotY, 0);
        this._dummy.scale.set(it.sw, it.h, it.sd);
        this._dummy.updateMatrix();
        pierInst.setMatrixAt(i, this._dummy.matrix);
        wallCol.setHex(it.colorHex);
        pierInst.setColorAt(i, wallCol);
      }
      if (pierInst.instanceColor) pierInst.instanceColor.needsUpdate = true;
      pierInst.computeBoundingSphere();
      this.urbanGroup.add(pierInst);
    }

    // 5b. Partition Ward Station Complexes into chunks; keep Primary Hub Complexes & Terminals global
    this._stationComplexById = new Map();
    const stationStructList = urbanData.stationStructures || [];
    this._indexStationSheds(stationStructList);
    const mainComplexes = [];
    const terminals = [];
    for (let i = 0; i < stationStructList.length; i++) {
      const s = stationStructList[i];
      if (s.kind === 'terminal') {
        terminals.push(s);
      } else if (s.kind === 'station_complex') {
        if (s.stationId) this._stationComplexById.set(s.stationId, s);
        if (s.isMain) {
          mainComplexes.push(s);
        } else {
          const ux = s.x * WORLD_SCALE;
          const uz = s.z * WORLD_SCALE;
          const uy = this._sampleTerrainMeshY(ux, uz);
          const ch = getOrCreateChunk(ux, uz);
          expandChunkBounds(ch, ux, uy, uy + 0.35, uz, 0.8);
          ch.wardComplexes.push(s);
        }
      }
    }

    if (mainComplexes.length > 0) {
      const { frameGeo, glassGeo } = buildMultiTrackStationComplexGeometry(
        mainComplexes,
        (ux, uz) => this._sampleTerrainMeshY(ux, uz),
        WORLD_SCALE,
        BLDG_H_SCALE,
        ELEV_SCALE
      );
      const frameMesh = new THREE.Mesh(frameGeo, this._wardShedFrameMat);
      frameMesh.userData.sharedMaterials = true;
      this.urbanGroup.add(frameMesh);

      const glassMesh = new THREE.Mesh(glassGeo, this._wardShedGlassMat);
      glassMesh.renderOrder = 25;
      glassMesh.userData.sharedMaterials = true;
      this.urbanGroup.add(glassMesh);
    }

    if (terminals.length > 0) {
      const termGeo = archGeos.euro_chateau.clone();
      const termInst = new THREE.InstancedMesh(termGeo, this._archMat, terminals.length);
      termInst.userData.sharedMaterials = true;
      const roofArr = new Float32Array(terminals.length * 3);
      const col = new THREE.Color(0xf3ede1);
      const rCol = new THREE.Color(0x31746b);

      for (let i = 0; i < terminals.length; i++) {
        const t = terminals[i];
        const ux = t.x * WORLD_SCALE;
        const uz = t.z * WORLD_SCALE;
        const baseY = Math.max(0.01, this._sampleTerrainMeshY(ux, uz));
        const sw = t.w * WORLD_SCALE;
        const sd = t.d * WORLD_SCALE;
        const sh = Math.max(0.18, Math.min(0.75, t.h * BLDG_H_SCALE * 0.72));

        this._dummy.position.set(ux, baseY - 0.01, uz);
        this._dummy.rotation.set(0, t.angle + Math.PI * 0.5, 0);
        this._dummy.scale.set(sd, sh + 0.01, sw);
        this._dummy.updateMatrix();
        termInst.setMatrixAt(i, this._dummy.matrix);
        termInst.setColorAt(i, col);
        roofArr[i * 3] = rCol.r;
        roofArr[i * 3 + 1] = rCol.g;
        roofArr[i * 3 + 2] = rCol.b;
      }
      termGeo.setAttribute('aRoofColor', new THREE.InstancedBufferAttribute(roofArr, 3));
      if (termInst.instanceColor) termInst.instanceColor.needsUpdate = true;
      termInst.computeBoundingSphere();
      this.urbanGroup.add(termInst);
    }

    // 6. Materialize GPU InstancedMeshes & Geometries for every non-empty 8km x 8km Spatial Chunk!
    const BROAD_TINTS = [0x6f9a4a, 0x80a852, 0x5d8a45, 0x8fae5a, 0x678f4c, 0x9ab35e].map(h => new THREE.Color(h));
    const CONIF_TINTS = [0x4f7a4c, 0x456f47, 0x5b8552, 0x3f6743].map(h => new THREE.Color(h));
    const wallCol = new THREE.Color();
    const roofCol = new THREE.Color();
    const treeCol = new THREE.Color();

    const buildBldgInst = (items, baseGeo, mat) => {
      if (!items || items.length === 0) return null;
      const geo = baseGeo.clone();
      const roofArr = new Float32Array(items.length * 3);
      const inst = new THREE.InstancedMesh(geo, mat, items.length);
      inst.frustumCulled = false; // Culled accurately per chunk via ch.sphere!
      inst.userData.sharedMaterials = true;

      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        this._dummy.position.set(it.ux, it.baseY - 0.012, it.uz);
        this._dummy.rotation.set(0, it.rotY, 0);
        this._dummy.scale.set(it.sw, it.h + 0.012, it.sd);
        this._dummy.updateMatrix();
        inst.setMatrixAt(i, this._dummy.matrix);

        wallCol.setHex(it.colorHex);
        inst.setColorAt(i, wallCol);

        roofCol.setHex(it.roofColorHex);
        roofArr[i * 3] = roofCol.r;
        roofArr[i * 3 + 1] = roofCol.g;
        roofArr[i * 3 + 2] = roofCol.b;
      }
      geo.setAttribute('aRoofColor', new THREE.InstancedBufferAttribute(roofArr, 3));
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      return inst;
    };

    const buildTreeInst = (list, baseGeo, tints, hJitter) => {
      if (!list || list.length === 0) return null;
      const inst = new THREE.InstancedMesh(baseGeo, this._treeMat, list.length);
      inst.frustumCulled = false;
      inst.userData.sharedResources = true;
      inst.userData.fullCount = list.length;
      inst.userData.midCount = Math.max(1, Math.ceil(list.length * 0.42));

      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        const s = t.scale;
        const tone = t.tone;
        this._dummy.position.set(t.ux, t.uy, t.uz);
        this._dummy.rotation.set(0, tone * Math.PI * 2, 0);
        this._dummy.scale.set(s, s * (1 - hJitter + tone * hJitter * 2), s);
        this._dummy.updateMatrix();
        inst.setMatrixAt(i, this._dummy.matrix);

        const k = Math.floor(tone * tints.length) % tints.length;
        treeCol.copy(tints[k]).lerp(tints[(k + 1) % tints.length], (tone * tints.length) % 1);
        inst.setColorAt(i, treeCol);
      }
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      return inst;
    };

    for (const ch of chunkMap.values()) {
      if (!Number.isFinite(ch.minX)) continue;
      const root = new THREE.Group();
      const lod0Group = new THREE.Group();

      for (let k = 0; k < archKeys.length; k++) {
        const key = archKeys[k];
        const inst = buildBldgInst(ch.bldgBuckets[key], archGeos[key], this._archMat);
        if (inst) lod0Group.add(inst);
      }

      let localFillMesh = null;
      if (ch.localStreets.length > 0) {
        const caseMesh = this._buildDraped3DSegmentQuads(ch.localStreets, 0.034, 0.014, 0xa8aeb3, 4, -1, this._streetCaseMat);
        caseMesh.frustumCulled = false;
        lod0Group.add(caseMesh);

        localFillMesh = this._buildDraped3DSegmentQuads(ch.localStreets, 0.026, 0.018, 0x7b8288, 5, -2, this._streetFillMat);
        localFillMesh.frustumCulled = false;
        root.add(localFillMesh);
      }
      root.add(lod0Group);

      const lod1Inst = buildBldgInst(ch.lod1Bldgs, this._lodBoxGeo, this._lodArchMat);
      let lod1Group = null;
      if (lod1Inst) {
        lod1Group = new THREE.Group();
        lod1Group.visible = false;
        lod1Group.add(lod1Inst);
        root.add(lod1Group);
      }

      const lod2Inst = buildBldgInst(ch.lod2Bldgs, this._lodBoxGeo, this._lodArchMat);
      let lod2Group = null;
      if (lod2Inst) {
        lod2Group = new THREE.Group();
        lod2Group.visible = false;
        lod2Group.add(lod2Inst);
        root.add(lod2Group);
      }

      let wardShedGroup = null;
      if (ch.wardComplexes.length > 0) {
        const { frameGeo, glassGeo } = buildMultiTrackStationComplexGeometry(
          ch.wardComplexes,
          (ux, uz) => this._sampleTerrainMeshY(ux, uz),
          WORLD_SCALE,
          BLDG_H_SCALE,
          ELEV_SCALE
        );
        wardShedGroup = new THREE.Group();
        const fMesh = new THREE.Mesh(frameGeo, this._wardShedFrameMat);
        fMesh.frustumCulled = false;
        fMesh.userData.sharedMaterials = true;
        const gMesh = new THREE.Mesh(glassGeo, this._wardShedGlassMat);
        gMesh.renderOrder = 25;
        gMesh.frustumCulled = false;
        gMesh.userData.sharedMaterials = true;
        wardShedGroup.add(fMesh, gMesh);
        root.add(wardShedGroup);
      }

      const treeMeshes = [];
      const bTree = buildTreeInst(ch.broadTrees, this._broadTreeGeo, BROAD_TINTS, 0.12);
      if (bTree) {
        root.add(bTree);
        treeMeshes.push(bTree);
        this._treeMeshes.push(bTree);
      }
      const cTree = buildTreeInst(ch.conifTrees, this._conifTreeGeo, CONIF_TINTS, 0.18);
      if (cTree) {
        root.add(cTree);
        treeMeshes.push(cTree);
        this._treeMeshes.push(cTree);
      }

      const cxMid = (ch.minX + ch.maxX) * 0.5;
      const cyMid = (ch.minY + ch.maxY) * 0.5;
      const czMid = (ch.minZ + ch.maxZ) * 0.5;
      const dx = (ch.maxX - ch.minX) * 0.5;
      const dy = (ch.maxY - ch.minY) * 0.5;
      const dz = (ch.maxZ - ch.minZ) * 0.5;
      const horizRadius = Math.hypot(dx, dz);
      const sphere = new THREE.Sphere(
        new THREE.Vector3(cxMid, cyMid, czMid),
        Math.hypot(horizRadius, dy) + 1.5
      );

      this.urbanGroup.add(root);
      this._worldChunks.push({
        cx: ch.cx,
        cz: ch.cz,
        root,
        lod0Group,
        lod1Group,
        lod2Group,
        localFillMesh,
        wardShedGroup,
        treeMeshes,
        sphere,
        horizRadius,
        currentLod: -1,
        treeBand: -1
      });
    }
  }

  _buildDraped3DSegmentQuads(segments, halfWidth, yLift, colorHex, renderOrder, polyOffsetFactor, sharedMat = null) {
    let totalQuads = 0;
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const lenM = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
      totalQuads += lenM > 38 ? 2 : 1;
    }

    const positions = new Float32Array(totalQuads * 12);
    const indices = new Uint32Array(totalQuads * 6);
    let qi = 0;

    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const lenM = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
      const subs = lenM > 38 ? 2 : 1;

      const xStart = s.x0 * WORLD_SCALE;
      const zStart = s.z0 * WORLD_SCALE;
      const xEnd = s.x1 * WORLD_SCALE;
      const zEnd = s.z1 * WORLD_SCALE;
      const dx = xEnd - xStart;
      const dz = zEnd - zStart;
      const len = Math.hypot(dx, dz) || 1;
      const nx = (-dz / len) * halfWidth;
      const nz = (dx / len) * halfWidth;
      const ex = (dx / len) * halfWidth * 0.85;
      const ez = (dz / len) * halfWidth * 0.85;

      for (let k = 0; k < subs; k++) {
        const t0 = k / subs;
        const t1 = (k + 1) / subs;
        const ax = xStart + dx * t0 - (k === 0 ? ex : 0);
        const az = zStart + dz * t0 - (k === 0 ? ez : 0);
        const bx = xStart + dx * t1 + (k === subs - 1 ? ex : 0);
        const bz = zStart + dz * t1 + (k === subs - 1 ? ez : 0);

        const y0L = Math.max(0.005, this._sampleTerrainMeshY(ax - nx, az - nz)) + yLift;
        const y0R = Math.max(0.005, this._sampleTerrainMeshY(ax + nx, az + nz)) + yLift;
        const y1L = Math.max(0.005, this._sampleTerrainMeshY(bx - nx, bz - nz)) + yLift;
        const y1R = Math.max(0.005, this._sampleTerrainMeshY(bx + nx, bz + nz)) + yLift;

        const p = qi * 12;
        positions[p]     = ax - nx; positions[p + 1]  = y0L; positions[p + 2]  = az - nz;
        positions[p + 3] = ax + nx; positions[p + 4]  = y0R; positions[p + 5]  = az + nz;
        positions[p + 6] = bx - nx; positions[p + 7]  = y1L; positions[p + 8]  = bz - nz;
        positions[p + 9] = bx + nx; positions[p + 10] = y1R; positions[p + 11] = bz + nz;

        const vc = qi * 4;
        const ic = qi * 6;
        indices[ic]     = vc;
        indices[ic + 1] = vc + 1;
        indices[ic + 2] = vc + 2;
        indices[ic + 3] = vc + 1;
        indices[ic + 4] = vc + 3;
        indices[ic + 5] = vc + 2;
        qi++;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    const mat = sharedMat || new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: polyOffsetFactor,
      polygonOffsetUnits: polyOffsetFactor
    });
    const mesh = new THREE.Mesh(geo, mat);
    if (sharedMat) mesh.userData.sharedMaterials = true;
    mesh.renderOrder = renderOrder;
    return mesh;
  }

  _buildInstancedPiers(pierSpecs, colorHex = 0xc2c9cf) {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    const mat = new THREE.MeshLambertMaterial({ color: colorHex });
    const inst = new THREE.InstancedMesh(geo, mat, pierSpecs.length);
    for (let i = 0; i < pierSpecs.length; i++) {
      const p = pierSpecs[i];
      const h = Math.max(0.03, p.yTop - p.yBot);
      this._dummy.position.set(p.ux, p.yBot, p.uz);
      this._dummy.rotation.set(0, p.angle, 0);
      this._dummy.scale.set(p.w, h, p.d);
      this._dummy.updateMatrix();
      inst.setMatrixAt(i, this._dummy.matrix);
    }
    inst.computeBoundingSphere();
    return inst;
  }

  _filterPiersClearOfTracks(pierSpecs, intercityLines = [], urbanLines = []) {
    if (!pierSpecs || pierSpecs.length === 0) return [];
    const CELL = 1.2;
    const grid = new Map();
    const addSeg = (ax, az, bx, bz, yA, yB, halfW, lineId) => {
      const seg = { ax, az, bx, bz, yA, yB, halfW, lineId };
      const c0 = Math.floor(Math.min(ax, bx) / CELL);
      const c1 = Math.floor(Math.max(ax, bx) / CELL);
      const r0 = Math.floor(Math.min(az, bz) / CELL);
      const r1 = Math.floor(Math.max(az, bz) / CELL);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const key = packChunkKey(c, r);
          let bucket = grid.get(key);
          if (!bucket) {
            bucket = [];
            grid.set(key, bucket);
          }
          bucket.push(seg);
        }
      }
    };

    for (const line of intercityLines) {
      const stakes = line.stakes || [];
      const tc = line.trackSpec?.trackCount || 2;
      const halfW = tc === 4 ? 0.165 : tc === 2 ? 0.115 : 0.085;
      for (let i = 0; i < stakes.length - 1; i++) {
        const a = stakes[i];
        const b = stakes[i + 1];
        if (a.struct === 'tunnel' || b.struct === 'tunnel') continue;
        addSeg(
          a.x * WORLD_SCALE, a.z * WORLD_SCALE,
          b.x * WORLD_SCALE, b.z * WORLD_SCALE,
          this._stake3DY(a, 0.022, a.struct === 'bridge' ? 'viaduct' : 'auto'),
          this._stake3DY(b, 0.022, b.struct === 'bridge' ? 'viaduct' : 'auto'),
          halfW,
          line.id
        );
      }
    }

    for (const uLine of urbanLines) {
      const stakes = uLine.stakes || [];
      const isLoop = uLine.spec?.code === 'urban_loop';
      const halfW = (uLine.trackCount || 2) >= 2 ? 0.095 : 0.075;
      for (let i = 0; i < stakes.length - 1; i++) {
        const a = stakes[i];
        const b = stakes[i + 1];
        if (a.struct === 'tunnel' || b.struct === 'tunnel') continue;
        addSeg(
          a.x * WORLD_SCALE, a.z * WORLD_SCALE,
          b.x * WORLD_SCALE, b.z * WORLD_SCALE,
          this._stake3DY(a, 0.019, isLoop || a.struct === 'bridge' ? 'viaduct' : 'auto'),
          this._stake3DY(b, 0.019, isLoop || b.struct === 'bridge' ? 'viaduct' : 'auto'),
          halfW,
          uLine.id
        );
      }
    }

    const kept = [];
    for (let i = 0; i < pierSpecs.length; i++) {
      const p = pierSpecs[i];
      const pierRad = Math.hypot((p.w || 0.05) * 0.5, (p.d || 0.05) * 0.5);
      const cc = Math.floor(p.ux / CELL);
      const cr = Math.floor(p.uz / CELL);
      let blocked = false;
      for (let dr = -1; dr <= 1 && !blocked; dr++) {
        for (let dc = -1; dc <= 1 && !blocked; dc++) {
          const bucket = grid.get(packChunkKey(cc + dc, cr + dr));
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const seg = bucket[k];
            if (p.lineId && seg.lineId && p.lineId === seg.lineId) continue;
            const vx = seg.bx - seg.ax;
            const vz = seg.bz - seg.az;
            const lenSq = vx * vx + vz * vz;
            const t = lenSq > 1e-9
              ? Math.max(0, Math.min(1, ((p.ux - seg.ax) * vx + (p.uz - seg.az) * vz) / lenSq))
              : 0;
            const px = seg.ax + vx * t;
            const pz = seg.az + vz * t;
            const dist = Math.hypot(p.ux - px, p.uz - pz);
            if (dist < seg.halfW + pierRad + 0.035) {
              const segY = seg.yA + (seg.yB - seg.yA) * t;
              if (segY < p.yTop + 0.04 && segY >= p.yBot - 0.05) {
                blocked = true;
                break;
              }
            }
          }
        }
      }
      if (!blocked) kept.push(p);
    }
    return kept;
  }

  /**
   * Hard-edged Japanese PC box-girder viaduct & vertical parapet side-wall builder.
   * Every planar face owns unshared vertices with exact orthogonal flat normals
   * (vertical side walls have ny === 0; horizontal decks/copings/soffits have nx === nz === 0),
   * completely eliminating smooth cylinder-like shading across viaduct side walls.
   */
  _build3DViaductGirderMesh(stakes, i0, i1, halfDeckW, deckThick, elevMode = 'viaduct', colorHex = 0xd6dce2, yLift = 0.0195, groundEmbed = false) {
    const positions = [];
    const normals = [];
    const indices = [];

    const pushV = (px, py, pz, vx, vy, vz) => {
      const idx = positions.length / 3;
      positions.push(px, py, pz);
      normals.push(vx, vy, vz);
      return idx;
    };

    if (groundEmbed) {
      // Crisp hard-edged rectangular prism for ground-embedded station platforms & throat embankments (6 unshared verts/ring)
      let prevBase = -1;
      for (let i = i0; i <= i1; i++) {
        const s = stakes[i];
        const cx = s.x * WORLD_SCALE;
        const cz = s.z * WORLD_SCALE;
        const tLen = Math.hypot(s.tx, s.tz) || 1;
        const tx = s.tx / tLen;
        const tz = s.tz / tLen;
        const nx = -tz;
        const nz = tx;

        const topY = this._stake3DY(s, yLift, elevMode);
        const terrL = this._sampleTerrainMeshY(cx - nx * halfDeckW, cz - nz * halfDeckW);
        const terrR = this._sampleTerrainMeshY(cx + nx * halfDeckW, cz + nz * halfDeckW);
        const terrC = this._sampleTerrainMeshY(cx, cz);
        const botY = Math.min(topY - deckThick, Math.min(terrL, terrR, terrC) - 0.025);

        const lx = cx - nx * halfDeckW;
        const lz = cz - nz * halfDeckW;
        const rx = cx + nx * halfDeckW;
        const rz = cz + nz * halfDeckW;

        const ringBase = positions.length / 3;
        // 0,1: Top flat deck (+Up)
        pushV(lx, topY, lz, 0, 1, 0);
        pushV(rx, topY, rz, 0, 1, 0);
        // 2,3: Left plumb side wall (-N)
        pushV(lx, topY, lz, -nx, 0, -nz);
        pushV(lx, botY, lz, -nx, 0, -nz);
        // 4,5: Right plumb side wall (+N)
        pushV(rx, topY, rz, nx, 0, nz);
        pushV(rx, botY, rz, nx, 0, nz);

        if (prevBase >= 0) {
          const b = prevBase;
          const nb = ringBase;
          // Top deck (+Up)
          indices.push(b + 0, b + 1, nb + 1, b + 0, nb + 1, nb + 0);
          // Left wall (-N)
          indices.push(b + 2, nb + 2, nb + 3, b + 2, nb + 3, b + 3);
          // Right wall (+N)
          indices.push(b + 4, b + 5, nb + 5, b + 4, nb + 5, nb + 4);
        }
        prevBase = ringBase;

        if (i === i0 || i === i1) {
          const sign = i === i0 ? -1 : 1;
          const c0 = pushV(lx, topY, lz, tx * sign, 0, tz * sign);
          const c1 = pushV(rx, topY, rz, tx * sign, 0, tz * sign);
          const c2 = pushV(lx, botY, lz, tx * sign, 0, tz * sign);
          const c3 = pushV(rx, botY, rz, tx * sign, 0, tz * sign);
          if (sign < 0) indices.push(c0, c2, c3, c0, c3, c1);
          else indices.push(c0, c1, c3, c0, c3, c2);
        }
      }
    } else {
      // Authentic Japanese Elevated Railway Viaduct: razor-straight vertical side parapet walls,
      // flat parapet coping tops, flat inner track deck, cantilever slab overhang & recessed box-girder web.
      const isWidthFn = typeof halfDeckW === 'function';
      const parapetH = Math.min(0.0108, deckThick * 0.31);
      const fasciaDrop = deckThick * 0.52;
      const STRIDE = 20;
      let ringBase = 0;
      let prevBase = -1;

      for (let i = i0; i <= i1; i++) {
        const s = stakes[i];
        const curHalfW = isWidthFn ? halfDeckW(s, i) : halfDeckW;
        const outerW = curHalfW;
        const wallThick = Math.min(0.0072, curHalfW * 0.125);
        const innerW = Math.max(curHalfW * 0.76, curHalfW - wallThick);
        const webW = curHalfW * 0.70;
        const cx = s.x * WORLD_SCALE;
        const cz = s.z * WORLD_SCALE;
        const tLen = Math.hypot(s.tx, s.tz) || 1;
        const tx = s.tx / tLen;
        const tz = s.tz / tLen;
        const nx = -tz;
        const nz = tx;

        const topY = this._stake3DY(s, yLift, elevMode);
        const parY = topY + parapetH;
        const fasY = topY - fasciaDrop;
        const botY = topY - deckThick;

        const olx = cx - nx * outerW, olz = cz - nz * outerW;
        const ilx = cx - nx * innerW, ilz = cz - nz * innerW;
        const wlx = cx - nx * webW,   wlz = cz - nz * webW;
        const wrx = cx + nx * webW,   wrz = cz + nz * webW;
        const irx = cx + nx * innerW, irz = cz + nz * innerW;
        const orx = cx + nx * outerW, orz = cz + nz * outerW;

        ringBase = positions.length / 3;
        // 0,1: Outer Left Vertical Parapet & Fascia Side Wall (-N)
        pushV(olx, parY, olz, -nx, 0, -nz);
        pushV(olx, fasY, olz, -nx, 0, -nz);
        // 2,3: Outer Right Vertical Parapet & Fascia Side Wall (+N)
        pushV(orx, parY, orz, nx, 0, nz);
        pushV(orx, fasY, orz, nx, 0, nz);
        // 4,5: Left Parapet Flat Coping Top (+Up)
        pushV(olx, parY, olz, 0, 1, 0);
        pushV(ilx, parY, ilz, 0, 1, 0);
        // 6,7: Right Parapet Flat Coping Top (+Up)
        pushV(irx, parY, irz, 0, 1, 0);
        pushV(orx, parY, orz, 0, 1, 0);
        // 8,9: Left Inner Parapet Wall (+N)
        pushV(ilx, parY, ilz, nx, 0, nz);
        pushV(ilx, topY, ilz, nx, 0, nz);
        // 10,11: Right Inner Parapet Wall (-N)
        pushV(irx, parY, irz, -nx, 0, -nz);
        pushV(irx, topY, irz, -nx, 0, -nz);
        // 12,13: Flat Trackbed Slab Top (+Up)
        pushV(ilx, topY, ilz, 0, 1, 0);
        pushV(irx, topY, irz, 0, 1, 0);
        // 14,15: Left & Right Cantilever Overhang Undersides + Girder Bottom Soffit (-Up)
        pushV(olx, fasY, olz, 0, -1, 0);
        pushV(wlx, fasY, wlz, 0, -1, 0);
        // 16,17: Right Cantilever Overhang Underside (-Up)
        pushV(wrx, fasY, wrz, 0, -1, 0);
        pushV(orx, fasY, orz, 0, -1, 0);
        // 18,19: Recessed Box-Girder Webs (-N on left, +N on right) & Bottom Soffit (-Up) -> 4 more verts -> STRIDE=24
        pushV(wlx, fasY, wlz, -nx, 0, -nz);
        pushV(wlx, botY, wlz, -nx, 0, -nz);
        pushV(wrx, fasY, wrz, nx, 0, nz);
        pushV(wrx, botY, wrz, nx, 0, nz);
        pushV(wlx, botY, wlz, 0, -1, 0);
        pushV(wrx, botY, wrz, 0, -1, 0);

        if (prevBase >= 0) {
          const b = prevBase;
          const nb = ringBase;
          // -N faces (Outer Left Wall [0,1], Right Inner Parapet [10,11], Left Girder Web [18,19])
          indices.push(b + 0, nb + 0, nb + 1, b + 0, nb + 1, b + 1);
          indices.push(b + 10, nb + 10, nb + 11, b + 10, nb + 11, b + 11);
          indices.push(b + 18, nb + 18, nb + 19, b + 18, nb + 19, b + 19);
          // +N faces (Outer Right Wall [2,3], Left Inner Parapet [8,9], Right Girder Web [20,21])
          indices.push(b + 2, b + 3, nb + 3, b + 2, nb + 3, nb + 2);
          indices.push(b + 8, b + 9, nb + 9, b + 8, nb + 9, nb + 8);
          indices.push(b + 20, b + 21, nb + 21, b + 20, nb + 21, nb + 20);
          // +Up faces (Left Coping [4,5], Right Coping [6,7], Track Deck [12,13])
          indices.push(b + 4, b + 5, nb + 5, b + 4, nb + 5, nb + 4);
          indices.push(b + 6, b + 7, nb + 7, b + 6, nb + 7, nb + 6);
          indices.push(b + 12, b + 13, nb + 13, b + 12, nb + 13, nb + 12);
          // -Up faces (Left Overhang [14,15], Right Overhang [16,17], Bottom Soffit [22,23])
          indices.push(b + 14, nb + 14, nb + 15, b + 14, nb + 15, b + 15);
          indices.push(b + 16, nb + 16, nb + 17, b + 16, nb + 17, b + 17);
          indices.push(b + 22, nb + 22, nb + 23, b + 22, nb + 23, b + 23);
        }
        prevBase = ringBase;

        if ((i === i0 || i === i1) && !(i0 === 0 && i1 === stakes.length - 1 && Math.hypot(stakes[i0].x - stakes[i1].x, stakes[i0].z - stakes[i1].z) < 2.0)) {
          const sign = i === i0 ? -1 : 1;
          const enx = tx * sign;
          const enz = tz * sign;
          const e0 = pushV(olx, topY, olz, enx, 0, enz);
          const e1 = pushV(orx, topY, orz, enx, 0, enz);
          const e2 = pushV(olx, fasY, olz, enx, 0, enz);
          const e3 = pushV(orx, fasY, orz, enx, 0, enz);
          const e4 = pushV(wlx, fasY, wlz, enx, 0, enz);
          const e5 = pushV(wrx, fasY, wrz, enx, 0, enz);
          const e6 = pushV(wlx, botY, wlz, enx, 0, enz);
          const e7 = pushV(wrx, botY, wrz, enx, 0, enz);
          if (sign < 0) {
            indices.push(e0, e2, e3, e0, e3, e1, e4, e6, e7, e4, e7, e5);
          } else {
            indices.push(e0, e1, e3, e0, e3, e2, e4, e5, e7, e4, e7, e6);
          }
        }
      }
      void STRIDE;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setIndex(indices);
    geo.userData = { totalIndices: indices.length };

    const mat = new THREE.MeshLambertMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    });
    return { geo, mesh: new THREE.Mesh(geo, mat) };
  }

  _getOrCreateNetChunk(map, ux, uy, uz) {
    const cx = Math.floor(ux / CHUNK_SIZE_U);
    const cz = Math.floor(uz / CHUNK_SIZE_U);
    const key = packChunkKey(cx, cz);
    let nch = map.get(key);
    if (!nch) {
      nch = {
        cx,
        cz,
        root: new THREE.Group(),
        minX: Infinity,
        maxX: -Infinity,
        minY: Infinity,
        maxY: -Infinity,
        minZ: Infinity,
        maxZ: -Infinity
      };
      map.set(key, nch);
    }
    const pad = 1.2;
    if (ux - pad < nch.minX) nch.minX = ux - pad;
    if (ux + pad > nch.maxX) nch.maxX = ux + pad;
    if (uy - 0.2 < nch.minY) nch.minY = uy - 0.2;
    if (uy + 0.4 > nch.maxY) nch.maxY = uy + 0.4;
    if (uz - pad < nch.minZ) nch.minZ = uz - pad;
    if (uz + pad > nch.maxZ) nch.maxZ = uz + pad;
    return nch;
  }

  setNetwork(stations, lines, opts = { animateConstruction: true }) {
    this.stations = stations;
    this.lines = lines;
    this._lineIndexById.clear();
    for (let i = 0; i < lines.length; i++) {
      this._lineIndexById.set(lines[i].id, i);
    }

    this._clearGroup(this.structureGroup);
    this._clearGroup(this.stationGroup);
    this._clearGroup(this.urbanRailGroup);
    this._clearGroup(this.railwayGroup);
    this._clearGroup(this.trainGroup);
    this._clearTrainTrail();
    this._clearLabels();

    this._netChunks = [];
    this._trackDetailChunks = [];
    this._trackDetailSystem.clear();
    this.tunnelBoreGroup = new THREE.Group();
    this.tunnelBoreGroup.visible = false;
    this.structureGroup.add(this.tunnelBoreGroup);

    this.stationMarkerHolders = [];
    this.wardMarkerHolders = [];
    this._pendingWardMarkerSpecs = [];
    this.lineRenderRecords = [];
    this.trainVisuals = [];
    this._trainVisualById.clear();
    this._farTrainInstMesh = null;
    this._farTrainStripeAttr = null;

    const allPiers = [];
    const allPortals = [];
    const netChunkMap = new Map();

    this._build3DUrbanRailways(this.urbanRailData, allPiers);
    this._build3DStationSymbols(stations);
    this._build3DIntercityRailways(lines, allPiers, allPortals, netChunkMap);

    // Finalize 8x8 km spatial detail chunks (3D steel rails, switch hardware, catenary portals, wires & signals)
    this._trackDetailChunks = this._trackDetailSystem.finalizeIntoGroup(this.structureGroup);

    const clearPiers = this._filterPiersClearOfTracks(
      allPiers,
      lines,
      this.urbanRailData?.urbanLines || []
    );
    if (clearPiers.length > 0) {
      this.structureGroup.add(this._buildInstancedPiers(clearPiers, 0xc4ccd2));
    }
    if (allPortals.length > 0) {
      this._addInstancedTunnelPortals(allPortals, netChunkMap);
    }

    for (const nch of netChunkMap.values()) {
      const cxMid = (nch.minX + nch.maxX) * 0.5;
      const cyMid = (nch.minY + nch.maxY) * 0.5;
      const czMid = (nch.minZ + nch.maxZ) * 0.5;
      const dx = (nch.maxX - nch.minX) * 0.5;
      const dy = (nch.maxY - nch.minY) * 0.5;
      const dz = (nch.maxZ - nch.minZ) * 0.5;
      const horizRadius = Math.hypot(dx, dz);
      nch.horizRadius = horizRadius;
      nch.sphere = new THREE.Sphere(
        new THREE.Vector3(cxMid, cyMid, czMid),
        Math.hypot(horizRadius, dy) + 1.5
      );
      this.structureGroup.add(nch.root);
      this._netChunks.push(nch);
    }

    this._build3DTrains(lines);
    this._syncCameraTransform();

    if (opts.animateConstruction && this.constructionSpeed < 100 && lines.length > 0) {
      this.buildProgress = 0.0;
      this.isConstructing = true;
      this._applyConstructionDrawRanges(0.0);
    } else {
      this.finishConstructionImmediately();
    }
  }

  _addInstancedTunnelPortals(portalSpecs, netChunkMap) {
    if (!this._tunnelMaterials) this._tunnelMaterials = createTunnelMaterials();
    for (let i = 0; i < portalSpecs.length; i++) {
      const p = portalSpecs[i];
      const portalGroup = buildTunnelPortalGroup({
        ux: p.ux,
        uy: p.uy,
        uz: p.uz,
        angle: p.angle,
        trackCount: p.trackCount ?? 2,
        lengthM: p.lengthM ?? 600,
        materials: this._tunnelMaterials,
        worldScale: WORLD_SCALE,
        elevScale: ELEV_SCALE
      });
      const nch = this._getOrCreateNetChunk(netChunkMap, p.ux, p.uy, p.uz);
      nch.root.add(portalGroup);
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

  _createGpuBullseyeMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTanHalfFov: this.sharedTanHalfFov,
        uViewportH: this.sharedViewportH
      },
      vertexShader: GPU_MARKER_VERT,
      fragmentShader: GPU_MARKER_FRAG,
      side: THREE.DoubleSide
    });
  }

  /**
   * Packs ALL 12 primary station markers + 654 ward/transfer/commuter bullseye (◎) markers
   * into 3 GPU zoom-adaptive InstancedMeshes (3 draw calls total instead of 1,680 individual meshes!).
   */
  _build3DStationSymbols(stations) {
    const layers = [[], [], []]; // 0 = outer rim, 1 = white mid ring, 2 = inner core

    for (const st of stations) {
      const x = st.x * WORLD_SCALE;
      const z = st.z * WORLD_SCALE;
      const groundY = Math.max(0.02, this._sampleTerrainMeshY(x, z));
      const isHub = st.tier === '特等枢纽';
      const isMajor = st.tier === '一等干线站';
      const sc = this._stationComplexById?.get(st.id);
      const relElevM = sc?.maxRailRelElevM ?? (sc?.hasElevated ? 8.0 : 1.6);
      const baseClear = Math.max(sc?.hasElevated ? 0.22 : 0.18, (relElevM + 5.2) * ELEV_SCALE + 0.075);
      const styleExtra =
        sc?.stationStyle === 'euro_classic' ? 0.14 :
        sc?.stationStyle === 'flat_stepped' ? 0.06 : 0.02;
      const markerY = groundY + baseClear + styleExtra + (isHub ? 0.03 : 0.01);
      const pxRad = isHub ? 7.2 : isMajor ? 5.8 : 4.6;
      const minPhys = 0.095;
      const maxDist = 2800;

      layers[0].push({ x, y: markerY, z, radMul: 1.0, color: 0x1a252e, minPhys, pxRad, maxDist });
      layers[1].push({ x, y: markerY + 0.004, z, radMul: 0.68, color: 0xffffff, minPhys, pxRad, maxDist });
      if (isHub || isMajor) {
        layers[2].push({
          x,
          y: markerY + 0.008,
          z,
          radMul: 0.36,
          color: isHub ? 0xd93829 : 0x7a2048,
          minPhys,
          pxRad,
          maxDist
        });
      }

      const el = document.createElement('div');
      el.className = `map-station-label ${isHub ? 'tier-hub' : isMajor ? 'tier-major' : 'tier-local'}`;
      el.innerHTML = `<span class="st-dot"></span><span class="st-name">${st.name}</span><span class="st-elev">${st.populationWan}万</span>`;
      el.style.pointerEvents = 'auto';
      el.style.cursor = 'pointer';
      el.title = '点击飞行定位至该城市 3D 轨道网与 1km TOD 街区';
      el.addEventListener('click', e => {
        e.stopPropagation();
        this.focusPoint(st.x, st.z, 26);
      });
      this.overlayEl.appendChild(el);
      this.labelElements.push({
        el,
        type: 'station',
        priority: 100,
        approxW: 96,
        approxH: 22,
        x,
        y: groundY + (isHub ? 0.85 : 0.55),
        z,
        _vis: true,
        _qx: NaN,
        _qy: NaN
      });
    }

    for (let wi = 0; wi < this._pendingWardMarkerSpecs.length; wi++) {
      const wm = this._pendingWardMarkerSpecs[wi];
      if (wm.isXfer) {
        layers[0].push({ x: wm.x, y: wm.y, z: wm.z, radMul: 1.26, color: 0x1a252e, minPhys: wm.minPhys, pxRad: wm.pxRad, maxDist: wm.maxDist });
        layers[1].push({ x: wm.x, y: wm.y + 0.003, z: wm.z, radMul: 0.92, color: 0xffffff, minPhys: wm.minPhys, pxRad: wm.pxRad, maxDist: wm.maxDist });
        layers[2].push({ x: wm.x, y: wm.y + 0.006, z: wm.z, radMul: 0.52, color: wm.colorHex, minPhys: wm.minPhys, pxRad: wm.pxRad, maxDist: wm.maxDist });
      } else if (wm.isTown) {
        layers[0].push({ x: wm.x, y: wm.y, z: wm.z, radMul: 1.08, color: 0x24333f, minPhys: wm.minPhys, pxRad: wm.pxRad, maxDist: wm.maxDist });
        layers[1].push({ x: wm.x, y: wm.y + 0.003, z: wm.z, radMul: 0.62, color: 0xffffff, minPhys: wm.minPhys, pxRad: wm.pxRad, maxDist: wm.maxDist });
        layers[2].push({ x: wm.x, y: wm.y + 0.006, z: wm.z, radMul: 0.52, color: wm.colorHex, minPhys: wm.minPhys, pxRad: wm.pxRad, maxDist: wm.maxDist });
      } else {
        layers[0].push({ x: wm.x, y: wm.y, z: wm.z, radMul: 1.0, color: wm.colorHex, minPhys: wm.minPhys, pxRad: wm.pxRad, maxDist: wm.maxDist });
        layers[1].push({ x: wm.x, y: wm.y + 0.003, z: wm.z, radMul: 0.62, color: 0xffffff, minPhys: wm.minPhys, pxRad: wm.pxRad, maxDist: wm.maxDist });
      }
    }
    this._pendingWardMarkerSpecs = [];

    const unitDiscGeo = new THREE.CircleGeometry(1.0, 24);
    unitDiscGeo.rotateX(-Math.PI / 2);
    const col = new THREE.Color();
    const renderOrders = [34, 36, 38];

    for (let li = 0; li < 3; li++) {
      const list = layers[li];
      if (list.length === 0) continue;
      const geo = unitDiscGeo.clone();
      const mat = this._createGpuBullseyeMaterial();
      const inst = new THREE.InstancedMesh(geo, mat, list.length);
      inst.renderOrder = renderOrders[li];
      inst.frustumCulled = false;

      const paramsArr = new Float32Array(list.length * 3);
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        this._dummy.position.set(it.x, it.y, it.z);
        this._dummy.rotation.set(0, 0, 0);
        this._dummy.scale.set(it.radMul, 1, it.radMul);
        this._dummy.updateMatrix();
        inst.setMatrixAt(i, this._dummy.matrix);

        col.set(it.color);
        inst.setColorAt(i, col);

        paramsArr[i * 3] = it.minPhys;
        paramsArr[i * 3 + 1] = it.pxRad;
        paramsArr[i * 3 + 2] = it.maxDist;
      }
      geo.setAttribute('aMarkerParams', new THREE.InstancedBufferAttribute(paramsArr, 3));
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      this.stationGroup.add(inst);
    }
    unitDiscGeo.dispose();

    if (this.urbanData && this.urbanData.todPois) {
      for (const poi of this.urbanData.todPois) {
        const px = poi.x * WORLD_SCALE;
        const pz = poi.z * WORLD_SCALE;
        const py = Math.max(0.02, this._sampleTerrainMeshY(px, pz)) + 0.55;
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
          x: px,
          y: py,
          z: pz,
          _vis: true,
          _qx: NaN,
          _qy: NaN
        });
      }
    }
  }

  _indexStationSheds(stationStructList) {
    this._shedArmGrid.clear();
    if (!Array.isArray(stationStructList) || stationStructList.length === 0) return;
    const CELL_M = 600;
    const putBox = box => {
      const reach = Math.max(Math.abs(box.minAlong), Math.abs(box.maxAlong)) + box.halfW + 35;
      const c0 = Math.floor((box.ox - reach) / CELL_M);
      const c1 = Math.floor((box.ox + reach) / CELL_M);
      const r0 = Math.floor((box.oz - reach) / CELL_M);
      const r1 = Math.floor((box.oz + reach) / CELL_M);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const key = packChunkKey(c, r);
          let bkt = this._shedArmGrid.get(key);
          if (!bkt) {
            bkt = [];
            this._shedArmGrid.set(key, bkt);
          }
          bkt.push(box);
        }
      }
    };

    for (let i = 0; i < stationStructList.length; i++) {
      const s = stationStructList[i];
      if (s.kind === 'station_complex' && !s.isSubwayEntrance && Array.isArray(s.arms)) {
        for (let ai = 0; ai < s.arms.length; ai++) {
          const arm = s.arms[ai];
          const ux = Math.sin(arm.angle);
          const uz = Math.cos(arm.angle);
          putBox({
            ox: s.x,
            oz: s.z,
            ux,
            uz,
            rx: Math.cos(arm.angle),
            rz: -Math.sin(arm.angle),
            minAlong: -4,
            maxAlong: (arm.lenM || 85) + 4,
            halfW: (arm.widthM || 24) * 0.5
          });
        }
      } else if (s.kind === 'terminal') {
        const ang = s.angle || 0;
        putBox({
          ox: s.x,
          oz: s.z,
          ux: Math.sin(ang),
          uz: Math.cos(ang),
          rx: Math.cos(ang),
          rz: -Math.sin(ang),
          minAlong: -(s.d || 52) * 0.55,
          maxAlong: +(s.d || 52) * 0.55,
          halfW: (s.w || 64) * 0.55
        });
      }
    }
  }

  _isInsideStationShed(wx, wz, padM = 7) {
    const CELL_M = 600;
    const bkt = this._shedArmGrid.get(packChunkKey(Math.floor(wx / CELL_M), Math.floor(wz / CELL_M)));
    if (!bkt) return false;
    for (let i = 0; i < bkt.length; i++) {
      const b = bkt[i];
      const dx = wx - b.ox;
      const dz = wz - b.oz;
      const along = dx * b.ux + dz * b.uz;
      if (along < b.minAlong - padM || along > b.maxAlong + padM) continue;
      const lat = Math.abs(dx * b.rx + dz * b.rz);
      if (lat <= b.halfW + padM) return true;
    }
    return false;
  }

  _sampleTrackFrame(stakes, distM, laneOffsetU = 0, elevMode = 'auto', trussRanges = null) {
    if (!stakes || stakes.length === 0) return null;
    const totalM = stakes[stakes.length - 1].distM ?? 0;
    let s;
    if (distM < 0) {
      const s0 = stakes[0];
      const tl = Math.hypot(s0.tx, s0.tz) || 1;
      const tx = s0.tx / tl, tz = s0.tz / tl;
      s = { ...s0, x: s0.x + tx * distM, z: s0.z + tz * distM, tx, tz };
    } else if (distM > totalM) {
      const s1 = stakes[stakes.length - 1];
      const tl = Math.hypot(s1.tx, s1.tz) || 1;
      const tx = s1.tx / tl, tz = s1.tz / tl;
      const over = distM - totalM;
      s = { ...s1, x: s1.x + tx * over, z: s1.z + tz * over, tx, tz };
    } else {
      s = this.trainSim.sampleStake(stakes, distM);
    }
    const tLen = Math.hypot(s.tx, s.tz) || 1;
    const tx = s.tx / tLen;
    const tz = s.tz / tLen;
    const nx = -tz;
    const nz = tx;
    const uy = this._stake3DY(s, 0, elevMode);
    const wx = s.x + (nx * laneOffsetU) / WORLD_SCALE;
    const wz = s.z + (nz * laneOffsetU) / WORLD_SCALE;
    const ux = wx * WORLD_SCALE;
    const uz = wz * WORLD_SCALE;
    const terrY = this._sampleTerrainMeshY(ux, uz);

    let inTruss = false;
    if (trussRanges && trussRanges.length > 0) {
      for (let i = 0; i < trussRanges.length; i++) {
        if (distM >= trussRanges[i].d0 + 1.2 && distM <= trussRanges[i].d1 - 1.2) {
          inTruss = true;
          break;
        }
      }
    }

    const mode =
      elevMode === 'tunnel' || s.struct === 'tunnel' ? 'tunnel' :
      inTruss ? 'truss_open' :
      elevMode === 'viaduct' || s.struct === 'bridge' ? 'slab' :
      'ballast';

    return { wx, wz, ux, uy, uz, tx, tz, nx, nz, distM, terrY, mode, struct: s.struct };
  }

  _buildTrackPathFromStakes(stakes, i0, i1, lane, physSpacing, opts = {}) {
    if (!stakes || i1 <= i0) return null;
    const elevMode = opts.elevMode || 'auto';
    const trussRanges = opts.trussRanges || null;
    const laneOffU = lane * physSpacing;
    const samples = [];

    const pushPt = (s, distVal) => {
      const tLen = Math.hypot(s.tx, s.tz) || 1;
      const tx = s.tx / tLen;
      const tz = s.tz / tLen;
      const nx = -tz;
      const nz = tx;
      const uy = this._stake3DY(s, 0, elevMode);
      const ux = s.x * WORLD_SCALE + nx * laneOffU;
      const uz = s.z * WORLD_SCALE + nz * laneOffU;
      const terrY = this._sampleTerrainMeshY(ux, uz);
      let inTruss = false;
      if (trussRanges && trussRanges.length > 0) {
        for (let k = 0; k < trussRanges.length; k++) {
          if (distVal >= trussRanges[k].d0 + 1.2 && distVal <= trussRanges[k].d1 - 1.2) {
            inTruss = true;
            break;
          }
        }
      }
      const mode =
        elevMode === 'tunnel' || s.struct === 'tunnel' ? 'tunnel' :
        inTruss ? 'truss_open' :
        elevMode === 'viaduct' || s.struct === 'bridge' ? 'slab' :
        'ballast';
      samples.push({ ux, uy, uz, tx, tz, nx, nz, distM: distVal, terrY, mode });
    };

    for (let i = i0; i <= i1; i++) {
      const sA = stakes[i];
      const dA = Number.isFinite(sA.distM) ? sA.distM : i * 25;
      pushPt(sA, dA);
      if (i < i1) {
        const sB = stakes[i + 1];
        const dB = Number.isFinite(sB.distM) ? sB.distM : (i + 1) * 25;
        const spanM = dB - dA;
        if (spanM > 38) {
          const subs = Math.min(4, Math.ceil(spanM / 30));
          for (let sub = 1; sub < subs; sub++) {
            const t = sub / subs;
            const dMid = dA + spanM * t;
            const sm = {
              x: sA.x + (sB.x - sA.x) * t,
              z: sA.z + (sB.z - sA.z) * t,
              tx: sA.tx + (sB.tx - sA.tx) * t,
              tz: sA.tz + (sB.tz - sA.tz) * t,
              designY: (sA.designY ?? 3) + ((sB.designY ?? 3) - (sA.designY ?? 3)) * t,
              renderY: Number.isFinite(sA.renderY) && Number.isFinite(sB.renderY)
                ? sA.renderY + (sB.renderY - sA.renderY) * t
                : undefined,
              struct: t < 0.5 ? sA.struct : sB.struct
            };
            pushPt(sm, dMid);
          }
        }
      }
    }

    return {
      samples,
      isUrban: Boolean(opts.isUrban),
      isTram: Boolean(opts.isTram),
      isTurnout: Boolean(opts.isTurnout),
      electrified: opts.electrified !== false,
      railYOffset: opts.railYOffset ?? (opts.isUrban ? 0.0219 : 0.0221),
      deckYOffset: opts.deckYOffset ?? (opts.isUrban ? 0.0172 : 0.0195)
    };
  }

  _buildCurvedTrackPath(stakes, d0, d1, laneFn, physSpacing, opts = {}) {
    const spanM = Math.abs(d1 - d0);
    if (!stakes || spanM < 3) return null;
    const steps = opts.steps || Math.max(14, Math.min(36, Math.ceil(spanM / 12)));
    const elevMode = opts.elevMode || 'auto';
    const trussRanges = opts.trussRanges || null;
    const samples = [];

    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      const d = d0 + (d1 - d0) * u;
      const lane = laneFn(u, d);
      const fr = this._sampleTrackFrame(stakes, d, lane * physSpacing, elevMode, trussRanges);
      if (fr) {
        samples.push({
          ux: fr.ux,
          uy: fr.uy,
          uz: fr.uz,
          tx: fr.tx,
          tz: fr.tz,
          nx: fr.nx,
          nz: fr.nz,
          distM: d,
          terrY: fr.terrY,
          mode: fr.mode
        });
      }
    }

    return {
      samples,
      isUrban: Boolean(opts.isUrban),
      isTram: Boolean(opts.isTram),
      isTurnout: opts.isTurnout !== false,
      electrified: opts.electrified !== false,
      railYOffset: opts.railYOffset ?? (opts.isUrban ? 0.0219 : 0.0221),
      deckYOffset: opts.deckYOffset ?? (opts.isUrban ? 0.0172 : 0.0195)
    };
  }

  _populateIntercityCatenaryAndSignals(line, passingZones, lineTrussRanges, flags) {
    const stakes = line.stakes;
    const totalM = stakes[stakes.length - 1].distM;
    if (totalM < 250) return;

    const tc = line.trackSpec.trackCount;
    const zones = passingZones || [];
    const sidings = line.passingSidings || [];

    // 1. Overhead Catenary Lattice Portals (トラス門型架線柱) & Single-Track Cantilever Masts (片持ち架線柱) every 50m
    for (let d = 24; d <= totalM - 24; d += 50) {
      const fc = this._sampleTrackFrame(stakes, d, 0, 'auto', lineTrussRanges);
      if (!fc || fc.mode === 'tunnel' || fc.mode === 'truss_open') continue;
      if (this._isInsideStationShed(fc.wx, fc.wz, 6.5)) continue;

      if (tc === 4) {
        let env = 1.5;
        if (flags.taperQuadOuterA && d < THROAT_XOVER_END_M) {
          if (d <= THROAT_XOVER_START_M) env = 0.5;
          else {
            const u = (d - THROAT_XOVER_START_M) / (THROAT_XOVER_END_M - THROAT_XOVER_START_M);
            env = 0.5 + 1.0 * (u * u * (3 - 2 * u));
          }
        } else if (flags.taperQuadOuterB && totalM - d < THROAT_XOVER_END_M) {
          const dEnd = totalM - d;
          if (dEnd <= THROAT_XOVER_START_M) env = 0.5;
          else {
            const u = (dEnd - THROAT_XOVER_START_M) / (THROAT_XOVER_END_M - THROAT_XOVER_START_M);
            env = 0.5 + 1.0 * (u * u * (3 - 2 * u));
          }
        }
        const activeLanes = env < 0.72 ? [-0.5, 0.5] : [-env, -0.5, 0.5, +env];
        this._trackDetailSystem.addCatenarySupport3D({
          fc,
          minLane: -env,
          maxLane: +env,
          activeLanes,
          physSpacing: REAL_TRACK_SPACING,
          railYOffset: 0.0221,
          extraMastClearU: 0.0215
        });
      } else if (tc === 2) {
        let hitZone = null;
        let hitDz = Infinity;
        for (let zi = 0; zi < zones.length; zi++) {
          const dz = Math.abs(d - zones[zi].distM);
          if (dz < PASSING_TURNOUT_HALF_M + 4 && dz < hitDz) {
            hitDz = dz;
            hitZone = zones[zi];
          }
        }

        if (hitZone) {
          if (hitDz < 58) {
            // Clear of central platform canopy roofs & enclosed overpass footbridges
            continue;
          } else if (hitDz <= PASSING_PLAT_HALF_M + 6) {
            // Straddle cleanly behind outer edges of both side platforms
            this._trackDetailSystem.addCatenarySupport3D({
              fc,
              minLane: -2.62,
              maxLane: +2.62,
              activeLanes: [-1.5, -0.5, 0.5, 1.5],
              physSpacing: REAL_TRACK_SPACING,
              railYOffset: 0.0221,
              extraMastClearU: 0.018
            });
          } else {
            // Progressively widening 2->4 track throat lattice gantry (matches A-Train 9 Screenshot 2!)
            const u = Math.min(1, Math.max(0, (hitDz - PASSING_PLAT_HALF_M) / (PASSING_TURNOUT_HALF_M - PASSING_PLAT_HALF_M)));
            const env = 1.5 - 1.0 * (u * u * (3 - 2 * u));
            const activeLanes = env > 0.82 ? [-env, -0.5, 0.5, +env] : [-0.5, 0.5];
            this._trackDetailSystem.addCatenarySupport3D({
              fc,
              minLane: -env,
              maxLane: +env,
              activeLanes,
              physSpacing: REAL_TRACK_SPACING,
              railYOffset: 0.0221,
              extraMastClearU: 0.022
            });
          }
        } else {
          this._trackDetailSystem.addCatenarySupport3D({
            fc,
            minLane: -0.5,
            maxLane: +0.5,
            activeLanes: [-0.5, +0.5],
            physSpacing: REAL_TRACK_SPACING,
            railYOffset: 0.0221,
            extraMastClearU: 0.0215
          });
        }
      } else {
        // Single-track line (tc === 1): widens into 2-track lattice portals at station loops & passing sidings,
        // and uses single-track cantilever poles (片持ち架線柱) on open single track!
        let minL = 0;
        let maxL = 0;
        let activeLanes = [0];
        const distSt = Math.min(d, totalM - d);
        if (flags.hasSingleStationLoops && distSt < SINGLE_TURNOUT_END_M) {
          const u = Math.max(0, (distSt - SINGLE_PLAT_END_M) / (SINGLE_TURNOUT_END_M - SINGLE_PLAT_END_M));
          const env = distSt <= SINGLE_PLAT_END_M ? 0.5 : 0.5 * (1 - u * u * (3 - 2 * u));
          if (env > 0.14) {
            minL = -env;
            maxL = +env;
            activeLanes = [-env, +env];
          }
        } else {
          for (let si = 0; si < sidings.length; si++) {
            const sM = Number.isFinite(sidings[si].distM) ? sidings[si].distM : sidings[si].distKm * 1000;
            const diff = Math.abs(d - sM);
            if (diff < SIDING_HALF_LEN_M * 0.90) {
              const t = (d - (sM - SIDING_HALF_LEN_M)) / (SIDING_HALF_LEN_M * 2);
              const laneSid = 1.15 * Math.min(1, Math.sin(Math.max(0, Math.min(1, t)) * Math.PI) * 1.65);
              if (laneSid > 0.22) {
                minL = 0;
                maxL = laneSid;
                activeLanes = [0, laneSid];
              }
              break;
            }
          }
        }

        this._trackDetailSystem.addCatenarySupport3D({
          fc,
          minLane: minL,
          maxLane: maxL,
          activeLanes,
          physSpacing: REAL_TRACK_SPACING,
          railYOffset: 0.0221,
          extraMastClearU: 0.021,
          poleSide: 1
        });
      }
    }

    // 2. Wayside 3-Aspect Color-Light Railway Signals (3灯式色灯信号機) + Relay Boxes + ATS Transponders
    const placeSignal = (dSig, trackLane, travelDir, aspect = 'green') => {
      if (dSig < 20 || dSig > totalM - 20) return;
      const fc = this._sampleTrackFrame(stakes, dSig, 0, 'auto', lineTrussRanges);
      if (!fc || fc.mode === 'tunnel' || fc.mode === 'truss_open') return;
      if (this._isInsideStationShed(fc.wx, fc.wz, 5.5)) return;
      this._trackDetailSystem.addWaysideSignal3D({
        fc,
        trackLane,
        signalSideOffsetU: -0.0218,
        physSpacing: REAL_TRACK_SPACING,
        railYOffset: 0.0221,
        travelDir,
        aspect
      });
    };

    const outLanePos = tc === 4 ? -1.5 : tc === 2 ? -0.5 : 0.0;
    const outLaneNeg = tc === 4 ? +1.5 : tc === 2 ? +0.5 : 0.0;

    // Station throat departure & home signals
    if (totalM > 900) {
      const dDepA = tc === 1 ? SINGLE_PLAT_END_M - 12 : THROAT_XOVER_START_M - 16;
      const dHomeA = tc === 1 ? SINGLE_TURNOUT_END_M + 18 : THROAT_XOVER_END_M + 18;
      placeSignal(dDepA, tc === 1 ? -0.5 : outLanePos, +1, 'green');
      placeSignal(dHomeA, outLaneNeg, -1, 'amber');

      placeSignal(totalM - dDepA, tc === 1 ? +0.5 : outLaneNeg, -1, 'green');
      placeSignal(totalM - dHomeA, outLanePos, +1, 'amber');
    }

    // 4-track passing-loop home & starter signals (right before diverging switch toes & platform exits!)
    for (let zi = 0; zi < zones.length; zi++) {
      const z = zones[zi];
      if (z.kind === 'mid') {
        placeSignal(z.distM - PASSING_TURNOUT_HALF_M - 16, -0.5, +1, zi % 2 === 0 ? 'green' : 'amber');
        placeSignal(z.distM + PASSING_TURNOUT_HALF_M + 16, +0.5, -1, 'green');
        placeSignal(z.distM + PASSING_PLAT_HALF_M - 10, -1.5, +1, 'amber');
        placeSignal(z.distM - PASSING_PLAT_HALF_M + 10, +1.5, -1, 'red');
      }
    }

    // Single-track passing siding exit signals
    for (let si = 0; si < sidings.length; si++) {
      const sM = Number.isFinite(sidings[si].distM) ? sidings[si].distM : sidings[si].distKm * 1000;
      placeSignal(sM + 135, 0.0, +1, 'green');
      placeSignal(sM - 135, +1.10, -1, 'amber');
    }

    // Automatic intermediate block signals (閉塞信号機) every ~1.4 km clear of station throats
    for (let d = 1150; d <= totalM - 1150; d += 1400) {
      const nearZone = zones.some(z => Math.abs(d - z.distM) < PASSING_TURNOUT_HALF_M + 140);
      if (nearZone) continue;
      placeSignal(d, outLanePos, +1, 'green');
      if (tc >= 2) {
        placeSignal(d + 24, outLaneNeg, -1, 'green');
      }
    }
  }

  _build3DIntercityRailways(lines, allPiers, allPortals, netChunkMap) {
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

    this._buildDeadEndStationPlatformStubs3D(throatStats, allPiers);

    for (const line of lines) {
      const group = new THREE.Group();
      const dimmableMaterials = [];
      const progressiveGeometries = [];
      const lineTrackPaths = [];
      const lineTrussRanges = [];

      const stakes = line.stakes;
      const totalM = stakes[stakes.length - 1].distM;
      const flatZones = [
        { startM: 0, endM: 135 },
        { startM: Math.max(0, totalM - 135), endM: totalM }
      ];
      if (Array.isArray(line.commuterStops)) {
        for (const cs of line.commuterStops) {
          if (cs && Number.isFinite(cs.distM)) {
            flatZones.push({ startM: Math.max(0, cs.distM - 135), endM: Math.min(totalM, cs.distM + 135) });
          }
        }
      }
      this._precomputeSmoothStakeY(stakes, 'auto', flatZones);
      const trackCount = line.trackSpec.trackCount;
      const laneIndices =
        trackCount === 4 ? [-1.5, -0.5, 0.5, 1.5] :
        trackCount === 2 ? [-0.5, 0.5] :
        [0.0];
      const minLane = trackCount === 1 ? -0.5 : laneIndices[0];
      const maxLane = trackCount === 1 ? 0.5 : laneIndices[laneIndices.length - 1];

      const statA = throatStats.get(line.fromStation.id);
      const oppTcA = line.throatSignA >= 0 ? statA.negMaxTc : statA.posMaxTc;
      const sameTcA = line.throatSignA >= 0 ? statA.posMaxTc : statA.negMaxTc;
      const taperQuadOuterA = trackCount === 4 && oppTcA === 1 && sameTcA === 4 && totalM > 1100;

      const statB = throatStats.get(line.toStation.id);
      const oppTcB = line.throatSignB >= 0 ? statB.negMaxTc : statB.posMaxTc;
      const sameTcB = line.throatSignB >= 0 ? statB.posMaxTc : statB.negMaxTc;
      const taperQuadOuterB = trackCount === 4 && oppTcB === 1 && sameTcB === 4 && totalM > 1100;

      const hasSingleStationLoops = trackCount === 1 && totalM > 800;

      const haloGeo = this._createZoomRibbonGeometry3D(stakes, 0, stakes.length - 1, minLane, maxLane, 0.012);
      const haloMat = this._createZoomRibbonMaterial({
        colorHex: 0xffc107,
        opacity: 0.68,
        physHalfW: 0.068,
        pxHalfW: 4.6,
        depthTest: false
      });
      const highlightMesh = new THREE.Mesh(haloGeo, haloMat);
      highlightMesh.visible = false;
      highlightMesh.renderOrder = 14;
      group.add(highlightMesh);

      const deckHalfW = trackCount === 4 ? 0.115 : trackCount === 2 ? 0.064 : 0.040;
      const trussExcludeRanges = [
        { d0: 0, d1: 385 },
        { d0: Math.max(0, totalM - 385), d1: totalM }
      ];
      if (trackCount === 2) {
        const preZones = computeLinePassingZones(line, lines);
        for (let zi = 0; zi < preZones.length; zi++) {
          const pz = preZones[zi];
          trussExcludeRanges.push({
            d0: pz.distM - PASSING_TURNOUT_HALF_M - 15,
            d1: pz.distM + PASSING_TURNOUT_HALF_M + 15
          });
        }
      }
      if (Array.isArray(line.passingSidings)) {
        for (const sid of line.passingSidings) {
          const sM = Number.isFinite(sid.distM) ? sid.distM : (sid.distKm || 0) * 1000;
          trussExcludeRanges.push({
            d0: sM - SIDING_HALF_LEN_M - 15,
            d1: sM + SIDING_HALF_LEN_M + 15
          });
        }
      }

      for (const seg of line.segments) {
        const i0 = seg.startIndex;
        const i1 = seg.endIndex;
        if (i1 <= i0) continue;

        const stakeStartRatio = i0 / Math.max(1, stakes.length - 1);
        const stakeEndRatio = i1 / Math.max(1, stakes.length - 1);

        if (seg.type === 'tunnel') {
          for (let ti = 0; ti < laneIndices.length; ti++) {
            const lane = laneIndices[ti];
            const tunnelGeo = this._createZoomRibbonGeometry3D(stakes, i0, i1, lane, lane, 0.022, {
              dashed: true,
              elevMode: 'tunnel'
            });
            const tunnelMat = this._createZoomRibbonMaterial({
              colorHex: line.trackSpec.colorHex,
              opacity: 0.36,
              physHalfW: REAL_RAIL_HALF_W,
              pxHalfW: SCREEN_RAIL_HALF_W_PX,
              depthTest: false
            });
            dimmableMaterials.push(tunnelMat);
            const tunnelMesh = new THREE.Mesh(tunnelGeo, tunnelMat);
            tunnelMesh.renderOrder = 19;
            group.add(tunnelMesh);
            progressiveGeometries.push({ geo: tunnelGeo, startR: stakeStartRatio, endR: stakeEndRatio });
          }

          // Underground swept tunnel bore placed in `tunnelBoreGroup` (culled whenever camera is in aerial/overview!)
          const tunnelLenM = Math.max(10, stakes[i1].distM - stakes[i0].distM);
          const boreStart = Math.max(0, i0 - 1);
          const boreEnd = Math.min(stakes.length - 1, i1 + 1);
          const borePts = [];
          const stepIdx = Math.max(1, Math.floor((boreEnd - boreStart) / 160));
          for (let bi = boreStart; bi <= boreEnd; bi += stepIdx) {
            const bs = stakes[bi];
            borePts.push(new THREE.Vector3(bs.x * WORLD_SCALE, this._stake3DY(bs, 0.014), bs.z * WORLD_SCALE));
          }
          if ((boreEnd - boreStart) % stepIdx !== 0) {
            const bs = stakes[boreEnd];
            borePts.push(new THREE.Vector3(bs.x * WORLD_SCALE, this._stake3DY(bs, 0.014), bs.z * WORLD_SCALE));
          }
          if (borePts.length >= 2) {
            if (!this._tunnelMaterials) this._tunnelMaterials = createTunnelMaterials();
            const boreGroup = buildTunnelBoreFromPoints({
              points: borePts,
              lengthM: tunnelLenM,
              trackCount,
              materials: this._tunnelMaterials,
              worldScale: WORLD_SCALE,
              elevScale: ELEV_SCALE,
              detail: tunnelLenM >= 160 ? 'full' : 'shell'
            });
            this.tunnelBoreGroup.add(boreGroup);
          }

          if (i0 > 0) {
            const pA = stakes[boreStart];
            allPortals.push({
              ux: pA.x * WORLD_SCALE,
              uy: this._stake3DY(pA, 0.014),
              uz: pA.z * WORLD_SCALE,
              angle: Math.atan2(pA.tx, pA.tz),
              trackCount,
              lengthM: tunnelLenM
            });
          }
          if (i1 < stakes.length - 1) {
            const pB = stakes[boreEnd];
            allPortals.push({
              ux: pB.x * WORLD_SCALE,
              uy: this._stake3DY(pB, 0.014),
              uz: pB.z * WORLD_SCALE,
              angle: Math.atan2(-pB.tx, -pB.tz),
              trackCount,
              lengthM: tunnelLenM
            });
          }
        } else {
          const isBridge = seg.type === 'bridge';
          const elevMode = isBridge ? 'viaduct' : 'auto';
          let segTrussSpans = [];
          let segViaductSpans = isBridge ? [{ i0, i1 }] : [];

          if (isBridge) {
            const split = partitionBridgeWaterSpans(stakes, i0, i1, this.terrain, trussExcludeRanges);
            segTrussSpans = split.trussSpans;
            segViaductSpans = split.viaductSpans;

            // 1. Overland Elevated Viaduct Spans -> Hard-edged Japanese PC Concrete Box-Girders
            for (const vs of segViaductSpans) {
              if (vs.i1 <= vs.i0) continue;
              const vStartR = vs.i0 / Math.max(1, stakes.length - 1);
              const vEndR = vs.i1 / Math.max(1, stakes.length - 1);
              const girder = this._build3DViaductGirderMesh(stakes, vs.i0, vs.i1, deckHalfW, 0.036, 'viaduct', 0xd7dde3, 0.0195);
              group.add(girder.mesh);
              progressiveGeometries.push({ geo: girder.geo, startR: vStartR, endR: vEndR });

              let lastPierDistM = -Infinity;
              for (let pi = vs.i0 + 1; pi < vs.i1; pi++) {
                const ps = stakes[pi];
                if (ps.distM - lastPierDistM < 130) continue;
                lastPierDistM = ps.distM;
                const ux = ps.x * WORLD_SCALE;
                const uz = ps.z * WORLD_SCALE;
                const yTop = this._stake3DY(ps, 0.0195, 'viaduct') - 0.032;
                const yBot = this._sampleTerrainMeshY(ux, uz) - 0.05;
                if (yTop - yBot > 0.035) {
                  allPiers.push({
                    ux,
                    uz,
                    yTop,
                    yBot,
                    angle: Math.atan2(ps.tx, ps.tz),
                    w: deckHalfW * 1.35,
                    d: 0.044,
                    lineId: line.id
                  });
                }
              }
            }

            // 2. River & Sea Bay Water Spans -> Verdigris/Teal Steel Warren Through-Truss Bridges (開床式明橋面)!
            for (const ts of segTrussSpans) {
              if (ts.i1 <= ts.i0) continue;
              const d0 = stakes[ts.i0].distM ?? 0;
              const d1 = stakes[ts.i1].distM ?? d0;
              lineTrussRanges.push({ i0: ts.i0, i1: ts.i1, d0, d1 });

              const builtTruss = buildWarrenTrussBridgeGeometry({
                stakes,
                i0: ts.i0,
                i1: ts.i1,
                laneIndices,
                physSpacing: REAL_TRACK_SPACING,
                railYOffset: 0.0221,
                worldScale: WORLD_SCALE,
                sampleStakeYFn: (s, yOff) => this._stake3DY(s, yOff, 'viaduct'),
                sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
                lineId: line.id
              });
              if (builtTruss) {
                const trussMesh = new THREE.Mesh(builtTruss.geo, this._trussMat);
                trussMesh.userData.sharedMaterials = true;
                trussMesh.renderOrder = 18;
                group.add(trussMesh);
                progressiveGeometries.push({
                  geo: builtTruss.geo,
                  startR: ts.i0 / Math.max(1, stakes.length - 1),
                  endR: ts.i1 / Math.max(1, stakes.length - 1)
                });
                if (builtTruss.piers.length > 0) {
                  allPiers.push(...builtTruss.piers);
                }
              }
            }
          }

          const s0 = hasSingleStationLoops ? Math.max(i0, 4) : i0;
          const s1 = hasSingleStationLoops ? Math.min(i1, stakes.length - 5) : i1;

          if (s1 > s0) {
            const bedMinL = trackCount === 1 ? 0.0 : laneIndices[0];
            const bedMaxL = trackCount === 1 ? 0.0 : laneIndices[laneIndices.length - 1];
            const b0 = trackCount === 4 && taperQuadOuterA ? Math.max(s0, 5) : s0;
            const b1 = trackCount === 4 && taperQuadOuterB ? Math.min(s1, stakes.length - 6) : s1;

            // Macro-only (> 3.5 km) corridor casing & bed sheets; close-up uses real 3D trapezoidal ballast / PC slabs!
            if (b1 > b0) {
              const outerCaseGeo = this._createZoomRibbonGeometry3D(stakes, b0, b1, bedMinL, bedMaxL, 0.0200, { elevMode });
              const outerCaseMat = this._createZoomRibbonMaterial({
                colorHex: isBridge ? 0xcad0d6 : 0xada79c,
                opacity: isBridge ? 0.96 : 0.85,
                physHalfW: 0.024,
                pxHalfW: 1.75,
                macroOnly: true,
                depthWrite: true,
                polygonOffsetFactor: -2
              });
              dimmableMaterials.push(outerCaseMat);
              const outerCaseMesh = new THREE.Mesh(outerCaseGeo, outerCaseMat);
              outerCaseMesh.renderOrder = 15;
              group.add(outerCaseMesh);
              progressiveGeometries.push({ geo: outerCaseGeo, startR: stakeStartRatio, endR: stakeEndRatio });

              const bedGeo = this._createZoomRibbonGeometry3D(stakes, b0, b1, bedMinL, bedMaxL, 0.0204, { elevMode });
              const bedMat = this._createZoomRibbonMaterial({
                colorHex: isBridge ? 0xe5e9ed : 0xdcd7ce,
                opacity: 0.99,
                physHalfW: 0.019,
                pxHalfW: 1.36,
                macroOnly: true,
                depthWrite: true,
                polygonOffsetFactor: -3
              });
              dimmableMaterials.push(bedMat);
              const bedMesh = new THREE.Mesh(bedGeo, bedMat);
              bedMesh.renderOrder = 16;
              group.add(bedMesh);
              progressiveGeometries.push({ geo: bedGeo, startR: stakeStartRatio, endR: stakeEndRatio });
            }

            for (let ti = 0; ti < laneIndices.length; ti++) {
              const lane = laneIndices[ti];
              const isOuterQuad = trackCount === 4 && Math.abs(lane) > 1.0;
              const r0 = isOuterQuad && taperQuadOuterA ? Math.max(s0, 5) : s0;
              const r1 = isOuterQuad && taperQuadOuterB ? Math.min(s1, stakes.length - 6) : s1;
              if (r1 <= r0) continue;

              const isInnerExpress = trackCount === 4 && (ti === 1 || ti === 2);
              const trackColorHex = isInnerExpress ? 0xd93829 : line.trackSpec.colorHex;

              // Emit per-track ZOOM_RIBBON sleeper/macro ribbons (marking truss spans openDeck so water shows between ties!)
              const subSpans = isBridge && segTrussSpans.length > 0
                ? [
                    ...segViaductSpans.map(sp => ({ a: Math.max(r0, sp.i0), b: Math.min(r1, sp.i1), openDeck: false })),
                    ...segTrussSpans.map(sp => ({ a: Math.max(r0, sp.i0), b: Math.min(r1, sp.i1), openDeck: true }))
                  ]
                : [{ a: r0, b: r1, openDeck: false }];

              for (const sp of subSpans) {
                if (sp.b <= sp.a) continue;
                const tGeo = this._createZoomRibbonGeometry3D(stakes, sp.a, sp.b, lane, lane, 0.02068, { elevMode });
                const tMat = this._createZoomRibbonMaterial({
                  colorHex: trackColorHex,
                  opacity: 0.99,
                  physHalfW: REAL_RAIL_HALF_W,
                  pxHalfW: SCREEN_RAIL_HALF_W_PX,
                  trackStyle: true,
                  openDeck: sp.openDeck,
                  depthWrite: true,
                  polygonOffsetFactor: 0
                });
                dimmableMaterials.push(tMat);
                const tMesh = new THREE.Mesh(tGeo, tMat);
                tMesh.renderOrder = 20;
                group.add(tMesh);
                progressiveGeometries.push({
                  geo: tGeo,
                  startR: sp.a / Math.max(1, stakes.length - 1),
                  endR: sp.b / Math.max(1, stakes.length - 1)
                });
              }

              // Register physical 3D TrackPath for 3D Trapezoidal Ballast / PC Slab + 3D Steel Rails + Catenary Wires!
              const tPath = this._buildTrackPathFromStakes(stakes, r0, r1, lane, REAL_TRACK_SPACING, {
                elevMode,
                trussRanges: lineTrussRanges,
                railYOffset: 0.0221,
                deckYOffset: 0.0195
              });
              if (tPath) {
                lineTrackPaths.push(tPath);
                this._trackDetailSystem.addTrackPath3D(tPath);
              }
            }
          }
        }
      }

      this._addStationThroatTurnouts3D(
        group,
        line,
        { hasSingleStationLoops, taperQuadOuterA, taperQuadOuterB },
        dimmableMaterials,
        progressiveGeometries,
        lineTrackPaths,
        lineTrussRanges
      );

      let passingZones = [];
      if (trackCount === 2) {
        passingZones = this._addDoubleTrackPassingStations3D(
          group,
          line,
          lines,
          dimmableMaterials,
          progressiveGeometries,
          netChunkMap,
          lineTrackPaths,
          lineTrussRanges
        ) || [];
      }

      for (const siding of line.passingSidings) {
        this._addPassingSiding3D(group, line, siding, dimmableMaterials, lineTrackPaths, lineTrussRanges);
      }

      // Build merged 3D Crushed-Stone Ballast Embankments & Viaduct PC Slab Pads for this entire corridor!
      const bed3DGeo = build3DTrackBedGeometry(lineTrackPaths);
      if (bed3DGeo) {
        const bed3DMesh = new THREE.Mesh(bed3DGeo, this._trackBedMat);
        bed3DMesh.userData.sharedMaterials = true;
        bed3DMesh.renderOrder = 17;
        group.add(bed3DMesh);
        progressiveGeometries.push({ geo: bed3DGeo, startR: 0.0, endR: 1.0 });
      }

      // Populate A-Train 9 Overhead Lattice Catenary Portals / Cantilevers & 3-Aspect Wayside Signals!
      this._populateIntercityCatenaryAndSignals(
        line,
        passingZones,
        lineTrussRanges,
        { hasSingleStationLoops, taperQuadOuterA, taperQuadOuterB }
      );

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
        const mx = midStake.x * WORLD_SCALE;
        const mz = midStake.z * WORLD_SCALE;
        const my = Math.max(this.elevToY(midStake.designY), this._sampleTerrainMeshY(mx, mz)) + 0.25;
        this.labelElements.push({
          el: badge,
          type: 'line',
          priority: 90,
          approxW: 84,
          approxH: 20,
          lineId: line.id,
          x: mx,
          y: my,
          z: mz,
          _vis: true,
          _qx: NaN,
          _qy: NaN,
          _sel: false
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

  _buildDeadEndStationPlatformStubs3D(throatStats, allPiers = null) {
    for (const info of throatStats.values()) {
      const hasPos = info.posMaxTc > 0;
      const hasNeg = info.negMaxTc > 0;
      if (hasPos === hasNeg) continue;

      const st = info.st;
      const stubSign = hasPos ? -1 : 1;
      const dx = (st.axisDirX ?? 0) * stubSign;
      const dz = (st.axisDirZ ?? 1) * stubSign;
      const stubLenM = st.tier === '特等枢纽' ? 165 : st.tier === '一等干线站' ? 140 : 112;
      const baseDesignY = Number.isFinite(st.intercityDesignY)
        ? st.intercityDesignY
        : Math.max(4.0, st.elevation + 1.6);
      const isElev = baseDesignY - st.elevation >= 3.6;
      const stubStruct = isElev ? 'bridge' : 'ground';
      const elevMode = isElev ? 'viaduct' : 'auto';

      const stubStakes = [
        { x: st.x, z: st.z, distM: 0, designY: baseDesignY, struct: stubStruct, tx: dx, tz: dz },
        {
          x: st.x + dx * (stubLenM * 0.5),
          z: st.z + dz * (stubLenM * 0.5),
          distM: stubLenM * 0.5,
          designY: baseDesignY,
          struct: stubStruct,
          tx: dx,
          tz: dz
        },
        {
          x: st.x + dx * stubLenM,
          z: st.z + dz * stubLenM,
          distM: stubLenM,
          designY: baseDesignY,
          struct: stubStruct,
          tx: dx,
          tz: dz
        }
      ];
      this._precomputeSmoothStakeY(stubStakes, elevMode, [{ startM: 0, endM: stubLenM }]);

      const lanes = info.maxTc === 4 ? [-1.5, -0.5, 0.5, 1.5] : [-0.5, 0.5];
      const minL = lanes[0];
      const maxL = lanes[lanes.length - 1];
      const stubGroup = new THREE.Group();
      const stubPaths = [];

      if (isElev) {
        const deckHalfW = info.maxTc === 4 ? 0.115 : 0.064;
        const girder = this._build3DViaductGirderMesh(stubStakes, 0, 2, deckHalfW, 0.036, 'viaduct', 0xd7dde3, 0.0195);
        stubGroup.add(girder.mesh);
        if (allPiers) {
          for (const ps of [stubStakes[1], stubStakes[2]]) {
            const ux = ps.x * WORLD_SCALE;
            const uz = ps.z * WORLD_SCALE;
            const yTop = this._stake3DY(ps, 0.0195, 'viaduct') - 0.032;
            const yBot = this._sampleTerrainMeshY(ux, uz) - 0.05;
            if (yTop - yBot > 0.035) {
              allPiers.push({
                ux,
                uz,
                yTop,
                yBot,
                angle: Math.atan2(ps.tx, ps.tz),
                w: deckHalfW * 1.35,
                d: 0.044
              });
            }
          }
        }
      }

      const caseGeo = this._createZoomRibbonGeometry3D(stubStakes, 0, 2, minL, maxL, 0.0200, { elevMode });
      const caseMat = this._createZoomRibbonMaterial({
        colorHex: isElev ? 0xcad0d6 : 0xada79c,
        opacity: isElev ? 0.96 : 0.85,
        physHalfW: 0.024,
        pxHalfW: 1.75,
        macroOnly: true,
        depthWrite: true,
        polygonOffsetFactor: -2
      });
      stubGroup.add(new THREE.Mesh(caseGeo, caseMat));

      const bedGeo = this._createZoomRibbonGeometry3D(stubStakes, 0, 2, minL, maxL, 0.0204, { elevMode });
      const bedMat = this._createZoomRibbonMaterial({
        colorHex: isElev ? 0xe5e9ed : 0xdcd7ce,
        opacity: 0.99,
        physHalfW: 0.019,
        pxHalfW: 1.36,
        macroOnly: true,
        depthWrite: true,
        polygonOffsetFactor: -3
      });
      stubGroup.add(new THREE.Mesh(bedGeo, bedMat));

      for (let ti = 0; ti < lanes.length; ti++) {
        const lane = lanes[ti];
        const isInnerExpress = info.maxTc === 4 && (ti === 1 || ti === 2);
        const rGeo = this._createZoomRibbonGeometry3D(stubStakes, 0, 2, lane, lane, 0.02068, { elevMode });
        const rMat = this._createZoomRibbonMaterial({
          colorHex: isInnerExpress ? 0xd93829 : info.colorHex,
          opacity: 0.99,
          physHalfW: REAL_RAIL_HALF_W,
          pxHalfW: SCREEN_RAIL_HALF_W_PX,
          trackStyle: true,
          depthWrite: true,
          polygonOffsetFactor: 0
        });
        const rMesh = new THREE.Mesh(rGeo, rMat);
        rMesh.renderOrder = 20;
        stubGroup.add(rMesh);

        const tPath = this._buildTrackPathFromStakes(stubStakes, 0, 2, lane, REAL_TRACK_SPACING, {
          elevMode,
          railYOffset: 0.0221,
          deckYOffset: 0.0195
        });
        if (tPath) {
          stubPaths.push(tPath);
          this._trackDetailSystem.addTrackPath3D(tPath);
        }
      }

      const stubBedGeo = build3DTrackBedGeometry(stubPaths);
      if (stubBedGeo) {
        const stubBedMesh = new THREE.Mesh(stubBedGeo, this._trackBedMat);
        stubBedMesh.userData.sharedMaterials = true;
        stubBedMesh.renderOrder = 17;
        stubGroup.add(stubBedMesh);
      }

      // Japanese Yellow-Tactile-Line Side Platforms along terminal stub tracks
      const outerPlatLane = info.maxTc === 4 ? 2.48 : 1.48;
      for (const side of [-1, 1]) {
        const latOff = side * outerPlatLane * REAL_TRACK_SPACING;
        const platSamples = stubStakes.map(ps => ({
          ...ps,
          x: ps.x + (-ps.tz * latOff) / WORLD_SCALE,
          z: ps.z + (ps.tx * latOff) / WORLD_SCALE
        }));
        const platGeo = buildJapanesePlatformGeometry({
          samples: platSamples,
          halfW: 0.021,
          deckThick: 0.034,
          yTopFn: s => this._stake3DY(s, 0.0312, elevMode),
          yBotFn: (s, ux, uz, yTop) => isElev ? yTop - 0.014 : Math.min(yTop - 0.028, this._sampleTerrainMeshY(ux, uz) - 0.02),
          worldScale: WORLD_SCALE,
          trackSide: -side
        });
        if (platGeo) {
          const platMesh = new THREE.Mesh(platGeo, this._jpPlatformMat);
          platMesh.userData.sharedMaterials = true;
          stubGroup.add(platMesh);
        }
      }

      const endStakes = [
        { x: st.x + dx * (stubLenM - 5), z: st.z + dz * (stubLenM - 5), distM: 0, designY: baseDesignY, renderY: stubStakes[2].renderY, struct: stubStruct, tx: dx, tz: dz },
        { x: st.x + dx * (stubLenM + 2), z: st.z + dz * (stubLenM + 2), distM: 7, designY: baseDesignY, renderY: stubStakes[2].renderY, struct: stubStruct, tx: dx, tz: dz }
      ];
      const stopGeo = this._createZoomRibbonGeometry3D(endStakes, 0, 1, minL - 0.15, maxL + 0.15, 0.0255, { elevMode });
      const stopMat = this._createZoomRibbonMaterial({
        colorHex: 0x1e2933,
        opacity: 0.96,
        physHalfW: 0.016,
        pxHalfW: 1.22,
        depthWrite: true,
        polygonOffsetFactor: -5
      });
      stubGroup.add(new THREE.Mesh(stopGeo, stopMat));

      this.railwayGroup.add(stubGroup);
    }
  }

  _addStationThroatTurnouts3D(
    group,
    line,
    flags,
    dimmableMaterials,
    progressiveGeometries,
    lineTrackPaths = [],
    lineTrussRanges = []
  ) {
    const stakes = line.stakes;
    const totalM = stakes[stakes.length - 1].distM;
    if (totalM < 800) return;

    const tc = line.trackSpec.trackCount;
    const baseHex = line.trackSpec.colorHex;
    const sampleCenterFn = d => this._sampleTrackFrame(stakes, d, 0, 'auto', lineTrussRanges);
    const overlapsTruss = (dA, dB) => {
      const lo = Math.min(dA, dB);
      const hi = Math.max(dA, dB);
      return lineTrussRanges.some(tr => Math.max(lo, tr.d0 + 1.5) < Math.min(hi, tr.d1 - 1.5));
    };

    const addCurvedSpan = (d0, d1, laneFnLeft, laneFnRight, yLayerOffset, matOpts, renderOrder, steps = 16) => {
      const dMin = Math.min(d0, d1);
      const dMax = Math.max(d0, d1);
      if (dMax - dMin < 4) return;
      const forward = d0 <= d1;

      const positions = [];
      const normals = [];
      const laneEdges = [];
      const dists = [];
      const indices = [];

      for (let k = 0; k <= steps; k++) {
        const uFwd = k / steps;
        const d = dMin + (dMax - dMin) * uFwd;
        const uOrig = forward ? uFwd : 1.0 - uFwd;
        const s = this.trainSim.sampleStake(stakes, d);
        const tLen = Math.hypot(s.tx, s.tz) || 1;
        const nx = -s.tz / tLen;
        const nz = s.tx / tLen;
        const cx = s.x * WORLD_SCALE;
        const cz = s.z * WORLD_SCALE;
        const cy = this._stake3DY(s, yLayerOffset);

        const lLeft = laneFnLeft(uOrig, d);
        const lRight = laneFnRight(uOrig, d);

        positions.push(cx, cy, cz, cx, cy, cz);
        normals.push(nx, nz, nx, nz);
        laneEdges.push(lLeft, -1.0, lRight, +1.0);
        dists.push(d, d);

        if (k < steps) {
          const b = k * 2;
          indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('aNormal2D', new THREE.Float32BufferAttribute(normals, 2));
      geo.setAttribute('aLaneEdge', new THREE.Float32BufferAttribute(laneEdges, 2));
      geo.setAttribute('aDistM', new THREE.Float32BufferAttribute(dists, 1));
      geo.setIndex(indices);
      geo.userData = { totalIndices: indices.length };

      const mat = this._createZoomRibbonMaterial(matOpts);
      dimmableMaterials.push(mat);

      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = renderOrder;
      group.add(mesh);

      const startR = dMin / totalM;
      const endR = dMax / totalM;
      progressiveGeometries.push({ geo, startR, endR });
    };

    const addSingleTurnoutRail = (dStart, laneStart, dEnd, laneEnd, colorHex, opts = {}) => {
      const isTurnout = Math.abs(laneEnd - laneStart) > 0.15;
      const dMin = Math.min(dStart, dEnd);
      const dMax = Math.max(dStart, dEnd);
      const l0 = dStart <= dEnd ? laneStart : laneEnd;
      const l1 = dStart <= dEnd ? laneEnd : laneStart;
      const fnFwd = u => {
        const sm = u * u * (3 - 2 * u);
        return l0 + (l1 - l0) * sm;
      };

      addCurvedSpan(
        dMin,
        dMax,
        fnFwd,
        fnFwd,
        isTurnout ? 0.02076 : 0.02068,
        {
          colorHex,
          opacity: 0.99,
          physHalfW: REAL_RAIL_HALF_W,
          pxHalfW: SCREEN_RAIL_HALF_W_PX * 0.96,
          trackStyle: true,
          openDeck: overlapsTruss(dMin, dMax),
          depthWrite: true,
          polygonOffsetFactor: 0
        },
        20,
        isTurnout ? 20 : 14
      );

      const tPath = this._buildCurvedTrackPath(stakes, dMin, dMax, fnFwd, REAL_TRACK_SPACING, {
        steps: isTurnout ? 20 : 14,
        elevMode: opts.elevMode || 'auto',
        trussRanges: lineTrussRanges,
        isTurnout,
        railYOffset: 0.0221,
        deckYOffset: 0.0195
      });
      if (tPath) {
        lineTrackPaths.push(tPath);
        this._trackDetailSystem.addTrackPath3D(tPath);
      }

      if (isTurnout && opts.emitSwitchHardware !== false) {
        this._trackDetailSystem.addTurnoutHardware3D({
          sampleCenterFn,
          dStart,
          dEnd,
          laneStart,
          laneEnd,
          physSpacing: REAL_TRACK_SPACING,
          railYOffset: 0.0221
        });
      }
    };

    if (tc === 1 && flags.hasSingleStationLoops) {
      const buildSingleEnd = isStart => {
        const dPlat0 = isStart ? 0 : totalM;
        const dPlat1 = isStart ? SINGLE_PLAT_END_M : totalM - SINGLE_PLAT_END_M;
        const dTurn1 = isStart ? SINGLE_TURNOUT_END_M : totalM - SINGLE_TURNOUT_END_M;
        const dOuter = isStart
          ? Math.max(305, (stakes[4]?.distM ?? 305) + 4)
          : Math.min(totalM - 305, (stakes[stakes.length - 5]?.distM ?? (totalM - 305)) - 4);

        const envFn = (_, d) => {
          const distFromSt = isStart ? d : totalM - d;
          if (distFromSt <= SINGLE_PLAT_END_M) return 0.5;
          if (distFromSt >= SINGLE_TURNOUT_END_M) return 0.0;
          const u = (distFromSt - SINGLE_PLAT_END_M) / (SINGLE_TURNOUT_END_M - SINGLE_PLAT_END_M);
          return 0.5 * (1 - u * u * (3 - 2 * u));
        };

        const dMin = Math.min(dPlat0, dOuter);
        const dMax = Math.max(dPlat0, dOuter);

        const sEndCheck = this.trainSim.sampleStake(stakes, isStart ? 20 : totalM - 20);
        const isEndBridge = Boolean(sEndCheck && sEndCheck.struct === 'bridge');
        if (isEndBridge) {
          const deckSamples = [];
          for (let k = 0; k <= 8; k++) {
            deckSamples.push(this.trainSim.sampleStake(stakes, dMin + ((dMax - dMin) * k) / 8));
          }
          const widened = this._build3DViaductGirderMesh(deckSamples, 0, deckSamples.length - 1, 0.064, 0.036, 'viaduct', 0xd7dde3, 0.0195);
          group.add(widened.mesh);
          progressiveGeometries.push({ geo: widened.geo, startR: dMin / totalM, endR: dMax / totalM });
        }

        addCurvedSpan(
          dMin,
          dMax,
          (u, d) => -envFn(u, d),
          (u, d) => +envFn(u, d),
          0.0200,
          {
            colorHex: isEndBridge ? 0xcad0d6 : 0x8a8277,
            opacity: 0.85,
            physHalfW: 0.024,
            pxHalfW: 1.75,
            macroOnly: true,
            depthWrite: true,
            polygonOffsetFactor: -2
          },
          15
        );
        addCurvedSpan(
          dMin,
          dMax,
          (u, d) => -envFn(u, d),
          (u, d) => +envFn(u, d),
          0.0204,
          {
            colorHex: isEndBridge ? 0xe5e9ed : 0xfaf8f2,
            opacity: 0.97,
            physHalfW: 0.019,
            pxHalfW: 1.36,
            macroOnly: true,
            depthWrite: true,
            polygonOffsetFactor: -3
          },
          16
        );

        const pMin = Math.min(dPlat0, dPlat1);
        const pMax = Math.max(dPlat0, dPlat1);
        addSingleTurnoutRail(pMin, -0.5, pMax, -0.5, baseHex);
        addSingleTurnoutRail(pMin, +0.5, pMax, +0.5, baseHex);
        // Switch toe is at dTurn1 (lane 0.0) splitting toward dPlat1 (lanes -0.5 & +0.5)
        addSingleTurnoutRail(dTurn1, 0.0, dPlat1, -0.5, baseHex);
        addSingleTurnoutRail(dTurn1, 0.0, dPlat1, +0.5, baseHex);
        addSingleTurnoutRail(Math.min(dTurn1, dOuter), 0.0, Math.max(dTurn1, dOuter), 0.0, baseHex);
      };

      buildSingleEnd(true);
      buildSingleEnd(false);
    } else if (tc === 2) {
      const buildDoubleXover = (dA, dB) => {
        if (this.trainSim.sampleStake(stakes, (dA + dB) * 0.5).struct === 'tunnel') return;
        addSingleTurnoutRail(dA, -0.5, dB, +0.5, baseHex);
        addSingleTurnoutRail(dA, +0.5, dB, -0.5, baseHex);
      };
      buildDoubleXover(THROAT_XOVER_START_M, THROAT_XOVER_END_M);
      buildDoubleXover(totalM - THROAT_XOVER_END_M, totalM - THROAT_XOVER_START_M);
    } else if (tc === 4) {
      const buildQuadThroat = (isStart, taperOuter) => {
        const dIn = isStart ? THROAT_XOVER_START_M : totalM - THROAT_XOVER_START_M;
        const dOut = isStart ? THROAT_XOVER_END_M : totalM - THROAT_XOVER_END_M;
        const dMin = Math.min(dIn, dOut);
        const dMax = Math.max(dIn, dOut);

        if (taperOuter) {
          const trimStakeD = isStart
            ? Math.max(380, (stakes[5]?.distM ?? 380) + 2)
            : Math.min(totalM - 380, (stakes[stakes.length - 6]?.distM ?? (totalM - 380)) - 2);
          const dEdge0 = isStart ? 0 : trimStakeD;
          const dEdge1 = isStart ? trimStakeD : totalM;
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
            0.0198,
            {
              colorHex: 0x8a8277,
              opacity: 0.72,
              physHalfW: 0.024,
              pxHalfW: 1.75,
              macroOnly: true,
              depthWrite: true,
              polygonOffsetFactor: -2
            },
            15
          );
          addCurvedSpan(
            dEdge0,
            dEdge1,
            (u, d) => -quadEnv(u, d),
            (u, d) => +quadEnv(u, d),
            0.0202,
            {
              colorHex: 0xfaf8f2,
              opacity: 0.97,
              physHalfW: 0.019,
              pxHalfW: 1.36,
              macroOnly: true,
              depthWrite: true,
              polygonOffsetFactor: -3
            },
            16
          );
          const dTie0 = isStart ? THROAT_XOVER_END_M : trimStakeD;
          const dTie1 = isStart ? trimStakeD : totalM - THROAT_XOVER_END_M;
          addSingleTurnoutRail(dTie0, -1.5, dTie1, -1.5, baseHex);
          addSingleTurnoutRail(dTie0, +1.5, dTie1, +1.5, baseHex);
        }

        if (this.trainSim.sampleStake(stakes, (dMin + dMax) * 0.5).struct === 'tunnel') return;

        addSingleTurnoutRail(dIn, -0.5, dOut, +0.5, 0xd93829);
        addSingleTurnoutRail(dIn, +0.5, dOut, -0.5, 0xd93829);
        addSingleTurnoutRail(dIn, -0.5, dOut, -1.5, baseHex);
        addSingleTurnoutRail(dIn, +0.5, dOut, +1.5, baseHex);
        if (!taperOuter) {
          addSingleTurnoutRail(dIn, -1.5, dOut, -0.5, baseHex);
          addSingleTurnoutRail(dIn, +1.5, dOut, +0.5, baseHex);
        }
      };

      buildQuadThroat(true, flags.taperQuadOuterA);
      buildQuadThroat(false, flags.taperQuadOuterB);
    }
  }

  _addDoubleTrackPassingStations3D(
    group,
    line,
    allLines,
    dimmableMaterials,
    progressiveGeometries,
    netChunkMap,
    lineTrackPaths = [],
    lineTrussRanges = []
  ) {
    const zones = computeLinePassingZones(line, allLines);
    if (!zones || zones.length === 0) return [];

    const stakes = line.stakes;
    const totalM = stakes[stakes.length - 1].distM;
    const baseHex = line.trackSpec.colorHex;
    const sampleCenterFn = d => this._sampleTrackFrame(stakes, d, 0, 'auto', lineTrussRanges);
    const overlapsTruss = (dA, dB) => {
      const lo = Math.min(dA, dB);
      const hi = Math.max(dA, dB);
      return lineTrussRanges.some(tr => Math.max(lo, tr.d0 + 1.5) < Math.min(hi, tr.d1 - 1.5));
    };

    const addSpan = (d0, d1, laneFnL, laneFnR, yOff, matOpts, renderOrder, steps = 16) => {
      if (d1 - d0 < 8) return;
      const positions = [];
      const normals = [];
      const laneEdges = [];
      const dists = [];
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
        const cy = this._stake3DY(s, yOff);
        positions.push(cx, cy, cz, cx, cy, cz);
        normals.push(nx, nz, nx, nz);
        laneEdges.push(laneFnL(u, d), -1.0, laneFnR(u, d), +1.0);
        dists.push(d, d);
        if (k < steps) {
          const b = k * 2;
          indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('aNormal2D', new THREE.Float32BufferAttribute(normals, 2));
      geo.setAttribute('aLaneEdge', new THREE.Float32BufferAttribute(laneEdges, 2));
      geo.setAttribute('aDistM', new THREE.Float32BufferAttribute(dists, 1));
      geo.setIndex(indices);
      geo.userData = { totalIndices: indices.length };
      const mat = this._createZoomRibbonMaterial(matOpts);
      dimmableMaterials.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = renderOrder;
      group.add(mesh);
      progressiveGeometries.push({ geo, startR: d0 / totalM, endR: d1 / totalM });
    };

    const addPassingTrack3D = (dToe, lToe, dFar, lFar, colorHex, elevMode = 'auto') => {
      const dMin = Math.min(dToe, dFar);
      const dMax = Math.max(dToe, dFar);
      const l0 = dToe <= dFar ? lToe : lFar;
      const l1 = dToe <= dFar ? lFar : lToe;
      const isTurnout = Math.abs(lFar - lToe) > 0.15;
      const fn = u => {
        const sm = u * u * (3 - 2 * u);
        return l0 + (l1 - l0) * sm;
      };
      addSpan(
        dMin,
        dMax,
        fn,
        fn,
        isTurnout ? 0.02076 : 0.02068,
        {
          colorHex,
          opacity: 0.99,
          physHalfW: REAL_RAIL_HALF_W,
          pxHalfW: SCREEN_RAIL_HALF_W_PX * 0.98,
          trackStyle: true,
          openDeck: overlapsTruss(dMin, dMax),
          depthWrite: true,
          polygonOffsetFactor: 0
        },
        20,
        isTurnout ? 20 : 14
      );

      const tPath = this._buildCurvedTrackPath(stakes, dMin, dMax, fn, REAL_TRACK_SPACING, {
        steps: isTurnout ? 20 : 14,
        elevMode,
        trussRanges: lineTrussRanges,
        isTurnout,
        railYOffset: 0.0221,
        deckYOffset: 0.0195
      });
      if (tPath) {
        lineTrackPaths.push(tPath);
        this._trackDetailSystem.addTrackPath3D(tPath);
      }

      if (isTurnout) {
        this._trackDetailSystem.addTurnoutHardware3D({
          sampleCenterFn,
          dStart: dToe,
          dEnd: dFar,
          laneStart: lToe,
          laneEnd: lFar,
          physSpacing: REAL_TRACK_SPACING,
          railYOffset: 0.0221
        });
      }
    };

    for (const z of zones) {
      const dOuter0 = z.kind === 'start' ? 0 : Math.max(0, z.distM - PASSING_TURNOUT_HALF_M);
      const dPlat0 = z.kind === 'start' ? 0 : Math.max(0, z.distM - PASSING_PLAT_HALF_M);
      const dPlat1 = z.kind === 'end' ? totalM : Math.min(totalM, z.distM + PASSING_PLAT_HALF_M);
      const dOuter1 = z.kind === 'end' ? totalM : Math.min(totalM, z.distM + PASSING_TURNOUT_HALF_M);

      const envFn = (_, d) => {
        const distFromC = Math.abs(d - z.distM);
        if (distFromC <= PASSING_PLAT_HALF_M) return 1.5;
        if (distFromC >= PASSING_TURNOUT_HALF_M) return 0.5;
        const u = (distFromC - PASSING_PLAT_HALF_M) / (PASSING_TURNOUT_HALF_M - PASSING_PLAT_HALF_M);
        return 1.5 - 1.0 * (u * u * (3 - 2 * u));
      };

      const deckSteps = 18;
      const deckSamples = [];
      for (let k = 0; k <= deckSteps; k++) {
        const dSample = dOuter0 + ((dOuter1 - dOuter0) * k) / deckSteps;
        const stSample = this.trainSim.sampleStake(stakes, dSample);
        deckSamples.push({ ...stSample, _sampleDistM: dSample });
      }
      let platBridgeHits = 0;
      let platTotalHits = 0;
      for (let k = 0; k <= 6; k++) {
        const ps = this.trainSim.sampleStake(stakes, dPlat0 + ((dPlat1 - dPlat0) * k) / 6);
        if (ps) {
          platTotalHits++;
          if (ps.struct === 'bridge') platBridgeHits++;
        }
      }
      const isBridgeZone = platTotalHits > 0 && platBridgeHits >= Math.ceil(platTotalHits * 0.5);
      const isTunnelZone = deckSamples.every(s => s && s.struct === 'tunnel');
      const zoneElevMode = isBridgeZone ? 'viaduct' : 'auto';

      // Only build smoothly-flared concrete viaduct deck on elevated bridge stations; on ground stations,
      // let the 4 individual 3D gravel ballast embankments split & merge organically (like A-Train 9)!
      if (!isTunnelZone && isBridgeZone && !overlapsTruss(dOuter0, dOuter1)) {
        const widened = this._build3DViaductGirderMesh(
          deckSamples,
          0,
          deckSamples.length - 1,
          s => {
            const e = envFn(0, s._sampleDistM ?? z.distM); // 0.5 .. 1.5
            const t = Math.max(0, Math.min(1, e - 0.5));
            return 0.064 + (0.146 - 0.064) * t;
          },
          0.036,
          'viaduct',
          0xd7dde3,
          0.0195,
          false
        );
        group.add(widened.mesh);
        progressiveGeometries.push({ geo: widened.geo, startR: dOuter0 / totalM, endR: dOuter1 / totalM });
      }

      // Macro-only (> 3.5 km) 4-track passing envelope casing & bed
      addSpan(
        dOuter0,
        dOuter1,
        (u, d) => -envFn(u, d),
        (u, d) => +envFn(u, d),
        0.0200,
        {
          colorHex: isBridgeZone ? 0xcad0d6 : 0xada79c,
          opacity: isBridgeZone ? 0.96 : 0.88,
          physHalfW: 0.025,
          pxHalfW: 1.75,
          macroOnly: true,
          depthWrite: true,
          polygonOffsetFactor: -2
        },
        16,
        22
      );
      addSpan(
        dOuter0,
        dOuter1,
        (u, d) => -envFn(u, d),
        (u, d) => +envFn(u, d),
        0.0204,
        {
          colorHex: isBridgeZone ? 0xe5e9ed : 0xdcd7ce,
          opacity: 0.99,
          physHalfW: 0.019,
          pxHalfW: 1.36,
          macroOnly: true,
          depthWrite: true,
          polygonOffsetFactor: -3
        },
        17,
        22
      );

      // Macro-only (> 3.5 km) crimson highlight on inner express bypass tracks [-0.5, +0.5]
      // (close-up 3D ballast, sleepers, steel rails & catenary on [-0.5, +0.5] are already built continuously!)
      for (const expLane of [-0.5, +0.5]) {
        addSpan(
          dPlat0,
          dPlat1,
          () => expLane,
          () => expLane,
          0.0212,
          {
            colorHex: 0xd93829,
            opacity: 0.99,
            physHalfW: REAL_RAIL_HALF_W * 0.98,
            pxHalfW: SCREEN_RAIL_HALF_W_PX * 0.98,
            macroOnly: true,
            depthWrite: true,
            polygonOffsetFactor: -5
          },
          21,
          10
        );
      }

      if (!isTunnelZone) {
        // Outer stopping platform tracks [-1.5, +1.5]
        addPassingTrack3D(dPlat0, -1.5, dPlat1, -1.5, baseHex, zoneElevMode);
        addPassingTrack3D(dPlat0, +1.5, dPlat1, +1.5, baseHex, zoneElevMode);

        // Diverging entry & converging exit turnouts (switch toe at +-0.5 -> diverging to +-1.5)
        if (dPlat0 > dOuter0 + 8) {
          addPassingTrack3D(dOuter0, -0.5, dPlat0, -1.5, baseHex, zoneElevMode);
          addPassingTrack3D(dOuter0, +0.5, dPlat0, +1.5, baseHex, zoneElevMode);
        }
        if (dOuter1 > dPlat1 + 8) {
          addPassingTrack3D(dOuter1, -0.5, dPlat1, -1.5, baseHex, zoneElevMode);
          addPassingTrack3D(dOuter1, +0.5, dPlat1, +1.5, baseHex, zoneElevMode);
        }
      }

      const pStart = Math.min(dPlat1 - 12, dPlat0 + (z.kind === 'start' ? 4 : 18));
      const pEnd = Math.max(dPlat0 + 12, dPlat1 - (z.kind === 'end' ? 4 : 18));
      if (pEnd - pStart >= 24 && !isTunnelZone) {
        for (const side of [-1, 1]) {
          const platLane = side * 2.48;
          const latOffset = platLane * REAL_TRACK_SPACING;
          const platSamples = [];
          for (let k = 0; k <= 12; k++) {
            const ps = this.trainSim.sampleStake(stakes, pStart + ((pEnd - pStart) * k) / 12);
            const tLen = Math.hypot(ps.tx, ps.tz) || 1;
            const nx = -ps.tz / tLen;
            const nz = ps.tx / tLen;
            platSamples.push({
              ...ps,
              x: ps.x + (nx * latOffset) / WORLD_SCALE,
              z: ps.z + (nz * latOffset) / WORLD_SCALE
            });
          }

          const platGeo = buildJapanesePlatformGeometry({
            samples: platSamples,
            halfW: 0.0225,
            deckThick: 0.035,
            yTopFn: s => this._stake3DY(s, 0.0312, zoneElevMode),
            yBotFn: (s, ux, uz, yTop) =>
              isBridgeZone
                ? yTop - 0.0135
                : Math.min(yTop - 0.026, this._sampleTerrainMeshY(ux, uz) - 0.02),
            worldScale: WORLD_SCALE,
            trackSide: -side
          });
          if (platGeo) {
            const platMesh = new THREE.Mesh(platGeo, this._jpPlatformMat);
            platMesh.userData.sharedMaterials = true;
            group.add(platMesh);
            progressiveGeometries.push({ geo: platGeo, startR: pStart / totalM, endR: pEnd / totalM });
          }

          const sMid = this.trainSim.sampleStake(stakes, (pStart + pEnd) * 0.5);
          if (sMid && sMid.struct !== 'tunnel') {
            const tLen = Math.hypot(sMid.tx, sMid.tz) || 1;
            const nx = -sMid.tz / tLen;
            const nz = sMid.tx / tLen;
            if (!this._canopyMaterials) this._canopyMaterials = createCanopyMaterials();
            const cux = sMid.x * WORLD_SCALE + nx * latOffset;
            const cuy = this._stake3DY(sMid, 0.0312, zoneElevMode);
            const cuz = sMid.z * WORLD_SCALE + nz * latOffset;
            const canopy = buildPlatformCanopyGroup({
              ux: cux,
              uy: cuy,
              uz: cuz,
              angle: Math.atan2(sMid.tx, sMid.tz),
              side,
              lengthM: Math.min(95, (pEnd - pStart) * 0.55),
              accentColorHex: baseHex,
              materials: this._canopyMaterials,
              worldScale: WORLD_SCALE,
              elevScale: ELEV_SCALE
            });
            const nch = this._getOrCreateNetChunk(netChunkMap, cux, cuy, cuz);
            nch.root.add(canopy);
          }
        }

        // Enclosed A-Train 9 Overhead Station Pedestrian Footbridge (跨線橋) at end of platform canopies!
        if (z.kind === 'mid' && pEnd - pStart >= 140) {
          const dFoot = Math.min(pEnd - 22, (pStart + pEnd) * 0.5 + 52);
          const fcFoot = sampleCenterFn(dFoot);
          if (fcFoot && fcFoot.mode !== 'tunnel' && fcFoot.mode !== 'truss_open' && !this._isInsideStationShed(fcFoot.wx, fcFoot.wz, 12)) {
            this._trackDetailSystem.addOverpassFootbridge3D({
              fc: fcFoot,
              leftPlatW: -2.48 * REAL_TRACK_SPACING,
              rightPlatW: +2.48 * REAL_TRACK_SPACING,
              railYOffset: 0.0221,
              platSurfaceLift: 0.0091
            });
          }
        }
      }
    }

    return zones;
  }

  _addPassingSiding3D(group, line, siding, dimmableMaterials, lineTrackPaths = [], lineTrussRanges = []) {
    const stakes = line.stakes;
    const totalM = stakes[stakes.length - 1].distM;
    const sCenterM = Number.isFinite(siding.distM)
      ? siding.distM
      : Number.isFinite(siding.distKm)
        ? siding.distKm * 1000
        : (stakes[siding.stakeIndex]?.distM ?? 0);
    const d0 = Math.max(24, sCenterM - SIDING_HALF_LEN_M);
    const d1 = Math.min(totalM - 24, sCenterM + SIDING_HALF_LEN_M);
    if (d1 - d0 < 120) return;

    const sMid = this.trainSim.sampleStake(stakes, sCenterM);
    if (sMid && sMid.struct === 'tunnel') return;

    const steps = 28;
    const laneFn = u => {
      const env = Math.sin(u * Math.PI);
      return 1.15 * Math.min(1, env * 1.65);
    };

    const positions = [];
    const normals = [];
    const laneEdges = [];
    const dists = [];
    const indices = [];

    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      const dm = d0 + (d1 - d0) * u;
      const lane = laneFn(u);
      const s = this.trainSim.sampleStake(stakes, dm);
      const tLen = Math.hypot(s.tx, s.tz) || 1;
      const nx = -s.tz / tLen;
      const nz = s.tx / tLen;
      const cx = s.x * WORLD_SCALE;
      const cz = s.z * WORLD_SCALE;
      const cy = this._stake3DY(s, 0.02074);

      positions.push(cx, cy, cz, cx, cy, cz);
      normals.push(nx, nz, nx, nz);
      laneEdges.push(lane, -1.0, lane, +1.0);
      dists.push(dm, dm);

      if (k < steps) {
        const b = k * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aNormal2D', new THREE.Float32BufferAttribute(normals, 2));
    geo.setAttribute('aLaneEdge', new THREE.Float32BufferAttribute(laneEdges, 2));
    geo.setAttribute('aDistM', new THREE.Float32BufferAttribute(dists, 1));
    geo.setIndex(indices);

    const overlapsTruss = lineTrussRanges.some(tr => Math.max(d0, tr.d0 + 1.5) < Math.min(d1, tr.d1 - 1.5));
    const mat = this._createZoomRibbonMaterial({
      colorHex: line.trackSpec.colorHex,
      opacity: 0.99,
      physHalfW: REAL_RAIL_HALF_W,
      pxHalfW: SCREEN_RAIL_HALF_W_PX * 0.95,
      trackStyle: true,
      openDeck: overlapsTruss,
      depthWrite: true,
      polygonOffsetFactor: 0
    });
    dimmableMaterials.push(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 20;
    group.add(mesh);

    const sidingPath = this._buildCurvedTrackPath(stakes, d0, d1, laneFn, REAL_TRACK_SPACING, {
      steps,
      trussRanges: lineTrussRanges,
      isTurnout: true,
      railYOffset: 0.0221,
      deckYOffset: 0.0195
    });
    if (sidingPath) {
      lineTrackPaths.push(sidingPath);
      this._trackDetailSystem.addTrackPath3D(sidingPath);
    }

    const sampleCenterFn = d => this._sampleTrackFrame(stakes, d, 0, 'auto', lineTrussRanges);
    const rampM = (d1 - d0) * 0.22;
    this._trackDetailSystem.addTurnoutHardware3D({
      sampleCenterFn,
      dStart: d0,
      dEnd: d0 + rampM,
      laneStart: 0.0,
      laneEnd: 1.15,
      physSpacing: REAL_TRACK_SPACING,
      railYOffset: 0.0221
    });
    this._trackDetailSystem.addTurnoutHardware3D({
      sampleCenterFn,
      dStart: d1,
      dEnd: d1 - rampM,
      laneStart: 0.0,
      laneEnd: 1.15,
      physSpacing: REAL_TRACK_SPACING,
      railYOffset: 0.0221
    });
  }

  _build3DUrbanRailways(urbanRailData, allPiers) {
    if (!urbanRailData) return;
    const { urbanLines = [], wardStations = [] } = urbanRailData;
    const urbanPlatGeos = [];

    for (const uLine of urbanLines) {
      const stakes = uLine.stakes;
      if (!stakes || stakes.length < 3) continue;
      const isTram = uLine.spec.code === 'urban_tram';
      const isLoop = uLine.spec.code === 'urban_loop';
      const isCoastal = uLine.spec.code === 'coastal_rail';
      const isBranch = Boolean(uLine.isBranch);
      const elevMode = isLoop ? 'viaduct' : 'auto';
      const uTotalM = stakes[stakes.length - 1].distM;
      const uFlatZones = [];
      if (Array.isArray(uLine.stops)) {
        for (const st of uLine.stops) {
          if (!st || !Number.isFinite(st.distM)) continue;
          if (isBranch && (st.distM < 105 || st.distM > uTotalM - 105)) continue;
          uFlatZones.push({ startM: Math.max(0, st.distM - 55), endM: Math.min(uTotalM, st.distM + 55) });
        }
      }
      this._precomputeSmoothStakeY(stakes, elevMode, uFlatZones);

      const physSpacing = isTram ? 0.034 : isCoastal ? 0.042 : 0.040;
      const pxSpacing = isTram || isBranch ? 2.15 : isCoastal ? 2.70 : 2.50;
      const physHalfW = isTram ? 0.0104 : 0.0119;
      const lanes = uLine.trackCount >= 2 ? [-0.5, 0.5] : [0.0];
      const minL = lanes[0];
      const maxL = lanes[lanes.length - 1];
      const uTrussRanges = [];
      const uTrackPaths = [];

      const emitUrbanBridgeSpan = (b0, b1, deckHalfW, deckThick, vMode, vColorHex, pierSpacingM) => {
        if (b1 <= b0) return;
        const split = isTram
          ? { trussSpans: [], viaductSpans: [{ i0: b0, i1: b1 }] }
          : partitionBridgeWaterSpans(stakes, b0, b1, this.terrain);

        const keptTruss = [];
        const viaductList = [...split.viaductSpans];
        for (const ts of split.trussSpans) {
          const d0 = stakes[ts.i0].distM ?? 0;
          const d1 = stakes[ts.i1].distM ?? d0;
          const hitsStop = Array.isArray(uLine.stops) && uLine.stops.some(
            st => st && Number.isFinite(st.distM) && st.distM >= d0 - 46 && st.distM <= d1 + 46
          );
          if (hitsStop) viaductList.push(ts);
          else keptTruss.push(ts);
        }

        for (const vs of viaductList) {
          if (vs.i1 <= vs.i0) continue;
          const girder = this._build3DViaductGirderMesh(stakes, vs.i0, vs.i1, deckHalfW, deckThick, vMode, vColorHex, 0.0172);
          this.structureGroup.add(girder.mesh);

          let lastPierM = -Infinity;
          for (let pi = vs.i0; pi < vs.i1; pi++) {
            const ps = stakes[pi];
            if (ps.distM - lastPierM < pierSpacingM) continue;
            lastPierM = ps.distM;
            const ux = ps.x * WORLD_SCALE;
            const uz = ps.z * WORLD_SCALE;
            const yTop = this._stake3DY(ps, 0.0172, 'viaduct') - (isLoop ? 0.024 : 0.020);
            const yBot = this._sampleTerrainMeshY(ux, uz) - 0.04;
            if (yTop - yBot > 0.03) {
              allPiers.push({
                ux,
                uz,
                yTop,
                yBot,
                angle: Math.atan2(ps.tx, ps.tz),
                w: isLoop ? 0.048 : deckHalfW * 1.15,
                d: isLoop ? 0.036 : 0.034,
                lineId: uLine.id
              });
            }
          }
        }

        for (const ts of keptTruss) {
          if (ts.i1 <= ts.i0) continue;
          const d0 = stakes[ts.i0].distM ?? 0;
          const d1 = stakes[ts.i1].distM ?? d0;
          uTrussRanges.push({ i0: ts.i0, i1: ts.i1, d0, d1 });

          const builtTruss = buildWarrenTrussBridgeGeometry({
            stakes,
            i0: ts.i0,
            i1: ts.i1,
            laneIndices: lanes,
            physSpacing,
            railYOffset: 0.0219,
            worldScale: WORLD_SCALE,
            sampleStakeYFn: (s, yOff) => this._stake3DY(s, yOff, 'viaduct'),
            sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
            lineId: uLine.id
          });
          if (builtTruss) {
            const trussMesh = new THREE.Mesh(builtTruss.geo, this._trussMat);
            trussMesh.userData.sharedMaterials = true;
            trussMesh.renderOrder = 15;
            this.structureGroup.add(trussMesh);
            if (builtTruss.piers.length > 0) {
              allPiers.push(...builtTruss.piers);
            }
          }
        }
      };

      if (isLoop) {
        emitUrbanBridgeSpan(0, stakes.length - 1, 0.054, 0.028, 'viaduct', 0xd3dae0, 120);
      } else {
        const uDeckHalfW = uLine.trackCount >= 2 ? 0.054 : 0.036;
        let spanStart = -1;
        for (let si = 0; si <= stakes.length; si++) {
          const isBr = si < stakes.length && stakes[si].struct === 'bridge';
          if (isBr && spanStart < 0) {
            spanStart = si;
          } else if (!isBr && spanStart >= 0) {
            const i0 = Math.max(0, spanStart - 1);
            const i1 = Math.min(stakes.length - 1, si);
            emitUrbanBridgeSpan(i0, i1, uDeckHalfW, 0.026, 'auto', 0xd5dce2, 90);
            spanStart = -1;
          }
        }
      }

      uTrussRanges.sort((a, b) => a.i0 - b.i0);

      // Macro-only (> 3.5 km) corridor casing & bed sheets
      if (isLoop || isTram || isCoastal) {
        const caseGeo = this._createZoomRibbonGeometry3D(stakes, 0, stakes.length - 1, minL, maxL, 0.0176, { elevMode });
        const caseMat = this._createZoomRibbonMaterial({
          colorHex: isLoop ? 0xcad0d6 : 0xb0aba1,
          opacity: 0.88,
          physSpacing,
          pxSpacing,
          physHalfW: isTram || isBranch ? 0.019 : 0.022,
          pxHalfW: isTram || isBranch ? 1.48 : 1.72,
          macroOnly: true,
          depthWrite: true,
          polygonOffsetFactor: -2
        });
        const caseMesh = new THREE.Mesh(caseGeo, caseMat);
        caseMesh.renderOrder = 12;
        this.urbanRailGroup.add(caseMesh);
      }

      const bedGeo = this._createZoomRibbonGeometry3D(stakes, 0, stakes.length - 1, minL, maxL, 0.0181, { elevMode });
      const bedMat = this._createZoomRibbonMaterial({
        colorHex: isLoop ? 0xe5e9ed : 0xdcd7ce,
        opacity: 0.99,
        physSpacing,
        pxSpacing,
        physHalfW: isTram || isBranch ? 0.015 : 0.019,
        pxHalfW: isTram || isBranch ? 1.18 : 1.46,
        macroOnly: true,
        depthWrite: true,
        polygonOffsetFactor: -3
      });
      const bedMesh = new THREE.Mesh(bedGeo, bedMat);
      bedMesh.renderOrder = 13;
      this.urbanRailGroup.add(bedMesh);

      // Partition stake index spans into open-deck truss vs normal ballast/slab spans
      const uSubSpans = [];
      let curIdx = 0;
      for (const tr of uTrussRanges) {
        if (tr.i0 > curIdx) uSubSpans.push({ a: curIdx, b: tr.i0, openDeck: false });
        uSubSpans.push({ a: tr.i0, b: tr.i1, openDeck: true });
        curIdx = tr.i1;
      }
      if (curIdx < stakes.length - 1) {
        uSubSpans.push({ a: curIdx, b: stakes.length - 1, openDeck: false });
      }

      for (const lane of lanes) {
        for (const sp of uSubSpans) {
          if (sp.b <= sp.a) continue;
          const tGeo = this._createZoomRibbonGeometry3D(stakes, sp.a, sp.b, lane, lane, 0.02048, { elevMode });
          const tMat = this._createZoomRibbonMaterial({
            colorHex: uLine.colorHex,
            opacity: 0.99,
            physSpacing,
            pxSpacing,
            physHalfW,
            pxHalfW: isTram || isBranch ? 0.72 : isCoastal ? 0.86 : 0.80,
            trackStyle: true,
            openDeck: sp.openDeck,
            depthWrite: true,
            polygonOffsetFactor: 0
          });
          const tMesh = new THREE.Mesh(tGeo, tMat);
          tMesh.renderOrder = 14;
          this.urbanRailGroup.add(tMesh);
        }

        const tPath = this._buildTrackPathFromStakes(stakes, 0, stakes.length - 1, lane, physSpacing, {
          elevMode,
          trussRanges: uTrussRanges,
          isUrban: true,
          isTram,
          electrified: true,
          railYOffset: 0.0219,
          deckYOffset: 0.0172
        });
        if (tPath) {
          uTrackPaths.push(tPath);
          this._trackDetailSystem.addTrackPath3D(tPath);
        }
      }

      const uSampleCenterFn = d => this._sampleTrackFrame(stakes, d, 0, elevMode, uTrussRanges);

      // Terminal scissors crossovers on double-track non-loop urban & coastal lines
      if (!isLoop && uLine.trackCount >= 2 && uTotalM >= 760) {
        for (const [dA, dB] of [[72, 142], [uTotalM - 142, uTotalM - 72]]) {
          const fMid = uSampleCenterFn((dA + dB) * 0.5);
          if (!fMid || fMid.mode === 'tunnel' || fMid.mode === 'truss_open') continue;
          for (const [l0, l1] of [[-0.5, +0.5], [+0.5, -0.5]]) {
            const xPath = this._buildCurvedTrackPath(
              stakes,
              dA,
              dB,
              u => l0 + (l1 - l0) * (u * u * (3 - 2 * u)),
              physSpacing,
              {
                steps: 14,
                elevMode,
                trussRanges: uTrussRanges,
                isUrban: true,
                isTram,
                isTurnout: true,
                railYOffset: 0.0219,
                deckYOffset: 0.0172
              }
            );
            if (xPath) {
              uTrackPaths.push(xPath);
              this._trackDetailSystem.addTrackPath3D(xPath);
            }
            if (!isTram) {
              this._trackDetailSystem.addTurnoutHardware3D({
                sampleCenterFn: uSampleCenterFn,
                dStart: dA,
                dEnd: dB,
                laneStart: l0,
                laneEnd: l1,
                physSpacing,
                railYOffset: 0.0219,
                isUrban: true
              });
            }
          }
        }
      }

      // Build merged 3D Ballast / PC Viaduct Slab / Tram Bed for this urban line
      const uBed3DGeo = build3DTrackBedGeometry(uTrackPaths);
      if (uBed3DGeo) {
        const uBed3DMesh = new THREE.Mesh(uBed3DGeo, this._trackBedMat);
        uBed3DMesh.userData.sharedMaterials = true;
        uBed3DMesh.renderOrder = 13;
        this.urbanRailGroup.add(uBed3DMesh);
      }

      // Compact Japanese Yellow-Tactile-Line Side Platforms at outdoor urban/coastal stops
      const uPlatSpans = [];
      if (!isTram && Array.isArray(uLine.stops)) {
        const sides = uLine.trackCount >= 2 ? [-1, 1] : [1];
        const halfPlatW = 0.0155;
        const outerTrackU = (uLine.trackCount >= 2 ? 0.5 : 0.0) * physSpacing;

        for (let si = 0; si < uLine.stops.length; si++) {
          const st = uLine.stops[si];
          if (!st || !Number.isFinite(st.distM) || st.isHub) continue;
          if (isBranch && (si === 0 || (si === uLine.stops.length - 1 && st.ward?.isTransfer))) continue;

          const fcStop = uSampleCenterFn(st.distM);
          if (!fcStop || fcStop.mode === 'tunnel' || fcStop.mode === 'truss_open') continue;
          if (this._isInsideStationShed(fcStop.wx, fcStop.wz, 15)) continue;

          const p0 = isLoop ? st.distM - 32 : Math.max(4, st.distM - 32);
          const p1 = isLoop ? st.distM + 32 : Math.min(uTotalM - 4, st.distM + 32);
          if (p1 - p0 < 28 || p0 < 0 || p1 > uTotalM) continue;

          uPlatSpans.push({ p0: p0 - 4, p1: p1 + 4, idx: si });

          for (const side of sides) {
            const latOff = side * (outerTrackU + 0.0175 + halfPlatW);
            const platSamples = [];
            for (let k = 0; k <= 8; k++) {
              const ps = this.trainSim.sampleStake(stakes, p0 + ((p1 - p0) * k) / 8);
              const tLen = Math.hypot(ps.tx, ps.tz) || 1;
              const nx = -ps.tz / tLen;
              const nz = ps.tx / tLen;
              platSamples.push({
                ...ps,
                x: ps.x + (nx * latOff) / WORLD_SCALE,
                z: ps.z + (nz * latOff) / WORLD_SCALE
              });
            }
            const pGeo = buildJapanesePlatformGeometry({
              samples: platSamples,
              halfW: halfPlatW,
              deckThick: 0.028,
              yTopFn: s => this._stake3DY(s, 0.0298, elevMode),
              yBotFn: (s, ux, uz, yTop) =>
                (isLoop || s.struct === 'bridge')
                  ? yTop - 0.0126
                  : Math.min(yTop - 0.022, this._sampleTerrainMeshY(ux, uz) - 0.018),
              worldScale: WORLD_SCALE,
              trackSide: -side
            });
            if (pGeo) urbanPlatGeos.push(pGeo);
          }
        }
      }

      // Urban Overhead Catenary Portals / Cantilever Poles & 3-Aspect Wayside Signals
      for (let d = 22; d <= uTotalM - 22; d += 48) {
        const fc = uSampleCenterFn(d);
        if (!fc || fc.mode === 'tunnel' || fc.mode === 'truss_open') continue;
        if (this._isInsideStationShed(fc.wx, fc.wz, 6.0)) continue;
        const inPlat = uPlatSpans.some(sp => d >= sp.p0 && d <= sp.p1);
        this._trackDetailSystem.addCatenarySupport3D({
          fc,
          minLane: minL,
          maxLane: maxL,
          activeLanes: lanes,
          physSpacing,
          railYOffset: 0.0219,
          extraMastClearU: inPlat ? 0.052 : (isTram ? 0.0165 : 0.0195),
          poleSide: inPlat ? -1 : 1,
          isTram
        });
      }

      if (!isTram) {
        for (const sp of uPlatSpans) {
          const dDepPos = sp.p1 + 6;
          if (dDepPos < uTotalM - 16) {
            const fcPos = uSampleCenterFn(dDepPos);
            if (fcPos && fcPos.mode !== 'tunnel' && fcPos.mode !== 'truss_open' && !this._isInsideStationShed(fcPos.wx, fcPos.wz, 5.0)) {
              this._trackDetailSystem.addWaysideSignal3D({
                fc: fcPos,
                trackLane: uLine.trackCount >= 2 ? -0.5 : 0.0,
                signalSideOffsetU: -0.0185,
                physSpacing,
                railYOffset: 0.0219,
                travelDir: +1,
                aspect: sp.idx % 3 === 1 ? 'amber' : 'green'
              });
            }
          }
          if (uLine.trackCount >= 2) {
            const dDepNeg = sp.p0 - 6;
            if (dDepNeg > 16) {
              const fcNeg = uSampleCenterFn(dDepNeg);
              if (fcNeg && fcNeg.mode !== 'tunnel' && fcNeg.mode !== 'truss_open' && !this._isInsideStationShed(fcNeg.wx, fcNeg.wz, 5.0)) {
                this._trackDetailSystem.addWaysideSignal3D({
                  fc: fcNeg,
                  trackLane: +0.5,
                  signalSideOffsetU: -0.0185,
                  physSpacing,
                  railYOffset: 0.0219,
                  travelDir: -1,
                  aspect: 'green'
                });
              }
            }
          }
        }
      }

      if (isCoastal && !isBranch) {
        const midS = stakes[Math.floor(stakes.length * 0.52)];
        if (midS) {
          const cBadge = document.createElement('div');
          cBadge.className = 'map-line-badge spec-coastal';
          cBadge.innerHTML = `<span class="badge-tag">海岸线</span><span>${uLine.name}</span>`;
          cBadge.title = '点击飞行定位至海岸观光铁道与海滨站点';
          cBadge.addEventListener('click', e => {
            e.stopPropagation();
            this.focusPoint(midS.x, midS.z, 26);
          });
          this.overlayEl.appendChild(cBadge);
          const mx = midS.x * WORLD_SCALE;
          const mz = midS.z * WORLD_SCALE;
          const my = this._stake3DY(midS, 0.22);
          this.labelElements.push({
            el: cBadge,
            type: 'coastal_line',
            priority: 85,
            approxW: 112,
            approxH: 20,
            x: mx,
            y: my,
            z: mz,
            _vis: true,
            _qx: NaN,
            _qy: NaN
          });
        }
      }
    }

    if (urbanPlatGeos.length > 0) {
      const mergedUrbanPlats = mergeGeometries(urbanPlatGeos, false);
      for (let i = 0; i < urbanPlatGeos.length; i++) urbanPlatGeos[i].dispose();
      if (mergedUrbanPlats) {
        const urbanPlatMesh = new THREE.Mesh(mergedUrbanPlats, this._jpPlatformMat);
        urbanPlatMesh.userData.sharedMaterials = true;
        this.structureGroup.add(urbanPlatMesh);
      }
    }

    // Queue 654 Ward, Suburban Town & Interchange Bullseye (◎) Markers into GPU InstancedMesh builder
    for (const w of wardStations) {
      const x = w.x * WORLD_SCALE;
      const z = w.z * WORLD_SCALE;
      const groundY = Math.max(0.015, this._sampleTerrainMeshY(x, z));
      const isXfer = Boolean(w.isTransfer);
      const isTown = w.tier === 'commuter_town';
      const isLoopStop = w.colorHex === '#5ca92c';
      const sc = this._stationComplexById?.get(w.id);
      const relElevM = sc?.maxRailRelElevM ?? (sc?.hasElevated || isLoopStop ? 8.0 : 1.4);
      const baseClear = Math.max(sc?.hasElevated || isLoopStop ? 0.20 : 0.145, (relElevM + 5.2) * ELEV_SCALE + 0.055);
      const styleExtra =
        sc?.stationStyle === 'euro_classic' ? 0.095 :
        sc?.stationStyle === 'flat_stepped' || sc?.stationStyle === 'simple_pitched' ? 0.035 : 0.012;
      const markerY = groundY + baseClear + styleExtra;

      const maxDist =
        isXfer || isTown ? 460 :
        w.tier === 'subcenter' || w.tier === 'ward' ? 310 :
        195;
      const pxRad =
        isXfer ? 4.8 :
        isTown ? 4.3 :
        w.tier === 'subcenter' ? 4.0 :
        w.tier === 'ward' ? 3.4 : 2.8;
      const minPhys = isXfer ? 0.072 : 0.052;

      this._pendingWardMarkerSpecs.push({
        x,
        y: markerY,
        z,
        isXfer,
        isTown,
        colorHex: w.colorHex,
        minPhys,
        pxRad,
        maxDist
      });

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
        this.focusPoint(w.x, w.z, isXfer || isTown ? 15 : 11);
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
        y: markerY + 0.16,
        z,
        _vis: true,
        _qx: NaN,
        _qy: NaN
      });
    }
  }

  /**
   * 3-Tier Train Fleet Builder:
   * - Pre-allocates 1 shared map-wide `_farTrainInstMesh` (1 draw call for ALL far cars > 2.4km!)
   * - Lazily mounts LOD 1 `bakedGroup` car holders only for nearby in-frustum trains (<= 2.4km)
   * - Lazily mounts LOD 0 merged-PBR car groups only for followed + <= 2 close-up trains (< 580m)
   */
  _build3DTrains(lines) {
    const simFleet = this.trainSim.buildFleet(lines, this.urbanRailData?.urbanLines || []);
    this._detailedTrainVisual = null;

    let totalCars = 0;
    for (let i = 0; i < simFleet.length; i++) {
      totalCars += simFleet[i].cls.carCount;
    }

    if (totalCars > 0) {
      const farGeo = createFarTrainCarGeometry();
      const farMat = createFarTrainCarMaterial(this._bldgEnvUniforms.uNightFactor);
      const farInst = new THREE.InstancedMesh(farGeo, farMat, totalCars);
      farInst.frustumCulled = false;
      farInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const stripeBuf = new Float32Array(totalCars * 3);
      const stripeAttr = new THREE.InstancedBufferAttribute(stripeBuf, 3);
      stripeAttr.setUsage(THREE.DynamicDrawUsage);
      farGeo.setAttribute('aStripeColor', stripeAttr);

      // Initialize instanceColor buffer up front
      const initCol = new THREE.Color(0xffffff);
      for (let i = 0; i < totalCars; i++) farInst.setColorAt(i, initCol);
      if (farInst.instanceColor) farInst.instanceColor.setUsage(THREE.DynamicDrawUsage);
      farInst.count = 0;

      this._farTrainInstMesh = farInst;
      this._farTrainStripeAttr = stripeAttr;
      this.trainGroup.add(farInst);
    }

    for (const simTrain of simFleet) {
      const cls = simTrain.cls;
      const usesTransport = hasTransportSimulatorModel(cls);
      const baseLayout = usesTransport
        ? getTransportConsistLayoutUnits(cls, cls.carCount)
        : getConsistLayoutUnits(cls, cls.carCount);

      const carLengthsUnits = new Float32Array(cls.carCount);
      const carBogieHalvesM = new Float32Array(cls.carCount);
      for (let ci = 0; ci < cls.carCount; ci++) {
        const lenM = baseLayout.lengthsM ? baseLayout.lengthsM[ci] : carLengthM(cls, ci);
        carLengthsUnits[ci] = lenM * MODEL_UNITS_PER_M;
        carBogieHalvesM[ci] = baseLayout.lengthsM ? Math.max(3.2, lenM * 0.36) : carBogieHalfM(cls, ci);
      }

      const badgeEl = document.createElement('div');
      badgeEl.className = `map-train-badge cls-${cls.code}`;
      badgeEl.innerHTML = `<span class="tr-no">${simTrain.trainNo}</span><span class="tr-spd">0km/h</span>`;
      badgeEl.style.display = 'none';
      badgeEl.title = '点击锁定 3D 追车视角跟随该列车';
      badgeEl.addEventListener('click', e => {
        e.stopPropagation();
        this.followTrain(this.followedTrainId === simTrain.id ? null : simTrain.id);
      });
      this.overlayEl.appendChild(badgeEl);

      const tv = {
        simTrain,
        carGroup: null,
        cars: null,
        simpleMeshes: null,
        detailGroups: null,
        usesTransport,
        useDetailModel: false,
        baseLayout,
        carLengthsUnits,
        carBogieHalvesM,
        bodyCol: new THREE.Color(cls.bodyColor ?? 0xe8ecf0),
        stripeCol: new THREE.Color(cls.stripeColor ?? cls.bodyColor ?? 0xc8372d),
        badgeEl,
        spdSpan: badgeEl.querySelector('.tr-spd'),
        _bVis: false,
        _bQx: NaN,
        _bQy: NaN,
        _bOp: '',
        _bFol: false,
        _bTxt: ''
      };
      this.trainVisuals.push(tv);
      this._trainVisualById.set(simTrain.id, tv);
    }
  }

  _hideTrainBadge(tv) {
    if (tv._bVis) {
      tv.badgeEl.style.display = 'none';
      tv._bVis = false;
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
        const ux = st.x * WORLD_SCALE;
        const uz = st.z * WORLD_SCALE;
        const uy = Math.max(this._stake3DY(st, 0.08), this._sampleTerrainMeshY(ux, uz) + 0.08);
        this.surveyCursorMesh.visible = true;
        this.surveyCursorMesh.position.set(ux, uy, uz);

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

  _evalRailPoint3DY(tr, pt) {
    if (Number.isFinite(pt.renderY)) {
      return pt.renderY + 0.022;
    }
    const terrY = this._sampleTerrainMeshY(pt.wx, pt.wz);
    const rawY = this.elevToY(pt.designY ?? 3.0);
    if (pt.struct === 'tunnel') {
      return Math.min(rawY, terrY - 0.035) + 0.022;
    }
    const isViaduct = pt.struct === 'bridge' || (tr.isUrban && tr.urbanLine?.spec.code === 'urban_loop');
    if (isViaduct) {
      return Math.max(rawY, Math.max(0, terrY) + 0.068) + 0.022;
    }
    return Math.max(rawY, Math.max(0.012, terrY + 0.014)) + 0.022;
  }

  _updateTrains(dt) {
    const isBuiltFn = lineIdx => !this.isConstructing || lineIdx < this.activeBuildLineIdx;
    const camPos = this.camera.position;
    const frustum = this._frustum;
    const physCarW = WORLD_SCALE / MODEL_UNITS_PER_M;

    for (let i = 0; i < this.trainVisuals.length; i++) {
      const tv = this.trainVisuals[i];
      const tr = tv.simTrain;
      const dist = tr.headWorld.x === 0 && tr.headWorld.z === 0
        ? this.camDistance
        : Math.hypot(camPos.x - tr.headWorld.x, camPos.y - tr.headWorld.y, camPos.z - tr.headWorld.z);
      const upp = this._unitsPerPixelAtDist(dist);
      const isTram = tr.cls.code === 'urban_tram';
      const isCoastalTrain = tr.cls.code === 'coastal_scenic';
      const activeSpacing = isTram
        ? Math.max(0.034, 2.15 * upp)
        : tr.isUrban
          ? Math.max(0.040, (isCoastalTrain ? 2.70 : 2.50) * upp)
          : Math.max(REAL_TRACK_SPACING, SCREEN_TRACK_SPACING_PX * upp);
      let carW;
      if (dist <= 18) {
        carW = physCarW;
      } else if (isTram) {
        carW = Math.min(0.12, activeSpacing * 0.68, Math.max(physCarW, 1.55 * upp));
      } else if (tr.isUrban) {
        carW = Math.min(0.135, activeSpacing * 0.70, Math.max(physCarW, 1.75 * upp));
      } else {
        carW = Math.min(0.15, activeSpacing * 0.72, Math.max(physCarW, 1.90 * upp));
      }
      tv._cachedDist = dist;
      tv._cachedSpacing = activeSpacing;
      tv._cachedCarW = carW;
      tr.visualHalfSpanM = (tv.baseLayout.halfSpanUnits * carW) / WORLD_SCALE;
    }

    this.trainSim.update(dt, isBuiltFn);

    // Select at most 2 closest in-frustum non-followed trains within < 580m for LOD 0 full PBR
    let bestPbr1 = null, bestDist1 = TRAIN_LOD0_DIST;
    let bestPbr2 = null, bestDist2 = TRAIN_LOD0_DIST;
    for (let i = 0; i < this.trainVisuals.length; i++) {
      const tv = this.trainVisuals[i];
      if (!tv.usesTransport) continue;
      if (tv.simTrain.id === this.followedTrainId) continue;
      const d = tv._cachedDist;
      if (d < bestDist2) {
        this._trainSphere.center.set(tv.simTrain.headWorld.x, tv.simTrain.headWorld.y, tv.simTrain.headWorld.z);
        this._trainSphere.radius = tv.simTrain.visualHalfSpanM * WORLD_SCALE + 1.2;
        if (!frustum.intersectsSphere(this._trainSphere)) continue;
        if (d < bestDist1) {
          bestPbr2 = bestPbr1;
          bestDist2 = bestDist1;
          bestPbr1 = tv;
          bestDist1 = d;
        } else {
          bestPbr2 = tv;
          bestDist2 = d;
        }
      }
    }

    const farInst = this._farTrainInstMesh;
    const farStripeBuf = this._farTrainStripeAttr ? this._farTrainStripeAttr.array : null;
    let farCarCount = 0;

    for (let ti = 0; ti < this.trainVisuals.length; ti++) {
      const tv = this.trainVisuals[ti];
      const tr = tv.simTrain;
      const built = tr.isUrban ? !this.isConstructing : isBuiltFn(tr.lineIndex);

      if (!built) {
        if (tv.carGroup && tv.carGroup.visible) tv.carGroup.visible = false;
        this._hideTrainBadge(tv);
        continue;
      }

      const isFollowed = this.followedTrainId === tr.id;
      const activeSpacing = tv._cachedSpacing;
      const activeCarW = tv._cachedCarW;
      const layout = tv.baseLayout;
      const carCount = tr.cls.carCount;

      // Cheap 1-point center sample first so off-screen trains get frustum-culled BEFORE 3xN bogie samples!
      const sLead = tr.centerS + tr.routeDir * ((layout.offsets[0] * activeCarW) / WORLD_SCALE);
      const pLead = this.trainSim.sampleRouteRailPoint(tr, sLead, activeSpacing, WORLD_SCALE);
      const wyLead = this._evalRailPoint3DY(tr, pLead);
      tr.headWorld.x = pLead.wx;
      tr.headWorld.y = wyLead;
      tr.headWorld.z = pLead.wz;
      tr.headWorld.carW = activeCarW;

      const dist = Math.hypot(camPos.x - pLead.wx, camPos.y - wyLead, camPos.z - pLead.wz);
      tv._cachedDist = dist;

      if (!isFollowed) {
        this._trainSphere.center.set(pLead.wx, wyLead, pLead.wz);
        this._trainSphere.radius = tr.visualHalfSpanM * WORLD_SCALE * 2.1 + 1.0;
        if (!frustum.intersectsSphere(this._trainSphere)) {
          if (tv.carGroup && tv.carGroup.visible) tv.carGroup.visible = false;
          if (tv.useDetailModel) this._setTrainDetailActive(tv, false);
          this._hideTrainBadge(tv);
          continue;
        }
      }

      // Determine LOD tier for this in-frustum train:
      //   0 = Close PBR (< 580m, followed or top-2 nearest)
      //   1 = Mid Baked 2-mesh (<= 2.4km)
      //   2 = Far Shared Single-Draw-Call InstancedMesh (> 2.4km)
      const wantPbr = isFollowed || tv === bestPbr1 || tv === bestPbr2;
      const useCarHolders = wantPbr || dist <= TRAIN_LOD1_DIST || (tv.carGroup?.visible && dist <= TRAIN_LOD1_DIST + 2.5);

      if (useCarHolders) {
        this._ensureTrainCarHolders(tv);
        if (!tv.carGroup.visible) tv.carGroup.visible = true;
        this._setTrainDetailActive(tv, wantPbr);
      } else {
        if (tv.carGroup && tv.carGroup.visible) tv.carGroup.visible = false;
        if (tv.useDetailModel) this._setTrainDetailActive(tv, false);
      }

      let headInTunnel = pLead.struct === 'tunnel';
      const occupiedRideCarIdx = this.rideSeat === 'front' ? 0 : (carCount > 1 ? 1 : 0);

      for (let ci = 0; ci < carCount; ci++) {
        const sCar = ci === 0 ? sLead : tr.centerS + tr.routeDir * ((layout.offsets[ci] * activeCarW) / WORLD_SCALE);
        const bogieHalfM = tv.carBogieHalvesM[ci];
        const pMid = ci === 0 ? pLead : this.trainSim.sampleRouteRailPoint(tr, sCar, activeSpacing, WORLD_SCALE);
        const wyMid = ci === 0 ? wyLead : this._evalRailPoint3DY(tr, pMid);

        let yaw, pitch, hdx, hdy, hdz, len3;
        if (!useCarHolders && dist > 65) {
          // Ultra-far (> 6.5 km) tangent directly from pMid — saves 2 extra polyline samples per car!
          hdx = (pMid.tx ?? 0) * tr.routeDir;
          hdz = (pMid.tz ?? 1) * tr.routeDir;
          hdy = 0;
          yaw = Math.atan2(hdx, hdz);
          pitch = 0;
          len3 = Math.hypot(hdx, hdz) || 1e-4;
        } else {
          const pBack = this.trainSim.sampleRouteRailPoint(tr, sCar - tr.routeDir * bogieHalfM, activeSpacing, WORLD_SCALE);
          const pFwd = this.trainSim.sampleRouteRailPoint(tr, sCar + tr.routeDir * bogieHalfM, activeSpacing, WORLD_SCALE);
          const wyBack = this._evalRailPoint3DY(tr, pBack);
          const wyFwd = this._evalRailPoint3DY(tr, pFwd);
          hdx = pFwd.wx - pBack.wx;
          hdy = wyFwd - wyBack;
          hdz = pFwd.wz - pBack.wz;
          const horiz = Math.hypot(hdx, hdz) || 1e-4;
          len3 = Math.hypot(hdx, hdy, hdz) || 1e-4;
          yaw = Math.atan2(hdx, hdz);
          pitch = -Math.atan2(hdy, horiz);
        }

        if (useCarHolders) {
          const car = tv.cars[ci];
          car.visible = !(isFollowed && this.followMode === 'ride' && ci === occupiedRideCarIdx);
          car.position.set(pMid.wx, wyMid, pMid.wz);
          car.scale.set(activeCarW, activeCarW, activeCarW);
          car.rotation.y = yaw;
          car.rotation.x = pitch;
        } else if (farInst) {
          const idx = farCarCount++;
          this._dummy.position.set(pMid.wx, wyMid, pMid.wz);
          this._dummy.rotation.set(pitch, yaw, 0);
          this._dummy.scale.set(activeCarW, activeCarW, activeCarW * tv.carLengthsUnits[ci]);
          this._dummy.updateMatrix();
          farInst.setMatrixAt(idx, this._dummy.matrix);
          farInst.setColorAt(idx, tv.bodyCol);
          farStripeBuf[idx * 3] = tv.stripeCol.r;
          farStripeBuf[idx * 3 + 1] = tv.stripeCol.g;
          farStripeBuf[idx * 3 + 2] = tv.stripeCol.b;
        }

        if (ci === 0) {
          headInTunnel = pMid.struct === 'tunnel';
          tr.headWorld.tx = hdx / len3;
          tr.headWorld.ty = hdy / len3;
          tr.headWorld.tz = hdz / len3;
        }
        if (isFollowed && (ci === 1 || (ci === 0 && carCount === 1))) {
          tr.rideCarWorld = {
            x: pMid.wx,
            y: wyMid,
            z: pMid.wz,
            tx: hdx / len3,
            ty: hdy / len3,
            tz: hdz / len3,
            carW: activeCarW
          };
        }
      }

      // Zero-reflow dirty-checked DOM badge update
      const isCoastalTrain = tr.cls.code === 'coastal_scenic';
      const maxBadgeDist = isCoastalTrain ? 360 : 175;
      if (
        (isFollowed && this.followMode === 'ride') ||
        (!this.showTrainBadges && !isFollowed) ||
        (tr.isUrban && dist > maxBadgeDist && !isFollowed)
      ) {
        this._hideTrainBadge(tv);
        continue;
      }

      const scr = this.worldToScreen3D(
        tr.headWorld.x,
        tr.headWorld.y + activeCarW * 1.45,
        tr.headWorld.z,
        this._scrOut
      );
      if (!scr.visible) {
        this._hideTrainBadge(tv);
        continue;
      }

      if (!tv._bVis) {
        tv.badgeEl.style.display = '';
        tv._bVis = true;
      }
      const op = headInTunnel && !isFollowed ? '0.62' : '1';
      if (tv._bOp !== op) {
        tv.badgeEl.style.opacity = op;
        tv._bOp = op;
      }
      if (tv._bFol !== isFollowed) {
        tv.badgeEl.classList.toggle('is-followed', isFollowed);
        tv._bFol = isFollowed;
      }
      const qx = Math.round(scr.sx * 2) * 0.5;
      const qy = Math.round((scr.sy - 6) * 2) * 0.5;
      if (tv._bQx !== qx || tv._bQy !== qy) {
        tv.badgeEl.style.transform = `translate(-50%, -100%) translate(${qx.toFixed(1)}px, ${qy.toFixed(1)}px)`;
        tv._bQx = qx;
        tv._bQy = qy;
      }
      const txt =
        tr.state === 'dwelling' ? '停站' :
        tr.state === 'siding_wait' ? '会让' :
        headInTunnel ? `隧 ${Math.round(tr.speedKmh)}km/h` :
        `${Math.round(tr.speedKmh)}km/h`;
      if (tv._bTxt !== txt) {
        tv.spdSpan.textContent = txt;
        tv._bTxt = txt;
      }
    }

    if (farInst) {
      farInst.count = farCarCount;
      farInst.visible = farCarCount > 0;
      if (farCarCount > 0) {
        farInst.instanceMatrix.needsUpdate = true;
        if (farInst.instanceColor) farInst.instanceColor.needsUpdate = true;
        if (this._farTrainStripeAttr) this._farTrainStripeAttr.needsUpdate = true;
      }
    }

    if (this.followedTrainId) {
      const followed = this._trainVisualById.get(this.followedTrainId)?.simTrain;
      if (followed) {
        this.desiredTarget.x = followed.headWorld.x;
        this.desiredTarget.y = followed.headWorld.y;
        this.desiredTarget.z = followed.headWorld.z;
        this._updateTrainTrail(followed);

        if (this.followMode === 'ride') {
          const anchor = this.rideSeat === 'front'
            ? followed.headWorld
            : (followed.rideCarWorld || followed.headWorld);
          if (!this._rideInited) {
            this._ridePos.set(anchor.x, anchor.y, anchor.z);
            this._rideDir.set(anchor.tx || 0, anchor.ty || 0, anchor.tz || 1).normalize();
            this._rideInited = true;
          } else {
            this._ridePos.set(anchor.x, anchor.y, anchor.z);
            const dirLerp = 1 - Math.exp(-12 * dt);
            this._rideDir.x += ((anchor.tx || 0) - this._rideDir.x) * dirLerp;
            this._rideDir.y += ((anchor.ty || 0) - this._rideDir.y) * dirLerp;
            this._rideDir.z += ((anchor.tz || 1) - this._rideDir.z) * dirLerp;
            if (this._rideDir.lengthSq() > 1e-6) this._rideDir.normalize();
          }
        }
      }
      this.soundEngine?.update(dt, followed || null, this.followMode, this.trainSim.simTimeMultiplier);
    } else {
      this.soundEngine?.update(dt, null, this.followMode, this.trainSim.simTimeMultiplier);
    }
  }

  _hideLabelItem(item) {
    if (item._vis) {
      item.el.style.display = 'none';
      item._vis = false;
    }
  }

  _updateLabels() {
    if (!this._labelsSorted) {
      this.labelElements.sort((a, b) => (b.priority || 0) - (a.priority || 0));
      this._labelsSorted = true;
    }

    const camPos = this.camera.position;
    const placedBoxes = [];

    for (let li = 0; li < this.labelElements.length; li++) {
      const item = this.labelElements[li];

      if (item.type === 'line' && this.isConstructing) {
        const idx = this._lineIndexById.get(item.lineId) ?? -1;
        if (idx > this.activeBuildLineIdx) {
          this._hideLabelItem(item);
          continue;
        }
      }

      // Cheap squared-distance reject BEFORE 4x4 matrix projection!
      let maxD = Infinity;
      if (item.type === 'poi') {
        maxD = 78;
      } else if (item.type === 'coastal_line') {
        maxD = 580;
      } else if (item.type === 'ward') {
        maxD =
          item.isTransfer ? 320 :
          item.wardTier === 'commuter_town' ? 340 :
          item.isCoastal ? 240 :
          item.wardTier === 'subcenter' ? 215 :
          item.wardTier === 'ward' ? 160 : 105;
      }
      if (maxD < Infinity) {
        const dx = camPos.x - item.x;
        const dy = camPos.y - (item.y || 0.2);
        const dz = camPos.z - item.z;
        if (dx * dx + dy * dy + dz * dz > maxD * maxD) {
          this._hideLabelItem(item);
          continue;
        }
      }

      const scr = this.worldToScreen3D(item.x, item.y || 0.2, item.z, this._scrOut);
      if (!scr.visible) {
        this._hideLabelItem(item);
        continue;
      }

      const d = scr.distUnits;
      const closeStreetZoom = d <= 34;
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
        this._hideLabelItem(item);
        continue;
      }

      placedBoxes.push({ x0, y0, x1, y1 });
      if (!item._vis) {
        item.el.style.display = '';
        item._vis = true;
      }
      const qx = Math.round(scr.sx * 2) * 0.5;
      const qy = Math.round(y1 * 2) * 0.5;
      if (item._qx !== qx || item._qy !== qy) {
        item.el.style.transform = `translate(-50%, -100%) translate(${qx.toFixed(1)}px, ${qy.toFixed(1)}px)`;
        item._qx = qx;
        item._qy = qy;
      }
      if (item.type === 'line') {
        const sel = item.lineId === this.selectedLineId;
        if (item._sel !== sel) {
          item.el.classList.toggle('is-selected', sel);
          item._sel = sel;
        }
      }
    }
  }

  _stepKeyboardNavigation(dt) {
    if (this._keysDown.size === 0 || !this.terrain) return;

    if (this.followedTrainId && this.followMode === 'ride') {
      const lookSpeed = 1.35 * dt;
      if (this._keysDown.has('KeyA') || this._keysDown.has('ArrowLeft') || this._keysDown.has('KeyQ')) {
        this.rideYawOffset = Math.min(1.65, this.rideYawOffset + lookSpeed);
      }
      if (this._keysDown.has('KeyD') || this._keysDown.has('ArrowRight') || this._keysDown.has('KeyE')) {
        this.rideYawOffset = Math.max(-1.65, this.rideYawOffset - lookSpeed);
      }
      if (this._keysDown.has('KeyW') || this._keysDown.has('ArrowUp') || this._keysDown.has('KeyF')) {
        this.ridePitchOffset = Math.min(0.55, this.ridePitchOffset + lookSpeed * 0.7);
      }
      if (this._keysDown.has('KeyS') || this._keysDown.has('ArrowDown') || this._keysDown.has('KeyR')) {
        this.ridePitchOffset = Math.max(-0.55, this.ridePitchOffset - lookSpeed * 0.7);
      }
      return;
    }

    const panSpeed = Math.max(2.5, this.camDistance * 0.85) * dt;
    const rotSpeed = 1.55 * dt;
    const tiltSpeed = 1.05 * dt;

    let fwd = 0;
    let right = 0;
    if (this._keysDown.has('KeyW') || this._keysDown.has('ArrowUp')) fwd += 1;
    if (this._keysDown.has('KeyS') || this._keysDown.has('ArrowDown')) fwd -= 1;
    if (this._keysDown.has('KeyD') || this._keysDown.has('ArrowRight')) right += 1;
    if (this._keysDown.has('KeyA') || this._keysDown.has('ArrowLeft')) right -= 1;

    if (fwd !== 0 || right !== 0) {
      if (this.followedTrainId) {
        if (this.followMode === 'ride') {
          this.rideYawOffset = Math.max(-1.65, Math.min(1.65, this.rideYawOffset - right * rotSpeed));
          this.ridePitchOffset = Math.max(-0.55, Math.min(0.55, this.ridePitchOffset + fwd * tiltSpeed * 0.6));
        } else {
          if (right !== 0) this.orbitBy(right * rotSpeed);
          if (fwd !== 0) this.tiltBy(fwd * tiltSpeed * 0.8);
        }
      } else {
        const sinY = Math.sin(this.camYaw);
        const cosY = Math.cos(this.camYaw);
        const dx = (-sinY * fwd + cosY * right) * panSpeed;
        const dz = (-cosY * fwd - sinY * right) * panSpeed;
        const halfW = this._meshWUnits * 0.54;
        const halfH = this._meshHUnits * 0.54;
        this.desiredTarget.x = Math.max(-halfW, Math.min(halfW, this.desiredTarget.x + dx));
        this.desiredTarget.z = Math.max(-halfH, Math.min(halfH, this.desiredTarget.z + dz));
      }
    }

    if (this._keysDown.has('KeyQ')) this.orbitBy(-rotSpeed);
    if (this._keysDown.has('KeyE')) this.orbitBy(rotSpeed);
    if (this._keysDown.has('KeyR')) this.tiltBy(-tiltSpeed);
    if (this._keysDown.has('KeyF')) this.tiltBy(tiltSpeed);
  }

  _animate() {
    requestAnimationFrame(this._animate);
    const dt = Math.min(0.05, this._clock.getDelta());

    this._stepKeyboardNavigation(dt);
    this._updateTrains(dt);

    if (!this.followedTrainId && this.terrain) {
      this.desiredTarget.y = Math.max(0, this._sampleTerrainMeshY(this.desiredTarget.x, this.desiredTarget.z));
    }

    const smoothAlpha = 1 - Math.exp(-14 * dt);
    if (this.followedTrainId && this.followMode === 'track') {
      if (this._followFlyIn) {
        this.camTarget.x += (this.desiredTarget.x - this.camTarget.x) * smoothAlpha;
        this.camTarget.y += (this.desiredTarget.y - this.camTarget.y) * smoothAlpha;
        this.camTarget.z += (this.desiredTarget.z - this.camTarget.z) * smoothAlpha;
        const ddx = this.desiredTarget.x - this.camTarget.x;
        const ddy = this.desiredTarget.y - this.camTarget.y;
        const ddz = this.desiredTarget.z - this.camTarget.z;
        if (ddx * ddx + ddy * ddy + ddz * ddz < 0.0006) {
          this.camTarget.x = this.desiredTarget.x;
          this.camTarget.y = this.desiredTarget.y;
          this.camTarget.z = this.desiredTarget.z;
          this._followFlyIn = false;
        }
      } else {
        this.camTarget.x = this.desiredTarget.x;
        this.camTarget.y = this.desiredTarget.y;
        this.camTarget.z = this.desiredTarget.z;
      }
    } else {
      this.camTarget.x += (this.desiredTarget.x - this.camTarget.x) * smoothAlpha;
      this.camTarget.y += (this.desiredTarget.y - this.camTarget.y) * smoothAlpha;
      this.camTarget.z += (this.desiredTarget.z - this.camTarget.z) * smoothAlpha;
    }
    this.camDistance += (this.desiredDistance - this.camDistance) * smoothAlpha;
    this.camPitch += (this.desiredPitch - this.camPitch) * smoothAlpha;
    this.camYaw += (this.desiredYaw - this.camYaw) * smoothAlpha;

    this._syncCameraTransform();

    if (this.followedTrainId && this.followMode === 'track') {
      const ftv = this._trainVisualById.get(this.followedTrainId);
      if (ftv && ftv._bVis) {
        const ftr = ftv.simTrain;
        const fScr = this.worldToScreen3D(
          ftr.headWorld.x,
          ftr.headWorld.y + (ftv._cachedCarW || 0.03) * 1.45,
          ftr.headWorld.z,
          this._scrOut
        );
        if (fScr.visible) {
          const qx = Math.round(fScr.sx * 2) * 0.5;
          const qy = Math.round((fScr.sy - 6) * 2) * 0.5;
          if (ftv._bQx !== qx || ftv._bQy !== qy) {
            ftv.badgeEl.style.transform = `translate(-50%, -100%) translate(${qx.toFixed(1)}px, ${qy.toFixed(1)}px)`;
            ftv._bQx = qx;
            ftv._bQy = qy;
          }
        }
      }
    }

    if (this.isConstructing && this.lineRenderRecords.length > 0) {
      const step = (dt / 5.5) * this.constructionSpeed;
      this.buildProgress = Math.min(1.0, this.buildProgress + step);
      this._applyConstructionDrawRanges(this.buildProgress);

      const dist = this.camera.position.distanceTo(this.surveyCursorMesh.position);
      const upp = this._unitsPerPixelAtDist(dist);
      const pulse = (1.0 + Math.sin(performance.now() * 0.012) * 0.25) * Math.max(0.35, 9 * upp);
      this.surveyCursorMesh.scale.set(pulse, 1, pulse);

      if (this.buildProgress >= 1.0) {
        this.finishConstructionImmediately();
      }
    }

    if (this._bldgEnvUniforms) {
      this._bldgEnvUniforms.uTimeSec.value += dt;
    }
    if (this.timeCycleSpeed > 0) {
      this.setTimeOfDay((this.timeHours + dt * this.timeCycleSpeed) % 24);
      this.callbacks.onAtmosphereChange?.(this.timeHours, this.weatherMode);
    }
    this.weatherSky?.advance(dt, this.camera.position, this.camDistance);
    this._updateLabels();
    this.renderer.render(this.scene, this.camera);

    const now = performance.now();
    if (this.callbacks.onCameraChange && now - this._lastHudEmit > 50) {
      this._lastHudEmit = now;
      this.callbacks.onCameraChange({
        yawDeg: ((this.camYaw * RAD2DEG) % 360 + 360) % 360,
        pitchDeg: this.camPitch * RAD2DEG,
        is2D: this.is2DTopDown(),
        altitudeKm: (this.camera.position.y / WORLD_SCALE) / 1000
      });
    }
  }

  /**
   * Live rendering diagnostics (active draw calls, triangles, frustum-culled chunks, LOD & atmosphere state)
   */
  getPerfDiagnostics() {
    const info = this.renderer?.info?.render || {};
    let visibleChunks = 0;
    let culledChunks = 0;
    const lodCounts = [0, 0, 0];
    for (let i = 0; i < this._worldChunks.length; i++) {
      const ch = this._worldChunks[i];
      if (!ch.root.visible) culledChunks++;
      else {
        visibleChunks++;
        if (ch.currentLod >= 0 && ch.currentLod <= 2) lodCounts[ch.currentLod]++;
      }
    }
    let visibleTrackDetailChunks = 0;
    for (let i = 0; i < this._trackDetailChunks.length; i++) {
      if (this._trackDetailChunks[i].root.visible) visibleTrackDetailChunks++;
    }
    return {
      drawCalls: info.calls ?? 0,
      triangles: info.triangles ?? 0,
      totalChunks: this._worldChunks.length,
      visibleChunks,
      culledChunks,
      lod0Chunks: lodCounts[0],
      lod1Chunks: lodCounts[1],
      lod2Chunks: lodCounts[2],
      trackDetailChunks: this._trackDetailChunks.length,
      visibleTrackDetailChunks,
      farInstancedTrainCars: this._farTrainInstMesh?.count ?? 0,
      timeHours: Number(this.timeHours.toFixed(2)),
      weatherMode: this.weatherMode,
      nightFactor: Number(this._currentNightFactor.toFixed(3)),
      cloudInstances: this.weatherSky?.cloudInstMesh?.count ?? 0
    };
  }

  _bindEvents() {
    const dom = this.renderer.domElement;

    window.addEventListener('resize', () => {
      this._refreshViewportMetrics();
      this.renderer.setSize(this._viewW, this._viewH);
      this._syncCameraTransform();
    });

    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.followedTrainId) {
        this.followTrain(null);
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.metaKey || e.ctrlKey) return;
      if (
        e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD' ||
        e.code === 'KeyQ' || e.code === 'KeyE' || e.code === 'KeyR' || e.code === 'KeyF' ||
        e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight'
      ) {
        this._keysDown.add(e.code);
      }
    });

    window.addEventListener('keyup', e => {
      this._keysDown.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this._keysDown.clear();
    });

    dom.addEventListener(
      'wheel',
      e => {
        e.preventDefault();
        if (this.followedTrainId && this.followMode === 'ride') {
          this.rideFovDeg = Math.max(36, Math.min(68, this.rideFovDeg + e.deltaY * 0.025));
          return;
        }
        if (e.ctrlKey) {
          const factor = Math.exp(e.deltaY * 0.0085);
          this.zoomByFactor(factor, e.clientX, e.clientY);
        } else {
          const factor = Math.exp(e.deltaY * 0.0013);
          this.zoomByFactor(factor, e.clientX, e.clientY);
        }
      },
      { passive: false }
    );

    dom.addEventListener('dblclick', e => {
      if (!this.terrain || this.interactionMode === 'add_station') return;
      if (this.followedTrainId) {
        if (this.followMode === 'ride') this.resetRideLook();
        return;
      }
      const hit = this.screenToWorld3D(e.clientX, e.clientY);
      if (Math.abs(hit.wx) > this.terrain.widthM * 0.54 || Math.abs(hit.wz) > this.terrain.heightM * 0.54) return;
      this.desiredTarget.x = hit.ux;
      this.desiredTarget.z = hit.uz;
      this.desiredTarget.y = Math.max(0, hit.uy);
      this.desiredDistance = Math.max(this.minDistance, this.desiredDistance * 0.46);
      if (this.desiredPitch > 68 * DEG2RAD) {
        this.desiredPitch = 45 * DEG2RAD;
      }
    });

    dom.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
      this._refreshViewportMetrics();
      this._dragStartClient = { x: e.clientX, y: e.clientY };
      this._dragPrevClient = { x: e.clientX, y: e.clientY };

      if (this.followedTrainId && this.followMode === 'ride') {
        this._dragMode = 'ride_look';
        dom.setPointerCapture(e.pointerId);
        dom.style.cursor = 'grabbing';
        return;
      }

      const isOrbitGesture = Boolean(this.followedTrainId) || e.button === 2 || e.button === 1 || e.altKey || e.ctrlKey || e.shiftKey;
      this._dragMode = isOrbitGesture ? 'orbit' : 'pan';

      if (this._dragMode === 'pan' && this.terrain) {
        const hit = this.screenToWorld3D(e.clientX, e.clientY);
        this._panPlaneY = Math.max(0, hit.uy);
        this._panAnchorWorld = this.screenToWorld3D(e.clientX, e.clientY, this._panPlaneY);
      }

      dom.setPointerCapture(e.pointerId);
      if (this.interactionMode !== 'add_station') {
        dom.style.cursor = this._dragMode === 'orbit' ? 'move' : 'grabbing';
      }
    });

    dom.addEventListener('pointermove', e => {
      if (this._dragMode && this.terrain) {
        const dxPx = e.clientX - this._dragPrevClient.x;
        const dyPx = e.clientY - this._dragPrevClient.y;
        this._dragPrevClient = { x: e.clientX, y: e.clientY };

        if (this._dragMode === 'ride_look') {
          this.rideYawOffset = Math.max(-1.65, Math.min(1.65, this.rideYawOffset - dxPx * 0.0045));
          this.ridePitchOffset = Math.max(-0.55, Math.min(0.55, this.ridePitchOffset - dyPx * 0.0038));
        } else if (this._dragMode === 'orbit') {
          this.desiredYaw -= dxPx * 0.0062;
          this.desiredPitch = Math.max(
            this.minPitch,
            Math.min(this.maxPitch, this.desiredPitch + dyPx * 0.0052)
          );
          if (this.desiredPitch < 80 * DEG2RAD) {
            this.saved3DPitch = this.desiredPitch;
          }
        } else if (this._dragMode === 'pan' && !this.followedTrainId) {
          if (this._panAnchorWorld) {
            const curHit = this.screenToWorld3D(e.clientX, e.clientY, this._panPlaneY);
            const shiftX = this._panAnchorWorld.ux - curHit.ux;
            const shiftZ = this._panAnchorWorld.uz - curHit.uz;
            const halfW = this._meshWUnits * 0.56;
            const halfH = this._meshHUnits * 0.56;

            this.camTarget.x = Math.max(-halfW, Math.min(halfW, this.camTarget.x + shiftX));
            this.camTarget.z = Math.max(-halfH, Math.min(halfH, this.camTarget.z + shiftZ));
            this.desiredTarget.x = this.camTarget.x;
            this.desiredTarget.z = this.camTarget.z;
            this._syncCameraTransform();
            this._panAnchorWorld = this.screenToWorld3D(e.clientX, e.clientY, this._panPlaneY);
          }
        }
        return;
      }

      if (this.terrain && this.callbacks.onHoverCoords) {
        const now = performance.now();
        if (now - this._lastHoverRaycastMs < 40) return;
        this._lastHoverRaycastMs = now;
        const pt = this.screenToWorld3D(e.clientX, e.clientY);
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
      const wasMode = this._dragMode;
      if (this._dragMode) {
        this._dragMode = null;
        this._panAnchorWorld = null;
        if (dom.hasPointerCapture(e.pointerId)) {
          dom.releasePointerCapture(e.pointerId);
        }
        dom.style.cursor = this.interactionMode === 'add_station' ? 'crosshair' : 'grab';
      }

      const moved = Math.hypot(e.clientX - this._dragStartClient.x, e.clientY - this._dragStartClient.y);
      const allowClickPick = wasMode === 'pan' || (wasMode === 'orbit' && Boolean(this.followedTrainId));
      if (moved > 5 || !allowClickPick || e.button !== 0 || !this.terrain) return;

      const hit = this.screenToWorld3D(e.clientX, e.clientY);
      const { wx, wz } = hit;
      if (Math.abs(wx) > this.terrain.widthM * 0.5 || Math.abs(wz) > this.terrain.heightM * 0.5) return;

      if (this.interactionMode === 'add_station') {
        if (this.callbacks.onAddStationClick) {
          this.callbacks.onAddStationClick(wx, wz);
        }
        return;
      }

      const clickSx = e.clientX - this._canvasLeft;
      const clickSy = e.clientY - this._canvasTop;

      let nearestTrain = null;
      let bestTrainPx = 18;
      for (const tv of this.trainVisuals) {
        const hw = tv.simTrain.headWorld;
        const scr = this.worldToScreen3D(hw.x, hw.y, hw.z, this._scrOut);
        if (!scr.visible) continue;
        const dPx = Math.hypot(scr.sx - clickSx, scr.sy - clickSy);
        if (dPx < bestTrainPx) {
          bestTrainPx = dPx;
          nearestTrain = tv.simTrain;
        }
      }
      if (nearestTrain) {
        this.followTrain(nearestTrain.id);
        return;
      }

      const hitDist = this.camera.position.distanceTo(new THREE.Vector3(hit.ux, hit.uy, hit.uz));
      const pickRadiusM = Math.max(55, (this._unitsPerPixelAtDist(hitDist) * 16) / WORLD_SCALE);
      let bestLine = null;
      let bestDistM = pickRadiusM;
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
    if (obj.userData?.sharedResources) return;
    if (obj.geometry) obj.geometry.dispose();
    if (!obj.userData?.sharedMaterials && obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
      else obj.material.dispose();
    }
  }
}
