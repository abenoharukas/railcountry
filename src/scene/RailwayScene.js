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
  tunnelSectionFor,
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
import {
  RoadClearanceIndex,
  buildInstancedArchedPiers,
  buildPierToPierArchedViaductMesh,
  sampleViaductSpanArchedPiers,
  analyzeUrbanRoadRailCrossings,
  build3DRoadOverpassesAndPiers,
  addLevelCrossings3DToTrackChunks,
  RoadTrafficSystem
} from './viaductCrossings.js';
import { buildUnifiedPlanarRoadGeometries } from './roadNetworkMesh.js';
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
const BLDG_H_SCALE = 0.0100;
const STATION_SHED_H_SCALE = 0.0115;

// Spatial Chunking & Distance LOD Thresholds (1 unit = 100m -> 50 units = 5km)
const CHUNK_SIZE_U = 50;
const CHUNK_LOD0_DIST_3D = 95;   // < 9.5 km: full 11 architectural typologies + full trees + street casings + sheds
const CHUNK_LOD1_DIST_3D = 235;  // 9.5 - 23.5 km: 10-tri two-tone box LOD1 + street fill + thinned trees
const CHUNK_LOD0_DIST_2D = 78;
const CHUNK_LOD1_DIST_2D = 195;
const CHUNK_HYST_U = 6;          // ±600m hysteresis prevents boundary popping

// Progressive On-Demand Detail Hydration Thresholds (units; 1 unit = 100m)
// Stage 1 (Zoom < 26.5km): generate local block streets & ward station sheds first
// Stage 2 (Zoom < 17.5km): generate surrounding street-fronting buildings, trees & close-up 3D rail details
const CHUNK_ROAD_HYDRATE_3D = 265;
const CHUNK_ROAD_HYDRATE_2D = 225;
const CHUNK_BLDG_HYDRATE_3D = 175;
const CHUNK_BLDG_HYDRATE_2D = 152;
const RAIL_3D_HYDRATE_DIST = 235;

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
    if (dist > aMarkerParams.z || dist < 58.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float nearFade = smoothstep(58.0, 78.0, dist);
    float upp = (2.0 * max(0.4, dist) * uTanHalfFov) / max(1.0, uViewportH);
    float r = max(aMarkerParams.x, aMarkerParams.y * upp) * nearFade;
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
    this._netChunkMap = new Map();
    this._pendingUrbanRail3DJobs = [];
    this._pendingIntercityDetailJob = null;
    this._trackDetailChunks = [];
    this._shedArmGrid = new Map();
    this._stationZoneGrid = new Map();
    this._trackClearGrid = new Map();
    this._portalCutouts = [];
    this._portalCutGrid = new Map();
    this._portalCutTex = null;
    this._portalCutUniforms = {
      uPortalCutTex: { value: null },
      uPortalCutCount: { value: 0 },
      uPortalCutTexH: { value: 1.0 }
    };
    this.tunnelBoreGroup = new THREE.Group();
    this._macroTunnelMeshes = [];
    this.todRingGroup = null;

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
    this._roadClearIndex = new RoadClearanceIndex();
    this._roadTraffic = new RoadTrafficSystem({ worldScale: WORLD_SCALE });
    this._roadCrossingAnalysis = null;
    this._worldChunkMap = new Map();
    this._pendingUrbanRail3DJobs = [];
    this._pendingIntercityDetailJob = null;
    this._netChunkMap = new Map();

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
      reversedDepthBuffer: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.cursor = 'grab';
    this._refreshViewportMetrics();

    // Procedural Sky-to-Ground PMREM Environment Map so PBR trains (clearcoat/glass/metal)
    // and station canopies receive crisp, realistic sky reflections instead of black reflections.
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const envScene = new THREE.Scene();
      const envDomeGeo = new THREE.SphereGeometry(20, 32, 16);
      const envPos = envDomeGeo.attributes.position;
      const envCols = new Float32Array(envPos.count * 3);
      const skyTop = new THREE.Color(0x6e9bc8);
      const skyMid = new THREE.Color(0xdce6ee);
      const skyHor = new THREE.Color(0xf4eee2);
      const gndBot = new THREE.Color(0x6f7b65);
      const tmpEnvCol = new THREE.Color();
      for (let i = 0; i < envPos.count; i++) {
        const ny = envPos.getY(i) / 20;
        if (ny >= 0) {
          if (ny < 0.28) tmpEnvCol.copy(skyHor).lerp(skyMid, ny / 0.28);
          else tmpEnvCol.copy(skyMid).lerp(skyTop, (ny - 0.28) / 0.72);
        } else {
          tmpEnvCol.copy(skyHor).lerp(gndBot, Math.min(1, -ny * 3.0));
        }
        envCols[i * 3] = tmpEnvCol.r;
        envCols[i * 3 + 1] = tmpEnvCol.g;
        envCols[i * 3 + 2] = tmpEnvCol.b;
      }
      envDomeGeo.setAttribute('color', new THREE.BufferAttribute(envCols, 3));
      const envDome = new THREE.Mesh(
        envDomeGeo,
        new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })
      );
      envScene.add(envDome);
      const envRT = pmrem.fromScene(envScene, 0.035);
      this.scene.environment = envRT.texture;
      this.scene.environmentIntensity = 0.62;
      this._envRT = envRT;
      pmrem.dispose();
      envDomeGeo.dispose();
      envDome.material.dispose();
    } catch {
      this.scene.environment = null;
    }

    // Warm Sunlit Architectural Miniature Illumination (Golden Daylight -> Sunset -> Midnight City Lights — Zero Bloom!)
    const hemiLight = new THREE.HemisphereLight(0xf4f7fa, 0xa9b49a, 1.02);
    hemiLight.position.set(0, 300, 0);
    this.scene.add(hemiLight);
    this._hemiLight = hemiLight;

    const sunLight = new THREE.DirectionalLight(0xfff2da, 1.56);
    sunLight.position.set(-290, 370, 230);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    // World scale is 1 unit = 100m (trains ~0.04 high, roads 0.004 proud of terrain),
    // so keep shadow bias/normalBias tightly scaled to avoid acne and peter-panning.
    sunLight.shadow.bias = -0.00018;
    sunLight.shadow.normalBias = 0.0022;
    sunLight.shadow.camera.near = 15;
    sunLight.shadow.camera.far = 230;
    sunLight.shadow.camera.left = -36;
    sunLight.shadow.camera.right = 36;
    sunLight.shadow.camera.top = 36;
    sunLight.shadow.camera.bottom = -36;
    this.scene.add(sunLight);
    this.scene.add(sunLight.target);
    this._sunLight = sunLight;
    this._sunDirUnit = new THREE.Vector3(-290, 370, 230).normalize();
    this._shadowHalfSize = 36;

    const fillLight = new THREE.DirectionalLight(0xdce7f2, 0.30);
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
    this._treeMat = this._createCityRtTreeMaterial();
    this._broadTreeGeo = buildBroadleafGeometry();
    this._conifTreeGeo = buildConiferGeometry();
    this._wardShedFrameMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.74,
      metalness: 0.10
    });
    this._wardShedGlassMat = new THREE.MeshStandardMaterial({
      color: 0x628c9c,
      transparent: true,
      opacity: 0.52,
      roughness: 0.16,
      metalness: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this._streetCaseMat = this._createCityRtSidewalkMaterial(-2);
    this._streetFillMat = this._createCityRtRoadFillMaterial(-2);
    this._avenueCaseMat = this._createCityRtSidewalkMaterial(-2);
    this._avenueFillMat = this._createCityRtRoadFillMaterial(-2);
    this._hwyGroundFillMat = this._createCityRtRoadFillMaterial(-2);
    this._coastLineMat = new THREE.LineBasicMaterial({
      color: 0x4f88b0,
      transparent: true,
      opacity: 0.76
    });
    this._riverBankMat = new THREE.MeshLambertMaterial({
      color: 0x6b95b3,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    this._riverWaterMat = new THREE.MeshPhongMaterial({
      color: 0x7caac9,
      specular: 0xe6f2f8,
      shininess: 68,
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

    // Authentic Japanese EMU bogie bolster & underframe lift (+0.075 * carW -> ~0.95 m floor height above rail head)
    const CABIN_LIFT_Y = 0.075;
    const addBox = (w, h, d, x, y, z, mat, rx = 0) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      mesh.position.set(x, y + CABIN_LIFT_Y, z);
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
      sideGlass.position.set(sx * 0.462, 0.652 + CABIN_LIFT_Y, -0.02);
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
    frontGlass.position.set(0, 0.655 + CABIN_LIFT_Y, 3.025);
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

    // 4. Underground tunnel interior bores, luminaires & wall cables: render onboard or within LOD0 close/medium view (< 9.5 km)
    const showTunnelInteriors = inRide || this.camDistance < 95;
    if (this.tunnelBoreGroup.visible !== showTunnelInteriors) {
      this.tunnelBoreGroup.visible = showTunnelInteriors;
    }

    // 5. Macro-only GIS overlays (depthTest:false dashed tunnel ribbons & TOD boundary rings): strictly hidden onboard & close-up (< 5.8 km)!
    const showMacroOverlays = !inRide && this.camDistance > 58;
    if (this.todRingGroup && this.todRingGroup.visible !== showMacroOverlays) {
      this.todRingGroup.visible = showMacroOverlays;
    }
    for (let i = 0; i < this._macroTunnelMeshes.length; i++) {
      if (this._macroTunnelMeshes[i].visible !== showMacroOverlays) {
        this._macroTunnelMeshes[i].visible = showMacroOverlays;
      }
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
      const carW = WORLD_SCALE / MODEL_UNITS_PER_M;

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
        localEye.set(+0.14, 0.725, -0.25);
      } else if (this.rideSeat === 'right') {
        localEye.set(-0.14, 0.725, -0.25);
      } else {
        localEye.set(0.0, 0.775, +2.38);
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
      if (this.seaMesh && this.seaMesh.visible === inTunnelNow) {
        this.seaMesh.visible = !inTunnelNow;
      }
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
      if (this.seaMesh && !this.seaMesh.visible) {
        this.seaMesh.visible = true;
      }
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

    // Update dynamic sun shadow frustum centered around active focus point (texel-snapped to eliminate shimmer)
    if (this._sunLight && this._sunLight.castShadow && this._sunDirUnit) {
      const focusPos = (this.followedTrainId && this.followMode === 'ride' && this._rideInited)
        ? this._ridePos
        : this.camTarget;
      const dist = (this.followedTrainId && this.followMode === 'ride') ? 14 : this.camDistance;
      const halfSize = Math.max(3.2, Math.min(80, dist * 0.74));
      if (Math.abs(halfSize - this._shadowHalfSize) > 0.9) {
        this._shadowHalfSize = halfSize;
        const sc = this._sunLight.shadow.camera;
        sc.left = -halfSize;
        sc.right = halfSize;
        sc.top = halfSize;
        sc.bottom = -halfSize;
        sc.updateProjectionMatrix();
      }
      const texelSize = (this._shadowHalfSize * 2) / 2048;
      const snapX = Math.round(focusPos.x / texelSize) * texelSize;
      const snapZ = Math.round(focusPos.z / texelSize) * texelSize;
      this._sunLight.target.position.set(snapX, focusPos.y, snapZ);
      this._sunLight.position.set(
        snapX + this._sunDirUnit.x * 110,
        focusPos.y + this._sunDirUnit.y * 110,
        snapZ + this._sunDirUnit.z * 110
      );
      this._sunLight.target.updateMatrixWorld();
    }

    // Update 3D Camera Frustum (pass reversedDepth for Three.js r187 Reverse-Z projection!) & Spatial Chunk LODs
    this._projScreenMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(
      this._projScreenMatrix,
      this.camera.coordinateSystem,
      this.camera.reversedDepth
    );
    this._updateChunkVisibilityAndLod();
    this._roadTraffic?.update(0, this.trainSim?.trains || [], this.camera.position, Boolean(this.followedTrainId && this.followMode === 'ride'), this.camDistance);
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

  focusStation(stEntry) {
    if (!stEntry) {
      this.focusedStationId = null;
      this.followTrain(null);
      return;
    }
    this.followTrain(null, null, { keepStationHud: true });
    this.focusedStationId = stEntry.id;
    const ux = stEntry.x * WORLD_SCALE;
    const uz = stEntry.z * WORLD_SCALE;
    const terrY = Math.max(0, this._sampleTerrainMeshY(ux, uz));
    const relM = Number.isFinite(stEntry.railRelElevM) ? stEntry.railRelElevM : 6.0;
    const deckY = terrY + Math.max(0, relM) * ELEV_SCALE;

    this._ensureImmediateDetailAroundPoint(ux, uz);
    this.desiredTarget.x = ux;
    this.desiredTarget.y = deckY;
    this.desiredTarget.z = uz;
    const closeDist = stEntry.isMain ? 1.85 : stEntry.isTransfer ? 1.32 : 1.02;
    this.desiredDistance = Math.max(this.minDistance, Math.min(this.maxDistance, closeDist));
    if (this.desiredPitch > 48 * DEG2RAD || this.desiredPitch < 18 * DEG2RAD) {
      this.desiredPitch = 34 * DEG2RAD;
    }
  }

  followTrain(trainId, mode = null, opts = {}) {
    const prevId = this.followedTrainId;
    this.followedTrainId = trainId;
    if (trainId || !opts.keepStationHud) {
      this.focusedStationId = null;
    }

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
        this._updateTrains(0);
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
      this._ensureImmediateDetailAroundPoint(
        found.headWorld.x,
        found.headWorld.z,
        found.line?.id || found.route?.legs?.[0]?.line?.id || null
      );
    }
    this._syncFollowedTrainDetail();

    if (this.callbacks.onSelectTrain) {
      this.callbacks.onSelectTrain(found, this.followMode, this.rideSeat, opts);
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
        bakedGrp.traverse((o) => {
          if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; }
        });
        carHolder.add(bakedGrp);
        simpleMeshes.push(bakedGrp);
      } else {
        const { geometry, flip } = getCarGeometry(cls, ci, cls.carCount, tv.simTrain.lineIndex);
        const carMesh = new THREE.Mesh(geometry, trainMat);
        if (flip) carMesh.rotation.y = Math.PI;
        carMesh.castShadow = true;
        carMesh.receiveShadow = false;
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
          grp.traverse((o) => {
            if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; }
          });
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
      this._updateTrains(0);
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
    this._ridePos.set(anchor.x, anchor.rideY ?? anchor.y, anchor.z);
    this._rideDir.set(anchor.rideTx ?? anchor.tx ?? 0, anchor.rideTy ?? anchor.ty ?? 0, anchor.rideTz ?? anchor.tz ?? 1).normalize();
    this._rideInited = true;
  }

  _clearTrainTrail() {
    this._clearGroup(this.trainTrailGroup);
    this._trailPoints = [];
    this._trailTrainId = null;
    this._trailLine = null;
    this._trailOriginRing = null;
  }

  _updateTrainTrail() {
    this.trainTrailGroup.visible = false;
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

    // 1. Directional Sun/Moon key light + hemisphere sky/ground bounce + PMREM env balance
    if (this._sunLight) {
      if (this._sunDirUnit) {
        this._sunDirUnit.copy(atm.mainLightDir).normalize();
        const tPos = this._sunLight.target.position;
        this._sunLight.position.set(
          tPos.x + this._sunDirUnit.x * 110,
          tPos.y + this._sunDirUnit.y * 110,
          tPos.z + this._sunDirUnit.z * 110
        );
      } else {
        this._sunLight.position.copy(atm.mainLightDir).multiplyScalar(520);
      }
      this._sunLight.color.copy(atm.mainLightColor);
      this._sunLight.intensity = atm.mainLightIntensity * 1.04;
    }
    if (this.scene.environment) {
      this.scene.environmentIntensity = 0.64 * (1 - nf * 0.68) * (1 - tf * 0.16);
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

    // 5. Under-viaduct arched shopfront glazing & platform canopies warm interior glow
    if (this._wardShedGlassMat) {
      this._wardShedGlassMat.color.setHex(0x628c9c).lerp(this._atmColorA.setHex(0xffe1ad), nf * 0.82);
      this._wardShedGlassMat.emissive.setHex(0xffc978);
      this._wardShedGlassMat.emissiveIntensity = nf * 0.84;
      this._wardShedGlassMat.opacity = 0.52 + nf * 0.30;
    }
    if (this._canopyMaterials?.glassRoof) {
      this._canopyMaterials.glassRoof.emissive.setHex(0xffcf86);
      this._canopyMaterials.glassRoof.emissiveIntensity = nf * 0.45;
    }

    // 6. Unified CityRT warm charcoal-taupe road asphalt (0x5c5753) & stone sidewalk (0xd9d1c3) across ALL road tiers & bridges!
    const tmpCaseCol = this._atmColorA
      .setHex(0xd9d1c3)
      .lerp(this._atmColorB.setHex(0x3a4048), nf * 0.78);
    if (this._streetCaseMat) this._streetCaseMat.color.copy(tmpCaseCol);
    if (this._avenueCaseMat) this._avenueCaseMat.color.copy(tmpCaseCol);
    if (this._hwyCaseMat?.uniforms?.uColor) this._hwyCaseMat.uniforms.uColor.value.copy(tmpCaseCol);

    const tmpFillCol = this._atmColorA
      .setHex(0x5c5753)
      .lerp(this._atmColorB.setHex(0x282c32), nf * 0.72);
    if (this._streetFillMat) this._streetFillMat.color.copy(tmpFillCol);
    if (this._avenueFillMat) this._avenueFillMat.color.copy(tmpFillCol);
    if (this._hwyGroundFillMat) this._hwyGroundFillMat.color.copy(tmpFillCol);
    if (this._hwyFillMat?.uniforms?.uColor) this._hwyFillMat.uniforms.uColor.value.copy(tmpFillCol);
    if (this._roadBridgeMat) {
      this._roadBridgeMat.color.setHex(0xffffff).lerp(this._atmColorB.setHex(0x788292), nf * 0.45);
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

  _precomputeSmoothStakeY(
    stakes,
    elevMode = 'auto',
    flatZones = null,
    corridorHalfWU = 0.08,
    railYOffset = 0.0221,
    minViaductClearU = 0.084
  ) {
    const n = stakes.length;
    if (n === 0) return;
    const ys = new Float32Array(n);
    const isPortalZone = new Uint8Array(n);
    const isFlatZone = new Uint8Array(n);

    // Distance along corridor (meters) to nearest tunnel stake
    const distToTunnelM = new Float32Array(n).fill(1e6);
    for (let i = 0; i < n; i++) {
      if (stakes[i].struct === 'tunnel') distToTunnelM[i] = 0;
    }
    for (let i = 1; i < n; i++) {
      const step = Math.max(1, (stakes[i].distM ?? i * 25) - (stakes[i - 1].distM ?? (i - 1) * 25));
      if (distToTunnelM[i - 1] + step < distToTunnelM[i]) {
        distToTunnelM[i] = distToTunnelM[i - 1] + step;
      }
    }
    for (let i = n - 2; i >= 0; i--) {
      const step = Math.max(1, (stakes[i + 1].distM ?? (i + 1) * 25) - (stakes[i].distM ?? i * 25));
      if (distToTunnelM[i + 1] + step < distToTunnelM[i]) {
        distToTunnelM[i] = distToTunnelM[i + 1] + step;
      }
    }

    for (let i = 0; i < n; i++) {
      const s = stakes[i];
      const cx = s.x * WORLD_SCALE;
      const cz = s.z * WORLD_SCALE;
      const terrY = this._sampleTerrainMeshY(cx, cz);
      const rawDesignY = Number.isFinite(s.designY) ? this.elevToY(s.designY) : terrY + 0.018;
      if (elevMode === 'viaduct' || s.struct === 'bridge') {
        ys[i] = Math.max(rawDesignY, Math.max(0, terrY) + minViaductClearU);
      } else if (s.struct === 'tunnel') {
        ys[i] = Math.min(rawDesignY, terrY - 0.035);
      } else if (distToTunnelM[i] <= 95) {
        // Portal approach earthwork cutting: follow design grade smoothly into the tunnel mouth without climbing over mountain toe!
        ys[i] = Math.max(0.008, rawDesignY);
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
        const a = Math.max(1, i - 14);
        const b = Math.min(n - 2, i + 14);
        for (let k = a; k <= b; k++) isPortalZone[k] = 1;
      }
    }

    const tmp = new Float32Array(n);
    for (let pass = 0; pass < 8; pass++) {
      tmp[0] = ys[0];
      tmp[n - 1] = ys[n - 1];
      for (let i = 1; i < n - 1; i++) {
        const isViaductStake = elevMode === 'viaduct' || stakes[i].struct === 'bridge';
        const atFlatBoundary = isFlatZone[i] && (!isFlatZone[i - 1] || !isFlatZone[i + 1]);
        if (isFlatZone[i] && !(pass >= 5 && atFlatBoundary)) {
          tmp[i] = ys[i];
        } else if (pass < 5 || isViaductStake || isPortalZone[i] || atFlatBoundary) {
          tmp[i] = 0.25 * ys[i - 1] + 0.5 * ys[i] + 0.25 * ys[i + 1];
        } else {
          tmp[i] = ys[i];
        }
      }
      ys.set(tmp);
    }

    // Strict sub-segment & transverse terrain-triangle clearance pass on open non-tunnel corridors (> 88 m from tunnel portals).
    // Any remaining terrain above railY within <= 88 m of a tunnel portal is cleanly excavated into a 3D approach cutting trench!
    const lift = new Float32Array(n);
    const minRailClearAboveTerr = 0.0048;
    for (let i = 0; i < n - 1; i++) {
      const a = stakes[i];
      const b = stakes[i + 1];
      if (a.struct === 'tunnel' || b.struct === 'tunnel') continue;
      const aIsBridge = elevMode === 'viaduct' || a.struct === 'bridge';
      const bIsBridge = elevMode === 'viaduct' || b.struct === 'bridge';
      if (!aIsBridge && !bIsBridge && Math.min(distToTunnelM[i], distToTunnelM[i + 1]) <= 88) {
        continue;
      }
      const spanM = Math.max(4, (b.distM ?? (i + 1) * 25) - (a.distM ?? i * 25));
      const steps = Math.max(4, Math.min(10, Math.ceil(spanM / 6)));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const ux = (a.x + (b.x - a.x) * t) * WORLD_SCALE;
        const uz = (a.z + (b.z - a.z) * t) * WORLD_SCALE;
        let tx = a.tx + (b.tx - a.tx) * t;
        let tz = a.tz + (b.tz - a.tz) * t;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl;
        tz /= tl;
        const nx = -tz;
        const nz = tx;
        const yInterp = ys[i] * (1 - t) + ys[i + 1] * t;
        const reqClear = (aIsBridge || bIsBridge) ? (minViaductClearU - 0.004) : (minRailClearAboveTerr - railYOffset);

        for (const latMul of [-1, -0.5, 0, 0.5, 1]) {
          const sx = ux + nx * (corridorHalfWU * latMul);
          const sz = uz + nz * (corridorHalfWU * latMul);
          const terrY = this._sampleTerrainMeshY(sx, sz);
          const needY = Math.max(0.008, terrY + reqClear);
          const deficit = needY - yInterp;
          if (deficit > 0) {
            if (deficit > lift[i]) lift[i] = deficit;
            if (deficit > lift[i + 1]) lift[i + 1] = deficit;
          }
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (lift[i] > 0) ys[i] += lift[i];
    }
    // Upward-only monotonic smoothing of lifted open-ground stakes so grades stay silky-smooth without losing clearance
    for (let pass = 0; pass < 2; pass++) {
      tmp[0] = ys[0];
      tmp[n - 1] = ys[n - 1];
      for (let i = 1; i < n - 1; i++) {
        if (stakes[i].struct === 'tunnel') {
          tmp[i] = ys[i];
        } else {
          tmp[i] = Math.max(ys[i], 0.25 * ys[i - 1] + 0.5 * ys[i] + 0.25 * ys[i + 1]);
        }
      }
      ys.set(tmp);
    }

    for (let i = 0; i < n; i++) {
      stakes[i].renderY = ys[i];
      stakes[i]._distToTunnelM = distToTunnelM[i];
    }
  }

  _computeThroatStats(lines) {
    const throatStats = new Map();
    const ensureStat = st => {
      if (!throatStats.has(st.id)) {
        throatStats.set(st.id, { st, posMaxTc: 0, negMaxTc: 0, maxTc: 0, colorHex: 0xb83a28 });
      }
      return throatStats.get(st.id);
    };
    for (const line of lines || []) {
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
    return throatStats;
  }

  _effectiveIntercityTunnelTrackCount(line, allLines, d0, d1, flags = null) {
    const tc = line.trackSpec.trackCount;
    if (tc >= 4) return 4;
    const totalM = line.stakes[line.stakes.length - 1]?.distM ?? 0;
    const padM = 55;
    const lo = Math.min(d0, d1) - padM;
    const hi = Math.max(d0, d1) + padM;
    if (tc === 2) {
      const zones = line._cachedPassingZones || (line._cachedPassingZones = computeLinePassingZones(line, allLines));
      for (let i = 0; i < zones.length; i++) {
        const z = zones[i];
        if (hi >= z.distM - PASSING_TURNOUT_HALF_M && lo <= z.distM + PASSING_TURNOUT_HALF_M) {
          return 4;
        }
      }
      return 2;
    }
    // Single-track line: check passing sidings (+1.15 -> needs 4-track width to cover +7.1m!) and station loops (±0.5 -> 2-track)
    const sidings = line.passingSidings || [];
    for (let i = 0; i < sidings.length; i++) {
      const sM = Number.isFinite(sidings[i].distM) ? sidings[i].distM : (sidings[i].distKm || 0) * 1000;
      if (hi >= sM - SIDING_HALF_LEN_M && lo <= sM + SIDING_HALF_LEN_M) {
        return 4;
      }
    }
    const hasLoops = flags ? flags.hasSingleStationLoops : totalM > 800;
    if (hasLoops && (lo <= SINGLE_TURNOUT_END_M || hi >= totalM - SINGLE_TURNOUT_END_M)) {
      return 2;
    }
    return 1;
  }

  _addTrackClearSegment(ax, az, bx, bz, yA, yB, halfClearU, lineId, isBridge = false, isTunnel = false, isTram = false) {
    const CELL = 0.5;
    const seg = { ax, az, bx, bz, yA, yB, halfClearU, lineId, isBridge, isTunnel, isTram };
    const pad = halfClearU + 0.06;
    const c0 = Math.floor((Math.min(ax, bx) - pad) / CELL);
    const c1 = Math.floor((Math.max(ax, bx) + pad) / CELL);
    const r0 = Math.floor((Math.min(az, bz) - pad) / CELL);
    const r1 = Math.floor((Math.max(az, bz) + pad) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = packChunkKey(c, r);
        let bkt = this._trackClearGrid.get(key);
        if (!bkt) {
          bkt = [];
          this._trackClearGrid.set(key, bkt);
        }
        bkt.push(seg);
      }
    }
  }

  _registerStakesClearance(stakes, i0, i1, lane, physSpacing, railYOffset, halfClearU, lineId, elevMode = 'auto', isTram = false) {
    if (!stakes || i1 <= i0) return;
    const laneOffU = lane * physSpacing;
    let prevX = 0, prevZ = 0, prevY = 0, prevTunnel = false, prevBridge = false;
    for (let i = i0; i <= i1; i++) {
      const s = stakes[i];
      const tl = Math.hypot(s.tx, s.tz) || 1;
      const nx = -s.tz / tl;
      const nz = s.tx / tl;
      const ux = s.x * WORLD_SCALE + nx * laneOffU;
      const uz = s.z * WORLD_SCALE + nz * laneOffU;
      const uy = this._stake3DY(s, railYOffset, elevMode);
      const isTun = elevMode === 'tunnel' || s.struct === 'tunnel';
      const isBr = elevMode === 'viaduct' || s.struct === 'bridge';
      if (i > i0) {
        const spanTun = prevTunnel && isTun;
        const spanBr = !spanTun && (prevBridge || isBr) && !(prevTunnel || isTun);
        this._addTrackClearSegment(prevX, prevZ, ux, uz, prevY, uy, halfClearU, lineId, spanBr, spanTun, isTram);
      }
      prevX = ux;
      prevZ = uz;
      prevY = uy;
      prevTunnel = isTun;
      prevBridge = isBr;
    }
  }

  _registerCurvedClearance(stakes, d0, d1, laneFn, physSpacing, railYOffset, halfClearU, lineId, elevMode = 'auto', steps = 16, isTram = false) {
    const spanM = Math.abs(d1 - d0);
    if (!stakes || spanM < 3) return;
    let prevX = 0, prevZ = 0, prevY = 0, prevTun = false, prevBr = false;
    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      const d = d0 + (d1 - d0) * u;
      const lane = laneFn(u, d);
      const s = this.trainSim.sampleStake(stakes, d);
      const tl = Math.hypot(s.tx, s.tz) || 1;
      const nx = -s.tz / tl;
      const nz = s.tx / tl;
      const ux = s.x * WORLD_SCALE + nx * (lane * physSpacing);
      const uz = s.z * WORLD_SCALE + nz * (lane * physSpacing);
      const uy = this._stake3DY(s, railYOffset, elevMode);
      const isTun = elevMode === 'tunnel' || s.struct === 'tunnel';
      const isBr = elevMode === 'viaduct' || s.struct === 'bridge';
      if (k > 0) {
        const spanTun = prevTun && isTun;
        const spanBr = !spanTun && (prevBr || isBr) && !(prevTun || isTun);
        this._addTrackClearSegment(prevX, prevZ, ux, uz, prevY, uy, halfClearU, lineId, spanBr, spanTun, isTram);
      }
      prevX = ux;
      prevZ = uz;
      prevY = uy;
      prevTun = isTun;
      prevBr = isBr;
    }
  }

  _isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipLineId = null) {
    const CELL = 0.5;
    const c0 = Math.floor((ux - radU - 0.04) / CELL);
    const c1 = Math.floor((ux + radU + 0.04) / CELL);
    const r0 = Math.floor((uz - radU - 0.04) / CELL);
    const r1 = Math.floor((uz + radU + 0.04) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._trackClearGrid.get(packChunkKey(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (skipLineId && seg.lineId === skipLineId) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9
            ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq))
            : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          const dist = Math.hypot(ux - px, uz - pz);
          if (dist < seg.halfClearU + radU) {
            const railY = seg.yA + (seg.yB - seg.yA) * t;
            // Train kinematic gauge spans [railY + 0.0020 .. railY + 0.0455]
            if (yTop >= railY + 0.0020 && yBot <= railY + 0.0455) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  _isBoxClearOfTunnelTracks(ux, uz, radU, yBot, yTop, skipLineId = null) {
    const CELL = 0.5;
    const c0 = Math.floor((ux - radU - 0.04) / CELL);
    const c1 = Math.floor((ux + radU + 0.04) / CELL);
    const r0 = Math.floor((uz - radU - 0.04) / CELL);
    const r1 = Math.floor((uz + radU + 0.04) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._trackClearGrid.get(packChunkKey(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (!seg.isTunnel) continue;
          if (skipLineId && seg.lineId === skipLineId) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9
            ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq))
            : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            const railY = seg.yA + (seg.yB - seg.yA) * t;
            if (yTop >= railY + 0.0020 && yBot <= railY + 0.0455) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  _isFootprintClearOfSurfaceTracks(ux, uz, radU) {
    const CELL = 0.5;
    const c0 = Math.floor((ux - radU - 0.04) / CELL);
    const c1 = Math.floor((ux + radU + 0.04) / CELL);
    const r0 = Math.floor((uz - radU - 0.04) / CELL);
    const r1 = Math.floor((uz + radU + 0.04) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._trackClearGrid.get(packChunkKey(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9
            ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq))
            : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            return false;
          }
        }
      }
    }
    return true;
  }

  _maxTrackRailYInRadius(ux, uz, radU) {
    const CELL = 0.5;
    const pad = radU + 0.08;
    const c0 = Math.floor((ux - pad) / CELL);
    const c1 = Math.floor((ux + pad) / CELL);
    const r0 = Math.floor((uz - pad) / CELL);
    const r1 = Math.floor((uz + pad) / CELL);
    let maxY = -Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._trackClearGrid.get(packChunkKey(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9
            ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq))
            : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) <= seg.halfClearU + radU) {
            const yHere = seg.yA + (seg.yB - seg.yA) * t;
            const hi = Math.max(yHere, Math.min(seg.yA, seg.yB));
            if (hi > maxY) maxY = hi;
          }
        }
      }
    }
    return maxY;
  }

  _sampleCorridorRailY(lineId, ux, uz, fallbackY) {
    const CELL = 0.5;
    const pad = 0.20;
    const c0 = Math.floor((ux - pad) / CELL);
    const c1 = Math.floor((ux + pad) / CELL);
    const r0 = Math.floor((uz - pad) / CELL);
    const r1 = Math.floor((uz + pad) / CELL);
    let bestSameD = Infinity;
    let bestSameY = NaN;
    let bestNearD = Infinity;
    let bestNearY = NaN;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._trackClearGrid.get(packChunkKey(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9
            ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq))
            : 0;
          const d = Math.hypot(ux - (seg.ax + vx * t), uz - (seg.az + vz * t));
          if (d > 0.18) continue;
          const yHere = seg.yA + (seg.yB - seg.yA) * t;
          if (lineId && seg.lineId === lineId) {
            if (d < bestSameD) {
              bestSameD = d;
              bestSameY = yHere;
            }
          } else if (Math.abs(yHere - fallbackY) < 0.048 && d < bestNearD) {
            bestNearD = d;
            bestNearY = yHere;
          }
        }
      }
    }
    if (Number.isFinite(bestSameY)) return bestSameY;
    if (Number.isFinite(bestNearY)) return bestNearY;
    return fallbackY;
  }

  _minSurfaceTrackRailYNear(ux, uz, radU, refY) {
    const CELL = 0.5;
    const c0 = Math.floor((ux - radU) / CELL);
    const c1 = Math.floor((ux + radU) / CELL);
    const r0 = Math.floor((uz - radU) / CELL);
    const r1 = Math.floor((uz + radU) / CELL);
    let minRailY = Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._trackClearGrid.get(packChunkKey(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9
            ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq))
            : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            const railY = seg.yA + (seg.yB - seg.yA) * t;
            if (Math.abs(refY - railY) < 0.068 && railY < minRailY) {
              minRailY = railY;
            }
          }
        }
      }
    }
    return minRailY;
  }

  _maxUnderpassRailYBelow(ux, uz, radU, deckTopY, skipLineId = null) {
    const CELL = 0.5;
    const c0 = Math.floor((ux - radU) / CELL);
    const c1 = Math.floor((ux + radU) / CELL);
    const r0 = Math.floor((uz - radU) / CELL);
    const r1 = Math.floor((uz + radU) / CELL);
    let maxLowerY = -Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._trackClearGrid.get(packChunkKey(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          if (skipLineId && seg.lineId === skipLineId) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9
            ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq))
            : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            const railY = seg.yA + (seg.yB - seg.yA) * t;
            const diff = deckTopY - railY;
            if (diff > -0.006 && diff < 0.098 && railY > maxLowerY) {
              maxLowerY = railY;
            }
          }
        }
      }
    }
    return maxLowerY;
  }

  _addPortalCutoutRecord(rec) {
    this._portalCutouts.push(rec);
    const CELL = 0.8;
    const c0 = Math.floor((rec.ox - rec.maxReachU) / CELL);
    const c1 = Math.floor((rec.ox + rec.maxReachU) / CELL);
    const r0 = Math.floor((rec.oz - rec.maxReachU) / CELL);
    const r1 = Math.floor((rec.oz + rec.maxReachU) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = packChunkKey(c, r);
        let bkt = this._portalCutGrid.get(key);
        if (!bkt) {
          bkt = [];
          this._portalCutGrid.set(key, bkt);
        }
        bkt.push(rec);
      }
    }
  }

  _isTerrainCutOutAt(ux, uy, uz) {
    if (this._portalCutouts.length === 0) return false;
    const CELL = 0.8;
    const bkt = this._portalCutGrid.get(packChunkKey(Math.floor(ux / CELL), Math.floor(uz / CELL)));
    if (!bkt) return false;
    for (let i = 0; i < bkt.length; i++) {
      const c = bkt[i];
      const dx = ux - c.ox;
      const dz = uz - c.oz;
      if (Math.abs(dx) > c.maxReachU || Math.abs(dz) > c.maxReachU) continue;
      const along = dx * c.dirX + dz * c.dirZ;
      if (along < -c.backLenU || along > c.fwdLenU) continue;
      const lat = Math.abs(-dx * c.dirZ + dz * c.dirX);
      const floorY = c.oy + Math.min(0.0, along) * c.floorSlope;
      if (along >= 0.0) {
        if (uy >= floorY - 0.025 && uy <= c.oy + c.crownH && lat <= c.halfW) return true;
      } else {
        const trenchHalfW = c.halfW + Math.max(0.0, uy - floorY) * c.batterSlope;
        if (uy >= floorY - 0.025 && lat <= trenchHalfW) return true;
      }
    }
    return false;
  }

  _collectLineTunnelCutouts(stakes, getTrackCountFn, railYOffset = 0.0221) {
    if (!stakes || stakes.length < 3) return;
    const n = stakes.length;
    let runStart = -1;
    for (let i = 0; i <= n; i++) {
      const isTun = i < n && stakes[i].struct === 'tunnel';
      if (isTun && runStart < 0) {
        runStart = i;
      } else if (!isTun && runStart >= 0) {
        const firstTun = runStart;
        const lastTun = i - 1;
        const d0 = stakes[firstTun].distM ?? 0;
        const d1 = stakes[lastTun].distM ?? d0;
        const effTc = getTrackCountFn(d0, d1);
        const spec = tunnelSectionFor(effTc);
        const baseHalfWU = spec.halfWidthM * WORLD_SCALE + 0.011;
        const portalCrownHU = (spec.crownM + 1.55) * ELEV_SCALE;

        const emitPortalAndApproach = (sOutIdx, sInIdx, stepOutSign) => {
          const sOut = stakes[sOutIdx];
          const sIn = stakes[sInIdx];
          const mx = (sOut.x + sIn.x) * 0.5 * WORLD_SCALE;
          const mz = (sOut.z + sIn.z) * 0.5 * WORLD_SCALE;
          const my = (this._stake3DY(sOut, 0.014) + this._stake3DY(sIn, 0.014)) * 0.5;
          let dirX = (sIn.x - sOut.x) * WORLD_SCALE;
          let dirZ = (sIn.z - sOut.z) * WORLD_SCALE;
          const halfSpanU = Math.hypot(dirX, dirZ) * 0.5;
          const dl = Math.hypot(dirX, dirZ) || 1e-4;
          dirX /= dl;
          dirZ /= dl;

          const outY = this._stake3DY(sOut, 0.014);
          const floorSlope = halfSpanU > 1e-4 ? (my - outY) / halfSpanU : 0.0;
          const backU = Math.max(0.18, halfSpanU + 0.05);
          const fwdU = 0.34;
          const maxReachU = Math.max(backU, fwdU) + baseHalfWU + 0.22;

          // 1. Portal mouth hole (capped at crownH inside mountain so mountain top stays intact!) + immediate front apron
          this._addPortalCutoutRecord({
            ox: mx,
            oy: my,
            oz: mz,
            maxReachU,
            dirX,
            dirZ,
            halfW: baseHalfWU,
            backLenU: backU,
            fwdLenU: fwdU,
            crownH: portalCrownHU,
            batterSlope: 0.38,
            floorSlope
          });

          // 2. Curve-following open-sky approach cutting segments out to 95m wherever hillside terrain exceeds railY
          let curIdx = sOutIdx;
          let accM = halfSpanU / WORLD_SCALE;
          while (accM < 98) {
            const nextOutIdx = curIdx + stepOutSign;
            if (nextOutIdx < 0 || nextOutIdx >= n) break;
            const sNear = stakes[curIdx];
            const sFar = stakes[nextOutIdx];
            if (sFar.struct === 'tunnel') break;
            const segLenM = Math.abs((sNear.distM ?? 0) - (sFar.distM ?? 0)) || 25;
            const ax = sNear.x * WORLD_SCALE, az = sNear.z * WORLD_SCALE;
            const bx = sFar.x * WORLD_SCALE, bz = sFar.z * WORLD_SCALE;
            const yNear = this._stake3DY(sNear, 0.014);
            const yFar = this._stake3DY(sFar, 0.014);

            // Check if any terrain point across this approach segment is higher than railY - 0.002
            let needsCut = false;
            let sdx = ax - bx, sdz = az - bz;
            const sLenU = Math.hypot(sdx, sdz) || 1e-4;
            sdx /= sLenU;
            sdz /= sLenU;
            const snx = -sdz, snz = sdx;
            for (const t of [0, 0.33, 0.67, 1.0]) {
              const px = bx + (ax - bx) * t;
              const pz = bz + (az - bz) * t;
              const railHere = (yFar + (yNear - yFar) * t) + (railYOffset - 0.014);
              for (const lw of [-baseHalfWU, 0, +baseHalfWU]) {
                if (this._sampleTerrainMeshY(px + snx * lw, pz + snz * lw) > railHere - 0.002) {
                  needsCut = true;
                  break;
                }
              }
              if (needsCut) break;
            }

            if (needsCut) {
              const segSlope = (yNear - yFar) / sLenU;
              const segReach = sLenU + baseHalfWU + 0.25;
              this._addPortalCutoutRecord({
                ox: ax,
                oy: yNear,
                oz: az,
                maxReachU: segReach,
                dirX: sdx,
                dirZ: sdz,
                halfW: baseHalfWU,
                backLenU: sLenU + 0.055,
                fwdLenU: 0.045,
                crownH: 40.0, // open-sky cutting outside mountain
                batterSlope: 0.38,
                floorSlope: segSlope
              });
            }
            accM += segLenM;
            curIdx = nextOutIdx;
          }
        };

        if (firstTun > 0) {
          emitPortalAndApproach(firstTun - 1, firstTun, -1);
        }
        if (lastTun < n - 1) {
          emitPortalAndApproach(lastTun + 1, lastTun, +1);
        }
        runStart = -1;
      }
    }
  }

  _updatePortalCutoutTexture() {
    const count = Math.min(512, this._portalCutouts.length);
    const texH = Math.max(1, count);
    const data = new Float32Array(4 * texH * 4);
    for (let i = 0; i < count; i++) {
      const c = this._portalCutouts[i];
      const base = i * 16;
      // Texel 0: (ox, oy, oz, maxReachU)
      data[base + 0] = c.ox;
      data[base + 1] = c.oy;
      data[base + 2] = c.oz;
      data[base + 3] = c.maxReachU;
      // Texel 1: (dirX, dirZ, halfW, backLenU)
      data[base + 4] = c.dirX;
      data[base + 5] = c.dirZ;
      data[base + 6] = c.halfW;
      data[base + 7] = c.backLenU;
      // Texel 2: (fwdLenU, crownH, batterSlope, floorSlope)
      data[base + 8] = c.fwdLenU;
      data[base + 9] = c.crownH;
      data[base + 10] = c.batterSlope;
      data[base + 11] = c.floorSlope;
    }
    if (this._portalCutTex) {
      this._portalCutTex.dispose();
    }
    const tex = new THREE.DataTexture(data, 4, texH, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this._portalCutTex = tex;
    this._portalCutUniforms.uPortalCutTex.value = tex;
    this._portalCutUniforms.uPortalCutCount.value = count;
    this._portalCutUniforms.uPortalCutTexH.value = texH;
  }

  /**
   * Precomputes all intercity, terminal-stub & urban railway vertical profiles, enforces rail-over-rail
   * bridge headroom, builds the 3D track-clearance spatial index (`_trackClearGrid`), and compiles
   * all 3D mountain tunnel-portal & approach-cutting cutouts (`_portalCutouts`) BEFORE urban streets,
   * highways, station train-sheds, viaducts, trusses, and wayside structures are generated!
   */
  _prepareRailwayProfilesAndClearanceIndex(lines = [], urbanRailData = null) {
    this._trackClearGrid.clear();
    this._portalCutouts = [];
    this._portalCutGrid.clear();

    const urbanLines = urbanRailData?.urbanLines || [];
    const throatStats = this._computeThroatStats(lines);
    this._buildStationZoneIndex(lines, urbanRailData, this.urbanData);


    // 1. Precompute smooth vertical profiles for all intercity lines
    for (const line of lines) {
      line._cachedPassingZones = null;
      const stakes = line.stakes;
      if (!stakes || stakes.length < 2) continue;
      const totalM = stakes[stakes.length - 1].distM;
      const tc = line.trackSpec.trackCount;
      const corridorHalfW = tc === 4 ? 0.115 : tc === 2 ? 0.095 : 0.075;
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
      this._precomputeSmoothStakeY(stakes, 'auto', flatZones, corridorHalfW, 0.0221);
    }

    // 1b. Precompute dead-end terminal stubs & unify shared intercity station renderY across all co-terminal lines!
    for (const info of throatStats.values()) {
      const hasPos = info.posMaxTc > 0;
      const hasNeg = info.negMaxTc > 0;
      if (hasPos === hasNeg) continue;
      const st = info.st;
      const stubSign = hasPos ? -1 : 1;
      const dx = (st.axisDirX ?? 0) * stubSign;
      const dz = (st.axisDirZ ?? 1) * stubSign;
      const stubLenM = st.tier === '特等枢纽' ? 165 : st.tier === '一等干线站' ? 140 : 112;
      const baseDesignY = Number.isFinite(st.intercityDesignY) ? st.intercityDesignY : Math.max(4.0, st.elevation + 1.6);
      const isElev = baseDesignY - st.elevation >= 3.6;
      const stubStruct = isElev ? 'bridge' : 'ground';
      const elevMode = isElev ? 'viaduct' : 'auto';
      const stubStakes = [
        { x: st.x, z: st.z, distM: 0, designY: baseDesignY, struct: stubStruct, tx: dx, tz: dz },
        { x: st.x + dx * (stubLenM * 0.5), z: st.z + dz * (stubLenM * 0.5), distM: stubLenM * 0.5, designY: baseDesignY, struct: stubStruct, tx: dx, tz: dz },
        { x: st.x + dx * stubLenM, z: st.z + dz * stubLenM, distM: stubLenM, designY: baseDesignY, struct: stubStruct, tx: dx, tz: dz }
      ];
      this._precomputeSmoothStakeY(stubStakes, elevMode, [{ startM: 0, endM: stubLenM }], 0.10, 0.0221);
      info._stubSpec = { stubStakes, isElev, elevMode, stubLenM, baseDesignY, stubStruct, dx, dz };
    }

    const stationRenderY = new Map();
    const recordStY = (stId, y) => {
      if (!Number.isFinite(y)) return;
      const cur = stationRenderY.get(stId);
      if (cur === undefined || y > cur) stationRenderY.set(stId, y);
    };
    for (const info of throatStats.values()) {
      if (info._stubSpec) {
        for (const s of info._stubSpec.stubStakes) recordStY(info.st.id, s.renderY);
      }
    }
    for (const line of lines) {
      const stakes = line.stakes;
      if (!stakes || stakes.length < 2) continue;
      const totalM = stakes[stakes.length - 1].distM;
      for (let i = 0; i < stakes.length; i++) {
        const s = stakes[i];
        if (s.struct === 'tunnel') continue;
        if (s.distM <= 135) recordStY(line.fromStation.id, s.renderY);
        if (s.distM >= totalM - 135) recordStY(line.toStation.id, s.renderY);
      }
    }
    const lockSharedStationEnds = () => {
      for (const info of throatStats.values()) {
        const ySt = stationRenderY.get(info.st.id);
        if (ySt !== undefined && info._stubSpec) {
          for (const s of info._stubSpec.stubStakes) s.renderY = ySt;
        }
      }
      for (const line of lines) {
        const stakes = line.stakes;
        if (!stakes || stakes.length < 2) continue;
        const totalM = stakes[stakes.length - 1].distM;
        const yFrom = stationRenderY.get(line.fromStation.id);
        const yTo = stationRenderY.get(line.toStation.id);
        for (let i = 0; i < stakes.length; i++) {
          const s = stakes[i];
          if (s.struct === 'tunnel') continue;
          if (yFrom !== undefined && s.distM < 360) {
            if (s.distM <= 135) {
              s.renderY = Math.max(s.renderY, yFrom);
            } else {
              const w = 0.5 * (1 + Math.cos((Math.PI * (s.distM - 135)) / 225));
              s.renderY = s.renderY + Math.max(0, yFrom - s.renderY) * w;
            }
          }
          const dEnd = totalM - s.distM;
          if (yTo !== undefined && dEnd < 360) {
            if (dEnd <= 135) {
              s.renderY = Math.max(s.renderY, yTo);
            } else {
              const w = 0.5 * (1 + Math.cos((Math.PI * (dEnd - 135)) / 225));
              s.renderY = s.renderY + Math.max(0, yTo - s.renderY) * w;
            }
          }
        }
      }
    };
    lockSharedStationEnds();

    // 2. Precompute smooth vertical profiles for all urban & coastal lines
    for (const uLine of urbanLines) {
      const stakes = uLine.stakes;
      if (!stakes || stakes.length < 3) continue;
      const isTram = uLine.spec.code === 'urban_tram';
      const isLoop = uLine.spec.code === 'urban_loop';
      const isMetro = false;
      const isBranch = Boolean(uLine.isBranch);
      const elevMode = 'viaduct';
      const uTotalM = stakes[stakes.length - 1].distM;
      const uFlatZones = [];
      if (!isTram && Array.isArray(uLine.stops)) {
        for (const st of uLine.stops) {
          if (!st || !Number.isFinite(st.distM)) continue;
          if (isBranch && (st.distM < 105 || st.distM > uTotalM - 105)) continue;
          uFlatZones.push({ startM: Math.max(0, st.distM - 55), endM: Math.min(uTotalM, st.distM + 55) });
        }
      }
      const uHalfW = isTram ? 0.036 : 0.052;
      this._precomputeSmoothStakeY(stakes, elevMode, uFlatZones, uHalfW, 0.0219);
    }

    // 2b. Lock urban child branch junctions (start/end throats) seamlessly to their parent urban line's exact renderY!
    const urbanLineById = new Map(urbanLines.map(u => [u.id, u]));
    const syncUrbanBranchesToParent = () => {
      for (const uLine of urbanLines) {
        if (!uLine.parentLineId || !uLine.stakes || uLine.stakes.length < 3) continue;
        const parent = urbanLineById.get(uLine.parentLineId);
        if (!parent || !parent.stakes || parent.stakes.length < 2) continue;
        // Never drag a Tier-L0 ground streetcar/tram vertically up to an elevated Tier-L1 urban_loop parent!
        if (uLine.spec?.code === 'urban_tram' && parent.spec?.code === 'urban_loop') continue;
        const stakes = uLine.stakes;
        const totalU = stakes[stakes.length - 1].distM ?? 0;
        const sampleClosestParentY = (wx, wz) => {
          let bestD2 = Infinity;
          let bestY = null;
          for (let j = 0; j < parent.stakes.length - 1; j++) {
            const p0 = parent.stakes[j], p1 = parent.stakes[j + 1];
            const vx = p1.x - p0.x, vz = p1.z - p0.z;
            const lenSq = vx * vx + vz * vz;
            const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((wx - p0.x) * vx + (wz - p0.z) * vz) / lenSq)) : 0;
            const qx = p0.x + vx * t, qz = p0.z + vz * t;
            const d2 = (wx - qx) * (wx - qx) + (wz - qz) * (wz - qz);
            if (d2 < bestD2) {
              bestD2 = d2;
              bestY = (p0.renderY ?? 0) * (1 - t) + (p1.renderY ?? 0) * t;
            }
          }
          return bestD2 <= 36 * 36 ? { distM: Math.sqrt(bestD2), y: bestY } : null;
        };

        const startHit = sampleClosestParentY(stakes[0].x, stakes[0].z);
        if (startHit && Number.isFinite(startHit.y)) {
          const delta0 = startHit.y - stakes[0].renderY;
          for (let i = 0; i < stakes.length; i++) {
            const d = stakes[i].distM ?? i * 25;
            if (d > 220) break;
            const nearHit = d <= 45 ? sampleClosestParentY(stakes[i].x, stakes[i].z) : null;
            if (nearHit && nearHit.distM <= 24) {
              stakes[i].renderY = nearHit.y;
            } else {
              const w = d <= 30 ? 1.0 : 0.5 * (1 + Math.cos((Math.PI * (d - 30)) / 190));
              stakes[i].renderY += delta0 * w;
            }
          }
        }
        const endStake = stakes[stakes.length - 1];
        const endHit = sampleClosestParentY(endStake.x, endStake.z);
        if (endHit && Number.isFinite(endHit.y)) {
          const delta1 = endHit.y - endStake.renderY;
          for (let i = stakes.length - 1; i >= 0; i--) {
            const dEnd = totalU - (stakes[i].distM ?? i * 25);
            if (dEnd > 220) break;
            const nearHit = dEnd <= 45 ? sampleClosestParentY(stakes[i].x, stakes[i].z) : null;
            if (nearHit && nearHit.distM <= 24) {
              stakes[i].renderY = nearHit.y;
            } else {
              const w = dEnd <= 30 ? 1.0 : 0.5 * (1 + Math.cos((Math.PI * (dEnd - 30)) / 190));
              stakes[i].renderY += delta1 * w;
            }
          }
        }
      }
    };
    syncUrbanBranchesToParent();

    // 2c. Strict Road-Under-Rail Headroom Solver (`真地面轨道才做平交道，高于地面的轨道及车站区一律高架、汽车从轨道底下穿过`):
    // Whenever ANY non-tunnel, non-tram railway crosses an urban road (`avenues`, `localStreets`, or ground `highways`) AND is
    // either inside any station/platform zone OR already above true ground (`s.struct === 'bridge' || isLoop || railY - roadGroundY > 0.0170`),
    // maintain full Tier-L1 viaduct headroom (`railY >= roadGroundY + 0.068` -> `>= 4.45 m` clear soffit under PC box-girder)!
    if (this.urbanData) {
      const roadGrid = new Map();
      const RCELL = 0.5;
      const addRoadSeg = (x0M, z0M, x1M, z1M, roadLift) => {
        const ax = x0M * WORLD_SCALE, az = z0M * WORLD_SCALE;
        const bx = x1M * WORLD_SCALE, bz = z1M * WORLD_SCALE;
        const rec = { ax, az, bx, bz, roadLift };
        const c0 = Math.floor((Math.min(ax, bx) - 0.08) / RCELL);
        const c1 = Math.floor((Math.max(ax, bx) + 0.08) / RCELL);
        const r0 = Math.floor((Math.min(az, bz) - 0.08) / RCELL);
        const r1 = Math.floor((Math.max(az, bz) + 0.08) / RCELL);
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            const k = packChunkKey(c, r);
            let bkt = roadGrid.get(k);
            if (!bkt) { bkt = []; roadGrid.set(k, bkt); }
            bkt.push(rec);
          }
        }
      };
      for (const s of this.urbanData.avenues || []) addRoadSeg(s.x0, s.z0, s.x1, s.z1, 0.024);
      for (const s of this.urbanData.localStreets || []) addRoadSeg(s.x0, s.z0, s.x1, s.z1, 0.018);
      for (const hwy of this.urbanData.highways || []) {
        const pts = hwy.points || [];
        for (let hi = 0; hi < pts.length - 1; hi++) {
          const p0 = pts[hi], p1 = pts[hi + 1];
          const h0 = this.terrain ? this.terrain.sampleElevationWorld(p0.x, p0.z) : 5;
          const h1 = this.terrain ? this.terrain.sampleElevationWorld(p1.x, p1.z) : 5;
          if (h0 >= 0.8 && h1 >= 0.8) addRoadSeg(p0.x, p0.z, p1.x, p1.z, 0.024);
        }
      }

      const segHit2D = (ax, az, bx, bz, cx, cz, dx, dz) => {
        const rx = bx - ax, rz = bz - az;
        const sx = dx - cx, sz = dz - cz;
        const den = rx * sz - rz * sx;
        if (Math.abs(den) < 1e-10) return null;
        const qpx = cx - ax, qpz = cz - az;
        const t = (qpx * sz - qpz * sx) / den;
        const u = (qpx * rz - qpz * rx) / den;
        if (t >= -0.02 && t <= 1.02 && u >= -0.02 && u <= 1.02) {
          const tc = Math.max(0, Math.min(1, t));
          return { t: tc, x: ax + rx * tc, z: az + rz * tc };
        }
        return null;
      };

      const railTargets = [
        ...lines.map(l => ({
          stakes: l.stakes,
          totalM: l.stakes?.[l.stakes.length - 1]?.distM ?? 0,
          railOff: 0.0221,
          isLoop: false,
          isIntercity: true,
          fromStId: l.fromStation?.id || null,
          toStId: l.toStation?.id || null,
          latOffsets: l.trackSpec?.trackCount >= 2 ? [-0.057, 0, +0.057] : [-0.022, 0, +0.022]
        })),
        ...urbanLines
          .map(u => ({
            stakes: u.stakes,
            totalM: u.stakes?.[u.stakes.length - 1]?.distM ?? 0,
            railOff: 0.0219,
            isLoop: u.spec?.code === 'urban_loop',
            isIntercity: false,
            fromStId: null,
            toStId: null,
            latOffsets: u.trackCount >= 2 ? [-0.021, 0, +0.021] : [0]
          }))
      ];

      for (let rPass = 0; rPass < 8; rPass++) {
        let liftedAny = false;
        for (let ti = 0; ti < railTargets.length; ti++) {
          const rt = railTargets[ti];
          const stakes = rt.stakes;
          const nS = stakes?.length || 0;
          if (nS < 2) continue;
          const liftArr = new Float32Array(nS);
          const bridgeMark = new Uint8Array(nS);
          const distToTun = new Float32Array(nS).fill(1e6);
          let lastTunD = -1e6;
          for (let k = 0; k < nS; k++) {
            const dk = stakes[k].distM ?? k * 25;
            if (stakes[k].struct === 'tunnel') lastTunD = dk;
            distToTun[k] = Math.min(distToTun[k], dk - lastTunD);
          }
          lastTunD = 1e9;
          for (let k = nS - 1; k >= 0; k--) {
            const dk = stakes[k].distM ?? k * 25;
            if (stakes[k].struct === 'tunnel') lastTunD = dk;
            distToTun[k] = Math.min(distToTun[k], lastTunD - dk);
          }

          for (let i = 0; i < nS - 1; i++) {
            const s0 = stakes[i], s1 = stakes[i + 1];
            if (s0.struct === 'tunnel' || s1.struct === 'tunnel') continue;
            if (distToTun[i] < 115 || distToTun[i + 1] < 115) continue;
            const cx0 = s0.x * WORLD_SCALE, cz0 = s0.z * WORLD_SCALE;
            const cx1 = s1.x * WORLD_SCALE, cz1 = s1.z * WORLD_SCALE;
            const tl0 = Math.hypot(s0.tx, s0.tz) || 1;
            const tl1 = Math.hypot(s1.tx, s1.tz) || 1;
            const nx0 = -s0.tz / tl0, nz0 = s0.tx / tl0;
            const nx1 = -s1.tz / tl1, nz1 = s1.tx / tl1;

            const pad = 0.09;
            const c0 = Math.floor((Math.min(cx0, cx1) - pad) / RCELL);
            const c1 = Math.floor((Math.max(cx0, cx1) + pad) / RCELL);
            const r0 = Math.floor((Math.min(cz0, cz1) - pad) / RCELL);
            const r1 = Math.floor((Math.max(cz0, cz1) + pad) / RCELL);

            let segMaxLift = 0;
            let segMustBridge = false;
            const seenRoads = new Set();
            for (let r = r0; r <= r1; r++) {
              for (let c = c0; c <= c1; c++) {
                const bkt = roadGrid.get(packChunkKey(c, r));
                if (!bkt) continue;
                for (let bi = 0; bi < bkt.length; bi++) {
                  const rd = bkt[bi];
                  if (seenRoads.has(rd)) continue;
                  let bestHit = null;
                  for (let li = 0; li < rt.latOffsets.length; li++) {
                    const lo = rt.latOffsets[li];
                    const h = segHit2D(
                      cx0 + nx0 * lo, cz0 + nz0 * lo,
                      cx1 + nx1 * lo, cz1 + nz1 * lo,
                      rd.ax, rd.az, rd.bx, rd.bz
                    );
                    if (h) { bestHit = h; break; }
                  }
                  if (!bestHit) continue;
                  seenRoads.add(rd);

                  const roadGroundY = Math.max(0.005, this._sampleTerrainMeshY(bestHit.x, bestHit.z)) + rd.roadLift;
                  const curRenderY = (s0.renderY ?? 0) * (1 - bestHit.t) + (s1.renderY ?? 0) * bestHit.t;
                  const railY = curRenderY + rt.railOff;
                  const diff = railY - roadGroundY;
                  if (diff < -0.008) continue;
                  const inStation = this._isNearAnyStationZone(bestHit.x, bestHit.z, 10);
                  const isElevatedOrRamp = rt.isLoop || s0.struct === 'bridge' || s1.struct === 'bridge' || diff > 0.0135;
                  if (!inStation && !isElevatedOrRamp) continue;

                  segMustBridge = true;
                  const needRenderY = roadGroundY + 0.068 - rt.railOff;
                  const liftNeed = needRenderY - curRenderY;
                  if (liftNeed > segMaxLift) segMaxLift = liftNeed;
                }
              }
            }

            if (segMustBridge) {
              bridgeMark[i] = 1;
              bridgeMark[i + 1] = 1;
            }
            if (segMaxLift > 0.0002) {
              const crossDistM = 0.5 * ((s0.distM ?? i * 25) + (s1.distM ?? (i + 1) * 25));
              for (let k = 0; k < nS; k++) {
                if (stakes[k].struct === 'tunnel' || distToTun[k] < 65) continue;
                let dk = Math.abs((stakes[k].distM ?? k * 25) - crossDistM);
                if (rt.isLoop && rt.totalM > 0) dk = Math.min(dk, Math.abs(rt.totalM - dk));
                if (dk < 260) {
                  let w = dk <= 40 ? 1.0 : 0.5 * (1 + Math.cos((Math.PI * (dk - 40)) / 220));
                  if (distToTun[k] < 135) w *= Math.max(0, (distToTun[k] - 65) / 70);
                  if (segMaxLift * w > liftArr[k]) liftArr[k] = segMaxLift * w;
                }
              }
            }
          }

          for (let k = 0; k < nS; k++) {
            if (bridgeMark[k] && stakes[k].struct !== 'tunnel') stakes[k].struct = 'bridge';
            if (liftArr[k] > 0.0002) {
              stakes[k].renderY = (stakes[k].renderY ?? 0) + liftArr[k];
              liftedAny = true;
              const dk = stakes[k].distM ?? k * 25;
              if (rt.fromStId && dk <= 135) recordStY(rt.fromStId, stakes[k].renderY);
              if (rt.toStId && rt.totalM - dk <= 135) recordStY(rt.toStId, stakes[k].renderY);
            }
          }
          if (rt.isLoop && nS >= 2) {
            const yEnd = Math.max(stakes[0].renderY ?? 0, stakes[nS - 1].renderY ?? 0);
            stakes[0].renderY = yEnd;
            stakes[nS - 1].renderY = yEnd;
          }
        }
        lockSharedStationEnds();
        syncUrbanBranchesToParent();
        if (!liftedAny) break;
      }
    }

    // 3. Enforce >= 8.3 m (0.106 u) vertical clearance wherever an elevated railway bridges OVER a lower railway
    // using exact 2D segment-to-segment distance while never splitting shared co-terminal station throats or branch junctions!
    const segSegClosest2D = (ax0, az0, ax1, az1, bx0, bz0, bx1, bz1) => {
      const ux = ax1 - ax0, uz = az1 - az0;
      const vx = bx1 - bx0, vz = bz1 - bz0;
      const wx = ax0 - bx0, wz = az0 - bz0;
      const a = ux * ux + uz * uz;
      const b = ux * vx + uz * vz;
      const c = vx * vx + vz * vz;
      const d = ux * wx + uz * wz;
      const e = vx * wx + vz * wz;
      const D = a * c - b * b;
      let sc, sN, sD = D;
      let tc, tN, tD = D;
      if (D < 1e-10) {
        sN = 0.0; sD = 1.0; tN = e; tD = c;
      } else {
        sN = b * e - c * d;
        tN = a * e - b * d;
        if (sN < 0.0) { sN = 0.0; tN = e; tD = c; }
        else if (sN > sD) { sN = sD; tN = e + b; tD = c; }
      }
      if (tN < 0.0) {
        tN = 0.0;
        if (-d < 0.0) sN = 0.0;
        else if (-d > a) sN = sD;
        else { sN = -d; sD = a; }
      } else if (tN > tD) {
        tN = tD;
        if (-d + b < 0.0) sN = 0.0;
        else if (-d + b > a) sN = sD;
        else { sN = -d + b; sD = a; }
      }
      sc = Math.abs(sN) < 1e-10 ? 0.0 : sN / sD;
      tc = Math.abs(tN) < 1e-10 ? 0.0 : tN / tD;
      const dx = wx + sc * ux - tc * vx;
      const dz = wz + sc * uz - tc * vz;
      return { dist: Math.hypot(dx, dz), ta: sc, tb: tc };
    };

    const stubCorridors = [];
    for (const info of throatStats.values()) {
      if (!info._stubSpec) continue;
      const { stubStakes, stubLenM } = info._stubSpec;
      const hwStub = info.maxTc === 4 ? 0.124 : 0.076;
      stubCorridors.push({
        id: `__stub_${info.st.id}__`,
        isIntercity: true,
        isStub: true,
        stakes: stubStakes,
        totalM: stubLenM,
        fromStId: info.st.id,
        toStId: null,
        parentId: null,
        isLoop: false,
        isMetro: false,
        halfWAt: () => hwStub,
        railOff: 0.0221
      });
    }

    const allCorridors = [
      ...lines.map(l => {
        const tc = l.trackSpec.trackCount;
        const zones = tc === 2
          ? (l._cachedPassingZones || (l._cachedPassingZones = computeLinePassingZones(l, lines)))
          : null;
        const sidings = tc === 1 ? (l.passingSidings || []) : null;
        return {
          id: l.id,
          isIntercity: true,
          isStub: false,
          stakes: l.stakes,
          totalM: l.stakes?.[l.stakes.length - 1]?.distM ?? 0,
          fromStId: l.fromStation?.id || null,
          toStId: l.toStation?.id || null,
          parentId: null,
          isLoop: false,
          isMetro: false,
          halfWAt: d => {
            if (tc === 4) return 0.124;
            if (tc === 2) {
              for (let zi = 0; zi < zones.length; zi++) {
                if (Math.abs(d - zones[zi].distM) <= PASSING_TURNOUT_HALF_M + 24) return 0.154;
              }
              return 0.076;
            }
            for (let si = 0; si < sidings.length; si++) {
              const sM = Number.isFinite(sidings[si].distM) ? sidings[si].distM : (sidings[si].distKm || 0) * 1000;
              if (Math.abs(d - sM) <= SIDING_HALF_LEN_M + 24) return 0.106;
            }
            return 0.070;
          },
          railOff: 0.0221
        };
      }),
      ...stubCorridors,
      ...urbanLines.map(u => ({
        id: u.id,
        isIntercity: false,
        isStub: false,
        isTram: u.spec.code === 'urban_tram',
        stakes: u.stakes,
        totalM: u.stakes?.[u.stakes.length - 1]?.distM ?? 0,
        fromStId: null,
        toStId: null,
        parentId: u.parentLineId || null,
        isLoop: u.spec.code === 'urban_loop',
        isMetro: false,
        halfWAt: () => 0.058,
        railOff: 0.0219
      }))
    ];

    for (let ci = 0; ci < allCorridors.length; ci++) {
      const c = allCorridors[ci];
      let minUx = Infinity, maxUx = -Infinity, minUz = Infinity, maxUz = -Infinity;
      const stks = c.stakes;
      if (stks) {
        for (let si = 0; si < stks.length; si++) {
          const ux = stks[si].x * WORLD_SCALE;
          const uz = stks[si].z * WORLD_SCALE;
          if (ux < minUx) minUx = ux;
          if (ux > maxUx) maxUx = ux;
          if (uz < minUz) minUz = uz;
          if (uz > maxUz) maxUz = uz;
        }
      }
      c.minUx = minUx;
      c.maxUx = maxUx;
      c.minUz = minUz;
      c.maxUz = maxUz;
    }

    for (let sepPass = 0; sepPass < 2; sepPass++) {
      const snapStep3 = allCorridors.map(c => (c.stakes ? Float32Array.from(c.stakes, s => s.renderY ?? 0) : null));
      const liftStep3 = allCorridors.map(c => (c.stakes ? new Float32Array(c.stakes.length) : null));

      for (let aIdx = 0; aIdx < allCorridors.length; aIdx++) {
        const ca = allCorridors[aIdx];
        if (ca.isMetro || ca.isStub || !ca.stakes || ca.stakes.length < 2) continue;
        const ySnapA = snapStep3[aIdx];
        const lArrA = liftStep3[aIdx];
        const nA = ca.stakes.length;
        for (let bIdx = 0; bIdx < allCorridors.length; bIdx++) {
          if (aIdx === bIdx) continue;
          const cb = allCorridors[bIdx];
          if (cb.isMetro || !cb.stakes || cb.stakes.length < 2) continue;
          if (
            ca.maxUx + 0.82 < cb.minUx ||
            ca.minUx - 0.82 > cb.maxUx ||
            ca.maxUz + 0.82 < cb.minUz ||
            ca.minUz - 0.82 > cb.maxUz
          ) {
            continue;
          }
          const ySnapB = snapStep3[bIdx];
          for (let i = 0; i < nA - 1; i++) {
            const a0 = ca.stakes[i], a1 = ca.stakes[i + 1];
            if (a0.struct === 'tunnel' || a1.struct === 'tunnel') continue;
            const aBridge = ca.isLoop || a0.struct === 'bridge' || a1.struct === 'bridge';
            if (!aBridge) continue;
            const ax0 = a0.x * WORLD_SCALE, az0 = a0.z * WORLD_SCALE;
            if (
              ax0 < cb.minUx - 0.82 ||
              ax0 > cb.maxUx + 0.82 ||
              az0 < cb.minUz - 0.82 ||
              az0 > cb.maxUz + 0.82
            ) {
              continue;
            }
            const ax1 = a1.x * WORLD_SCALE, az1 = a1.z * WORLD_SCALE;
            for (let j = 0; j < cb.stakes.length - 1; j++) {
              const b0 = cb.stakes[j], b1 = cb.stakes[j + 1];
              if (b0.struct === 'tunnel' && b1.struct === 'tunnel') continue;
              const bx0 = b0.x * WORLD_SCALE, bz0 = b0.z * WORLD_SCALE;
              if (Math.abs(ax0 - bx0) > 0.78 || Math.abs(az0 - bz0) > 0.78) continue;
              const bx1 = b1.x * WORLD_SCALE, bz1 = b1.z * WORLD_SCALE;
              const hit = segSegClosest2D(ax0, az0, ax1, az1, bx0, bz0, bx1, bz1);
              const da = (a0.distM ?? i * 25) + ((a1.distM ?? (i + 1) * 25) - (a0.distM ?? i * 25)) * hit.ta;
              const db = (b0.distM ?? j * 25) + ((b1.distM ?? (j + 1) * 25) - (b0.distM ?? j * 25)) * hit.tb;
              if (hit.dist >= ca.halfWAt(da) + cb.halfWAt(db) + 0.042) continue;

              // Skip co-terminal intercity station approaches & urban branch divergence throats!
              const sharedFromA = ca.fromStId && da < 1950 && (
                (ca.fromStId === cb.fromStId && (cb.isStub || db < 1950)) ||
                (ca.fromStId === cb.toStId && cb.totalM - db < 1950)
              );
              const sharedToA = ca.toStId && ca.totalM - da < 1950 && (
                (ca.toStId === cb.fromStId && (cb.isStub || db < 1950)) ||
                (ca.toStId === cb.toStId && cb.totalM - db < 1950)
              );
              if (sharedFromA || sharedToA) continue;
              if (ca.parentId === cb.id && (da < 260 || ca.totalM - da < 260)) continue;
              if (cb.parentId === ca.id && (db < 260 || cb.totalM - db < 260)) continue;

              const ay = (ySnapA[i] * (1 - hit.ta) + ySnapA[i + 1] * hit.ta) + ca.railOff;
              const by = (ySnapB[j] * (1 - hit.tb) + ySnapB[j + 1] * hit.tb) + cb.railOff;
              const bBridge = cb.isStub || cb.isLoop || b0.struct === 'bridge' || b1.struct === 'bridge';
              const diff = ay - by;
              const caPinned = Boolean((ca.fromStId && da < 280) || (ca.toStId && ca.totalM - da < 280));
              const cbPinned = Boolean(cb.isStub || (cb.fromStId && db < 280) || (cb.toStId && cb.totalM - db < 280));
              let aIsUpper = false;
              if (ca.isIntercity && cb.isTram) {
                // Heavy intercity bridge crossing a streetcar/tram line ALWAYS stays consistently above the tram!
                aIsUpper = true;
              } else if (ca.isTram && cb.isIntercity && bBridge) {
                aIsUpper = false;
              } else if (!bBridge) {
                // An elevated/bridge railway crossing a ground-level tram or railway ALWAYS bridges cleanly OVER it!
                aIsUpper = true;
              } else if (caPinned && !cbPinned) {
                aIsUpper = false;
              } else if (cbPinned && !caPinned) {
                aIsUpper = true;
              } else {
                aIsUpper = diff > 0.002 || (Math.abs(diff) <= 0.002 && aIdx < bIdx);
              }
              if (aIsUpper && diff < 0.082) {
                const liftNeed = 0.082 - diff;
                const kSpan = ca.isLoop ? 18 : 16;
                for (let dkIdx = -kSpan; dkIdx <= kSpan + 1; dkIdx++) {
                  let k = i + dkIdx;
                  if (ca.isLoop) {
                    k = ((k % (nA - 1)) + (nA - 1)) % (nA - 1);
                  } else if (k < 0 || k >= nA) {
                    continue;
                  }
                  let dk = Math.abs((ca.stakes[k].distM ?? k * 25) - da);
                  if (ca.isLoop && ca.totalM > 0) dk = Math.min(dk, Math.abs(ca.totalM - dk));
                  if (dk < 345 && ca.stakes[k].struct !== 'tunnel') {
                    const lockLimit = cb.isTram ? 45 : 105;
                    const atLockedFrom = ca.fromStId && (ca.stakes[k].distM ?? 0) <= lockLimit;
                    const atLockedTo = ca.toStId && ca.totalM - (ca.stakes[k].distM ?? 0) <= lockLimit;
                    if (atLockedFrom || atLockedTo) continue;
                    const w = dk <= 46 ? 1.0 : 0.5 * (1 + Math.cos((Math.PI * (dk - 46)) / 299));
                    if (liftNeed * w > lArrA[k]) lArrA[k] = liftNeed * w;
                    if (ca.isLoop && k === 0 && liftNeed * w > lArrA[nA - 1]) lArrA[nA - 1] = liftNeed * w;
                  }
                }
              }
            }
          }
        }
      }
      for (let aIdx = 0; aIdx < allCorridors.length; aIdx++) {
        const ca = allCorridors[aIdx];
        const lArr = liftStep3[aIdx];
        if (!ca.stakes || !lArr) continue;
        for (let k = 0; k < ca.stakes.length; k++) {
          if (lArr[k] > 0) {
            ca.stakes[k].renderY = snapStep3[aIdx][k] + lArr[k];
            if (ca.fromStId && (ca.stakes[k].distM ?? 0) <= 105) recordStY(ca.fromStId, ca.stakes[k].renderY);
            if (ca.toStId && ca.totalM - (ca.stakes[k].distM ?? 0) <= 105) recordStY(ca.toStId, ca.stakes[k].renderY);
          }
        }
      }
      lockSharedStationEnds();
      syncUrbanBranchesToParent();
    }

    // 3b. Direct Pointwise Co-Terminal Parallel Throat Equalizer + Parabolic Vertical-Curve Rounding
    // Converges all overlapping shared-station throats (within 1950 m) to identical coplanar height without leapfrog!
    for (let pass = 0; pass < 12; pass++) {
      const snapEq = allCorridors.map(c => (c.stakes ? Float32Array.from(c.stakes, s => s.renderY ?? 0) : null));
      let anyChange = false;
      for (let aIdx = 0; aIdx < allCorridors.length; aIdx++) {
        const ca = allCorridors[aIdx];
        if (!ca.isIntercity || ca.isStub || !ca.stakes || ca.stakes.length < 2) continue;
        const ySnapA = snapEq[aIdx];
        for (let bIdx = 0; bIdx < allCorridors.length; bIdx++) {
          if (aIdx === bIdx) continue;
          const cb = allCorridors[bIdx];
          if (!cb.isIntercity || !cb.stakes || cb.stakes.length < 2) continue;
          const ySnapB = snapEq[bIdx];

          const sharedStations = [];
          if (ca.fromStId && (ca.fromStId === cb.fromStId || ca.fromStId === cb.toStId)) {
            sharedStations.push({ stId: ca.fromStId, aAtStart: true, bAtStart: ca.fromStId === cb.fromStId });
          }
          if (ca.toStId && (ca.toStId === cb.fromStId || ca.toStId === cb.toStId)) {
            sharedStations.push({ stId: ca.toStId, aAtStart: false, bAtStart: ca.toStId === cb.fromStId });
          }
          if (sharedStations.length === 0) continue;

          for (const sh of sharedStations) {
            for (let i = 0; i < ca.stakes.length; i++) {
              const sa = ca.stakes[i];
              if (sa.struct === 'tunnel') continue;
              const da = sa.distM ?? i * 25;
              const distFromStA = sh.aAtStart ? da : (ca.totalM - da);
              if (distFromStA > 1950) continue;
              const px = sa.x * WORLD_SCALE, pz = sa.z * WORLD_SCALE;

              let targetY = sa.renderY;
              for (let j = 0; j < cb.stakes.length - 1; j++) {
                const b0 = cb.stakes[j], b1 = cb.stakes[j + 1];
                if (b0.struct === 'tunnel' || b1.struct === 'tunnel') continue;
                const db0 = b0.distM ?? j * 25;
                const distFromStB = cb.isStub ? db0 : (sh.bAtStart ? db0 : (cb.totalM - db0));
                if (distFromStB > 2000) continue;

                const bx0 = b0.x * WORLD_SCALE, bz0 = b0.z * WORLD_SCALE;
                const bx1 = b1.x * WORLD_SCALE, bz1 = b1.z * WORLD_SCALE;
                const vx = bx1 - bx0, vz = bz1 - bz0;
                const lenSq = vx * vx + vz * vz;
                const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((px - bx0) * vx + (pz - bz0) * vz) / lenSq)) : 0;
                const qx = bx0 + vx * t, qz = bz0 + vz * t;
                const dist2D = Math.hypot(px - qx, pz - qz);
                const db = db0 + ((b1.distM ?? (j + 1) * 25) - db0) * t;
                const fullOverlap = ca.halfWAt(da) + cb.halfWAt(db) + 0.032;
                const taperLim = fullOverlap + 0.085;
                if (dist2D >= taperLim) continue;

                const yB = ySnapB[j] * (1 - t) + ySnapB[j + 1] * t;
                const diffB = yB - ySnapA[i];
                if (diffB > 0.00005 && diffB < 0.096) {
                  const latW = dist2D <= fullOverlap
                    ? 1.0
                    : 0.5 * (1 + Math.cos((Math.PI * (dist2D - fullOverlap)) / 0.085));
                  const candY = ySnapA[i] + diffB * latW;
                  if (candY > targetY) targetY = candY;
                }
              }
              if (targetY > sa.renderY + 1e-5) {
                sa.renderY = targetY;
                anyChange = true;
                if (ca.fromStId && da <= 115) recordStY(ca.fromStId, targetY);
                if (ca.toStId && ca.totalM - da <= 115) recordStY(ca.toStId, targetY);
              }
            }
          }
        }
      }
      // Throat-bounded parabolic vertical-curve rounding (ONLY within shared station approaches or elevated viaducts — NEVER lifts rural ground tracks into mid-air!)
      for (let aIdx = 0; aIdx < allCorridors.length; aIdx++) {
        const ca = allCorridors[aIdx];
        if (ca.isMetro || ca.isStub || !ca.stakes || ca.stakes.length < 3) continue;
        const nS = ca.stakes.length;
        const sm = Float32Array.from(ca.stakes, s => s.renderY ?? 0);
        for (let k = 1; k < nS - 1; k++) {
          const sk = ca.stakes[k];
          if (sk.struct === 'tunnel') continue;
          const dk = sk.distM ?? k * 25;
          const inStationThroat = ca.isIntercity && (dk <= 680 || ca.totalM - dk <= 680);
          const onViaduct = ca.isLoop || sk.struct === 'bridge';
          if (!inStationThroat && !onViaduct) continue;
          const avg = 0.25 * sm[k - 1] + 0.5 * sm[k] + 0.25 * sm[k + 1];
          if (avg > sk.renderY + 1e-5) {
            sk.renderY = avg;
            anyChange = true;
            if (ca.fromStId && dk <= 105) recordStY(ca.fromStId, avg);
            if (ca.toStId && ca.totalM - dk <= 105) recordStY(ca.toStId, avg);
          }
        }
      }
      lockSharedStationEnds();
      if (!anyChange && pass >= 3) break;
    }
    syncUrbanBranchesToParent();

    // 3c. Reconcile `s.struct` ('ground' vs 'bridge') & `line.segments` against finalized 3D `renderY` vs actual terrain mesh!
    // Guarantees ZERO floating 'ground' railway stakes: every stake >= 3.2m (0.041u) above terrain gets a full 3D viaduct girder + crescent arch piers,
    // while every stake < 3.2m sits solidly on deep flared 3D gravel ballast embankments (`maxDrop = 0.056u`)!
    for (const line of lines) {
      const stakes = line.stakes;
      const n = stakes?.length || 0;
      if (n < 2) continue;
      for (let i = 0; i < n; i++) {
        const s = stakes[i];
        if (s.struct === 'tunnel') continue;
        const terrY = this._sampleTerrainMeshY(s.x * WORLD_SCALE, s.z * WORLD_SCALE);
        const railY = (s.renderY ?? this._stake3DY(s, 0, 'auto')) + 0.0221;
        if (railY - terrY >= 0.041) {
          s.struct = 'bridge';
        }
      }
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 1; i < n - 1; i++) {
          if (stakes[i].struct === 'ground' && stakes[i - 1].struct === 'bridge' && stakes[i + 1].struct === 'bridge') {
            stakes[i].struct = 'bridge';
          }
        }
      }
      const segs = [];
      let segStart = 0;
      for (let i = 1; i <= n; i++) {
        if (i === n || stakes[i].struct !== stakes[segStart].struct) {
          const type = stakes[segStart].struct;
          const i0 = Math.max(0, segStart - (segStart > 0 ? 1 : 0));
          const i1 = Math.min(n - 1, i - 1);
          segs.push({ type, startIndex: i0, endIndex: i1, lengthM: (stakes[i1].distM ?? 0) - (stakes[i0].distM ?? 0) });
          segStart = i;
        }
      }
      line.segments = segs;
    }
    for (const uLine of urbanLines) {
      const stakes = uLine.stakes;
      const n = stakes?.length || 0;
      if (n < 2) continue;
      const isLoop = uLine.spec?.code === 'urban_loop';
      const isTram = uLine.spec?.code === 'urban_tram';
      for (let i = 0; i < n; i++) {
        const s = stakes[i];
        if (s.struct === 'tunnel') continue;
        // All non-tunnel surface lines (urban_loop, urban_tram, coastal_rail) run elevated on viaducts.
        s.struct = 'bridge';
      }
    }

    // 4. Populate `_trackClearGrid` across ALL active tracks, turnouts, crossovers, passing loops, sidings, terminal stubs & urban lines!
    const INTERCITY_CLEAR_U = 0.0184;
    for (const info of throatStats.values()) {
      if (!info._stubSpec) continue;
      const { stubStakes, elevMode } = info._stubSpec;
      const lanes = info.maxTc === 4 ? [-1.5, -0.5, 0.5, 1.5] : [-0.5, 0.5];
      for (const lane of lanes) {
        this._registerStakesClearance(stubStakes, 0, 2, lane, REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, `__stub_${info.st.id}__`, elevMode);
      }
    }
    this._cachedThroatStats = throatStats;

    for (const line of lines) {
      const stakes = line.stakes;
      if (!stakes || stakes.length < 2) continue;
      const totalM = stakes[stakes.length - 1].distM;
      const tc = line.trackSpec.trackCount;
      const laneIndices = tc === 4 ? [-1.5, -0.5, 0.5, 1.5] : tc === 2 ? [-0.5, 0.5] : [0.0];

      const statA = throatStats.get(line.fromStation.id);
      const oppTcA = line.throatSignA >= 0 ? statA.negMaxTc : statA.posMaxTc;
      const sameTcA = line.throatSignA >= 0 ? statA.posMaxTc : statA.negMaxTc;
      const taperQuadOuterA = tc === 4 && oppTcA === 1 && sameTcA === 4 && totalM > 1100;

      const statB = throatStats.get(line.toStation.id);
      const oppTcB = line.throatSignB >= 0 ? statB.negMaxTc : statB.posMaxTc;
      const sameTcB = line.throatSignB >= 0 ? statB.posMaxTc : statB.negMaxTc;
      const taperQuadOuterB = tc === 4 && oppTcB === 1 && sameTcB === 4 && totalM > 1100;
      const hasSingleStationLoops = tc === 1 && totalM > 800;

      for (const lane of laneIndices) {
        const isOuterQuad = tc === 4 && Math.abs(lane) > 1.0;
        let r0 = hasSingleStationLoops ? Math.min(stakes.length - 1, 4) : 0;
        let r1 = hasSingleStationLoops ? Math.max(0, stakes.length - 5) : stakes.length - 1;
        if (isOuterQuad && taperQuadOuterA) r0 = Math.max(r0, 5);
        if (isOuterQuad && taperQuadOuterB) r1 = Math.min(r1, stakes.length - 6);
        if (r1 > r0) {
          this._registerStakesClearance(stakes, r0, r1, lane, REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id, 'auto');
        }
      }

      if (totalM >= 800) {
        if (tc === 1 && hasSingleStationLoops) {
          for (const isStart of [true, false]) {
            const dPlat0 = isStart ? 0 : totalM;
            const dPlat1 = isStart ? SINGLE_PLAT_END_M : totalM - SINGLE_PLAT_END_M;
            const dTurn1 = isStart ? SINGLE_TURNOUT_END_M : totalM - SINGLE_TURNOUT_END_M;
            const dOuter = isStart
              ? Math.max(305, (stakes[4]?.distM ?? 305) + 4)
              : Math.min(totalM - 305, (stakes[stakes.length - 5]?.distM ?? (totalM - 305)) - 4);
            this._registerCurvedClearance(stakes, Math.min(dPlat0, dPlat1), Math.max(dPlat0, dPlat1), () => -0.5, REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
            this._registerCurvedClearance(stakes, Math.min(dPlat0, dPlat1), Math.max(dPlat0, dPlat1), () => +0.5, REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
            for (const targetL of [-0.5, +0.5]) {
              const l0 = dTurn1 <= dPlat1 ? 0.0 : targetL;
              const l1 = dTurn1 <= dPlat1 ? targetL : 0.0;
              this._registerCurvedClearance(stakes, Math.min(dTurn1, dPlat1), Math.max(dTurn1, dPlat1), u => l0 + (l1 - l0) * (u * u * (3 - 2 * u)), REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
            }
            this._registerCurvedClearance(stakes, Math.min(dTurn1, dOuter), Math.max(dTurn1, dOuter), () => 0.0, REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
          }
        } else if (tc === 2) {
          for (const [dA, dB] of [[THROAT_XOVER_START_M, THROAT_XOVER_END_M], [totalM - THROAT_XOVER_END_M, totalM - THROAT_XOVER_START_M]]) {
            for (const [l0, l1] of [[-0.5, +0.5], [+0.5, -0.5]]) {
              this._registerCurvedClearance(stakes, dA, dB, u => l0 + (l1 - l0) * (u * u * (3 - 2 * u)), REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
            }
          }
          const zones = line._cachedPassingZones || (line._cachedPassingZones = computeLinePassingZones(line, lines));
          for (const z of zones) {
            const dOuter0 = z.kind === 'start' ? 0 : Math.max(0, z.distM - PASSING_TURNOUT_HALF_M);
            const dPlat0 = z.kind === 'start' ? 0 : Math.max(0, z.distM - PASSING_PLAT_HALF_M);
            const dPlat1 = z.kind === 'end' ? totalM : Math.min(totalM, z.distM + PASSING_PLAT_HALF_M);
            const dOuter1 = z.kind === 'end' ? totalM : Math.min(totalM, z.distM + PASSING_TURNOUT_HALF_M);
            for (const sideL of [-1.5, +1.5]) {
              const mainL = Math.sign(sideL) * 0.5;
              this._registerCurvedClearance(stakes, dPlat0, dPlat1, () => sideL, REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
              if (dPlat0 > dOuter0 + 8) {
                this._registerCurvedClearance(stakes, dOuter0, dPlat0, u => mainL + (sideL - mainL) * (u * u * (3 - 2 * u)), REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
              }
              if (dOuter1 > dPlat1 + 8) {
                this._registerCurvedClearance(stakes, dPlat1, dOuter1, u => sideL + (mainL - sideL) * (u * u * (3 - 2 * u)), REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
              }
            }
          }
        } else if (tc === 4) {
          for (const [isStart, taper] of [[true, taperQuadOuterA], [false, taperQuadOuterB]]) {
            const dIn = isStart ? THROAT_XOVER_START_M : totalM - THROAT_XOVER_START_M;
            const dOut = isStart ? THROAT_XOVER_END_M : totalM - THROAT_XOVER_END_M;
            const dMin = Math.min(dIn, dOut), dMax = Math.max(dIn, dOut);
            for (const [la, lb] of [[-0.5, +0.5], [+0.5, -0.5], [-0.5, -1.5], [+0.5, +1.5]]) {
              const l0 = dIn <= dOut ? la : lb, l1 = dIn <= dOut ? lb : la;
              this._registerCurvedClearance(stakes, dMin, dMax, u => l0 + (l1 - l0) * (u * u * (3 - 2 * u)), REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
            }
            if (taper) {
              const trimD = isStart ? Math.max(380, (stakes[5]?.distM ?? 380) + 2) : Math.min(totalM - 380, (stakes[stakes.length - 6]?.distM ?? (totalM - 380)) - 2);
              const t0 = Math.min(isStart ? THROAT_XOVER_END_M : trimD, isStart ? trimD : totalM - THROAT_XOVER_END_M);
              const t1 = Math.max(isStart ? THROAT_XOVER_END_M : trimD, isStart ? trimD : totalM - THROAT_XOVER_END_M);
              for (const ol of [-1.5, +1.5]) {
                this._registerCurvedClearance(stakes, t0, t1, () => ol, REAL_TRACK_SPACING, 0.0221, INTERCITY_CLEAR_U, line.id);
              }
            }
          }
        }
      }

      for (const siding of line.passingSidings || []) {
        const sCenterM = Number.isFinite(siding.distM) ? siding.distM : (siding.distKm || 0) * 1000;
        const d0 = Math.max(24, sCenterM - SIDING_HALF_LEN_M);
        const d1 = Math.min(totalM - 24, sCenterM + SIDING_HALF_LEN_M);
        if (d1 - d0 >= 120) {
          this._registerCurvedClearance(
            stakes,
            d0,
            d1,
            u => 1.15 * Math.min(1, Math.sin(u * Math.PI) * 1.65),
            REAL_TRACK_SPACING,
            0.0221,
            INTERCITY_CLEAR_U,
            line.id,
            'auto',
            24
          );
        }
      }

      // Collect 3D mountain tunnel portal & approach cutting cutouts for this intercity line
      this._collectLineTunnelCutouts(
        stakes,
        (d0, d1) => this._effectiveIntercityTunnelTrackCount(line, lines, d0, d1, { hasSingleStationLoops }),
        0.0221
      );
    }

    for (const uLine of urbanLines) {
      const stakes = uLine.stakes;
      if (!stakes || stakes.length < 3) continue;
      const isTram = uLine.spec.code === 'urban_tram';
      const isLoop = uLine.spec.code === 'urban_loop';
      const isMetro = false;
      const isCoastal = uLine.spec.code === 'coastal_rail';
      const elevMode = 'viaduct';
      const physSpacing = isTram ? 0.034 : isCoastal ? 0.042 : 0.040;
      const halfClearU = isTram ? 0.0176 : 0.0192;
      const lanes = uLine.trackCount >= 2 ? [-0.5, 0.5] : [0.0];
      for (const lane of lanes) {
        this._registerStakesClearance(stakes, 0, stakes.length - 1, lane, physSpacing, 0.0219, halfClearU, uLine.id, elevMode, isTram);
        const s0 = stakes[0], sN = stakes[stakes.length - 1];
        if (isMetro || s0.struct === 'tunnel') {
          const tl0 = Math.hypot(s0.tx, s0.tz) || 1;
          const nx0 = -s0.tz / tl0, nz0 = s0.tx / tl0;
          const offU = lane * physSpacing;
          const y0 = this._stake3DY(s0, 0.0219, elevMode);
          this._addTrackClearSegment(
            (s0.x - (s0.tx / tl0) * 18) * WORLD_SCALE + nx0 * offU,
            (s0.z - (s0.tz / tl0) * 18) * WORLD_SCALE + nz0 * offU,
            s0.x * WORLD_SCALE + nx0 * offU,
            s0.z * WORLD_SCALE + nz0 * offU,
            y0, y0, halfClearU, uLine.id, false, true, isTram
          );
        }
        if (isMetro || sN.struct === 'tunnel') {
          const tlN = Math.hypot(sN.tx, sN.tz) || 1;
          const nxN = -sN.tz / tlN, nzN = sN.tx / tlN;
          const offU = lane * physSpacing;
          const yN = this._stake3DY(sN, 0.0219, elevMode);
          this._addTrackClearSegment(
            sN.x * WORLD_SCALE + nxN * offU,
            sN.z * WORLD_SCALE + nzN * offU,
            (sN.x + (sN.tx / tlN) * 18) * WORLD_SCALE + nxN * offU,
            (sN.z + (sN.tz / tlN) * 18) * WORLD_SCALE + nzN * offU,
            yN, yN, halfClearU, uLine.id, false, true, isTram
          );
        }
      }
      const uTotalM = stakes[stakes.length - 1].distM;
      if (!isLoop && uLine.trackCount >= 2 && uTotalM >= 760) {
        for (const [dA, dB] of [[72, 142], [uTotalM - 142, uTotalM - 72]]) {
          for (const [l0, l1] of [[-0.5, +0.5], [+0.5, -0.5]]) {
            this._registerCurvedClearance(stakes, dA, dB, u => l0 + (l1 - l0) * (u * u * (3 - 2 * u)), physSpacing, 0.0219, halfClearU, uLine.id, elevMode, 10, isTram);
          }
        }
      }
      if (!isMetro) {
        this._collectLineTunnelCutouts(
          stakes,
          () => (uLine.trackCount >= 2 ? 2 : 1),
          0.0219
        );
      }
    }

    this._trackDetailSystem.isClearOfTracksFn = (ux, uz, radU, yBot, yTop, skipLineId = null) =>
      this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipLineId) &&
      this._roadClearIndex.isColumnClearOfRoads(ux, uz, radU, yBot, yTop);
    this._updatePortalCutoutTexture();
    this._profilesReadyForLines = lines;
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
      return Math.max(rawDesignY, Math.max(0, terrY) + 0.084) + yLayerOffset;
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
    this._prepareRailwayProfilesAndClearanceIndex(lines, urbanRailData);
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

    if (!this._portalCutTex) {
      this._updatePortalCutoutTexture();
    }
    const portalUniforms = this._portalCutUniforms;
    const mat = new THREE.MeshLambertMaterial({
      map: tex,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2
    });
    mat.onBeforeCompile = shader => {
      shader.uniforms.uPortalCutTex = portalUniforms.uPortalCutTex;
      shader.uniforms.uPortalCutCount = portalUniforms.uPortalCutCount;
      shader.uniforms.uPortalCutTexH = portalUniforms.uPortalCutTexH;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vTerrainWorldPos;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uPortalCutTex;
          uniform int uPortalCutCount;
          uniform float uPortalCutTexH;
          varying vec3 vTerrainWorldPos;`
        )
        .replace(
          'void main() {',
          `void main() {
          for (int i = 0; i < 512; i++) {
            if (i >= uPortalCutCount) break;
            float rowV = (float(i) + 0.5) / max(1.0, uPortalCutTexH);
            vec4 p0 = texture2D(uPortalCutTex, vec2(0.125, rowV));
            float dx = vTerrainWorldPos.x - p0.x;
            float dz = vTerrainWorldPos.z - p0.z;
            if (abs(dx) <= p0.w && abs(dz) <= p0.w) {
              vec4 p1 = texture2D(uPortalCutTex, vec2(0.375, rowV));
              vec4 p2 = texture2D(uPortalCutTex, vec2(0.625, rowV));
              float along = dx * p1.x + dz * p1.y;
              if (along >= -p1.w && along <= p2.x) {
                float lat = abs(-dx * p1.y + dz * p1.x);
                float floorY = p0.y + min(0.0, along) * p2.w;
                if (along >= 0.0) {
                  if (vTerrainWorldPos.y >= floorY - 0.025 && vTerrainWorldPos.y <= p0.y + p2.y && lat <= p1.z) {
                    discard;
                  }
                } else {
                  float trenchHalfW = p1.z + max(0.0, vTerrainWorldPos.y - floorY) * p2.z;
                  if (vTerrainWorldPos.y >= floorY - 0.025 && lat <= trenchHalfW) {
                    discard;
                  }
                }
              }
            }
          }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          {
            float urbanPlazaMask = smoothstep(0.45, 0.58, diffuseColor.r)
                                 * (1.0 - smoothstep(-0.01, 0.045, diffuseColor.g - diffuseColor.r));
            if (urbanPlazaMask > 0.02) {
              vec2 wpM = vTerrainWorldPos.xz * 100.0;
              float fwM = max(fwidth(wpM.x), fwidth(wpM.y));
              float closeVis = 1.0 - smoothstep(0.45, 1.85, fwM);
              if (closeVis > 0.01) {
                vec2 pv = abs(fract(wpM / 3.8) - 0.5);
                float pAa = max(0.015, fwM / 3.8);
                float pLine = smoothstep(0.475 - pAa, 0.496, max(pv.x, pv.y));
                diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.90, pLine * closeVis * urbanPlazaMask * 0.36);
              }
            }
          }`
        )
        .replace(
          '#include <opaque_fragment>',
          `{
            float dLum = dot(reflectedLight.directDiffuse, vec3(0.3333));
            float bLum = max(0.03, dot(diffuseColor.rgb, vec3(0.3333)));
            float sAmt = 1.0 - clamp(dLum / (bLum * 0.46), 0.0, 1.0);
            outgoingLight = mix(outgoingLight, outgoingLight * vec3(0.68, 0.71, 0.93), sAmt * 0.72);
          }
          #include <opaque_fragment>`
        );
    };
    mat.customProgramCacheKey = () => 'terrain-portal-cutout-cityrt-v2';
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.renderOrder = 0;
    this.terrainMesh.receiveShadow = true;
    this.scene.add(this.terrainMesh);

    // Build ocean water sheet at exact terrainMesh grid resolution ONLY for cells that dip to/below sea level (y <= 0),
    // guaranteeing zero gaps along the coastline and zero hidden underground water sheets beneath coastal cuttings!
    const seaGeo = new THREE.PlaneGeometry(wUnits, hUnits, segX, segZ);
    seaGeo.rotateX(-Math.PI / 2);
    const rawSeaIdx = seaGeo.index.array;
    const filteredSeaIdx = [];
    for (let i = 0; i < rawSeaIdx.length; i += 3) {
      const a = rawSeaIdx[i], b = rawSeaIdx[i + 1], c = rawSeaIdx[i + 2];
      if (heights[a] <= 0.0005 || heights[b] <= 0.0005 || heights[c] <= 0.0005) {
        filteredSeaIdx.push(a, b, c);
      }
    }
    seaGeo.setIndex(filteredSeaIdx);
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
    seaMat.onBeforeCompile = shader => {
      shader.uniforms.uPortalCutTex = portalUniforms.uPortalCutTex;
      shader.uniforms.uPortalCutCount = portalUniforms.uPortalCutCount;
      shader.uniforms.uPortalCutTexH = portalUniforms.uPortalCutTexH;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSeaWorldPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSeaWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform sampler2D uPortalCutTex;\nuniform int uPortalCutCount;\nuniform float uPortalCutTexH;\nvarying vec3 vSeaWorldPos;'
        )
        .replace(
          'void main() {',
          `void main() {
          for (int i = 0; i < 512; i++) {
            if (i >= uPortalCutCount) break;
            float rowV = (float(i) + 0.5) / max(1.0, uPortalCutTexH);
            vec4 p0 = texture2D(uPortalCutTex, vec2(0.125, rowV));
            float dx = vSeaWorldPos.x - p0.x;
            float dz = vSeaWorldPos.z - p0.z;
            if (abs(dx) <= p0.w && abs(dz) <= p0.w) {
              vec4 p1 = texture2D(uPortalCutTex, vec2(0.375, rowV));
              vec4 p2 = texture2D(uPortalCutTex, vec2(0.625, rowV));
              float along = dx * p1.x + dz * p1.y;
              if (along >= -p1.w && along <= p2.x) {
                float lat = abs(-dx * p1.y + dz * p1.x);
                float floorY = p0.y + min(0.0, along) * p2.w;
                float trenchHalfW = p1.z + max(0.0, vSeaWorldPos.y - floorY) * p2.z;
                if (vSeaWorldPos.y >= floorY - 0.025 && lat <= trenchHalfW) discard;
              }
            }
          }`
        );
    };
    seaMat.customProgramCacheKey = () => 'sea-portal-cutout-phong-v1';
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
    this._roadTraffic?.dispose();
    this._roadClearIndex.clear();
    this._roadCrossingAnalysis = null;
    this._clearGroup(this.urbanGroup);
    this._worldChunks = [];
    this._worldChunkMap.clear();
    this._treeMeshes = [];
    if (!urbanData) return;

    const chunkMap = this._worldChunkMap;
    const archGeos = this._archGeos;
    const archKeys = Object.keys(archGeos);

    const getOrCreateChunk = (ux, uz) => {
      const cx = Math.floor(ux / CHUNK_SIZE_U);
      const cz = Math.floor(uz / CHUNK_SIZE_U);
      return getOrCreateChunkByIndex(cx, cz);
    };

    const getOrCreateChunkByIndex = (cx, cz) => {
      const key = packChunkKey(cx, cz);
      let ch = chunkMap.get(key);
      if (!ch) {
        const bldgBuckets = {};
        for (let k = 0; k < archKeys.length; k++) bldgBuckets[archKeys[k]] = [];
        ch = {
          cx,
          cz,
          minX: cx * CHUNK_SIZE_U,
          maxX: (cx + 1) * CHUNK_SIZE_U,
          minY: 0,
          maxY: 0.4,
          minZ: cz * CHUNK_SIZE_U,
          maxZ: (cz + 1) * CHUNK_SIZE_U,
          bldgBuckets,
          lod1Bldgs: [],
          lod2Bldgs: [],
          broadTrees: [],
          conifTrees: [],
          localStreets: [],
          wardComplexes: [],
          roadsHydrated: false,
          buildingsHydrated: false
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

    // 1. Partition 58k+ Woodland & Boulevard Trees into chunks (skipping excavated portal approach cuttings)
    const treeList = urbanData.trees || [];
    for (let i = 0; i < treeList.length; i++) {
      const t = treeList[i];
      const ux = t.x * WORLD_SCALE;
      const uz = t.z * WORLD_SCALE;
      const uy = this._sampleTerrainMeshY(ux, uz) - 0.004;
      if (this._isTerrainCutOutAt(ux, uy + 0.012, uz)) continue;
      if (!this._isFootprintClearOfSurfaceTracks(ux, uz, 0.038 * (t.scale || 1.0) + 0.016)) continue;
      const ch = getOrCreateChunk(ux, uz);
      expandChunkBounds(ch, ux, uy, uy + 0.16, uz, 0.25);
      const item = { ux, uy, uz, scale: t.scale, tone: t.tone ?? ((i * 0.618) % 1) };
      if (t.kind === 'conifer') ch.conifTrees.push(item);
      else ch.broadTrees.push(item);
    }

    // 2. Classify ALL Road-Rail Intersections into Underpasses, Same-Plane Level Crossings (`平交道 / 踏切`), & 3D Overpasses (`立交桥`)!
    const roadAnalysis = analyzeUrbanRoadRailCrossings({
      avenues: urbanData.avenues || [],
      localStreets: urbanData.localStreets || [],
      trackClearGrid: this._trackClearGrid,
      sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
      isTerrainCutOutFn: (ux, uy, uz) => this._isTerrainCutOutAt(ux, uy, uz),
      isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
      isNearAnyStationFn: (ux, uz) => this._isNearAnyStationZone(ux, uz, 8),
      worldScale: WORLD_SCALE
    });
    this._roadCrossingAnalysis = roadAnalysis;

    // Register ground streets & ground avenues into _roadClearIndex so railway arched piers straddle or clear all roads!
    for (let i = 0; i < roadAnalysis.localGroundSegs.length; i++) {
      const s = roadAnalysis.localGroundSegs[i];
      const ax = s.x0 * WORLD_SCALE, az = s.z0 * WORLD_SCALE;
      const bx = s.x1 * WORLD_SCALE, bz = s.z1 * WORLD_SCALE;
      const yA = roadAnalysis.evalGroundRoadY(ax, az, 0.018, 1.0);
      const yB = roadAnalysis.evalGroundRoadY(bx, bz, 0.018, 1.0);
      this._roadClearIndex.addRoadSegment(ax, az, bx, bz, yA, yB, 0.034, false);

      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      const my = (yA + yB) * 0.5;
      const ch = getOrCreateChunk(mx, mz);
      const spanPad = Math.hypot(bx - ax, bz - az) * 0.5 + 0.1;
      expandChunkBounds(ch, mx, my, my + 0.05, mz, spanPad);
      ch.localStreets.push(s);
    }

    this._avenueGridSet = new Set();
    for (let i = 0; i < roadAnalysis.avenueGroundSegs.length; i++) {
      const s = roadAnalysis.avenueGroundSegs[i];
      const ax = s.x0 * WORLD_SCALE, az = s.z0 * WORLD_SCALE;
      const bx = s.x1 * WORLD_SCALE, bz = s.z1 * WORLD_SCALE;
      const yA = roadAnalysis.evalGroundRoadY(ax, az, 0.024, 1.0);
      const yB = roadAnalysis.evalGroundRoadY(bx, bz, 0.024, 1.0);
      this._roadClearIndex.addRoadSegment(ax, az, bx, bz, yA, yB, 0.056, false);
      const segLen = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
      const gSteps = Math.max(1, Math.ceil(segLen / 5));
      for (let gs = 0; gs <= gSteps; gs++) {
        const gt = gs / gSteps;
        const gx = Math.round((s.x0 + (s.x1 - s.x0) * gt) / 6);
        const gz = Math.round((s.z0 + (s.z1 - s.z0) * gt) / 6);
        this._avenueGridSet.add(`${gx},${gz}`);
      }/*.*/
    }

    // 3. Ground Arterial Avenues & Ground National Highways are mounted per-chunk via non-overlapping dedicated-intersection meshes!

    // 4. Global 3D Intercity National Highways + 3D Road-Over-Rail Overpasses + Arched Overpass Piers + Smooth 3D Automobile Traffic!
    if (this._hwyCaseMat) this._hwyCaseMat.dispose();
    if (this._hwyFillMat) this._hwyFillMat.dispose();
    const hwyCaseMat = this._createZoomRibbonMaterial({
      colorHex: 0xd9d1c3,
      opacity: 0.96,
      physSpacing: 0,
      pxSpacing: 0,
      physHalfW: 0.068,
      pxHalfW: 1.38,
      macroOnly: true,
      depthWrite: true,
      polygonOffsetFactor: -3
    });
    const hwyFillMat = this._createZoomRibbonMaterial({
      colorHex: 0x5e6164,
      opacity: 0.98,
      physSpacing: 0,
      pxSpacing: 0,
      physHalfW: 0.054,
      pxHalfW: 1.02,
      macroOnly: true,
      depthWrite: true,
      polygonOffsetFactor: -6
    });
    this._hwyCaseMat = hwyCaseMat;
    this._hwyFillMat = hwyFillMat;

    const highwayBridgeRuns = [];
    const highwayPolylines = [];
    const hwyGroundSegs = [];

    for (const hwy of urbanData.highways || []) {
      if (hwy.points.length < 2) continue;
      const ctrlVecs = hwy.points.map(p => new THREE.Vector3(p.x, p.y ?? 3.0, p.z));
      const hwyCurve = new THREE.CatmullRomCurve3(ctrlVecs, false, 'centripetal', 0.5);
      let approxLenM = 0;
      for (let idx = 0; idx < hwy.points.length - 1; idx++) {
        approxLenM += Math.hypot(hwy.points[idx + 1].x - hwy.points[idx].x, hwy.points[idx + 1].z - hwy.points[idx].z);
      }
      const sampleSteps = Math.max(8, Math.ceil(approxLenM / 20));
      const densePts = [];
      for (let s = 0; s <= sampleSteps; s++) {
        const u = s / sampleSteps;
        const pt = hwyCurve.getPoint(u);
        const hTerr = this.terrain ? this.terrain.sampleElevationWorld(pt.x, pt.z) : 4.0;
        const rFlow = this.terrain ? this.terrain.sampleRiverWorld(pt.x, pt.z) : 0.0;
        densePts.push({
          x: pt.x,
          z: pt.z,
          hTerr,
          isWaterSpan: hTerr < -0.25 || rFlow > 0.34
        });
      }

      let cumDistM = 0;
      const roadStakes = densePts.map((p, idx) => {
        if (idx > 0) {
          cumDistM += Math.hypot(p.x - densePts[idx - 1].x, p.z - densePts[idx - 1].z);
        }
        const prev = densePts[Math.max(0, idx - 1)];
        const next = densePts[Math.min(densePts.length - 1, idx + 1)];
        const dx = next.x - prev.x;
        const dz = next.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        return {
          x: p.x,
          z: p.z,
          distM: cumDistM,
          designY: p.hTerr < 0 ? 10.5 : p.hTerr + 0.3,
          isWaterSpan: p.isWaterSpan,
          struct: 'ground',
          tx: dx / len,
          tz: dz / len
        };
      });

      const nStakes = roadStakes.length;
      const totalDistM = nStakes > 0 ? roadStakes[nStakes - 1].distM : 0;

      // Exact ground baseline (`renderY` before +0.024 fill layer offset) flush with terrain & level crossings
      const groundBaseY = new Float32Array(nStakes);
      for (let i = 0; i < nStakes; i++) {
        const rs = roadStakes[i];
        const ux = rs.x * WORLD_SCALE, uz = rs.z * WORLD_SCALE;
        if (this._roadCrossingAnalysis) {
          groundBaseY[i] = this._roadCrossingAnalysis.evalGroundRoadY(ux, uz, 0.024, 1.0) - 0.024;
        } else {
          groundBaseY[i] = Math.max(0.005, this._sampleTerrainMeshY(ux, uz));
        }
        // Keep ground highways cleanly underneath any low/ground trackbed when not on an overpass bridge
        const c0 = Math.floor((ux - 0.06) / 0.5), c1 = Math.floor((ux + 0.06) / 0.5);
        const r0 = Math.floor((uz - 0.06) / 0.5), r1 = Math.floor((uz + 0.06) / 0.5);
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            const bkt = this._trackClearGrid.get(packChunkKey(c, r));
            if (!bkt) continue;
            for (let bi = 0; bi < bkt.length; bi++) {
              const ts = bkt[bi];
              if (ts.isTunnel) continue;
              const dx = ts.bx - ts.ax, dz = ts.bz - ts.az;
              const l2 = dx * dx + dz * dz;
              const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((ux - ts.ax) * dx + (uz - ts.az) * dz) / l2)) : 0;
              if (Math.hypot(ux - (ts.ax + dx * t), uz - (ts.az + dz * t)) <= ts.halfClearU + 0.028) {
                const tsY = ts.yA + (ts.yB - ts.yA) * t;
                const roadSurfaceY = groundBaseY[i] + 0.024;
                if (roadSurfaceY > tsY - 0.0005 && roadSurfaceY < tsY + 0.044) {
                  groundBaseY[i] = tsY - 0.024 - 0.0005;
                }
              }
            }
          }
        }
      }

      // Compute elevated bridge lift ONLY for:
      //  (a) sea/major river crossings (`isWaterSpan`), or
      //  (b) true 2D centerline crossings of Tier-L0 ground railways that sit >= 220m away from BOTH station forecourt anchors
      //      (so highway endpoints ALWAYS stay 100% flush on the ground at station forecourts, never creating mid-air dead-end ramps!)
      const bridgeLift = new Float32Array(nStakes);
      for (let i = 0; i < nStakes; i++) {
        if (!roadStakes[i].isWaterSpan) continue;
        const endDistM = Math.min(roadStakes[i].distM, totalDistM - roadStakes[i].distM);
        if (endDistM < 90) continue;
        const waterTargetY = Math.max(groundBaseY[i] + 0.046, this.elevToY(10.5));
        const needLift = Math.max(0, waterTargetY - groundBaseY[i]);
        for (let j = Math.max(0, i - 7); j <= Math.min(nStakes - 1, i + 7); j++) {
          const dj = Math.abs(roadStakes[j].distM - roadStakes[i].distM);
          if (dj <= 130) {
            const w = dj <= 22 ? 1.0 : 0.5 * (1 + Math.cos((Math.PI * (dj - 22)) / 108));
            if (needLift * w > bridgeLift[j]) bridgeLift[j] = needLift * w;
          }
        }
      }

      const segCross2D = (ax, az, bx, bz, cx, cz, dx, dz) => {
        const rx = bx - ax, rz = bz - az;
        const sx = dx - cx, sz = dz - cz;
        const den = rx * sz - rz * sx;
        if (Math.abs(den) < 1e-10) return null;
        const qpx = cx - ax, qpz = cz - az;
        const t = (qpx * sz - qpz * sx) / den;
        const u = (qpx * rz - qpz * rx) / den;
        if (t >= -0.02 && t <= 1.02 && u >= -0.02 && u <= 1.02) {
          return { t: Math.max(0, Math.min(1, t)), u: Math.max(0, Math.min(1, u)) };
        }
        return null;
      };

      for (let i = 0; i < nStakes - 1; i++) {
        const rs = roadStakes[i];
        const nextRs = roadStakes[i + 1];
        const crossDistM = 0.5 * (rs.distM + nextRs.distM);
        // Never launch an elevated overpass near station forecourt endpoints (stay flush on ground / level crossing / under viaduct!)
        if (Math.min(crossDistM, totalDistM - crossDistM) < 235) continue;

        const ax = rs.x * WORLD_SCALE, az = rs.z * WORLD_SCALE;
        const bx = nextRs.x * WORLD_SCALE, bz = nextRs.z * WORLD_SCALE;
        const pad = 0.08;
        const c0 = Math.floor((Math.min(ax, bx) - pad) / 0.5);
        const c1 = Math.floor((Math.max(ax, bx) + pad) / 0.5);
        const r0 = Math.floor((Math.min(az, bz) - pad) / 0.5);
        const r1 = Math.floor((Math.max(az, bz) + pad) / 0.5);

        let maxLowRailY = -Infinity;
        let hasElevatedViaductOverhead = false;
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            const bkt = this._trackClearGrid.get(packChunkKey(c, r));
            if (!bkt) continue;
            for (let k = 0; k < bkt.length; k++) {
              const ts = bkt[k];
              if (ts.isTunnel) continue;
              const ix = segCross2D(ax, az, bx, bz, ts.ax, ts.az, ts.bx, ts.bz);
              if (!ix) continue;
              const railY = ts.yA + (ts.yB - ts.yA) * ix.u;
              const hx = ax + (bx - ax) * ix.t, hz = az + (bz - az) * ix.t;
              const hwyGroundY = Math.max(0.005, this._sampleTerrainMeshY(hx, hz)) + 0.024;
              if (ts.isBridge && railY - hwyGroundY >= 0.044) {
                hasElevatedViaductOverhead = true;
              } else if (railY > maxLowRailY) {
                maxLowRailY = railY;
              }
            }
          }
        }

        if (!hasElevatedViaductOverhead && Number.isFinite(maxLowRailY) && maxLowRailY > -Infinity) {
          const needRenderY = maxLowRailY + 0.082 - 0.024;
          // Pre-verify the entire candidate overpass arch clears any nearby elevated railway viaducts/station sheds
          let rampBlockedByUpperRail = false;
          for (let j = Math.max(0, i - 12); j <= Math.min(nStakes - 1, i + 13); j++) {
            const dj = Math.abs(roadStakes[j].distM - crossDistM);
            if (dj > 210) continue;
            const ramp = dj <= 42 ? 1.0 : 0.5 * (1 + Math.cos((Math.PI * (dj - 42)) / 168));
            const candSurfaceY = groundBaseY[j] + Math.max(0, needRenderY - groundBaseY[j]) * ramp + 0.024;
            const px = roadStakes[j].x * WORLD_SCALE, pz = roadStakes[j].z * WORLD_SCALE;
            if (this._isInsideStationShed(roadStakes[j].x, roadStakes[j].z, 8)) {
              rampBlockedByUpperRail = true;
              break;
            }
            if (dj > 36 && !this._isBoxClearOfTracks(px, pz, 0.072, candSurfaceY - 0.022, candSurfaceY + 0.016)) {
              rampBlockedByUpperRail = true;
              break;
            }
          }
          if (!rampBlockedByUpperRail) {
            for (let j = Math.max(0, i - 13); j <= Math.min(nStakes - 1, i + 14); j++) {
              const dj = Math.abs(roadStakes[j].distM - crossDistM);
              if (dj <= 215) {
                const ramp = dj <= 42 ? 1.0 : 0.5 * (1 + Math.cos((Math.PI * (dj - 42)) / 173));
                const liftHere = Math.max(0, needRenderY - groundBaseY[j]) * ramp;
                if (liftHere > bridgeLift[j]) bridgeLift[j] = liftHere;
              }
            }
          }
        }
      }

      // Strict endpoint touchdown envelope: guarantee 0.000 lift at both station forecourt anchors (`i = 0` & `i = nStakes - 1`)
      for (let i = 0; i < nStakes; i++) {
        const endDistM = Math.min(roadStakes[i].distM, totalDistM - roadStakes[i].distM);
        const env = endDistM >= 150 ? 1.0 : (endDistM <= 18 ? 0.0 : 0.5 * (1 - Math.cos((Math.PI * (endDistM - 18)) / 132)));
        const lift = bridgeLift[i] * env;
        roadStakes[i].renderY = groundBaseY[i] + lift;
        roadStakes[i].struct = lift > 0.010 ? 'bridge' : 'ground';
      }

      const sampleHwyRoadY = s => (Number.isFinite(s.renderY) ? s.renderY + 0.024 : this._stake3DY(s, 0.024));

      const hwyPoly = [];
      for (let i = 0; i < roadStakes.length; i++) {
        const rs = roadStakes[i];
        const ux = rs.x * WORLD_SCALE, uz = rs.z * WORLD_SCALE;
        const uy = sampleHwyRoadY(rs);
        hwyPoly.push({ ux, uy, uz });
        if (i < roadStakes.length - 1 && rs.struct !== 'bridge' && roadStakes[i + 1].struct !== 'bridge') {
          const ns = roadStakes[i + 1];
          this._roadClearIndex.addRoadSegment(ux, uz, ns.x * WORLD_SCALE, ns.z * WORLD_SCALE, uy, sampleHwyRoadY(ns), 0.068, false);
        }
      }
      highwayPolylines.push(hwyPoly);

      const segIsBridge = new Uint8Array(Math.max(0, roadStakes.length - 1));
      let runStart = -1;
      for (let i = 0; i <= roadStakes.length; i++) {
        const isBr = i < roadStakes.length && roadStakes[i].struct === 'bridge';
        if (isBr && runStart < 0) runStart = Math.max(0, i - 1);
        else if (!isBr && runStart >= 0) {
          const iEnd = Math.min(roadStakes.length - 1, i);
          if (iEnd > runStart) {
            highwayBridgeRuns.push({ stakes: roadStakes, i0: runStart, i1: iEnd, roadHalfW: 0.056, sampleYFn: sampleHwyRoadY });
            for (let si = runStart; si < iEnd; si++) segIsBridge[si] = 1;
          }
          runStart = -1;
        }
      }

      // Collect terrain-draped 3D ground highway segments for close/mid view (< 3.5 km),
      // while emitting macro-only (> 3.5 km) screen-space highway ribbons for high-altitude overview!
      for (let si = 0; si < segIsBridge.length; si++) {
        if (segIsBridge[si] === 0) {
          hwyGroundSegs.push({
            x0: roadStakes[si].x,
            z0: roadStakes[si].z,
            x1: roadStakes[si + 1].x,
            z1: roadStakes[si + 1].z,
            keepEnd0: si > 0 && segIsBridge[si - 1] === 1,
            keepEnd1: si + 1 < segIsBridge.length && segIsBridge[si + 1] === 1
          });
        }
      }

      let gStart = -1;
      for (let si = 0; si <= segIsBridge.length; si++) {
        const onGround = si < segIsBridge.length && segIsBridge[si] === 0;
        if (onGround && gStart < 0) {
          gStart = si;
        } else if (!onGround && gStart >= 0) {
          const gEnd = si;
          if (gEnd > gStart) {
            const caseGeo = this._createZoomRibbonGeometry3D(roadStakes, gStart, gEnd, 0, 0, 0.016);
            const caseMesh = new THREE.Mesh(caseGeo, hwyCaseMat);
            caseMesh.userData.sharedMaterials = true;
            caseMesh.renderOrder = 6;

            const fillGeo = this._createZoomRibbonGeometry3D(roadStakes, gStart, gEnd, 0, 0, 0.024);
            const fillMesh = new THREE.Mesh(fillGeo, hwyFillMat);
            fillMesh.userData.sharedMaterials = true;
            fillMesh.renderOrder = 9;
            this.urbanGroup.add(caseMesh, fillMesh);
          }
          gStart = -1;
        }
      }
    }

    // Index all macro ground avenues (tier 2) & ground national highways (tier 3) into a 500m spatial grid for unified per-chunk planar intersection meshes!
    this._macroRoadHashCellM = 500;
    this._macroGroundRoadList = [];
    this._macroGroundRoadHash = new Map();
    const addMacroGroundRoad = (s, tier) => {
      const idx = this._macroGroundRoadList.length;
      const item = {
        x0: s.x0,
        z0: s.z0,
        x1: s.x1,
        z1: s.z1,
        tier,
        keepEnd0: Boolean(s.keepEnd0),
        keepEnd1: Boolean(s.keepEnd1),
        minX: Math.min(s.x0, s.x1),
        maxX: Math.max(s.x0, s.x1),
        minZ: Math.min(s.z0, s.z1),
        maxZ: Math.max(s.z0, s.z1)
      };
      this._macroGroundRoadList.push(item);
      const c0 = Math.floor((item.minX - 20) / this._macroRoadHashCellM);
      const c1 = Math.floor((item.maxX + 20) / this._macroRoadHashCellM);
      const r0 = Math.floor((item.minZ - 20) / this._macroRoadHashCellM);
      const r1 = Math.floor((item.maxZ + 20) / this._macroRoadHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = packChunkKey(cx, cz);
          let bkt = this._macroGroundRoadHash.get(k);
          if (!bkt) {
            bkt = [];
            this._macroGroundRoadHash.set(k, bkt);
          }
          bkt.push(idx);
        }
      }
      const mx = (s.x0 + s.x1) * 0.5 * WORLD_SCALE;
      const mz = (s.z0 + s.z1) * 0.5 * WORLD_SCALE;
      const my = this._sampleTerrainMeshY(mx, mz);
      const ch = getOrCreateChunk(mx, mz);
      expandChunkBounds(ch, mx, my, my + 0.05, mz, Math.hypot(s.x1 - s.x0, s.z1 - s.z0) * 0.5 * WORLD_SCALE + 0.1);
    };
    for (let i = 0; i < roadAnalysis.avenueGroundSegs.length; i++) addMacroGroundRoad(roadAnalysis.avenueGroundSegs[i], 2.0);
    for (let i = 0; i < hwyGroundSegs.length; i++) addMacroGroundRoad(hwyGroundSegs[i], 3.0);

    const overpassBuilt = build3DRoadOverpassesAndPiers({
      overpassSegments: [...roadAnalysis.avenueOverpassSegs, ...roadAnalysis.localOverpassSegs],
      highwayBridgeRuns,
      roadIndex: this._roadClearIndex,
      isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
      sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
      isInsideStationShedFn: (wx, wz) => this._isInsideStationShed(wx, wz, 5),
      worldScale: WORLD_SCALE
    });
    if (overpassBuilt.bridgeMesh) {
      overpassBuilt.bridgeMesh.receiveShadow = true;
      overpassBuilt.bridgeMesh.castShadow = true;
      this._roadBridgeMat = overpassBuilt.bridgeMesh.material;
      this.urbanGroup.add(overpassBuilt.bridgeMesh);
    }
    if ((overpassBuilt.pierChains && overpassBuilt.pierChains.length > 0) || overpassBuilt.piers.length > 0) {
      const clearChains = this._filterPierChainsClearOfTracks(
        overpassBuilt.pierChains || [],
        this.lines || [],
        this.urbanRailData?.urbanLines || []
      );
      const clearSingle = this._filterPiersClearOfTracks(
        overpassBuilt.piers || [],
        this.lines || [],
        this.urbanRailData?.urbanLines || []
      );
      const ovPierMesh = buildPierToPierArchedViaductMesh(clearChains, clearSingle, {
        isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
        roadIndex: this._roadClearIndex,
        tintHex: 0xf2f5f8
      });
      if (ovPierMesh) this.urbanGroup.add(ovPierMesh);
    }

    // Spawn smooth 3D left-hand-traffic automobiles gliding over overpasses, under arched viaduct piers & across level crossings!
    this._roadTraffic.build({
      highwayPolylines,
      avenueGroundSegs: roadAnalysis.avenueGroundSegs,
      avenueOverpassSegs: roadAnalysis.avenueOverpassSegs,
      levelCrossings: roadAnalysis.levelCrossings,
      evalGroundRoadY: roadAnalysis.evalGroundRoadY,
      isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop),
      parentGroup: this.urbanGroup
    });

    // 4b. Polygonal TOD Core Dashed Outlines (Primary City Hubs Only — macro overview overlay > 5.8 km)
    this.todRingGroup = new THREE.Group();
    this.urbanGroup.add(this.todRingGroup);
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
        this.todRingGroup.add(ringLines);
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
      if (this._isTerrainCutOutAt(ux, baseY + 0.012, uz)) continue;
      const sw = b.w * WORLD_SCALE;
      const sd = b.d * WORLD_SCALE;
      if (!this._isFootprintClearOfSurfaceTracks(ux, uz, Math.hypot(sw, sd) * 0.5 + 0.022)) continue;
      // Enforce hard 3D visual height-to-width cap (mesh body fill ~0.88 -> max visual < 3.6:1, routine < 2.9:1)
      const minVisualW = Math.min(sw, sd) * 0.88;
      const maxVisualRatio = b.isLandmarkPeak ? 3.55 : 2.86;
      const fullH = Math.min(minVisualW * maxVisualRatio, Math.max(0.052, b.h * BLDG_H_SCALE));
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
        roofColorHex: b.roofColorHex ?? b.towerColorHex ?? 0x49535b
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

    const shedTrackQuery = {
      sampleCorridorRailY: (lineId, ux, uz, fallbackY) => this._sampleCorridorRailY(lineId, ux, uz, fallbackY),
      maxRailYInRadius: (ux, uz, radU) => this._maxTrackRailYInRadius(ux, uz, radU),
      isBoxClearOfTracks: (ux, uz, radU, yBot, yTop) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop),
      isClearOfRoads: (ux, uz, radU, yBot, yTop) =>
        !this._roadClearIndex || this._roadClearIndex.isColumnClearOfRoads(ux, uz, radU, yBot, yTop)
    };

    if (mainComplexes.length > 0) {
      const { frameGeo, glassGeo } = buildMultiTrackStationComplexGeometry(
        mainComplexes,
        (ux, uz) => this._sampleTerrainMeshY(ux, uz),
        WORLD_SCALE,
        STATION_SHED_H_SCALE,
        ELEV_SCALE,
        shedTrackQuery
      );
      const frameMesh = new THREE.Mesh(frameGeo, this._wardShedFrameMat);
      frameMesh.userData.sharedMaterials = true;
      this.urbanGroup.add(frameMesh);

      const glassMesh = new THREE.Mesh(glassGeo, this._wardShedGlassMat);
      glassMesh.renderOrder = 25;
      glassMesh.userData.sharedMaterials = true;
      this.urbanGroup.add(glassMesh);
    }

    const clearTerminals = terminals.filter(t => {
      const ux = t.x * WORLD_SCALE;
      const uz = t.z * WORLD_SCALE;
      const sw = t.w * WORLD_SCALE;
      const sd = t.d * WORLD_SCALE;
      return this._isFootprintClearOfSurfaceTracks(ux, uz, Math.hypot(sw, sd) * 0.5 + 0.018);
    });
    if (clearTerminals.length > 0) {
      const termGeo = archGeos.euro_chateau.clone();
      const termInst = new THREE.InstancedMesh(termGeo, this._archMat, clearTerminals.length);
      termInst.castShadow = true;
      termInst.receiveShadow = true;
      termInst.userData.sharedMaterials = true;
      const roofArr = new Float32Array(clearTerminals.length * 3);
      const col = new THREE.Color(0xf4efe4);
      const rCol = new THREE.Color(0x6d8760);

      for (let i = 0; i < clearTerminals.length; i++) {
        const t = clearTerminals[i];
        const ux = t.x * WORLD_SCALE;
        const uz = t.z * WORLD_SCALE;
        const baseY = Math.max(0.01, this._sampleTerrainMeshY(ux, uz));
        const sw = t.w * WORLD_SCALE;
        const sd = t.d * WORLD_SCALE;
        const sh = Math.max(0.18, Math.min(Math.min(sw, sd) * 1.45, t.h * BLDG_H_SCALE * 0.82));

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

    // 6. Pre-register all land-bearing 5km x 5km Spatial Chunks (lightweight macro shells;
    //    local block streets hydrate at Stage 1 zoom, surrounding buildings & trees hydrate at Stage 2 zoom!)
    if (this.terrain) {
      const halfWU = this.terrain.widthM * 0.5 * WORLD_SCALE;
      const halfHU = this.terrain.heightM * 0.5 * WORLD_SCALE;
      const minCx = Math.floor(-halfWU / CHUNK_SIZE_U);
      const maxCx = Math.ceil(halfWU / CHUNK_SIZE_U) - 1;
      const minCz = Math.floor(-halfHU / CHUNK_SIZE_U);
      const maxCz = Math.ceil(halfHU / CHUNK_SIZE_U) - 1;
      for (let cz = minCz; cz <= maxCz; cz++) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          if (chunkMap.has(packChunkKey(cx, cz))) continue;
          const x0 = cx * CHUNK_SIZE_U;
          const z0 = cz * CHUNK_SIZE_U;
          let maxLandY = -1;
          let minLandY = Infinity;
          for (const fx of [0.15, 0.5, 0.85]) {
            for (const fz of [0.15, 0.5, 0.85]) {
              const sy = this._sampleTerrainMeshY(x0 + fx * CHUNK_SIZE_U, z0 + fz * CHUNK_SIZE_U);
              if (sy > maxLandY) maxLandY = sy;
              if (sy < minLandY) minLandY = sy;
            }
          }
          if (maxLandY > 0.002) {
            const ch = getOrCreateChunkByIndex(cx, cz);
            ch.minY = Math.max(0, minLandY);
            ch.maxY = Math.max(0.4, maxLandY + 0.55);
          }
        }
      }
    }

    const hasLazyChunkGen = typeof urbanData.ensureChunkRoads === 'function';

    for (const ch of chunkMap.values()) {
      if (!Number.isFinite(ch.minX)) continue;
      const root = new THREE.Group();
      const lod0Group = new THREE.Group();
      root.add(lod0Group);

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
      const worldCh = {
        cx: ch.cx,
        cz: ch.cz,
        minX: ch.minX,
        maxX: ch.maxX,
        minY: ch.minY,
        maxY: ch.maxY,
        minZ: ch.minZ,
        maxZ: ch.maxZ,
        bldgBuckets: ch.bldgBuckets,
        lod1Bldgs: ch.lod1Bldgs,
        lod2Bldgs: ch.lod2Bldgs,
        broadTrees: ch.broadTrees,
        conifTrees: ch.conifTrees,
        localStreets: ch.localStreets,
        wardComplexes: ch.wardComplexes,
        root,
        lod0Group,
        lod1Group: null,
        lod2Group: null,
        localFillMesh: null,
        arterialFillMesh: null,
        sidewalkMesh: null,
        _macroRoadGroup: null,
        wardShedGroup: null,
        treeMeshes: [],
        sphere,
        horizRadius,
        currentLod: -1,
        treeBand: -1,
        roadsHydrated: !hasLazyChunkGen && ch.localStreets.length === 0 && ch.wardComplexes.length === 0,
        buildingsHydrated: !hasLazyChunkGen
      };
      chunkMap.set(packChunkKey(ch.cx, ch.cz), worldCh);
      this._worldChunks.push(worldCh);

      let hasMacroBldgs = false;
      for (let k = 0; k < archKeys.length; k++) {
        if (worldCh.bldgBuckets[archKeys[k]].length > 0) {
          hasMacroBldgs = true;
          break;
        }
      }
      if (!hasLazyChunkGen) {
        this._mountChunkRoadMeshes(worldCh, worldCh.localStreets, this._roadCrossingAnalysis, false);
        this._mountChunkBuildingAndTreeMeshes(worldCh);
      } else {
        this._mountChunkRoadMeshes(worldCh, [], this._roadCrossingAnalysis, true);
        if (hasMacroBldgs) {
          this._mountChunkMacroLandmarks(worldCh);
        }
      }
    }
  }

  _buildChunkInstancedBuildings(items, baseGeo, mat) {
    if (!items || items.length === 0) return null;
    const geo = baseGeo.clone();
    const roofArr = new Float32Array(items.length * 3);
    const inst = new THREE.InstancedMesh(geo, mat, items.length);
    inst.frustumCulled = false;
    inst.userData.sharedMaterials = true;
    const wallCol = new THREE.Color();
    const roofCol = new THREE.Color();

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
  }

  _buildChunkInstancedTrees(list, baseGeo, tints, hJitter) {
    if (!list || list.length === 0) return null;
    const inst = new THREE.InstancedMesh(baseGeo, this._treeMat, list.length);
    inst.frustumCulled = false;
    inst.castShadow = true;
    inst.receiveShadow = false;
    inst.userData.sharedResources = true;
    inst.userData.fullCount = list.length;
    inst.userData.midCount = Math.max(1, Math.ceil(list.length * 0.42));
    const treeCol = new THREE.Color();

    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const s = t.scale;
      const tone = t.tone;
      this._dummy.position.set(t.ux, t.uy, t.uz);
      this._dummy.rotation.set(0, tone * Math.PI * 2, 0);
      this._dummy.scale.set(s, s * (1 - hJitter + tone * hJitter * 2), s);
      this._dummy.updateMatrix();
      inst.setMatrixAt(i, this._dummy.matrix);

      const clampedTone = Math.max(0, Math.min(0.9999, tone));
      const scaledT = clampedTone * (tints.length - 1);
      const k = Math.floor(scaledT);
      const kNext = Math.min(tints.length - 1, k + 1);
      treeCol.copy(tints[k]).lerp(tints[kNext], scaledT - k);
      inst.setColorAt(i, treeCol);
    }
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    return inst;
  }

  _mountChunkMacroLandmarks(ch) {
    const macroGroup = new THREE.Group();
    const archKeys = Object.keys(this._archGeos);
    for (let k = 0; k < archKeys.length; k++) {
      const key = archKeys[k];
      const inst = this._buildChunkInstancedBuildings(ch.bldgBuckets[key], this._archGeos[key], this._archMat);
      if (inst) {
        inst.castShadow = true;
        inst.receiveShadow = true;
        macroGroup.add(inst);
      }
    }
    ch._macroLandmarkGroup = macroGroup;
    ch.root.add(macroGroup);
  }

  _queryMacroGroundRoadsInBox(minX, minZ, maxX, maxZ) {
    if (!this._macroGroundRoadHash || !this._macroGroundRoadList) return [];
    const cell = this._macroRoadHashCellM || 500;
    const c0 = Math.floor(minX / cell);
    const c1 = Math.floor(maxX / cell);
    const r0 = Math.floor(minZ / cell);
    const r1 = Math.floor(maxZ / cell);
    const seen = new Set();
    const out = [];
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bkt = this._macroGroundRoadHash.get(packChunkKey(cx, cz));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const idx = bkt[i];
          if (seen.has(idx)) continue;
          seen.add(idx);
          const it = this._macroGroundRoadList[idx];
          if (it.maxX < minX || it.minX > maxX || it.maxZ < minZ || it.minZ > maxZ) continue;
          out.push(it);
        }
      }
    }
    return out;
  }

  _evalUnifiedRoadSurfaceY(vx, vz, localAnalysis = null) {
    const yLift = 0.018;
    const globalAn = this._roadCrossingAnalysis;
    const nearLocal = localAnalysis ? localAnalysis.isNearLevelCrossing(vx, vz, vx, vz) : false;
    const nearGlobal = !nearLocal && globalAn ? globalAn.isNearLevelCrossing(vx, vz, vx, vz) : false;
    let y;
    if (nearLocal) {
      y = localAnalysis.evalGroundRoadY(vx, vz, yLift, 1.0);
    } else if (nearGlobal) {
      y = globalAn.evalGroundRoadY(vx, vz, yLift, 1.0);
    } else {
      y = Math.max(0.005, this._sampleTerrainMeshY(vx, vz)) + yLift;
    }
    const c0 = Math.floor((vx - 0.05) / 0.5), c1 = Math.floor((vx + 0.05) / 0.5);
    const r0 = Math.floor((vz - 0.05) / 0.5), r1 = Math.floor((vz + 0.05) / 0.5);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._trackClearGrid.get(packChunkKey(c, r));
        if (!bkt) continue;
        for (let bi = 0; bi < bkt.length; bi++) {
          const ts = bkt[bi];
          if (ts.isTunnel) continue;
          const dx = ts.bx - ts.ax, dz = ts.bz - ts.az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((vx - ts.ax) * dx + (vz - ts.az) * dz) / l2)) : 0;
          if (Math.hypot(vx - (ts.ax + dx * t), vz - (ts.az + dz * t)) <= ts.halfClearU + 0.024) {
            const tsY = ts.yA + (ts.yB - ts.yA) * t;
            if (y > tsY - 0.0008 && y < tsY + 0.052) y = tsY - 0.0008;
          }
        }
      }
    }
    return y;
  }

  _mountChunkRoadMeshes(ch, groundSegs, analysis, isMacroOnly = false) {
    const chunkSizeM = CHUNK_SIZE_U / WORLD_SCALE;
    const minXM = ch.cx * chunkSizeM;
    const maxXM = minXM + chunkSizeM;
    const minZM = ch.cz * chunkSizeM;
    const maxZM = minZM + chunkSizeM;
    const haloM = 200;

    const macroSegs = this._queryMacroGroundRoadsInBox(minXM - haloM, minZM - haloM, maxXM + haloM, maxZM + haloM);
    const combined = [];
    for (let i = 0; i < macroSegs.length; i++) combined.push(macroSegs[i]);
    if (groundSegs && groundSegs.length > 0) {
      for (let i = 0; i < groundSegs.length; i++) {
        const s = groundSegs[i];
        combined.push({ x0: s.x0, z0: s.z0, x1: s.x1, z1: s.z1, tier: 1.0 });
      }
    }

    if (!isMacroOnly && ch._macroRoadGroup) {
      if (ch._macroSidewalkGroup) {
        this._clearGroup(ch._macroSidewalkGroup);
        ch.lod0Group.remove(ch._macroSidewalkGroup);
        ch._macroSidewalkGroup = null;
      }
      this._clearGroup(ch._macroRoadGroup);
      ch.root.remove(ch._macroRoadGroup);
      ch._macroRoadGroup = null;
    }

    if (combined.length > 0) {
      const { sidewalkGeo, arterialAsphaltGeo, localAsphaltGeo } = buildUnifiedPlanarRoadGeometries({
        segments: combined,
        clipBox: { minX: minXM, minZ: minZM, maxX: maxXM, maxZ: maxZM },
        worldScale: WORLD_SCALE,
        evalRoadYFn: (ux, uz) => this._evalUnifiedRoadSurfaceY(ux, uz, analysis),
        isCutOutFn: (ux, uy, uz) => this._isTerrainCutOutAt(ux, uy, uz)
      });

      if (isMacroOnly) {
        if (sidewalkGeo || arterialAsphaltGeo) {
          const mRoadGrp = new THREE.Group();
          if (arterialAsphaltGeo) {
            const aMesh = new THREE.Mesh(arterialAsphaltGeo, this._avenueFillMat);
            aMesh.frustumCulled = false;
            aMesh.receiveShadow = true;
            aMesh.renderOrder = 7;
            aMesh.userData.sharedMaterials = true;
            mRoadGrp.add(aMesh);
          }
          ch._macroRoadGroup = mRoadGrp;
          ch.root.add(mRoadGrp);

          if (sidewalkGeo) {
            const mSwGrp = new THREE.Group();
            const swMesh = new THREE.Mesh(sidewalkGeo, this._avenueCaseMat);
            swMesh.frustumCulled = false;
            swMesh.receiveShadow = true;
            swMesh.renderOrder = 5;
            swMesh.userData.sharedMaterials = true;
            mSwGrp.add(swMesh);
            ch._macroSidewalkGroup = mSwGrp;
            ch.lod0Group.add(mSwGrp);
          }
        }
      } else {
        if (sidewalkGeo) {
          const swMesh = new THREE.Mesh(sidewalkGeo, this._streetCaseMat);
          swMesh.frustumCulled = false;
          swMesh.receiveShadow = true;
          swMesh.renderOrder = 5;
          swMesh.userData.sharedMaterials = true;
          ch.sidewalkMesh = swMesh;
          ch.lod0Group.add(swMesh);
        }
        if (arterialAsphaltGeo) {
          const artMesh = new THREE.Mesh(arterialAsphaltGeo, this._avenueFillMat);
          artMesh.frustumCulled = false;
          artMesh.receiveShadow = true;
          artMesh.renderOrder = 7;
          artMesh.userData.sharedMaterials = true;
          ch.arterialFillMesh = artMesh;
          ch.root.add(artMesh);
        }
        if (localAsphaltGeo) {
          const locMesh = new THREE.Mesh(localAsphaltGeo, this._streetFillMat);
          locMesh.frustumCulled = false;
          locMesh.receiveShadow = true;
          locMesh.renderOrder = 7;
          locMesh.userData.sharedMaterials = true;
          ch.localFillMesh = locMesh;
          ch.root.add(locMesh);
        }
      }
    }

    if (!isMacroOnly && ch.wardComplexes && ch.wardComplexes.length > 0 && !ch.wardShedGroup) {
      const shedTrackQuery = {
        sampleCorridorRailY: (lineId, ux, uz, fallbackY) => this._sampleCorridorRailY(lineId, ux, uz, fallbackY),
        maxRailYInRadius: (ux, uz, radU) => this._maxTrackRailYInRadius(ux, uz, radU),
        isBoxClearOfTracks: (ux, uz, radU, yBot, yTop) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop),
        isClearOfRoads: (ux, uz, radU, yBot, yTop) =>
          !this._roadClearIndex || this._roadClearIndex.isColumnClearOfRoads(ux, uz, radU, yBot, yTop)
      };
      const { frameGeo, glassGeo } = buildMultiTrackStationComplexGeometry(
        ch.wardComplexes,
        (ux, uz) => this._sampleTerrainMeshY(ux, uz),
        WORLD_SCALE,
        STATION_SHED_H_SCALE,
        ELEV_SCALE,
        shedTrackQuery
      );
      const wardShedGroup = new THREE.Group();
      const fMesh = new THREE.Mesh(frameGeo, this._wardShedFrameMat);
      fMesh.frustumCulled = false;
      fMesh.userData.sharedMaterials = true;
      const gMesh = new THREE.Mesh(glassGeo, this._wardShedGlassMat);
      gMesh.renderOrder = 25;
      gMesh.frustumCulled = false;
      gMesh.userData.sharedMaterials = true;
      wardShedGroup.add(fMesh, gMesh);
      ch.wardShedGroup = wardShedGroup;
      ch.root.add(wardShedGroup);
    }
  }

  _mountChunkBuildingAndTreeMeshes(ch) {
    if (ch._macroLandmarkGroup) {
      this._clearGroup(ch._macroLandmarkGroup);
      ch.root.remove(ch._macroLandmarkGroup);
      ch._macroLandmarkGroup = null;
    }

    const archGeos = this._archGeos;
    const archKeys = Object.keys(archGeos);
    for (let k = 0; k < archKeys.length; k++) {
      const key = archKeys[k];
      const inst = this._buildChunkInstancedBuildings(ch.bldgBuckets[key], archGeos[key], this._archMat);
      if (inst) {
        inst.castShadow = true;
        inst.receiveShadow = true;
        ch.lod0Group.add(inst);
      }
    }

    const lod1Inst = this._buildChunkInstancedBuildings(ch.lod1Bldgs, this._lodBoxGeo, this._lodArchMat);
    if (lod1Inst) {
      const lod1Group = new THREE.Group();
      lod1Group.visible = false;
      lod1Group.add(lod1Inst);
      ch.lod1Group = lod1Group;
      ch.root.add(lod1Group);
    }

    const lod2Inst = this._buildChunkInstancedBuildings(ch.lod2Bldgs, this._lodBoxGeo, this._lodArchMat);
    if (lod2Inst) {
      const lod2Group = new THREE.Group();
      lod2Group.visible = false;
      lod2Group.add(lod2Inst);
      ch.lod2Group = lod2Group;
      ch.root.add(lod2Group);
    }

    // Indices 0..5: CityRT warm olive / meadow / sage greens (tone <= 0.78); Indices 6..7: sakura cherry-blossom pinks (tone >= 0.87)
    const BROAD_TINTS = [0x608049, 0x739454, 0x82a35c, 0x93b068, 0x7b9b59, 0xa2bc73, 0xebb7c2, 0xe29fae].map(h => new THREE.Color(h));
    const CONIF_TINTS = [0x4e6e46, 0x5c7d50, 0x43623e, 0x688959].map(h => new THREE.Color(h));
    const bTree = this._buildChunkInstancedTrees(ch.broadTrees, this._broadTreeGeo, BROAD_TINTS, 0.12);
    if (bTree) {
      ch.root.add(bTree);
      ch.treeMeshes.push(bTree);
      this._treeMeshes.push(bTree);
    }
    const cTree = this._buildChunkInstancedTrees(ch.conifTrees, this._conifTreeGeo, CONIF_TINTS, 0.18);
    if (cTree) {
      ch.root.add(cTree);
      ch.treeMeshes.push(cTree);
      this._treeMeshes.push(cTree);
    }

    const cxMid = (ch.minX + ch.maxX) * 0.5;
    const cyMid = (ch.minY + ch.maxY) * 0.5;
    const czMid = (ch.minZ + ch.maxZ) * 0.5;
    const dx = (ch.maxX - ch.minX) * 0.5;
    const dy = (ch.maxY - ch.minY) * 0.5;
    const dz = (ch.maxZ - ch.minZ) * 0.5;
    ch.horizRadius = Math.hypot(dx, dz);
    ch.sphere.set(new THREE.Vector3(cxMid, cyMid, czMid), Math.hypot(ch.horizRadius, dy) + 1.5);
    ch.currentLod = -1;
    ch.treeBand = -1;
  }

  _hydrateChunkRoads(ch) {
    if (!ch || ch.roadsHydrated) return;
    ch.roadsHydrated = true;
    if (!this.urbanData || typeof this.urbanData.ensureChunkRoads !== 'function') return;

    const chunkSizeM = CHUNK_SIZE_U / WORLD_SCALE;
    const minXM = ch.cx * chunkSizeM;
    const maxXM = minXM + chunkSizeM;
    const minZM = ch.cz * chunkSizeM;
    const maxZM = minZM + chunkSizeM;
    const inChunkM = (wx, wz) => wx >= minXM && wx < maxXM && wz >= minZM && wz < maxZM;

    const roadState = this.urbanData.ensureChunkRoads(ch.cx, ch.cz, chunkSizeM);
    const haloLocalStreets = roadState?.haloLocalStreets || roadState?.localStreets || [];

    let localAnalysis = null;
    let haloGroundSegs = [];
    if (haloLocalStreets.length > 0) {
      localAnalysis = analyzeUrbanRoadRailCrossings({
        avenues: [],
        localStreets: haloLocalStreets,
        trackClearGrid: this._trackClearGrid,
        sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
        isTerrainCutOutFn: (ux, uy, uz) => this._isTerrainCutOutAt(ux, uy, uz),
        isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
        isNearAnyStationFn: (ux, uz) => this._isNearAnyStationZone(ux, uz, 8),
        worldScale: WORLD_SCALE
      });
      haloGroundSegs = localAnalysis.localGroundSegs;

      for (let i = 0; i < haloGroundSegs.length; i++) {
        const s = haloGroundSegs[i];
        if (!inChunkM((s.x0 + s.x1) * 0.5, (s.z0 + s.z1) * 0.5)) continue;
        const ax = s.x0 * WORLD_SCALE, az = s.z0 * WORLD_SCALE;
        const bx = s.x1 * WORLD_SCALE, bz = s.z1 * WORLD_SCALE;
        const yA = localAnalysis.evalGroundRoadY(ax, az, 0.018, 1.0);
        const yB = localAnalysis.evalGroundRoadY(bx, bz, 0.018, 1.0);
        this._roadClearIndex.addRoadSegment(ax, az, bx, bz, yA, yB, 0.034, false);
      }

      const ownedOverpasses = localAnalysis.localOverpassSegs.filter(s => inChunkM((s.x0 + s.x1) * 0.5, (s.z0 + s.z1) * 0.5));
      if (ownedOverpasses.length > 0) {
        const ovBuilt = build3DRoadOverpassesAndPiers({
          overpassSegments: ownedOverpasses,
          highwayBridgeRuns: [],
          roadIndex: this._roadClearIndex,
          isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
          sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
          isInsideStationShedFn: (wx, wz) => this._isInsideStationShed(wx, wz, 5),
          worldScale: WORLD_SCALE
        });
        if (ovBuilt.bridgeMesh) {
          ovBuilt.bridgeMesh.receiveShadow = true;
          ovBuilt.bridgeMesh.castShadow = true;
          ch.root.add(ovBuilt.bridgeMesh);
        }
        if ((ovBuilt.pierChains && ovBuilt.pierChains.length > 0) || ovBuilt.piers.length > 0) {
          const cChains = this._filterPierChainsClearOfTracks(ovBuilt.pierChains || [], this.lines || [], this.urbanRailData?.urbanLines || []);
          const cSingle = this._filterPiersClearOfTracks(ovBuilt.piers || [], this.lines || [], this.urbanRailData?.urbanLines || []);
          const pMesh = buildPierToPierArchedViaductMesh(cChains, cSingle, {
            isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
            roadIndex: this._roadClearIndex,
            tintHex: 0xf2f5f8
          });
          if (pMesh) ch.root.add(pMesh);
        }
      }

      const ownedCrossings = localAnalysis.levelCrossings.filter(lc => {
        const wx = (lc.ux !== undefined ? lc.ux / WORLD_SCALE : lc.x) || 0;
        const wz = (lc.uz !== undefined ? lc.uz / WORLD_SCALE : lc.z) || 0;
        return inChunkM(wx, wz);
      });
      if (ownedCrossings.length > 0 && this.structureGroup) {
        addLevelCrossings3DToTrackChunks({
          levelCrossings: ownedCrossings,
          trackDetailSystem: this._trackDetailSystem,
          evalGroundRoadY: localAnalysis.evalGroundRoadY,
          isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop)
        });
        const newDetailChunks = this._trackDetailSystem.finalizeIntoGroup(this.structureGroup);
        if (newDetailChunks.length > 0) {
          this._trackDetailChunks.push(...newDetailChunks);
        }
      }
    }

    this._mountChunkRoadMeshes(ch, haloGroundSegs, localAnalysis, false);
    ch.currentLod = -1;
  }

  _hydrateChunkBuildingsAndTrees(ch) {
    if (!ch || ch.buildingsHydrated) return;
    if (!ch.roadsHydrated) this._hydrateChunkRoads(ch);
    ch.buildingsHydrated = true;
    if (!this.urbanData || typeof this.urbanData.ensureChunkBuildingsAndTrees !== 'function') return;

    const chunkSizeM = CHUNK_SIZE_U / WORLD_SCALE;
    const detail = this.urbanData.ensureChunkBuildingsAndTrees(ch.cx, ch.cz, chunkSizeM);
    const bldgList = detail?.buildings || [];
    const treeList = detail?.trees || [];
    const archGeos = this._archGeos;

    for (let i = 0; i < bldgList.length; i++) {
      const b = bldgList[i];
      if (b.category === 'pier') continue;
      const ux = b.x * WORLD_SCALE;
      const uz = b.z * WORLD_SCALE;
      const baseY = Math.max(0.005, this._sampleTerrainMeshY(ux, uz));
      if (this._isTerrainCutOutAt(ux, baseY + 0.012, uz)) continue;
      const sw = b.w * WORLD_SCALE;
      const sd = b.d * WORLD_SCALE;
      if (!this._isFootprintClearOfSurfaceTracks(ux, uz, Math.hypot(sw, sd) * 0.5 + 0.022)) continue;
      const minVisualW = Math.min(sw, sd) * 0.88;
      const maxVisualRatio = b.isLandmarkPeak ? 3.55 : 2.86;
      const fullH = Math.min(minVisualW * maxVisualRatio, Math.max(0.052, b.h * BLDG_H_SCALE));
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
        roofColorHex: b.roofColorHex ?? b.towerColorHex ?? 0x49535b
      };
      if (baseY + fullH > ch.maxY) ch.maxY = baseY + fullH;
      ch.bldgBuckets[shapeKey].push(item);

      const isUrbanCoreBldg = b.category !== 'house' || b.h >= 10.5;
      if (isUrbanCoreBldg) {
        ch.lod1Bldgs.push(item);
        ch.lod2Bldgs.push(item);
      } else if (b.h >= 7.2 || (((i * 2654435761) >>> 0) % 100) < 55) {
        ch.lod1Bldgs.push(item);
      }
    }

    for (let i = 0; i < treeList.length; i++) {
      const t = treeList[i];
      const ux = t.x * WORLD_SCALE;
      const uz = t.z * WORLD_SCALE;
      const uy = this._sampleTerrainMeshY(ux, uz) - 0.004;
      if (this._isTerrainCutOutAt(ux, uy + 0.012, uz)) continue;
      if (!this._isFootprintClearOfSurfaceTracks(ux, uz, 0.038 * (t.scale || 1.0) + 0.016)) continue;
      const item = { ux, uy, uz, scale: t.scale, tone: t.tone ?? ((i * 0.618) % 1) };
      if (t.kind === 'conifer') ch.conifTrees.push(item);
      else ch.broadTrees.push(item);
    }

    this._mountChunkBuildingAndTreeMeshes(ch);
    for (const k of Object.keys(ch.bldgBuckets)) ch.bldgBuckets[k] = [];
    ch.lod1Bldgs = [];
    ch.lod2Bldgs = [];
    ch.broadTrees = [];
    ch.conifTrees = [];

    this.callbacks.onChunkDetailProgress?.(this.urbanData.loadedStats);
  }

  _createCityRtTreeMaterial() {
    const mat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      flatShading: false
    });
    mat.customProgramCacheKey = () => 'cityrt-tree-gouache-v1';
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vTreeViewNorm;
           varying vec3 vTreeViewDir;`
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
           vTreeViewNorm = normalize(transformedNormal);
           vTreeViewDir = normalize(-mvPosition.xyz);`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vTreeViewNorm;
           varying vec3 vTreeViewDir;`
        )
        .replace(
          '#include <opaque_fragment>',
          `#include <opaque_fragment>
           {
             float litLuma = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
             float shadMask = 1.0 - smoothstep(0.05, 0.30, litLuma);
             vec3 coolFoliageShad = mix(gl_FragColor.rgb, gl_FragColor.rgb * vec3(0.84, 0.88, 1.12) + vec3(0.008, 0.008, 0.018), 0.42);
             gl_FragColor.rgb = mix(gl_FragColor.rgb, coolFoliageShad, shadMask * 0.65);
             float ndv = abs(dot(normalize(vTreeViewNorm), normalize(vTreeViewDir)));
             float rimInk = 1.0 - smoothstep(0.14, 0.32, ndv);
             gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.023, 0.017, 0.014), rimInk * 0.38);
           }`
        );
    };
    return mat;
  }

  _createCityRtSidewalkMaterial(polyOffsetFactor) {
    const mat = new THREE.MeshLambertMaterial({
      color: 0xd9d1c3,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: polyOffsetFactor,
      polygonOffsetUnits: polyOffsetFactor
    });
    mat.customProgramCacheKey = () => `cityrt-sidewalk-v1-${polyOffsetFactor}`;
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute vec4 aRoadUV;
           varying vec4 vRoadUV;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vRoadUV = aRoadUV;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec4 vRoadUV;`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           {
             float tier = abs(vRoadUV.w);
             if (tier > 0.5) {
               float uAbs = abs(vRoadUV.x);
               float dAlong = vRoadUV.y;
               float uFw = max(fwidth(uAbs), 0.008);
               float dFw = max(fwidth(dAlong), 0.05);
               float detailVis = 1.0 - smoothstep(0.10, 0.24, uFw);
               float jDist = abs(fract(dAlong / 2.8 + 0.5) - 0.5) * 2.8;
               float paverTick = (1.0 - smoothstep(0.03, 0.03 + dFw * 1.1, jDist)) * detailVis;
               diffuseColor.rgb *= (1.0 - paverTick * 0.08);
               float innerCurb = (1.0 - smoothstep(0.76, 0.785 + uFw * 0.6, uAbs)) * detailVis;
               diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.76, innerCurb * 0.50);
               float outerInk = smoothstep(0.94 - uFw, 0.94 + uFw * 0.7, uAbs) * detailVis;
               diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.023, 0.017, 0.014), outerInk * 0.56);
             }
           }`
        )
        .replace(
          '#include <opaque_fragment>',
          `{
             float dLum = dot(reflectedLight.directDiffuse, vec3(0.3333));
             float bLum = max(0.03, dot(diffuseColor.rgb, vec3(0.3333)));
             float sAmt = 1.0 - clamp(dLum / (bLum * 0.46), 0.0, 1.0);
             outgoingLight = mix(outgoingLight, outgoingLight * vec3(0.68, 0.70, 0.93), sAmt * 0.76);
           }
           #include <opaque_fragment>`
        );
    };
    return mat;
  }

  _createCityRtRoadFillMaterial(polyOffsetFactor) {
    const mat = new THREE.MeshLambertMaterial({
      color: 0x5c5753,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: polyOffsetFactor,
      polygonOffsetUnits: polyOffsetFactor
    });
    mat.customProgramCacheKey = () => `cityrt-road-fill-v1-${polyOffsetFactor}`;
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute vec4 aRoadUV;
           varying vec4 vRoadUV;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vRoadUV = aRoadUV;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec4 vRoadUV;`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           {
             float tier = abs(vRoadUV.w);
             if (tier > 0.5) {
               float u = vRoadUV.x;
               float uAbs = abs(u);
               float dAlong = vRoadUV.y;
               float segLen = abs(vRoadUV.z);
               float dStart = (vRoadUV.z > 0.0) ? dAlong : 1e4;
               float dEnd = (vRoadUV.w > 0.0) ? (segLen - dAlong) : 1e4;
               float distJ = min(dStart, dEnd);

               float uFw = max(fwidth(u), 0.008);
               float dFw = max(fwidth(dAlong), 0.04);
               float detailVis = 1.0 - smoothstep(0.14, 0.34, uFw);

               float laneWear = smoothstep(0.12, 0.48, uAbs) * (1.0 - smoothstep(0.60, 0.90, uAbs));
               diffuseColor.rgb *= (1.0 + laneWear * 0.05);

               float paintMask = 0.0;

               // 1. Symmetric CityRT zebra crosswalks & stop bars right outside trimmed intersection portals!
               if (segLen >= 7.5 && detailVis > 0.01) {
                 float zStart = 0.55;
                 float zEnd   = (tier > 1.5) ? 3.45 : 2.85;
                 float inZebraAlong = smoothstep(zStart - dFw, zStart + dFw, distJ)
                                    * (1.0 - smoothstep(zEnd - dFw, zEnd + dFw, distJ));
                 float inZebraAcross = 1.0 - smoothstep(0.86 - uFw, 0.86 + uFw, uAbs);
                 float stripeFreq = (tier > 1.5) ? 4.4 : 3.2;
                 float sPhase = abs(fract(uAbs * stripeFreq) - 0.5) * 2.0;
                 float sFw = min(0.45, uFw * stripeFreq * 2.0);
                 float zebraBar = 1.0 - smoothstep(0.48 - sFw, 0.48 + sFw, sPhase);
                 paintMask = max(paintMask, inZebraAlong * inZebraAcross * zebraBar);

                 float sbPos = zEnd + 0.95;
                 float inStopAlong = 1.0 - smoothstep(0.22 - dFw * 0.5, 0.22 + dFw * 0.6, abs(distJ - sbPos));
                 paintMask = max(paintMask, inStopAlong * inZebraAcross * 0.88);
               }

               // 2. Dashed center lane divider (never enters dedicated intersection polygons)
               if ((tier > 1.5 || segLen >= 13.0) && detailVis > 0.01) {
                 float clearOfJunc = smoothstep(4.9, 5.8, distJ);
                 float centerHalfW = (tier > 1.5) ? 0.038 : 0.044;
                 float inCenter = 1.0 - smoothstep(centerHalfW - uFw * 0.8, centerHalfW + uFw * 0.9, uAbs);
                 float dashPeriod = (tier > 1.5) ? 9.0 : 7.5;
                 float dashPhase = fract(dAlong / dashPeriod);
                 float pFw = min(0.22, dFw / dashPeriod);
                 float inDash = smoothstep(0.06, 0.06 + pFw, dashPhase)
                              * (1.0 - smoothstep(0.48 - pFw, 0.48 + pFw, dashPhase));
                 paintMask = max(paintMask, clearOfJunc * inCenter * inDash * ((tier > 1.5) ? 0.90 : 0.72));
               }

               float envDim = clamp(dot(diffuseColor.rgb, vec3(0.3333)) / 0.096, 0.28, 1.05);
               vec3 paintCol = vec3(0.86, 0.81, 0.72) * envDim;
               diffuseColor.rgb = mix(diffuseColor.rgb, paintCol, clamp(paintMask * detailVis, 0.0, 1.0));
             }
           }`
        )
        .replace(
          '#include <opaque_fragment>',
          `{
             float dLum = dot(reflectedLight.directDiffuse, vec3(0.3333));
             float bLum = max(0.03, dot(diffuseColor.rgb, vec3(0.3333)));
             float sAmt = 1.0 - clamp(dLum / (bLum * 0.46), 0.0, 1.0);
             outgoingLight = mix(outgoingLight, outgoingLight * vec3(0.65, 0.67, 0.90), sAmt * 0.78);
           }
           #include <opaque_fragment>`
        );
    };
    return mat;
  }

  _buildDraped3DSegmentQuads(segments, halfWidth, yLift, colorHex, renderOrder, polyOffsetFactor, sharedMat = null, overrideAnalysis = null) {
    const analysis = overrideAnalysis || this._roadCrossingAnalysis;
    const isFillLayer = renderOrder >= 7 ? 1.0 : 0.35;
    const roadTier = halfWidth >= 0.062 ? 3.0 : (halfWidth >= 0.040 ? 2.0 : 1.0);

    const subsArr = new Uint8Array(segments.length);
    const nearArr = new Uint8Array(segments.length);
    const jointMap = new Map();
    let maxQuads = 0;
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const lenM = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
      const nearCross = analysis
        ? analysis.isNearLevelCrossing(s.x0 * WORLD_SCALE, s.z0 * WORLD_SCALE, s.x1 * WORLD_SCALE, s.z1 * WORLD_SCALE)
        : false;
      nearArr[i] = nearCross ? 1 : 0;
      const subs = nearCross ? Math.max(1, Math.min(24, Math.ceil(lenM / 3.8))) : Math.max(1, Math.min(10, Math.ceil(lenM / 12)));
      subsArr[i] = subs;
      maxQuads += subs;
      for (const [jx, jz] of [[s.x0, s.z0], [s.x1, s.z1]]) {
        const jk = `${Math.round(jx * 2)},${Math.round(jz * 2)}`;
        const prev = jointMap.get(jk);
        if (!prev) {
          jointMap.set(jk, { wx: jx, wz: jz, ux: jx * WORLD_SCALE, uz: jz * WORLD_SCALE, near: nearCross, deg: 1, isJunc: false });
        } else {
          prev.deg++;
          if (nearCross) prev.near = true;
        }
      }
    }

    const aveSet = this._avenueGridSet;
    for (const jt of jointMap.values()) {
      jt.isJunc = jt.deg >= 3 || (
        roadTier < 1.5 &&
        jt.deg === 1 &&
        Boolean(aveSet && aveSet.has(`${Math.round(jt.wx / 6)},${Math.round(jt.wz / 6)}`))
      );
    }

    const CAP_SIDES = 8;
    const maxVerts = maxQuads * 4 + jointMap.size * (CAP_SIDES + 1);
    const maxIndices = maxQuads * 6 + jointMap.size * (CAP_SIDES * 3);
    const positions = new Float32Array(maxVerts * 3);
    const roadUVs = new Float32Array(maxVerts * 4);
    const indices = new Uint32Array(maxIndices);
    let vi = 0;
    let ii = 0;

    const evalRoadY = (vx, vz, nearCross) => {
      let y = nearCross && analysis
        ? analysis.evalGroundRoadY(vx, vz, yLift, isFillLayer)
        : Math.max(0.005, this._sampleTerrainMeshY(vx, vz)) + yLift;
      const c0 = Math.floor((vx - 0.05) / 0.5), c1 = Math.floor((vx + 0.05) / 0.5);
      const r0 = Math.floor((vz - 0.05) / 0.5), r1 = Math.floor((vz + 0.05) / 0.5);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const bkt = this._trackClearGrid.get(packChunkKey(c, r));
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const ts = bkt[bi];
            if (ts.isTunnel) continue;
            const dx = ts.bx - ts.ax, dz = ts.bz - ts.az;
            const l2 = dx * dx + dz * dz;
            const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((vx - ts.ax) * dx + (vz - ts.az) * dz) / l2)) : 0;
            if (Math.hypot(vx - (ts.ax + dx * t), vz - (ts.az + dz * t)) <= ts.halfClearU + 0.024) {
              const tsY = ts.yA + (ts.yB - ts.yA) * t;
              if (y > tsY - 0.0005 && y < tsY + 0.052) y = tsY - 0.0005;
            }
          }
        }
      }
      return y;
    };

    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const subs = subsArr[i];
      const near = nearArr[i] === 1;
      const segLenM = Math.max(0.1, Math.hypot(s.x1 - s.x0, s.z1 - s.z0));
      const jt0 = jointMap.get(`${Math.round(s.x0 * 2)},${Math.round(s.z0 * 2)}`);
      const jt1 = jointMap.get(`${Math.round(s.x1 * 2)},${Math.round(s.z1 * 2)}`);
      const signedLen = (jt0 && jt0.isJunc && !near) ? segLenM : -segLenM;
      const signedTier = (jt1 && jt1.isJunc && !near) ? roadTier : -roadTier;

      const xStart = s.x0 * WORLD_SCALE;
      const zStart = s.z0 * WORLD_SCALE;
      const xEnd = s.x1 * WORLD_SCALE;
      const zEnd = s.z1 * WORLD_SCALE;
      const dx = xEnd - xStart;
      const dz = zEnd - zStart;
      const len = Math.hypot(dx, dz) || 1;
      const nx = (-dz / len) * halfWidth;
      const nz = (dx / len) * halfWidth;

      for (let k = 0; k < subs; k++) {
        const t0 = k / subs;
        const t1 = (k + 1) / subs;
        const ax = xStart + dx * t0;
        const az = zStart + dz * t0;
        const bx = xStart + dx * t1;
        const bz = zStart + dz * t1;

        const mx = (ax + bx) * 0.5;
        const mz = (az + bz) * 0.5;
        const rawMidY = this._sampleTerrainMeshY(mx, mz) + yLift;
        if (this._isTerrainCutOutAt(mx, rawMidY, mz)) {
          continue;
        }

        const y0L = evalRoadY(ax - nx, az - nz, near);
        const y0R = evalRoadY(ax + nx, az + nz, near);
        const y1L = evalRoadY(bx - nx, bz - nz, near);
        const y1R = evalRoadY(bx + nx, bz + nz, near);

        const vc = vi;
        const p = vi * 3;
        positions[p]     = ax - nx; positions[p + 1]  = y0L; positions[p + 2]  = az - nz;
        positions[p + 3] = ax + nx; positions[p + 4]  = y0R; positions[p + 5]  = az + nz;
        positions[p + 6] = bx - nx; positions[p + 7]  = y1L; positions[p + 8]  = bz - nz;
        positions[p + 9] = bx + nx; positions[p + 10] = y1R; positions[p + 11] = bz + nz;

        const d0 = t0 * segLenM;
        const d1 = t1 * segLenM;
        const q = vi * 4;
        roadUVs[q]      = -1.0; roadUVs[q + 1]  = d0; roadUVs[q + 2]  = signedLen; roadUVs[q + 3]  = signedTier;
        roadUVs[q + 4]  =  1.0; roadUVs[q + 5]  = d0; roadUVs[q + 6]  = signedLen; roadUVs[q + 7]  = signedTier;
        roadUVs[q + 8]  = -1.0; roadUVs[q + 9]  = d1; roadUVs[q + 10] = signedLen; roadUVs[q + 11] = signedTier;
        roadUVs[q + 12] =  1.0; roadUVs[q + 13] = d1; roadUVs[q + 14] = signedLen; roadUVs[q + 15] = signedTier;
        vi += 4;

        indices[ii]     = vc;
        indices[ii + 1] = vc + 1;
        indices[ii + 2] = vc + 2;
        indices[ii + 3] = vc + 1;
        indices[ii + 4] = vc + 3;
        indices[ii + 5] = vc + 2;
        ii += 6;
      }
    }

    // Rounded circular joint caps at every street bend & intersection (roadUVs stay 0 so caps render clean asphalt/stone)
    const cosTab = new Float32Array(CAP_SIDES);
    const sinTab = new Float32Array(CAP_SIDES);
    for (let a = 0; a < CAP_SIDES; a++) {
      const ang = (a / CAP_SIDES) * Math.PI * 2;
      cosTab[a] = Math.cos(ang) * halfWidth;
      sinTab[a] = Math.sin(ang) * halfWidth;
    }
    for (const jt of jointMap.values()) {
      const rawY = this._sampleTerrainMeshY(jt.ux, jt.uz) + yLift;
      if (this._isTerrainCutOutAt(jt.ux, rawY, jt.uz)) continue;
      const cy = evalRoadY(jt.ux, jt.uz, jt.near);
      const centerIdx = vi;
      positions[vi * 3] = jt.ux;
      positions[vi * 3 + 1] = cy;
      positions[vi * 3 + 2] = jt.uz;
      vi++;
      for (let a = 0; a < CAP_SIDES; a++) {
        const rx = jt.ux + cosTab[a];
        const rz = jt.uz + sinTab[a];
        const ry = evalRoadY(rx, rz, jt.near);
        positions[vi * 3] = rx;
        positions[vi * 3 + 1] = ry;
        positions[vi * 3 + 2] = rz;
        vi++;
      }
      for (let a = 0; a < CAP_SIDES; a++) {
        const nNext = (a + 1) % CAP_SIDES;
        indices[ii++] = centerIdx;
        indices[ii++] = centerIdx + 1 + nNext;
        indices[ii++] = centerIdx + 1 + a;
      }
    }

    const usedPos = vi === maxVerts ? positions : positions.subarray(0, vi * 3);
    const usedUVs = vi === maxVerts ? roadUVs : roadUVs.subarray(0, vi * 4);
    const usedNorm = new Float32Array(vi * 3);
    for (let ni = 1; ni < usedNorm.length; ni += 3) {
      usedNorm[ni] = 1.0;
    }
    const usedIdx = ii === maxIndices ? indices : indices.subarray(0, ii);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(usedPos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(usedNorm, 3));
    geo.setAttribute('aRoadUV', new THREE.BufferAttribute(usedUVs, 4));
    geo.setIndex(new THREE.BufferAttribute(usedIdx, 1));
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

  _buildInstancedPiers(pierSpecs, colorHex = 0xf4f7fa) {
    return buildInstancedArchedPiers(pierSpecs, colorHex);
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
      const w = p.w || 0.10;
      const d = p.d || 0.036;
      const h = Math.max(0.032, p.yTop - p.yBot);
      // Local X (transverse across viaduct) = (cos(angle), -sin(angle))
      const nx = Math.cos(p.angle || 0);
      const nz = -Math.sin(p.angle || 0);
      const legOff = p.straddleRoad ? 0.425 * w : 0.36 * w;
      const legRad = Math.hypot(0.088 * w, 0.52 * d);
      const lx = p.ux - nx * legOff, lz = p.uz - nz * legOff;
      const rx = p.ux + nx * legOff, rz = p.uz + nz * legOff;
      const testPts = p.straddleRoad ? [[lx, lz], [rx, rz]] : [[lx, lz], [p.ux, p.uz], [rx, rz]];

      let roadOk = true;
      for (let ti = 0; ti < testPts.length; ti++) {
        if (!this._roadClearIndex.isColumnClearOfRoads(testPts[ti][0], testPts[ti][1], legRad, p.yBot, p.yTop)) {
          roadOk = false;
          break;
        }
      }
      if (!roadOk) continue;

      let trackOk = true;
      for (let ti = 0; ti < testPts.length; ti++) {
        if (!this._isBoxClearOfTracks(testPts[ti][0], testPts[ti][1], legRad + 0.015, p.yBot, p.yTop + 0.010, p.lineId || null)) {
          trackOk = false;
          break;
        }
      }
      if (!trackOk || !this._isBoxClearOfTracks(p.ux, p.uz, w * 0.36 + 0.012, p.yTop - Math.min(0.026, h * 0.34), p.yTop + 0.010, p.lineId || null)) {
        continue;
      }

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
            for (let ti = 0; ti < testPts.length; ti++) {
              const [cxLeg, czLeg] = testPts[ti];
              const t = lenSq > 1e-9
                ? Math.max(0, Math.min(1, ((cxLeg - seg.ax) * vx + (czLeg - seg.az) * vz) / lenSq))
                : 0;
              const px = seg.ax + vx * t;
              const pz = seg.az + vz * t;
              if (Math.hypot(cxLeg - px, czLeg - pz) < seg.halfW + legRad + 0.010) {
                const segY = seg.yA + (seg.yB - seg.yA) * t;
                if (segY < p.yTop + 0.025 && segY >= p.yBot - 0.045) {
                  blocked = true;
                  break;
                }
              }
            }
            if (blocked) break;
          }
        }
      }
      if (!blocked) kept.push(p);
    }
    return kept;
  }

  _filterPierChainsClearOfTracks(pierChains, intercityLines = [], urbanLines = []) {
    if (!pierChains || pierChains.length === 0) return [];
    const out = [];
    for (let i = 0; i < pierChains.length; i++) {
      const ch = pierChains[i];
      if (!ch || ch.length === 0) continue;
      const kept = this._filterPiersClearOfTracks(ch, intercityLines, urbanLines);
      if (kept.length > 0) {
        kept.isClosedLoop = Boolean(ch.isClosedLoop) && kept.length === ch.length;
        out.push(kept);
      }
    }
    return out;
  }

  /**
   * Hard-edged Japanese PC box-girder viaduct & vertical parapet side-wall builder.
   * Every planar face owns unshared vertices with exact orthogonal flat normals
   * (vertical side walls have ny === 0; horizontal decks/copings/soffits have nx === nz === 0),
   * completely eliminating smooth cylinder-like shading across viaduct side walls.
   */
  _build3DViaductGirderMesh(stakes, i0, i1, halfDeckW, deckThick, elevMode = 'viaduct', colorHex = 0xd6dce2, yLift = 0.0195, groundEmbed = false, ownLineId = null) {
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
        pushV(lx, topY, lz, 0, 1, 0);
        pushV(rx, topY, rz, 0, 1, 0);
        pushV(lx, topY, lz, -nx, 0, -nz);
        pushV(lx, botY, lz, -nx, 0, -nz);
        pushV(rx, topY, rz, nx, 0, nz);
        pushV(rx, botY, rz, nx, 0, nz);

        if (prevBase >= 0) {
          const b = prevBase;
          const nb = ringBase;
          indices.push(b + 0, b + 1, nb + 1, b + 0, nb + 1, nb + 0);
          indices.push(b + 2, nb + 2, nb + 3, b + 2, nb + 3, b + 3);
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
      // Authentic Japanese Elevated Railway Viaduct:
      // - Subdivided into <= 14m sub-rings so curves never chord-clip trains
      // - Supports asymmetric `{ leftW, rightW }` flaring for passing sidings & loops
      // - Automatically drops left/right parapet flush with `topY` wherever a crossing, merging, or curving track enters
      // - Locally slims soffit thickness over any lower underpassing railway
      const isClosedLoop =
        i0 === 0 &&
        i1 === stakes.length - 1 &&
        Math.hypot(stakes[i0].x - stakes[i1].x, stakes[i0].z - stakes[i1].z) < 2.0;

      const subStakes = [];
      for (let i = i0; i <= i1; i++) {
        const sA = stakes[i];
        subStakes.push(sA);
        if (i < i1) {
          const sB = stakes[i + 1];
          const dA = Number.isFinite(sA.distM) ? sA.distM : i * 25;
          const dB = Number.isFinite(sB.distM) ? sB.distM : (i + 1) * 25;
          const spanM = Math.max(0, dB - dA);
          const subs = Math.max(1, Math.min(6, Math.ceil(spanM / 14)));
          for (let sub = 1; sub < subs; sub++) {
            const t = sub / subs;
            let tx = sA.tx + (sB.tx - sA.tx) * t;
            let tz = sA.tz + (sB.tz - sA.tz) * t;
            const tl = Math.hypot(tx, tz) || 1;
            tx /= tl;
            tz /= tl;
            subStakes.push({
              x: sA.x + (sB.x - sA.x) * t,
              z: sA.z + (sB.z - sA.z) * t,
              tx,
              tz,
              distM: dA + spanM * t,
              designY: (sA.designY ?? 3) + ((sB.designY ?? 3) - (sA.designY ?? 3)) * t,
              renderY: Number.isFinite(sA.renderY) && Number.isFinite(sB.renderY)
                ? sA.renderY + (sB.renderY - sA.renderY) * t
                : undefined,
              struct: t < 0.5 ? sA.struct : sB.struct
            });
          }
        }
      }

      const isWidthFn = typeof halfDeckW === 'function';
      const parapetH = Math.min(0.0108, deckThick * 0.31);
      const baseFasciaDrop = deckThick * 0.52;
      const ringSpecs = new Array(subStakes.length);

      for (let r = 0; r < subStakes.length; r++) {
        const s = subStakes[r];
        const rawW = isWidthFn ? halfDeckW(s, r) : halfDeckW;
        const leftW = typeof rawW === 'number' ? rawW : (rawW.leftW ?? 0.068);
        const rightW = typeof rawW === 'number' ? rawW : (rawW.rightW ?? 0.068);
        const wallThickL = Math.min(0.0072, leftW * 0.125);
        const wallThickR = Math.min(0.0072, rightW * 0.125);
        const innerWL = Math.max(leftW * 0.76, leftW - wallThickL);
        const innerWR = Math.max(rightW * 0.76, rightW - wallThickR);
        const webWL = leftW * 0.70;
        const webWR = rightW * 0.70;

        const cx = s.x * WORLD_SCALE;
        const cz = s.z * WORLD_SCALE;
        const tLen = Math.hypot(s.tx, s.tz) || 1;
        const tx = s.tx / tLen;
        const tz = s.tz / tLen;
        const nx = -tz;
        const nz = tx;
        const topY = this._stake3DY(s, yLift, elevMode);

        let localDeckThick = deckThick;
        const lowerRailY = this._maxUnderpassRailYBelow(cx, cz, Math.max(leftW, rightW) + 0.028, topY, ownLineId);
        if (Number.isFinite(lowerRailY) && lowerRailY > -Infinity) {
          localDeckThick = Math.max(0.0022, Math.min(deckThick, topY - (lowerRailY + 0.0475)));
        }
        const localFasciaDrop = Math.min(baseFasciaDrop, localDeckThick * 0.65);

        ringSpecs[r] = {
          cx, cz, tx, tz, nx, nz,
          leftW, rightW, wallThickL, wallThickR,
          innerWL, innerWR, webWL, webWR,
          topY,
          fasY: topY - localFasciaDrop,
          botY: topY - localDeckThick,
          olx: cx - nx * leftW,   olz: cz - nz * leftW,
          ilx: cx - nx * innerWL, ilz: cz - nz * innerWL,
          wlx: cx - nx * webWL,   wlz: cz - nz * webWL,
          wrx: cx + nx * webWR,   wrz: cz + nz * webWR,
          irx: cx + nx * innerWR, irz: cz + nz * innerWR,
          orx: cx + nx * rightW,  orz: cz + nz * rightW
        };
      }

      // Per-side kinematic clearance test along Left & Right parapet walls (+1 sub-ring dilation so sloped transitions stay clear)
      const rawDropL = new Uint8Array(ringSpecs.length);
      const rawDropR = new Uint8Array(ringSpecs.length);
      for (let r = 0; r < ringSpecs.length - 1; r++) {
        const A = ringSpecs[r];
        const B = ringSpecs[r + 1];
        const mlAx = (A.olx + A.ilx) * 0.5, mlAz = (A.olz + A.ilz) * 0.5;
        const mlBx = (B.olx + B.ilx) * 0.5, mlBz = (B.olz + B.ilz) * 0.5;
        const mrAx = (A.orx + A.irx) * 0.5, mrAz = (A.orz + A.irz) * 0.5;
        const mrBx = (B.orx + B.irx) * 0.5, mrBz = (B.orz + B.irz) * 0.5;
        const radL = Math.max(A.wallThickL, B.wallThickL) * 0.55 + 0.0155;
        const radR = Math.max(A.wallThickR, B.wallThickR) * 0.55 + 0.0155;

        for (let k = 0; k <= 4; k++) {
          const t = k / 4;
          const yHere = A.topY + (B.topY - A.topY) * t;
          if (!rawDropL[r] || !rawDropL[r + 1]) {
            const lx = mlAx + (mlBx - mlAx) * t;
            const lz = mlAz + (mlBz - mlAz) * t;
            if (!this._isBoxClearOfTracks(lx, lz, radL, yHere - 0.004, yHere + parapetH + 0.004)) {
              rawDropL[r] = 1;
              rawDropL[r + 1] = 1;
            }
          }
          if (!rawDropR[r] || !rawDropR[r + 1]) {
            const rx = mrAx + (mrBx - mrAx) * t;
            const rz = mrAz + (mrBz - mrAz) * t;
            if (!this._isBoxClearOfTracks(rx, rz, radR, yHere - 0.004, yHere + parapetH + 0.004)) {
              rawDropR[r] = 1;
              rawDropR[r + 1] = 1;
            }
          }
        }
      }
      const dropLeft = new Uint8Array(ringSpecs.length);
      const dropRight = new Uint8Array(ringSpecs.length);
      for (let r = 0; r < ringSpecs.length; r++) {
        if (rawDropL[r] || (r > 0 && rawDropL[r - 1]) || (r + 1 < ringSpecs.length && rawDropL[r + 1])) dropLeft[r] = 1;
        if (rawDropR[r] || (r > 0 && rawDropR[r - 1]) || (r + 1 < ringSpecs.length && rawDropR[r + 1])) dropRight[r] = 1;
      }

      let prevBase = -1;
      for (let r = 0; r < ringSpecs.length; r++) {
        const rs = ringSpecs[r];
        const {
          tx, tz, nx, nz, topY, fasY, botY,
          olx, olz, ilx, ilz, wlx, wlz, wrx, wrz, irx, irz, orx, orz
        } = rs;
        const parYL = dropLeft[r] ? (topY - 0.0008) : (topY + parapetH);
        const parYR = dropRight[r] ? (topY - 0.0008) : (topY + parapetH);

        const ringBase = positions.length / 3;
        // 0,1: Outer Left Vertical Parapet & Fascia Side Wall (-N)
        pushV(olx, parYL, olz, -nx, 0, -nz);
        pushV(olx, fasY, olz, -nx, 0, -nz);
        // 2,3: Outer Right Vertical Parapet & Fascia Side Wall (+N)
        pushV(orx, parYR, orz, nx, 0, nz);
        pushV(orx, fasY, orz, nx, 0, nz);
        // 4,5: Left Parapet Flat Coping Top (+Up)
        pushV(olx, parYL, olz, 0, 1, 0);
        pushV(ilx, parYL, ilz, 0, 1, 0);
        // 6,7: Right Parapet Flat Coping Top (+Up)
        pushV(irx, parYR, irz, 0, 1, 0);
        pushV(orx, parYR, orz, 0, 1, 0);
        // 8,9: Left Inner Parapet Wall (+N)
        pushV(ilx, parYL, ilz, nx, 0, nz);
        pushV(ilx, topY, ilz, nx, 0, nz);
        // 10,11: Right Inner Parapet Wall (-N)
        pushV(irx, parYR, irz, -nx, 0, -nz);
        pushV(irx, topY, irz, -nx, 0, -nz);
        // 12,13: Flat Trackbed Slab Top (+Up)
        pushV(ilx, topY, ilz, 0, 1, 0);
        pushV(irx, topY, irz, 0, 1, 0);
        // 14,15: Left Cantilever Overhang Underside (-Up)
        pushV(olx, fasY, olz, 0, -1, 0);
        pushV(wlx, fasY, wlz, 0, -1, 0);
        // 16,17: Right Cantilever Overhang Underside (-Up)
        pushV(wrx, fasY, wrz, 0, -1, 0);
        pushV(orx, fasY, orz, 0, -1, 0);
        // 18..23: Recessed Box-Girder Webs & Bottom Soffit
        pushV(wlx, fasY, wlz, -nx, 0, -nz);
        pushV(wlx, botY, wlz, -nx, 0, -nz);
        pushV(wrx, fasY, wrz, nx, 0, nz);
        pushV(wrx, botY, wrz, nx, 0, nz);
        pushV(wlx, botY, wlz, 0, -1, 0);
        pushV(wrx, botY, wrz, 0, -1, 0);

        if (prevBase >= 0) {
          const b = prevBase;
          const nb = ringBase;
          const hideEmbedLeft = dropLeft[r] === 1 && dropLeft[r - 1] === 1;
          const hideEmbedRight = dropRight[r] === 1 && dropRight[r - 1] === 1;
          if (!hideEmbedLeft) {
            indices.push(b + 0, nb + 0, nb + 1, b + 0, nb + 1, b + 1);
            indices.push(b + 4, b + 5, nb + 5, b + 4, nb + 5, nb + 4);
            indices.push(b + 8, b + 9, nb + 9, b + 8, nb + 9, nb + 8);
            indices.push(b + 14, nb + 14, nb + 15, b + 14, nb + 15, b + 15);
          }
          if (!hideEmbedRight) {
            indices.push(b + 2, b + 3, nb + 3, b + 2, nb + 3, nb + 2);
            indices.push(b + 6, b + 7, nb + 7, b + 6, nb + 7, nb + 6);
            indices.push(b + 10, nb + 10, nb + 11, b + 10, nb + 11, b + 11);
            indices.push(b + 16, nb + 16, nb + 17, b + 16, nb + 17, b + 17);
          }
          indices.push(b + 18, nb + 18, nb + 19, b + 18, nb + 19, b + 19);
          indices.push(b + 20, b + 21, nb + 21, b + 20, nb + 21, nb + 20);
          indices.push(b + 12, b + 13, nb + 13, b + 12, nb + 13, nb + 12);
          indices.push(b + 22, nb + 22, nb + 23, b + 22, nb + 23, b + 23);
        }
        prevBase = ringBase;

        if (
          (r === 0 || r === ringSpecs.length - 1) &&
          !isClosedLoop &&
          this._isBoxClearOfTracks(rs.cx, rs.cz, Math.max(rs.leftW, rs.rightW) + 0.014, botY - 0.002, topY - 0.0005)
        ) {
          const sign = r === 0 ? -1 : 1;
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
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2
    });
    return { geo, mesh: new THREE.Mesh(geo, mat) };
  }

  /**
   * Builds exact `t = 0.5` tunnel portals, curve-following swept underground tunnel bores,
   * and 3D concrete approach-cutting retaining U-trenches (`洞口路堑护坡挡土墙`) for a corridor.
   */
  _buildLineTunnelsAndTrenches(stakes, getTrackCountFn, railYOffset, allPortals, trenchParentGroup, ownLineId = null) {
    if (!stakes || stakes.length < 3) return;
    if (!this._tunnelMaterials) this._tunnelMaterials = createTunnelMaterials();
    const n = stakes.length;
    const trenchPos = [];
    const trenchNorm = [];
    const trenchIdx = [];

    const pushTV = (px, py, pz, vx, vy, vz) => {
      const idx = trenchPos.length / 3;
      trenchPos.push(px, py, pz);
      trenchNorm.push(vx, vy, vz);
      return idx;
    };

    const emitApproachTrench = (sOutIdx, sInIdx, stepOutSign, spec) => {
      const baseHalfWU = spec.halfWidthM * WORLD_SCALE + 0.011;
      const sOut = stakes[sOutIdx];
      const sIn = stakes[sInIdx];
      const mx = (sOut.x + sIn.x) * 0.5 * WORLD_SCALE;
      const mz = (sOut.z + sIn.z) * 0.5 * WORLD_SCALE;
      const my = (this._stake3DY(sOut, 0.014) + this._stake3DY(sIn, 0.014)) * 0.5;

      //Ordered rings starting at the exact t=0.5 portal face and marching outward along the excavated cutting
      const rawRings = [];
      let fdx = (sOut.x - sIn.x) * WORLD_SCALE;
      let fdz = (sOut.z - sIn.z) * WORLD_SCALE;
      const fl = Math.hypot(fdx, fdz) || 1e-4;
      fdx /= fl;
      fdz /= fl;
      rawRings.push({ ux: mx, uz: mz, yBase: my, tx: fdx, tz: fdz });

      let curIdx = sOutIdx;
      let accM = (fl * 0.5) / WORLD_SCALE;
      // Always include at least sOut (immediate front portal apron), plus any excavated approach stakes out to ~98m
      rawRings.push({
        ux: sOut.x * WORLD_SCALE,
        uz: sOut.z * WORLD_SCALE,
        yBase: this._stake3DY(sOut, 0.014),
        tx: stepOutSign < 0 ? -sOut.tx : sOut.tx,
        tz: stepOutSign < 0 ? -sOut.tz : sOut.tz
      });

      while (accM < 98) {
        const nextOutIdx = curIdx + stepOutSign;
        if (nextOutIdx < 0 || nextOutIdx >= n) break;
        const sNear = stakes[curIdx];
        const sFar = stakes[nextOutIdx];
        if (sFar.struct === 'tunnel') break;
        const segLenM = Math.abs((sNear.distM ?? 0) - (sFar.distM ?? 0)) || 25;
        const ax = sNear.x * WORLD_SCALE, az = sNear.z * WORLD_SCALE;
        const bx = sFar.x * WORLD_SCALE, bz = sFar.z * WORLD_SCALE;
        const yNear = this._stake3DY(sNear, 0.014);
        const yFar = this._stake3DY(sFar, 0.014);

        let needsCut = false;
        let sdx = bx - ax, sdz = bz - az;
        const sLenU = Math.hypot(sdx, sdz) || 1e-4;
        sdx /= sLenU;
        sdz /= sLenU;
        const snx = -sdz, snz = sdx;
        for (const t of [0, 0.33, 0.67, 1.0]) {
          const px = ax + (bx - ax) * t;
          const pz = az + (bz - az) * t;
          const railHere = (yNear + (yFar - yNear) * t) + (railYOffset - 0.014);
          for (const lw of [-baseHalfWU, 0, +baseHalfWU]) {
            if (this._sampleTerrainMeshY(px + snx * lw, pz + snz * lw) > railHere - 0.002) {
              needsCut = true;
              break;
            }
          }
          if (needsCut) break;
        }
        if (!needsCut) break;

        // Subdivide into ~12m rings so curved hillside cuttings hug the terrain cleanly
        const subs = Math.max(1, Math.min(3, Math.ceil(segLenM / 12)));
        for (let sub = 1; sub <= subs; sub++) {
          const t = sub / subs;
          const ttx = (sNear.tx + (sFar.tx - sNear.tx) * t) * (stepOutSign < 0 ? -1 : 1);
          const ttz = (sNear.tz + (sFar.tz - sNear.tz) * t) * (stepOutSign < 0 ? -1 : 1);
          rawRings.push({
            ux: ax + (bx - ax) * t,
            uz: az + (bz - az) * t,
            yBase: yNear + (yFar - yNear) * t,
            tx: ttx,
            tz: ttz
          });
        }
        accM += segLenM;
        curIdx = nextOutIdx;
      }

      if (rawRings.length < 2) return;

      let prevBase = -1;
      const crownCapH = (spec.crownM + 1.45) * ELEV_SCALE;
      for (let r = 0; r < rawRings.length; r++) {
        const rg = rawRings[r];
        const tl = Math.hypot(rg.tx, rg.tz) || 1;
        const tx = rg.tx / tl;
        const tz = rg.tz / tl;
        const nx = -tz;
        const nz = tx;
        const yFloor = rg.yBase - 0.0018;

        const terrL = this._sampleTerrainMeshY(rg.ux - nx * (baseHalfWU + 0.032), rg.uz - nz * (baseHalfWU + 0.032));
        const terrR = this._sampleTerrainMeshY(rg.ux + nx * (baseHalfWU + 0.032), rg.uz + nz * (baseHalfWU + 0.032));
        let hL = Math.min(crownCapH, Math.max(0.0035, terrL - yFloor + 0.0055));
        let hR = Math.min(crownCapH, Math.max(0.0035, terrR - yFloor + 0.0055));

        const topWL = baseHalfWU + hL * 0.38;
        const topWR = baseHalfWU + hR * 0.38;
        const midWL = (baseHalfWU + topWL) * 0.5;
        const midWR = (baseHalfWU + topWR) * 0.5;

        if (!this._isBoxClearOfTracks(rg.ux - nx * midWL, rg.uz - nz * midWL, 0.008, yFloor + 0.005, yFloor + hL)) {
          hL = 0.0030;
        }
        if (!this._isBoxClearOfTracks(rg.ux + nx * midWR, rg.uz + nz * midWR, 0.008, yFloor + 0.005, yFloor + hR)) {
          hR = 0.0030;
        }

        const wTopL = baseHalfWU + hL * 0.38;
        const wTopR = baseHalfWU + hR * 0.38;
        const wLipL = wTopL + 0.009;
        const wLipR = wTopR + 0.009;
        const yTopL = yFloor + hL;
        const yTopR = yFloor + hR;

        const flx = rg.ux - nx * baseHalfWU, flz = rg.uz - nz * baseHalfWU;
        const frx = rg.ux + nx * baseHalfWU, frz = rg.uz + nz * baseHalfWU;
        const tlx = rg.ux - nx * wTopL,      tlz = rg.uz - nz * wTopL;
        const trx = rg.ux + nx * wTopR,      trz = rg.uz + nz * wTopR;
        const llx = rg.ux - nx * wLipL,      llz = rg.uz - nz * wLipL;
        const lrx = rg.ux + nx * wLipR,      lrz = rg.uz + nz * wLipR;

        const ringBase = trenchPos.length / 3;
        // 0,1: Sub-ballast concrete drainage floor (+Up)
        pushTV(flx, yFloor, flz, 0, 1, 0);
        pushTV(frx, yFloor, frz, 0, 1, 0);
        // 2,3: Left sloped concrete retaining wall (+N, +0.38 Up)
        pushTV(tlx, yTopL, tlz, nx, 0.38, nz);
        pushTV(flx, yFloor, flz, nx, 0.38, nz);
        // 4,5: Right sloped concrete retaining wall (-N, +0.38 Up)
        pushTV(frx, yFloor, frz, -nx, 0.38, -nz);
        pushTV(trx, yTopR, trz, -nx, 0.38, -nz);
        // 6,7: Left top coping lip (+Up)
        pushTV(llx, yTopL, llz, 0, 1, 0);
        pushTV(tlx, yTopL, tlz, 0, 1, 0);
        // 8,9: Right top coping lip (+Up)
        pushTV(trx, yTopR, trz, 0, 1, 0);
        pushTV(lrx, yTopR, lrz, 0, 1, 0);

        if (prevBase >= 0) {
          const b = prevBase;
          const nb = ringBase;
          trenchIdx.push(b + 0, b + 1, nb + 1, b + 0, nb + 1, nb + 0);
          trenchIdx.push(b + 2, b + 3, nb + 3, b + 2, nb + 3, nb + 2);
          trenchIdx.push(b + 4, b + 5, nb + 5, b + 4, nb + 5, nb + 4);
          trenchIdx.push(b + 6, b + 7, nb + 7, b + 6, nb + 7, nb + 6);
          trenchIdx.push(b + 8, b + 9, nb + 9, b + 8, nb + 9, nb + 8);
        }
        prevBase = ringBase;
      }
    };

    let runStart = -1;
    for (let i = 0; i <= n; i++) {
      const isTun = i < n && stakes[i].struct === 'tunnel';
      if (isTun && runStart < 0) {
        runStart = i;
      } else if (!isTun && runStart >= 0) {
        const firstTun = runStart;
        const lastTun = i - 1;
        const d0 = stakes[firstTun].distM ?? 0;
        const d1 = stakes[lastTun].distM ?? d0;
        const effTc = getTrackCountFn(d0, d1);
        const spec = tunnelSectionFor(effTc);

        const borePts = [];
        let entryMid = null;
        let exitMid = null;

        if (firstTun > 0) {
          const sOut = stakes[firstTun - 1];
          const sIn = stakes[firstTun];
          const yOut = this._stake3DY(sOut, 0.014);
          const yIn = this._stake3DY(sIn, 0.014);
          const spanU = Math.max(0.04, Math.hypot((sIn.x - sOut.x) * WORLD_SCALE, (sIn.z - sOut.z) * WORLD_SCALE));
          entryMid = {
            ux: (sOut.x + sIn.x) * 0.5 * WORLD_SCALE,
            uy: (yOut + yIn) * 0.5,
            uz: (sOut.z + sIn.z) * 0.5 * WORLD_SCALE,
            angle: Math.atan2(sIn.x - sOut.x, sIn.z - sOut.z),
            slope: (yIn - yOut) / spanU,
            distM: ((sOut.distM ?? 0) + (sIn.distM ?? 0)) * 0.5
          };
          borePts.push(new THREE.Vector3(entryMid.ux, entryMid.uy, entryMid.uz));
        } else {
          const s0 = stakes[0];
          const tl = Math.hypot(s0.tx, s0.tz) || 1;
          borePts.push(new THREE.Vector3((s0.x - (s0.tx / tl) * 16) * WORLD_SCALE, this._stake3DY(s0, 0.0128), (s0.z - (s0.tz / tl) * 16) * WORLD_SCALE));
        }

        for (let bi = firstTun; bi <= lastTun; bi++) {
          const bs = stakes[bi];
          borePts.push(new THREE.Vector3(bs.x * WORLD_SCALE, this._stake3DY(bs, 0.0128), bs.z * WORLD_SCALE));
        }

        if (lastTun < n - 1) {
          const sIn = stakes[lastTun];
          const sOut = stakes[lastTun + 1];
          const yOut = this._stake3DY(sOut, 0.014);
          const yIn = this._stake3DY(sIn, 0.014);
          const spanU = Math.max(0.04, Math.hypot((sIn.x - sOut.x) * WORLD_SCALE, (sIn.z - sOut.z) * WORLD_SCALE));
          exitMid = {
            ux: (sOut.x + sIn.x) * 0.5 * WORLD_SCALE,
            uy: (yOut + yIn) * 0.5,
            uz: (sOut.z + sIn.z) * 0.5 * WORLD_SCALE,
            angle: Math.atan2(sIn.x - sOut.x, sIn.z - sOut.z),
            slope: (yIn - yOut) / spanU,
            distM: ((sOut.distM ?? 0) + (sIn.distM ?? 0)) * 0.5
          };
          borePts.push(new THREE.Vector3(exitMid.ux, exitMid.uy, exitMid.uz));
        } else {
          const sEnd = stakes[lastTun];
          const tl = Math.hypot(sEnd.tx, sEnd.tz) || 1;
          borePts.push(new THREE.Vector3((sEnd.x + (sEnd.tx / tl) * 16) * WORLD_SCALE, this._stake3DY(sEnd, 0.0128), (sEnd.z + (sEnd.tz / tl) * 16) * WORLD_SCALE));
        }

        const startD = entryMid ? entryMid.distM : d0;
        const endD = exitMid ? exitMid.distM : d1;
        const tunnelLenM = Math.max(20, Math.abs(endD - startD));

        if (borePts.length >= 2) {
          const boreGroup = buildTunnelBoreFromPoints({
            points: borePts,
            lengthM: tunnelLenM,
            trackCount: effTc,
            materials: this._tunnelMaterials,
            worldScale: WORLD_SCALE,
            elevScale: ELEV_SCALE,
            detail: tunnelLenM >= 110 ? 'full' : 'shell',
            isWallClearFn: ownLineId
              ? (wx, wy, wz) => this._isBoxClearOfTracks(wx, wz, 0.044, wy - 0.022, wy + 0.022, ownLineId)
              : null
          });
          this.tunnelBoreGroup.add(boreGroup);
        }

        if (entryMid && allPortals) {
          allPortals.push({
            ux: entryMid.ux,
            uy: entryMid.uy,
            uz: entryMid.uz,
            angle: entryMid.angle,
            slope: entryMid.slope,
            trackCount: effTc,
            lengthM: tunnelLenM
          });
          emitApproachTrench(firstTun - 1, firstTun, -1, spec);
        }
        if (exitMid && allPortals) {
          allPortals.push({
            ux: exitMid.ux,
            uy: exitMid.uy,
            uz: exitMid.uz,
            angle: exitMid.angle,
            slope: exitMid.slope,
            trackCount: effTc,
            lengthM: tunnelLenM
          });
          emitApproachTrench(lastTun + 1, lastTun, +1, spec);
        }

        runStart = -1;
      }
    }

    if (trenchIdx.length > 0 && trenchParentGroup) {
      const trenchGeo = new THREE.BufferGeometry();
      trenchGeo.setAttribute('position', new THREE.Float32BufferAttribute(trenchPos, 3));
      trenchGeo.setAttribute('normal', new THREE.Float32BufferAttribute(trenchNorm, 3));
      trenchGeo.setIndex(trenchIdx);
      const trenchMesh = new THREE.Mesh(trenchGeo, this._tunnelMaterials.trench);
      trenchMesh.userData.sharedMaterials = true;
      trenchMesh.renderOrder = 16;
      trenchParentGroup.add(trenchMesh);
    }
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
    if (this._profilesReadyForLines !== lines) {
      this._prepareRailwayProfilesAndClearanceIndex(lines, this.urbanRailData);
    }

    this._clearGroup(this.structureGroup);
    this._clearGroup(this.stationGroup);
    this._clearGroup(this.urbanRailGroup);
    this._clearGroup(this.railwayGroup);
    this._clearGroup(this.trainGroup);
    this._clearTrainTrail();
    this._clearLabels();

    this._netChunks = [];
    this._netChunkMap = new Map();
    this._pendingUrbanRail3DJobs = [];
    this._pendingIntercityDetailJob = null;
    this._trackDetailChunks = [];
    this._macroTunnelMeshes = [];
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

    const allPierChains = [];
    const allPiers = [];
    const allPortals = [];
    const netChunkMap = this._netChunkMap;

    // 1. Fast Macro Urban Rail Ribbons & Ward Markers (< 35ms); queues heavy 3D girders/beds/platforms/rails for zoom hydration!
    this._build3DUrbanRailways(this.urbanRailData, allPiers, allPortals, allPierChains);
    this._build3DStationSymbols(stations);
    this._build3DIntercityRailways(lines, allPiers, allPortals, netChunkMap, allPierChains);

    if (allPortals.length > 0) {
      this._addInstancedTunnelPortals(allPortals, netChunkMap);
    }
    this._finalizeNetChunksFromMap(netChunkMap);

    // Defer close-up 3D steel rails, catenary wires, level crossings & arched viaduct piers until zooming in (< 23.5 km)!
    this._pendingIntercityDetailJob = {
      hydrated: false,
      lines,
      allPierChains,
      allPiers
    };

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

  _finalizeNetChunksFromMap(netChunkMap) {
    for (const nch of netChunkMap.values()) {
      if (nch._mounted) continue;
      nch._mounted = true;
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
  }

  _hydrateIntercityDetails() {
    const job = this._pendingIntercityDetailJob;
    if (!job || job.hydrated) return;
    job.hydrated = true;

    addLevelCrossings3DToTrackChunks({
      levelCrossings: this._roadCrossingAnalysis?.levelCrossings || [],
      trackDetailSystem: this._trackDetailSystem,
      evalGroundRoadY: this._roadCrossingAnalysis?.evalGroundRoadY || null,
      isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop)
    });

    const newDetailChunks = this._trackDetailSystem.finalizeIntoGroup(this.structureGroup);
    if (newDetailChunks.length > 0) {
      this._trackDetailChunks.push(...newDetailChunks);
    }

    const clearChains = this._filterPierChainsClearOfTracks(
      job.allPierChains,
      job.lines,
      this.urbanRailData?.urbanLines || []
    );
    const clearPiers = this._filterPiersClearOfTracks(
      job.allPiers,
      job.lines,
      this.urbanRailData?.urbanLines || []
    );
    const archedViaductPiersMesh = buildPierToPierArchedViaductMesh(clearChains, clearPiers, {
      isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
      roadIndex: this._roadClearIndex,
      tintHex: 0xf6f8fa
    });
    if (archedViaductPiersMesh) {
      archedViaductPiersMesh.castShadow = true;
      archedViaductPiersMesh.receiveShadow = true;
      this.structureGroup.add(archedViaductPiersMesh);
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
        slope: p.slope ?? 0,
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
      const pxRad = isHub ? 6.4 : isMajor ? 5.2 : 4.2;
      const minPhys = 0.022;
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

  _buildStationZoneIndex(lines = [], urbanRailData = null, urbanData = null) {
    this._stationZoneGrid.clear();
    const CELL_M = 400;
    const insertBbox = (minX, maxX, minZ, maxZ, rec) => {
      const c0 = Math.floor((minX - 25) / CELL_M);
      const c1 = Math.floor((maxX + 25) / CELL_M);
      const r0 = Math.floor((minZ - 25) / CELL_M);
      const r1 = Math.floor((maxZ + 25) / CELL_M);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const key = packChunkKey(c, r);
          let bkt = this._stationZoneGrid.get(key);
          if (!bkt) {
            bkt = [];
            this._stationZoneGrid.set(key, bkt);
          }
          bkt.push(rec);
        }
      }
    };
    const putObb = (ox, oz, ux, uz, minAlong, maxAlong, halfW) => {
      const reach = Math.max(Math.abs(minAlong), Math.abs(maxAlong)) + halfW + 10;
      insertBbox(ox - reach, ox + reach, oz - reach, oz + reach, {
        kind: 'obb', ox, oz, ux, uz, rx: uz, rz: -ux, minAlong, maxAlong, halfW
      });
    };
    const putSpanAlongStakes = (stakes, d0, d1, halfW) => {
      if (!stakes || stakes.length < 2) return;
      const totalM = stakes[stakes.length - 1].distM ?? 0;
      const lo = Math.max(0, Math.min(totalM, d0));
      const hi = Math.max(0, Math.min(totalM, d1));
      if (hi - lo < 4) return;
      const steps = Math.max(1, Math.ceil((hi - lo) / 36));
      let prev = this.trainSim.sampleStake(stakes, lo);
      for (let k = 1; k <= steps; k++) {
        const cur = this.trainSim.sampleStake(stakes, lo + ((hi - lo) * k) / steps);
        if (!(prev.struct === 'tunnel' && cur.struct === 'tunnel')) {
          const minX = Math.min(prev.x, cur.x) - halfW;
          const maxX = Math.max(prev.x, cur.x) + halfW;
          const minZ = Math.min(prev.z, cur.z) - halfW;
          const maxZ = Math.max(prev.z, cur.z) + halfW;
          insertBbox(minX, maxX, minZ, maxZ, {
            kind: 'seg', ax: prev.x, az: prev.z, bx: cur.x, bz: cur.z, halfW
          });
        }
        prev = cur;
      }
    };

    for (const s of urbanData?.stationStructures || []) {
      if (s.kind === 'station_complex' && !s.isSubwayEntrance && Array.isArray(s.arms)) {
        for (const arm of s.arms) {
          putObb(s.x, s.z, Math.sin(arm.angle), Math.cos(arm.angle), -6, (arm.lenM || 85) + 6, (arm.widthM || 24) * 0.5 + 3);
        }
      } else if (s.kind === 'terminal') {
        const ang = s.angle || 0;
        putObb(s.x, s.z, Math.sin(ang), Math.cos(ang), -(s.d || 52) * 0.55 - 4, +(s.d || 52) * 0.55 + 4, (s.w || 64) * 0.55 + 4);
      }
    }

    for (const st of this.stations || []) {
      const ax = st.axisDirX ?? 0;
      const az = st.axisDirZ ?? 1;
      const al = Math.hypot(ax, az) || 1;
      putObb(st.x, st.z, ax / al, az / al, -145, +145, 25);
    }

    for (const line of lines || []) {
      const stakes = line.stakes;
      if (!stakes || stakes.length < 2) continue;
      const totalM = stakes[stakes.length - 1].distM ?? 0;
      const tc = line.trackSpec?.trackCount || 2;
      const endPlatM = tc === 1 ? SINGLE_PLAT_END_M + 10 : PASSING_PLAT_HALF_M + 16;
      putSpanAlongStakes(stakes, 0, endPlatM, 23);
      putSpanAlongStakes(stakes, totalM - endPlatM, totalM, 23);

      if (tc === 2) {
        const zones = line._cachedPassingZones || (line._cachedPassingZones = computeLinePassingZones(line, lines));
        for (const z of zones) {
          const d0 = z.kind === 'start' ? 0 : Math.max(0, z.distM - PASSING_PLAT_HALF_M - 8);
          const d1 = z.kind === 'end' ? totalM : Math.min(totalM, z.distM + PASSING_PLAT_HALF_M + 8);
          putSpanAlongStakes(stakes, d0, d1, 24);
        }
      }
      for (const cs of line.commuterStops || []) {
        if (cs && Number.isFinite(cs.distM)) {
          putSpanAlongStakes(stakes, cs.distM - 95, cs.distM + 95, 24);
        }
      }
    }

    for (const uLine of urbanRailData?.urbanLines || []) {
      const stakes = uLine.stakes;
      if (!stakes || stakes.length < 2) continue;
      const isTram = uLine.spec?.code === 'urban_tram';
      const halfLen = isTram ? 24 : 40;
      const halfW = isTram ? 12 : 17;
      for (const st of uLine.stops || []) {
        if (st && Number.isFinite(st.distM)) {
          putSpanAlongStakes(stakes, st.distM - halfLen, st.distM + halfLen, halfW);
        }
      }
    }
  }

  _isNearAnyStationZone(ux, uz, padM = 8) {
    if (!this._stationZoneGrid || this._stationZoneGrid.size === 0) return false;
    const wx = ux / WORLD_SCALE;
    const wz = uz / WORLD_SCALE;
    const CELL_M = 400;
    const bkt = this._stationZoneGrid.get(packChunkKey(Math.floor(wx / CELL_M), Math.floor(wz / CELL_M)));
    if (!bkt) return false;
    for (let i = 0; i < bkt.length; i++) {
      const b = bkt[i];
      if (b.kind === 'obb') {
        const dx = wx - b.ox;
        const dz = wz - b.oz;
        const along = dx * b.ux + dz * b.uz;
        if (along < b.minAlong - padM || along > b.maxAlong + padM) continue;
        const lat = Math.abs(dx * b.rx + dz * b.rz);
        if (lat <= b.halfW + padM) return true;
      } else {
        const vx = b.bx - b.ax;
        const vz = b.bz - b.az;
        const lenSq = vx * vx + vz * vz;
        const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((wx - b.ax) * vx + (wz - b.az) * vz) / lenSq)) : 0;
        const qx = b.ax + vx * t;
        const qz = b.az + vz * t;
        if (Math.hypot(wx - qx, wz - qz) <= b.halfW + padM) return true;
      }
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
        elevMode === 'tunnel' || s.struct === 'tunnel' ? 'tunnel_bed' :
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
          mode: fr.mode === 'tunnel' ? 'tunnel_bed' : fr.mode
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

  _populateIntercityCatenaryAndSignals(line, passingZones, lineTrussRanges, flags, deckBoundsFn = null, lineDeckYLift = 0.0195) {
    const stakes = line.stakes;
    const totalM = stakes[stakes.length - 1].distM;
    if (totalM < 250) return;

    const tc = line.trackSpec.trackCount;
    const zones = passingZones || [];
    const sidings = line.passingSidings || [];
    const evalDeckLR = distHere => {
      if (!deckBoundsFn) {
        const defW = tc === 4 ? 0.118 : tc === 2 ? 0.068 : 0.044;
        return { leftW: defW, rightW: defW };
      }
      const b = deckBoundsFn({ distM: distHere });
      return typeof b === 'number' ? { leftW: b, rightW: b } : { leftW: b.leftW, rightW: b.rightW };
    };

    // 1. Overhead Catenary Lattice Portals (トラス門型架線柱) & Single-Track Cantilever Masts (片持ち架線柱) every 50m
    for (let d = 24; d <= totalM - 24; d += 50) {
      const fc = this._sampleTrackFrame(stakes, d, 0, 'auto', lineTrussRanges);
      if (!fc || fc.mode === 'tunnel' || fc.mode === 'truss_open') continue;
      if (this._isInsideStationShed(fc.wx, fc.wz, 6.5)) continue;
      const dLR = evalDeckLR(d);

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
          deckYOffset: lineDeckYLift,
          deckLeftW: dLR.leftW,
          deckRightW: dLR.rightW,
          lineId: line.id,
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
          } else if (hitDz <= PASSING_PLAT_HALF_M - 2) {
            // Straddle cleanly on the widened 4-track passing viaduct behind outer edges of both side platforms
            this._trackDetailSystem.addCatenarySupport3D({
              fc,
              minLane: -2.62,
              maxLane: +2.62,
              activeLanes: [-1.5, -0.5, 0.5, 1.5],
              physSpacing: REAL_TRACK_SPACING,
              railYOffset: 0.0221,
              deckYOffset: lineDeckYLift,
              deckLeftW: dLR.leftW,
              deckRightW: dLR.rightW,
              lineId: line.id,
              extraMastClearU: 0.018
            });
          } else {
            // Progressively widening 2->4 track throat lattice gantry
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
              deckYOffset: lineDeckYLift,
              deckLeftW: dLR.leftW,
              deckRightW: dLR.rightW,
              lineId: line.id,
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
            deckYOffset: lineDeckYLift,
            deckLeftW: dLR.leftW,
            deckRightW: dLR.rightW,
            lineId: line.id,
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
        if (flags.hasSingleStationLoops && distSt < SINGLE_TURNOUT_END_M + 12) {
          const u = Math.max(0, Math.min(1, (distSt - SINGLE_PLAT_END_M) / (SINGLE_TURNOUT_END_M - SINGLE_PLAT_END_M)));
          const env = distSt <= SINGLE_PLAT_END_M ? 0.5 : Math.max(0.24, 0.5 * (1 - u * u * (3 - 2 * u)));
          minL = -env;
          maxL = +env;
          activeLanes = [-env, +env];
        } else {
          for (let si = 0; si < sidings.length; si++) {
            const sM = Number.isFinite(sidings[si].distM) ? sidings[si].distM : sidings[si].distKm * 1000;
            const diff = Math.abs(d - sM);
            if (diff <= SIDING_HALF_LEN_M + 12) {
              const t = (d - (sM - SIDING_HALF_LEN_M)) / (SIDING_HALF_LEN_M * 2);
              const laneSid = 1.15 * Math.min(1, Math.sin(Math.max(0, Math.min(1, t)) * Math.PI) * 1.65);
              minL = 0;
              maxL = Math.max(0.55, laneSid);
              activeLanes = laneSid > 0.22 ? [0, laneSid] : [0];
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
          deckYOffset: lineDeckYLift,
          deckLeftW: dLR.leftW,
          deckRightW: dLR.rightW,
          lineId: line.id,
          extraMastClearU: 0.022,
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
      const dLR = evalDeckLR(dSig);
      this._trackDetailSystem.addWaysideSignal3D({
        fc,
        trackLane,
        signalSideOffsetU: -0.0252,
        physSpacing: REAL_TRACK_SPACING,
        railYOffset: 0.0221,
        deckYOffset: lineDeckYLift,
        deckLeftW: dLR.leftW,
        deckRightW: dLR.rightW,
        lineId: line.id,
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
      placeSignal(sM - 135, +1.15, -1, 'amber');
    }

    // Automatic intermediate block signals (閉塞信号機) every ~1.4 km clear of station throats
    for (let d = 1150; d <= totalM - 1150; d += 1400) {
      const nearZone = zones.some(z => Math.abs(d - z.distM) < PASSING_TURNOUT_HALF_M + 140);
      const nearSiding = sidings.some(sid => {
        const sM = Number.isFinite(sid.distM) ? sid.distM : (sid.distKm || 0) * 1000;
        return Math.abs(d - sM) < SIDING_HALF_LEN_M + 80;
      });
      if (nearZone || nearSiding) continue;
      placeSignal(d, outLanePos, +1, 'green');
      if (tc >= 2) {
        placeSignal(d + 24, outLaneNeg, -1, 'green');
      }
    }
  }

  _build3DIntercityRailways(lines, allPiers, allPortals, netChunkMap, allPierChains = null) {
    const throatStats = this._cachedThroatStats || this._computeThroatStats(lines);

    this._buildDeadEndStationPlatformStubs3D(throatStats, allPiers, allPierChains);

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx];
      const lineDeckYLift = 0.0175 + (lineIdx % 7) * 0.00022;
      const group = new THREE.Group();
      const dimmableMaterials = [];
      const progressiveGeometries = [];
      const lineTrackPaths = [];
      const lineTrussRanges = [];

      const stakes = line.stakes;
      const totalM = stakes[stakes.length - 1].distM;
      const trackCount = line.trackSpec.trackCount;
      if (!Number.isFinite(stakes[0]?.renderY)) {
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
        this._precomputeSmoothStakeY(stakes, 'auto', flatZones, trackCount === 4 ? 0.115 : trackCount === 2 ? 0.095 : 0.075, 0.0221);
      }

      const laneIndices =
        trackCount === 4 ? [-1.5, -0.5, 0.5, 1.5] :
        trackCount === 2 ? [-0.5, 0.5] :
        [0.0];
      const minLane = trackCount === 1 ? -0.5 : laneIndices[0];
      const maxLane = trackCount === 1 ? 0.5 : laneIndices[laneIndices.length - 1];
      const outerTrackEdgeU = Math.max(Math.abs(laneIndices[0]), Math.abs(laneIndices[laneIndices.length - 1])) * REAL_TRACK_SPACING;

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

      const preZones = trackCount === 2
        ? (line._cachedPassingZones || (line._cachedPassingZones = computeLinePassingZones(line, lines)))
        : [];
      const lineSidings = line.passingSidings || [];

      // Unified dynamic viaduct deck width function (flares smoothly across 4-track passing stations,
      // single-track station loops, asymmetric mid-line passing sidings & 4->2 track throats!)
      const basePierHalfW = trackCount === 4 ? 0.118 : trackCount === 2 ? 0.068 : 0.044;
      const deckBoundsFn = s => {
        const d = s.distM ?? 0;
        if (trackCount === 4) {
          let w = 0.118;
          if (taperQuadOuterA && d < THROAT_XOVER_END_M) {
            const u = d <= THROAT_XOVER_START_M
              ? 0
              : Math.min(1, (d - THROAT_XOVER_START_M) / (THROAT_XOVER_END_M - THROAT_XOVER_START_M));
            w = 0.068 + (0.118 - 0.068) * (u * u * (3 - 2 * u));
          } else if (taperQuadOuterB && totalM - d < THROAT_XOVER_END_M) {
            const dEnd = totalM - d;
            const u = dEnd <= THROAT_XOVER_START_M
              ? 0
              : Math.min(1, (dEnd - THROAT_XOVER_START_M) / (THROAT_XOVER_END_M - THROAT_XOVER_START_M));
            w = 0.068 + (0.118 - 0.068) * (u * u * (3 - 2 * u));
          }
          return w;
        }
        if (trackCount === 2) {
          let maxFlare = 0;
          for (let zi = 0; zi < preZones.length; zi++) {
            const distC = Math.abs(d - preZones[zi].distM);
            if (distC < PASSING_TURNOUT_HALF_M) {
              const t = distC <= PASSING_PLAT_HALF_M
                ? 1
                : 1 - ((distC - PASSING_PLAT_HALF_M) / (PASSING_TURNOUT_HALF_M - PASSING_PLAT_HALF_M));
              const sm = t * t * (3 - 2 * t);
              if (sm > maxFlare) maxFlare = sm;
            }
          }
          return 0.068 + (0.148 - 0.068) * maxFlare;
        }
        // Single-track line (tc === 1)
        let leftW = 0.044;
        let rightW = 0.044;
        if (hasSingleStationLoops) {
          const distSt = Math.min(d, totalM - d);
          if (distSt < SINGLE_TURNOUT_END_M) {
            const u = distSt <= SINGLE_PLAT_END_M
              ? 0
              : (distSt - SINGLE_PLAT_END_M) / (SINGLE_TURNOUT_END_M - SINGLE_PLAT_END_M);
            const flare = 1 - u * u * (3 - 2 * u);
            const wLoop = 0.044 + (0.068 - 0.044) * flare;
            leftW = Math.max(leftW, wLoop);
            rightW = Math.max(rightW, wLoop);
          }
        }
        for (let si = 0; si < lineSidings.length; si++) {
          const sM = Number.isFinite(lineSidings[si].distM) ? lineSidings[si].distM : (lineSidings[si].distKm || 0) * 1000;
          const diff = Math.abs(d - sM);
          if (diff <= SIDING_HALF_LEN_M + 14) {
            const u = Math.max(0, Math.min(1, (d - (sM - SIDING_HALF_LEN_M - 14)) / ((SIDING_HALF_LEN_M + 14) * 2)));
            const env = Math.min(1, Math.sin(u * Math.PI) * 1.65);
            rightW = Math.max(rightW, 0.044 + 0.056 * env);
          }
        }
        return { leftW, rightW };
      };

      const trussExcludeRanges = [
        { d0: 0, d1: 385 },
        { d0: Math.max(0, totalM - 385), d1: totalM }
      ];
      for (let zi = 0; zi < preZones.length; zi++) {
        const pz = preZones[zi];
        trussExcludeRanges.push({
          d0: pz.distM - PASSING_TURNOUT_HALF_M - 15,
          d1: pz.distM + PASSING_TURNOUT_HALF_M + 15
        });
      }
      for (const sid of lineSidings) {
        const sM = Number.isFinite(sid.distM) ? sid.distM : (sid.distKm || 0) * 1000;
        trussExcludeRanges.push({
          d0: sM - SIDING_HALF_LEN_M - 15,
          d1: sM + SIDING_HALF_LEN_M + 15
        });
      }

      // Build exact t=0.5 portal mouths, swept tunnel bores & 3D concrete approach cutting U-trenches
      this._buildLineTunnelsAndTrenches(
        stakes,
        (d0, d1) => this._effectiveIntercityTunnelTrackCount(line, lines, d0, d1, { hasSingleStationLoops }),
        0.0221,
        allPortals,
        group,
        line.id
      );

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
              macroOnly: true,
              depthTest: false
            });
            dimmableMaterials.push(tunnelMat);
            const tunnelMesh = new THREE.Mesh(tunnelGeo, tunnelMat);
            tunnelMesh.renderOrder = 19;
            this._macroTunnelMeshes.push(tunnelMesh);
            group.add(tunnelMesh);
            progressiveGeometries.push({ geo: tunnelGeo, startR: stakeStartRatio, endR: stakeEndRatio });

            // Continuous 3D steel rails & tunnel trackbed through portal mouths and underground tunnel interior!
            const isOuterQuad = trackCount === 4 && Math.abs(lane) > 1.0;
            let tr0 = hasSingleStationLoops ? Math.max(i0, 4) : i0;
            let tr1 = hasSingleStationLoops ? Math.min(i1, stakes.length - 5) : i1;
            if (isOuterQuad && taperQuadOuterA) tr0 = Math.max(tr0, 5);
            if (isOuterQuad && taperQuadOuterB) tr1 = Math.min(tr1, stakes.length - 6);
            if (tr1 > tr0) {
              const tunPath = this._buildTrackPathFromStakes(stakes, tr0, tr1, lane, REAL_TRACK_SPACING, {
                elevMode: 'auto',
                railYOffset: 0.0221,
                deckYOffset: 0.0195
              });
              if (tunPath) {
                lineTrackPaths.push(tunPath);
                this._trackDetailSystem.addTrackPath3D(tunPath);
              }
            }
          }
        } else {
          const isBridge = seg.type === 'bridge';
          const elevMode = isBridge ? 'viaduct' : 'auto';
          let segTrussSpans = [];
          let segViaductSpans = isBridge ? [{ i0, i1 }] : [];

          if (isBridge) {
            const split = partitionBridgeWaterSpans(stakes, i0, i1, this.terrain, trussExcludeRanges);
            const keptTruss = [];
            const viaductList = [...split.viaductSpans];
            for (const ts of split.trussSpans) {
              let nearOtherLine = false;
              for (let ti = ts.i0; ti <= ts.i1; ti++) {
                const sCheck = stakes[ti];
                const yR = this._stake3DY(sCheck, 0.0221, 'viaduct');
                if (!this._isBoxClearOfTracks(sCheck.x * WORLD_SCALE, sCheck.z * WORLD_SCALE, outerTrackEdgeU + 0.055, yR - 0.02, yR + 0.07, line.id)) {
                  nearOtherLine = true;
                  break;
                }
              }
              if (nearOtherLine) viaductList.push(ts);
              else keptTruss.push(ts);
            }
            segTrussSpans = keptTruss;
            segViaductSpans = viaductList;

            // 1. Overland Elevated Viaduct Spans -> Hard-edged Japanese PC Concrete Box-Girders
            for (const vs of segViaductSpans) {
              if (vs.i1 <= vs.i0) continue;
              const vStartR = vs.i0 / Math.max(1, stakes.length - 1);
              const vEndR = vs.i1 / Math.max(1, stakes.length - 1);
              const girder = this._build3DViaductGirderMesh(stakes, vs.i0, vs.i1, deckBoundsFn, 0.028, 'viaduct', 0xd7dde3, lineDeckYLift, false, line.id);
              group.add(girder.mesh);
              progressiveGeometries.push({ geo: girder.geo, startR: vStartR, endR: vEndR });

              sampleViaductSpanArchedPiers({
                stakes,
                i0: vs.i0,
                i1: vs.i1,
                pitchM: 30,
                evalFrameAtStakePairFn: (sA, sB, t, targetD) => {
                  let tx = sA.tx + (sB.tx - sA.tx) * t;
                  let tz = sA.tz + (sB.tz - sA.tz) * t;
                  const tl = Math.hypot(tx, tz) || 1;
                  tx /= tl; tz /= tl;
                  const nx = -tz, nz = tx;
                  const rawB = deckBoundsFn({ distM: targetD });
                  const leftW = typeof rawB === 'number' ? rawB : rawB.leftW;
                  const rightW = typeof rawB === 'number' ? rawB : rawB.rightW;
                  const centerShift = (rightW - leftW) * 0.5;
                  const ux = (sA.x + (sB.x - sA.x) * t) * WORLD_SCALE + nx * centerShift;
                  const uz = (sA.z + (sB.z - sA.z) * t) * WORLD_SCALE + nz * centerShift;
                  const yA = this._stake3DY(sA, 0.0195, 'viaduct');
                  const yB = this._stake3DY(sB, 0.0195, 'viaduct');
                  const yTop = yA * (1 - t) + yB * t - 0.026;
                  return { ux, uz, yTop, tx, tz, baseW: (leftW + rightW) * 0.96 };
                },
                d: 0.028,
                lineId: line.id,
                roadIndex: this._roadClearIndex,
                isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
                sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
                isInsideStationShedFn: (wx, wz) => this._isInsideStationShed(wx, wz, 5),
                worldScale: WORLD_SCALE,
                outPierChains: allPierChains,
                outPiers: allPiers
              });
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

              // Extend sleeper ribbon 1 stake into entry tunnel mouth so PC sleepers run straight into the portal throat!
              const r1Sleeper = (!isBridge && r1 === i1 && i1 + 1 < stakes.length && stakes[i1 + 1].struct === 'tunnel')
                ? r1 + 1
                : r1;

              // Emit per-track ZOOM_RIBBON sleeper/macro ribbons (marking truss spans openDeck so water shows between ties!)
              const subSpans = isBridge && segTrussSpans.length > 0
                ? [
                    ...segViaductSpans.map(sp => ({ a: Math.max(r0, sp.i0), b: Math.min(r1, sp.i1), openDeck: false })),
                    ...segTrussSpans.map(sp => ({ a: Math.max(r0, sp.i0), b: Math.min(r1, sp.i1), openDeck: true }))
                  ]
                : [{ a: r0, b: r1Sleeper, openDeck: false }];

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
                tPath.lineId = line.id;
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
        { hasSingleStationLoops, taperQuadOuterA, taperQuadOuterB },
        deckBoundsFn,
        lineDeckYLift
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

  _buildDeadEndStationPlatformStubs3D(throatStats, allPiers = null, allPierChains = null) {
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

      let stubStakes = info._stubSpec?.stubStakes;
      if (!stubStakes) {
        stubStakes = [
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
        this._precomputeSmoothStakeY(stubStakes, elevMode, [{ startM: 0, endM: stubLenM }], 0.10, 0.0221);
      }

      const lanes = info.maxTc === 4 ? [-1.5, -0.5, 0.5, 1.5] : [-0.5, 0.5];
      const minL = lanes[0];
      const maxL = lanes[lanes.length - 1];
      const stubGroup = new THREE.Group();
      const stubPaths = [];

      if (isElev) {
        const deckHalfW = info.maxTc === 4 ? 0.118 : 0.068;
        const girder = this._build3DViaductGirderMesh(stubStakes, 0, 2, deckHalfW, 0.028, 'viaduct', 0xd7dde3, 0.01912, false, `__stub_${st.id}__`);
        stubGroup.add(girder.mesh);
        if (allPierChains || allPiers) {
          sampleViaductSpanArchedPiers({
            stakes: stubStakes,
            i0: 0,
            i1: 2,
            pitchM: 28,
            evalFrameAtStakePairFn: (sA, sB, t) => {
              let tx = sA.tx + (sB.tx - sA.tx) * t;
              let tz = sA.tz + (sB.tz - sA.tz) * t;
              const tl = Math.hypot(tx, tz) || 1;
              const ux = (sA.x + (sB.x - sA.x) * t) * WORLD_SCALE;
              const uz = (sA.z + (sB.z - sA.z) * t) * WORLD_SCALE;
              const yTop = (this._stake3DY(sA, 0.0195, 'viaduct') * (1 - t) + this._stake3DY(sB, 0.0195, 'viaduct') * t) - 0.026;
              return { ux, uz, yTop, tx: tx / tl, tz: tz / tl, baseW: deckHalfW * 1.92 };
            },
            d: 0.028,
            lineId: `__stub_${st.id}__`,
            roadIndex: this._roadClearIndex,
            isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
            sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
            isInsideStationShedFn: (wx, wz) => this._isInsideStationShed(wx, wz, 5),
            worldScale: WORLD_SCALE,
            outPierChains: allPierChains,
            outPiers: allPiers
          });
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

      // Elevated passing-station viaduct deck flaring is handled seamlessly by the main line's unified `deckBoundsFn`
      // so inner 2-track parapet walls never cut through 4-track passing loops!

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
          if (sMid && sMid.struct !== 'tunnel' && !this._isInsideStationShed(sMid.x, sMid.z, 10)) {
            const tLen = Math.hypot(sMid.tx, sMid.tz) || 1;
            const nx = -sMid.tz / tLen;
            const nz = sMid.tx / tLen;
            const canopyLenM = Math.min(95, (pEnd - pStart) * 0.55);
            const cux = sMid.x * WORLD_SCALE + nx * latOffset;
            const cuy = this._stake3DY(sMid, 0.0312, zoneElevMode);
            const cuz = sMid.z * WORLD_SCALE + nz * latOffset;
            const dirX = sMid.tx / tLen, dirZ = sMid.tz / tLen;
            const halfCU = canopyLenM * 0.5 * WORLD_SCALE;
            let canopyClear = true;
            for (const f of [-1, -0.5, 0, 0.5, 1]) {
              if (!this._isBoxClearOfTracks(cux + dirX * halfCU * f, cuz + dirZ * halfCU * f, 0.030, cuy - 0.012, cuy + 0.068)) {
                canopyClear = false;
                break;
              }
            }
            if (canopyClear) {
              if (!this._canopyMaterials) this._canopyMaterials = createCanopyMaterials();
              const canopy = buildPlatformCanopyGroup({
                ux: cux,
                uy: cuy,
                uz: cuz,
                angle: Math.atan2(sMid.tx, sMid.tz),
                side,
                lengthM: canopyLenM,
                accentColorHex: baseHex,
                materials: this._canopyMaterials,
                worldScale: WORLD_SCALE,
                elevScale: ELEV_SCALE
              });
              const nch = this._getOrCreateNetChunk(netChunkMap, cux, cuy, cuz);
              nch.root.add(canopy);
            }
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

  _build3DUrbanRailways(urbanRailData, allPiers, allPortals = null, allPierChains = null) {
    if (!urbanRailData) return;
    const { urbanLines = [], wardStations = [] } = urbanRailData;
    const urbanPlatGeos = [];

    for (const uLine of urbanLines) {
      const stakes = uLine.stakes;
      if (!stakes || stakes.length < 3) continue;
      const isTram = uLine.spec.code === 'urban_tram';
      const isLoop = uLine.spec.code === 'urban_loop';
      const isMetro = false;
      const isCoastal = uLine.spec.code === 'coastal_rail';
      const isBranch = Boolean(uLine.isBranch);
      const elevMode = 'viaduct';
      const uTotalM = stakes[stakes.length - 1].distM;
      if (!Number.isFinite(stakes[0]?.renderY)) {
        const uFlatZones = [];
        if (Array.isArray(uLine.stops)) {
          for (const st of uLine.stops) {
            if (!st || !Number.isFinite(st.distM)) continue;
            if (isBranch && (st.distM < 105 || st.distM > uTotalM - 105)) continue;
            uFlatZones.push({ startM: Math.max(0, st.distM - 55), endM: Math.min(uTotalM, st.distM + 55) });
          }
        }
        this._precomputeSmoothStakeY(stakes, elevMode, uFlatZones, isTram ? 0.036 : 0.052, 0.0219);
      }

      const physSpacing = isTram ? 0.034 : isCoastal ? 0.042 : 0.040;
      const pxSpacing = isTram || isBranch ? 2.15 : isCoastal ? 2.70 : 2.50;
      const physHalfW = isTram ? 0.0104 : 0.0119;
      const lanes = uLine.trackCount >= 2 ? [-0.5, 0.5] : [0.0];
      const minL = lanes[0];
      const maxL = lanes[lanes.length - 1];
      const outerTrackEdgeU = Math.max(Math.abs(minL), Math.abs(maxL)) * physSpacing;
      const uTrussRanges = [];
      const deferredBridgeSpans = [];

      const planUrbanBridgeSpan = (b0, b1, deckHalfW, deckThick, vMode, vColorHex, pierSpacingM) => {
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
          const hitsXover = !isLoop && uLine.trackCount >= 2 && uTotalM >= 760 && (d0 < 165 || d1 > uTotalM - 165);
          let nearOtherLine = false;
          for (let ti = ts.i0; ti <= ts.i1; ti++) {
            const sCheck = stakes[ti];
            const yR = this._stake3DY(sCheck, 0.0219, 'viaduct');
            if (!this._isBoxClearOfTracks(sCheck.x * WORLD_SCALE, sCheck.z * WORLD_SCALE, outerTrackEdgeU + 0.052, yR - 0.02, yR + 0.07, uLine.id)) {
              nearOtherLine = true;
              break;
            }
          }
          if (hitsStop || hitsXover || nearOtherLine) viaductList.push(ts);
          else keptTruss.push(ts);
        }

        for (const ts of keptTruss) {
          if (ts.i1 > ts.i0) {
            uTrussRanges.push({
              i0: ts.i0,
              i1: ts.i1,
              d0: stakes[ts.i0].distM ?? 0,
              d1: stakes[ts.i1].distM ?? 0
            });
          }
        }
        deferredBridgeSpans.push({
          viaductList,
          keptTruss,
          deckHalfW,
          deckThick,
          vMode,
          vColorHex,
          pierSpacingM
        });
      };

      if (isLoop) {
        planUrbanBridgeSpan(0, stakes.length - 1, 0.058, 0.028, 'viaduct', 0xd3dae0, 120);
      } else {
        const uDeckHalfW = uLine.trackCount >= 2 ? 0.058 : 0.040;
        let spanStart = -1;
        for (let si = 0; si <= stakes.length; si++) {
          const isBr = si < stakes.length && stakes[si].struct === 'bridge';
          if (isBr && spanStart < 0) {
            spanStart = si;
          } else if (!isBr && spanStart >= 0) {
            const i0 = Math.max(0, spanStart - 1);
            const i1 = Math.min(stakes.length - 1, si);
            planUrbanBridgeSpan(i0, i1, uDeckHalfW, 0.026, 'auto', 0xd5dce2, 90);
            spanStart = -1;
          }
        }
      }

      uTrussRanges.sort((a, b) => a.i0 - b.i0);

      if (isLoop || isTram || isCoastal || !isMetro) {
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
            opacity: isMetro ? 0.36 : 0.99,
            physSpacing,
            pxSpacing,
            physHalfW,
            pxHalfW: isTram || isBranch ? 0.72 : isCoastal ? 0.86 : 0.80,
            trackStyle: !isMetro,
            openDeck: sp.openDeck,
            macroOnly: isMetro,
            depthWrite: !isMetro,
            polygonOffsetFactor: 0
          });
          const tMesh = new THREE.Mesh(tGeo, tMat);
          tMesh.renderOrder = 14;
          this.urbanRailGroup.add(tMesh);
        }
      }

      let minUx = Infinity, maxUx = -Infinity, minUz = Infinity, maxUz = -Infinity;
      for (let si = 0; si < stakes.length; si++) {
        const ux = stakes[si].x * WORLD_SCALE;
        const uz = stakes[si].z * WORLD_SCALE;
        if (ux < minUx) minUx = ux;
        if (ux > maxUx) maxUx = ux;
        if (uz < minUz) minUz = uz;
        if (uz > maxUz) maxUz = uz;
      }
      const centerUx = (minUx + maxUx) * 0.5;
      const centerUz = (minUz + maxUz) * 0.5;
      const radiusU = Math.hypot((maxUx - minUx) * 0.5, (maxUz - minUz) * 0.5) + 1.5;
      this._pendingUrbanRail3DJobs.push({
        hydrated: false,
        uLine,
        stakes,
        isTram,
        isLoop,
        isBranch,
        elevMode,
        uTotalM,
        physSpacing,
        lanes,
        minL,
        maxL,
        uTrussRanges,
        deferredBridgeSpans,
        centerUx,
        centerUz,
        radiusU
      });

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
      const minPhys = isXfer ? 0.018 : 0.014;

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

  _hydrateUrbanLine3D(job) {
    if (!job || job.hydrated) return;
    job.hydrated = true;

    const {
      uLine,
      stakes,
      isTram,
      isLoop,
      isBranch,
      elevMode,
      uTotalM,
      physSpacing,
      lanes,
      minL,
      maxL,
      uTrussRanges,
      deferredBridgeSpans
    } = job;

    const linePortals = [];
    const linePierChains = [];
    const linePiers = [];
    const uTrackPaths = [];
    const urbanPlatGeos = [];

    this._buildLineTunnelsAndTrenches(
      stakes,
      () => (uLine.trackCount >= 2 ? 2 : 1),
      0.0219,
      linePortals,
      this.structureGroup,
      uLine.id
    );
    if (linePortals.length > 0 && this._netChunkMap) {
      this._addInstancedTunnelPortals(linePortals, this._netChunkMap);
      this._finalizeNetChunksFromMap(this._netChunkMap);
    }

    for (const sp of deferredBridgeSpans) {
      for (const vs of sp.viaductList) {
        if (vs.i1 <= vs.i0) continue;
        const girder = this._build3DViaductGirderMesh(
          stakes,
          vs.i0,
          vs.i1,
          sp.deckHalfW,
          sp.deckThick,
          sp.vMode,
          sp.vColorHex,
          0.0172,
          false,
          uLine.id
        );
        this.structureGroup.add(girder.mesh);

        sampleViaductSpanArchedPiers({
          stakes,
          i0: vs.i0,
          i1: vs.i1,
          pitchM: Math.min(28, sp.pierSpacingM || 28),
          evalFrameAtStakePairFn: (sA, sB, t) => {
            const tx = sA.tx + (sB.tx - sA.tx) * t;
            const tz = sA.tz + (sB.tz - sA.tz) * t;
            const tl = Math.hypot(tx, tz) || 1;
            const ux = (sA.x + (sB.x - sA.x) * t) * WORLD_SCALE;
            const uz = (sA.z + (sB.z - sA.z) * t) * WORLD_SCALE;
            const yA = this._stake3DY(sA, 0.0172, 'viaduct');
            const yB = this._stake3DY(sB, 0.0172, 'viaduct');
            const yTop = yA * (1 - t) + yB * t - (sp.deckThick - 0.002);
            return { ux, uz, yTop, tx: tx / tl, tz: tz / tl, baseW: sp.deckHalfW * 1.92 };
          },
          d: 0.026,
          lineId: uLine.id,
          roadIndex: this._roadClearIndex,
          isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
          sampleTerrainYFn: (ux, uz) => this._sampleTerrainMeshY(ux, uz),
          isInsideStationShedFn: (wx, wz) => this._isInsideStationShed(wx, wz, 5),
          worldScale: WORLD_SCALE,
          outPierChains: linePierChains,
          outPiers: linePiers
        });
      }

      for (const ts of sp.keptTruss) {
        if (ts.i1 <= ts.i0) continue;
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
          if (builtTruss.piers.length > 0) linePiers.push(...builtTruss.piers);
        }
      }
    }

    if (linePierChains.length > 0 || linePiers.length > 0) {
      const clearChains = this._filterPierChainsClearOfTracks(linePierChains, this.lines || [], this.urbanRailData?.urbanLines || []);
      const clearPiers = this._filterPiersClearOfTracks(linePiers, this.lines || [], this.urbanRailData?.urbanLines || []);
      const pierMesh = buildPierToPierArchedViaductMesh(clearChains, clearPiers, {
        isBoxClearOfTracksFn: (ux, uz, radU, yBot, yTop, skipId) => this._isBoxClearOfTracks(ux, uz, radU, yBot, yTop, skipId),
        roadIndex: this._roadClearIndex,
        tintHex: 0xf6f8fa
      });
      if (pierMesh) {
        pierMesh.castShadow = true;
        pierMesh.receiveShadow = true;
        this.structureGroup.add(pierMesh);
      }
    }

    for (const lane of lanes) {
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
        tPath.lineId = uLine.id;
        uTrackPaths.push(tPath);
        this._trackDetailSystem.addTrackPath3D(tPath);
      }
    }

    const uSampleCenterFn = d => this._sampleTrackFrame(stakes, d, 0, elevMode, uTrussRanges);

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
            xPath.lineId = uLine.id;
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
              isUrban: true,
              lineId: uLine.id
            });
          }
        }
      }
    }

    const uBed3DGeo = build3DTrackBedGeometry(uTrackPaths);
    if (uBed3DGeo) {
      const uBed3DMesh = new THREE.Mesh(uBed3DGeo, this._trackBedMat);
      uBed3DMesh.userData.sharedMaterials = true;
      uBed3DMesh.renderOrder = 13;
      this.urbanRailGroup.add(uBed3DMesh);
    }

    const uPlatSpans = [];
    const uBaseDeckHalfW = (isLoop || uLine.trackCount >= 2) ? 0.058 : 0.040;
    const halfPlatW = 0.0155;
    const outerTrackU = (uLine.trackCount >= 2 ? 0.5 : 0.0) * physSpacing;
    const platOuterEdgeW = outerTrackU + 0.0215 + halfPlatW * 2;
    if (!isTram && Array.isArray(uLine.stops)) {
      const sides = uLine.trackCount >= 2 ? [-1, 1] : [1];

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

        let builtLeft = false;
        let builtRight = false;
        for (const side of sides) {
          const latOff = side * (outerTrackU + 0.0215 + halfPlatW);
          const platSamples = [];
          let platClear = true;
          for (let k = 0; k <= 8; k++) {
            const ps = this.trainSim.sampleStake(stakes, p0 + ((p1 - p0) * k) / 8);
            const tLen = Math.hypot(ps.tx, ps.tz) || 1;
            const nx = -ps.tz / tLen;
            const nz = ps.tx / tLen;
            const px = ps.x + (nx * latOff) / WORLD_SCALE;
            const pz = ps.z + (nz * latOff) / WORLD_SCALE;
            const yTopK = this._stake3DY(ps, 0.0298, elevMode);
            if (!this._isBoxClearOfTracks(px * WORLD_SCALE, pz * WORLD_SCALE, halfPlatW + 0.016, yTopK - 0.028, yTopK + 0.014, uLine.id)) {
              platClear = false;
              break;
            }
            platSamples.push({ ...ps, x: px, z: pz });
          }
          if (!platClear) continue;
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
          if (pGeo) {
            urbanPlatGeos.push(pGeo);
            if (side < 0) builtLeft = true;
            else builtRight = true;
          }
        }
        if (builtLeft || builtRight) {
          uPlatSpans.push({ p0, p1, idx: si, builtLeft, builtRight });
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

    for (let d = 22; d <= uTotalM - 22; d += 48) {
      const fc = uSampleCenterFn(d);
      if (!fc || fc.mode === 'tunnel' || fc.mode === 'truss_open') continue;
      if (this._isInsideStationShed(fc.wx, fc.wz, 6.0)) continue;
      const hitSp = uPlatSpans.find(sp => d >= sp.p0 + 2.5 && d <= sp.p1 - 2.5);
      const inPlatL = Boolean(hitSp?.builtLeft);
      const inPlatR = Boolean(hitSp?.builtRight);
      this._trackDetailSystem.addCatenarySupport3D({
        fc,
        minLane: minL,
        maxLane: maxL,
        activeLanes: lanes,
        physSpacing,
        railYOffset: 0.0219,
        deckYOffset: 0.0172,
        deckLeftW: inPlatL ? platOuterEdgeW : uBaseDeckHalfW,
        deckRightW: inPlatR ? platOuterEdgeW : uBaseDeckHalfW,
        lineId: uLine.id,
        extraMastClearU: (inPlatL || inPlatR) ? 0.048 : (isTram ? 0.0180 : 0.0215),
        poleSide: inPlatR && !inPlatL ? 1 : (inPlatL ? -1 : 1),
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
              signalSideOffsetU: -0.0235,
              physSpacing,
              railYOffset: 0.0219,
              deckYOffset: 0.0172,
              deckLeftW: uBaseDeckHalfW,
              deckRightW: uBaseDeckHalfW,
              lineId: uLine.id,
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
                signalSideOffsetU: -0.0235,
                physSpacing,
                railYOffset: 0.0219,
                deckYOffset: 0.0172,
                deckLeftW: uBaseDeckHalfW,
                deckRightW: uBaseDeckHalfW,
                lineId: uLine.id,
                travelDir: -1,
                aspect: 'green'
              });
            }
          }
        }
      }
    }

    const newDetailChunks = this._trackDetailSystem.finalizeIntoGroup(this.structureGroup);
    if (newDetailChunks.length > 0) {
      this._trackDetailChunks.push(...newDetailChunks);
    }
  }

  _ensureImmediateDetailAroundPoint(ux, uz, lineId = null) {
    const cx = Math.floor(ux / CHUNK_SIZE_U);
    const cz = Math.floor(uz / CHUNK_SIZE_U);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const ch = this._worldChunkMap.get(packChunkKey(cx + dx, cz + dz));
        if (ch && !ch.roadsHydrated) this._hydrateChunkRoads(ch);
      }
    }
    if (this._pendingIntercityDetailJob && !this._pendingIntercityDetailJob.hydrated) {
      this._hydrateIntercityDetails();
    }
    for (let i = 0; i < this._pendingUrbanRail3DJobs.length; i++) {
      const job = this._pendingUrbanRail3DJobs[i];
      if (job.hydrated) continue;
      if (
        (lineId && job.uLine.id === lineId) ||
        Math.hypot(ux - job.centerUx, uz - job.centerUz) <= job.radiusU + 45
      ) {
        this._hydrateUrbanLine3D(job);
      }
    }
    // Immediately hydrate all chunks whose boundary lies within 2.8km of (ux, uz) so stations near chunk borders show complete 3D cities!
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const ch = this._worldChunkMap.get(packChunkKey(cx + dx, cz + dz));
        if (!ch || ch.buildingsHydrated) continue;
        const nearX = Math.max((cx + dx) * CHUNK_SIZE_U, Math.min(ux, (cx + dx + 1) * CHUNK_SIZE_U));
        const nearZ = Math.max((cz + dz) * CHUNK_SIZE_U, Math.min(uz, (cz + dz + 1) * CHUNK_SIZE_U));
        if (Math.hypot(ux - nearX, uz - nearZ) <= 28.0) {
          this._hydrateChunkBuildingsAndTrees(ch);
        }
      }
    }
  }

  _stepProgressiveDetailHydration() {
    if (!this.terrain || !this.camera) return;

    const inFollow = Boolean(this.followedTrainId);
    const inRide = inFollow && this.followMode === 'ride';
    const topDown = !inRide && this.is2DTopDown();
    const roadTrigger = topDown ? CHUNK_ROAD_HYDRATE_2D : CHUNK_ROAD_HYDRATE_3D;
    const bldgTrigger = topDown ? CHUNK_BLDG_HYDRATE_2D : CHUNK_BLDG_HYDRATE_3D;

    if (!inFollow && this.camDistance > roadTrigger + 45) return;

    const tStart = performance.now();
    const budgetMs = inRide ? 24 : 12;
    const camPos = this.camera.position;
    let refX = this.camTarget.x;
    let refZ = this.camTarget.z;
    if (inFollow) {
      const ftv = this._trainVisualById.get(this.followedTrainId);
      if (ftv?.simTrain) {
        refX = ftv.simTrain.headWorld.x;
        refZ = ftv.simTrain.headWorld.z;
      }
    }

    const frustum = this._frustum;

    // Helper: prioritize visible in-frustum chunks; still allow immediate neighbor (< 5.5km) around camera/train
    const evalChunkDist = ch => {
      const d = inFollow
        ? Math.max(0, Math.hypot(refX - ch.sphere.center.x, refZ - ch.sphere.center.z) - ch.horizRadius * 0.65)
        : Math.max(0, camPos.distanceTo(ch.sphere.center) - ch.horizRadius * 0.55);
      if (!inFollow && d > 55 && !frustum.intersectsSphere(ch.sphere)) return Infinity;
      return d;
    };

    // Priority 1: Stage-1 Local Block Streets & Ward Sheds for closest visible chunk (< 12km urgent first)
    let bestRoadCh = null;
    let bestRoadScore = Infinity;
    for (let i = 0; i < this._worldChunks.length; i++) {
      const ch = this._worldChunks[i];
      if (ch.roadsHydrated) continue;
      const effDist = evalChunkDist(ch);
      const lim = inFollow ? 75 : roadTrigger;
      if (effDist <= lim && effDist < bestRoadScore) {
        bestRoadScore = effDist;
        bestRoadCh = ch;
      }
    }
    // Hydrate urgent close-up roads (< 12.5km) immediately; defer far horizon roads (> 12.5km) until close-up buildings finish!
    if (bestRoadCh && bestRoadScore <= 125) {
      this._hydrateChunkRoads(bestRoadCh);
      if (performance.now() - tStart >= budgetMs) return;
    }

    // Priority 2: 3D Railway Piers, Girders, Steel Rails & Catenary when zooming below 23.5km
    if (
      this._pendingIntercityDetailJob &&
      !this._pendingIntercityDetailJob.hydrated &&
      (inFollow || this.camDistance <= RAIL_3D_HYDRATE_DIST)
    ) {
      this._hydrateIntercityDetails();
      if (performance.now() - tStart >= budgetMs) return;
    }

    if (inFollow || this.camDistance <= RAIL_3D_HYDRATE_DIST) {
      let bestRailJob = null;
      let bestRailDist = Infinity;
      for (let i = 0; i < this._pendingUrbanRail3DJobs.length; i++) {
        const job = this._pendingUrbanRail3DJobs[i];
        if (job.hydrated) continue;
        const d = Math.max(0, Math.hypot(refX - job.centerUx, refZ - job.centerUz) - job.radiusU);
        const lim = inFollow ? 85 : 145;
        if (d <= lim && d < bestRailDist) {
          bestRailDist = d;
          bestRailJob = job;
        }
      }
      if (bestRailJob) {
        this._hydrateUrbanLine3D(bestRailJob);
        if (performance.now() - tStart >= budgetMs) return;
      }
    }

    // Priority 3: Stage-2 Street-Fronting Buildings & Trees for visible zoomed-in chunks (right after their roads exist!)
    let bestBldgCh = null;
    let bestBldgScore = Infinity;
    for (let i = 0; i < this._worldChunks.length; i++) {
      const ch = this._worldChunks[i];
      if (!ch.roadsHydrated || ch.buildingsHydrated) continue;
      const effDist = evalChunkDist(ch);
      const lim = inFollow ? 55 : bldgTrigger;
      if (effDist <= lim && effDist < bestBldgScore) {
        bestBldgScore = effDist;
        bestBldgCh = ch;
      }
    }
    if (bestBldgCh) {
      this._hydrateChunkBuildingsAndTrees(bestBldgCh);
      if (performance.now() - tStart >= budgetMs) return;
    }

    // Priority 4: Mid-range Stage-1 roads (12.5km - 26.5km) & remaining visible urban rail 3D structures
    if (bestRoadCh && !bestRoadCh.roadsHydrated) {
      this._hydrateChunkRoads(bestRoadCh);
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
    const inRide = Boolean(this.followedTrainId && this.followMode === 'ride');

    for (let i = 0; i < this.trainVisuals.length; i++) {
      const tv = this.trainVisuals[i];
      const tr = tv.simTrain;
      const dist = tr.headWorld.x === 0 && tr.headWorld.z === 0
        ? this.camDistance
        : Math.hypot(camPos.x - tr.headWorld.x, camPos.y - tr.headWorld.y, camPos.z - tr.headWorld.z);
      const upp = this._unitsPerPixelAtDist(dist);
      const isTram = tr.cls.code === 'urban_tram';
      const isCoastalTrain = tr.cls.code === 'coastal_scenic';
      const physSpacing = isTram ? 0.034 : tr.isUrban ? (isCoastalTrain ? 0.042 : 0.040) : REAL_TRACK_SPACING;
      const usePhysScale = inRide || dist <= 18 || (this.followedTrainId === tr.id && this.camDistance <= 18);
      const activeSpacing = usePhysScale
        ? physSpacing
        : isTram
          ? Math.max(0.034, 2.15 * upp)
          : tr.isUrban
            ? Math.max(0.040, (isCoastalTrain ? 2.70 : 2.50) * upp)
            : Math.max(REAL_TRACK_SPACING, SCREEN_TRACK_SPACING_PX * upp);
      let carW;
      if (usePhysScale) {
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
          if (isFollowed) {
            const rideChordM = 9.4;
            const pRB = this.trainSim.sampleRouteRailPoint(tr, sCar - tr.routeDir * rideChordM, activeSpacing, WORLD_SCALE);
            const pRF = this.trainSim.sampleRouteRailPoint(tr, sCar + tr.routeDir * rideChordM, activeSpacing, WORLD_SCALE);
            const wyRB = this._evalRailPoint3DY(tr, pRB);
            const wyRF = this._evalRailPoint3DY(tr, pRF);
            const rdx = pRF.wx - pRB.wx, rdy = wyRF - wyRB, rdz = pRF.wz - pRB.wz;
            const rLen = Math.hypot(rdx, rdy, rdz) || 1e-4;
            tr.headWorld.rideY = Math.max(wyMid, (wyRB + wyRF) * 0.5);
            tr.headWorld.rideTx = rdx / rLen;
            tr.headWorld.rideTy = rdy / rLen;
            tr.headWorld.rideTz = rdz / rLen;
          }
        }
        if (isFollowed && (ci === 1 || (ci === 0 && carCount === 1))) {
          const rideChordM = 9.4;
          const pRB = this.trainSim.sampleRouteRailPoint(tr, sCar - tr.routeDir * rideChordM, activeSpacing, WORLD_SCALE);
          const pRF = this.trainSim.sampleRouteRailPoint(tr, sCar + tr.routeDir * rideChordM, activeSpacing, WORLD_SCALE);
          const wyRB = this._evalRailPoint3DY(tr, pRB);
          const wyRF = this._evalRailPoint3DY(tr, pRF);
          const rdx = pRF.wx - pRB.wx, rdy = wyRF - wyRB, rdz = pRF.wz - pRB.wz;
          const rLen = Math.hypot(rdx, rdy, rdz) || 1e-4;
          tr.rideCarWorld = {
            x: pMid.wx,
            y: wyMid,
            rideY: Math.max(wyMid, (wyRB + wyRF) * 0.5),
            z: pMid.wz,
            tx: hdx / len3,
            ty: hdy / len3,
            tz: hdz / len3,
            rideTx: rdx / rLen,
            rideTy: rdy / rLen,
            rideTz: rdz / rLen,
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
          const ay = anchor.rideY ?? anchor.y;
          const atx = anchor.rideTx ?? anchor.tx ?? 0;
          const aty = anchor.rideTy ?? anchor.ty ?? 0;
          const atz = anchor.rideTz ?? anchor.tz ?? 1;
          if (!this._rideInited) {
            this._ridePos.set(anchor.x, ay, anchor.z);
            this._rideDir.set(atx, aty, atz).normalize();
            this._rideInited = true;
          } else {
            this._ridePos.set(anchor.x, ay, anchor.z);
            const dirLerpXZ = 1 - Math.exp(-14 * dt);
            const dirLerpY = 1 - Math.exp(-32 * dt);
            this._rideDir.x += (atx - this._rideDir.x) * dirLerpXZ;
            this._rideDir.y += (aty - this._rideDir.y) * dirLerpY;
            this._rideDir.z += (atz - this._rideDir.z) * dirLerpXZ;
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
    this._roadTraffic?.update(
      dt * (this.trainSim?.simTimeMultiplier || 1),
      this.trainSim?.trains || [],
      this.camera.position,
      Boolean(this.followedTrainId && this.followMode === 'ride'),
      this.camDistance
    );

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

    this._stepProgressiveDetailHydration();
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
      if (e.key === 'Escape' && (this.followedTrainId || this.focusedStationId)) {
        if (this.callbacks.onExitHud) this.callbacks.onExitHud();
        else this.followTrain(null);
        return;
      }
      if ((this.followedTrainId || this.focusedStationId) && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
          e.preventDefault();
          this.callbacks.onStepStation?.(e.code === 'BracketLeft' ? -1 : 1);
          return;
        }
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
