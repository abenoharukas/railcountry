import * as THREE from 'three';

/**
 * 24-Hour Day/Night Celestial Sky Dome + Single-Draw-Call Instanced Cumulus Cloud Banks
 * + Twinkling Starfield & Moon + Zero-CPU GPU Vertex-Wrapped Rain & Snow Precipitation.
 *
 * Strictly zero heavy Bloom post-processing — crisp direct tone-mapped miniature aesthetics.
 */

const SKY_VERT = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 zenithColor;
  uniform vec3 horizonColor;
  uniform vec3 cloudLitColor;
  uniform vec3 cloudShadowColor;
  uniform vec3 sunColor;
  uniform vec3 sunDirection;
  uniform vec3 moonDirection;
  uniform float cloudCover;
  uniform float cloudTime;
  uniform float starIntensity;
  uniform float moonIntensity;
  varying vec3 vDirection;

  float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float hash31(vec3 p) {
    return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  float fbm(vec2 p) {
    float value = 0.0;
    value += noise(p) * 0.56;
    value += noise(p * 2.03) * 0.27;
    value += noise(p * 4.08) * 0.17;
    return value;
  }

  float cloudField(vec2 uv) {
    float broad = fbm(uv * 0.78);
    float detail = fbm(uv * 2.1 + broad * 1.7);
    return broad * 0.72 + detail * 0.28;
  }

  void main() {
    vec3 dir = normalize(vDirection);
    float horizon = smoothstep(-0.12, 0.60, dir.y);
    vec3 sky = mix(horizonColor, zenithColor, horizon);

    // Sunset / sunrise warm directional horizon glow near low sun
    vec3 sDir = normalize(sunDirection);
    float sunHorizGlow = pow(max(dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(sDir.x, 0.0, sDir.z))), 0.0), 3.2)
                       * (1.0 - smoothstep(-0.05, 0.48, abs(dir.y)))
                       * smoothstep(-0.22, 0.08, sDir.y)
                       * (1.0 - smoothstep(0.16, 0.45, sDir.y));
    sky += sunColor * (sunHorizGlow * 0.26 * (1.0 - cloudCover * 0.55));

    // Twinkling procedural night stars above the horizon (before clouds mask them!)
    if (starIntensity > 0.01 && dir.y > 0.02) {
      vec3 starGrid = floor(dir * 260.0);
      float sRand = hash31(starGrid);
      if (sRand > 0.9935) {
        vec3 cellCenter = normalize(starGrid + vec3(0.5));
        float angDist = length(dir - cellCenter) * 260.0;
        float spot = 1.0 - smoothstep(0.08, 0.38, angDist);
        float twinkle = 0.68 + 0.32 * sin(cloudTime * (2.2 + fract(sRand * 91.0) * 3.5) + sRand * 120.0);
        vec3 sCol = mix(vec3(0.82, 0.90, 1.00), vec3(1.00, 0.94, 0.84), fract(sRand * 37.0));
        sky += sCol * (spot * twinkle * starIntensity * smoothstep(0.02, 0.26, dir.y) * 1.15);
      }
    }

    // Moon disc & soft silver halo at night
    if (moonIntensity > 0.01) {
      vec3 mDir = normalize(moonDirection);
      float moonDot = max(dot(dir, mDir), 0.0);
      float moonDisc = smoothstep(0.99945, 0.99982, moonDot);
      float moonHalo = pow(moonDot, 36.0) * 0.16 + pow(moonDot, 8.0) * 0.035;
      vec3 moonCol = vec3(0.88, 0.93, 1.00);
      sky += moonCol * ((moonDisc * 0.92 + moonHalo) * moonIntensity * (1.0 - cloudCover * 0.72));
    }

    // Procedural dome cloud layer
    vec2 cloudUv = vec2(atan(dir.z, dir.x) * 0.85, dir.y * 2.5) + vec2(cloudTime * 0.007, cloudTime * 0.0018);
    float field = cloudField(cloudUv);
    float threshold = mix(0.90, 0.34, cloudCover);
    float softness = mix(0.09, 0.19, cloudCover);
    float cloudShape = smoothstep(threshold - softness, threshold + softness, field);
    float ceiling = smoothstep(-0.03, 0.20, dir.y) * (1.0 - smoothstep(0.92, 1.0, dir.y) * 0.25);
    float cloudMask = cloudShape * ceiling * smoothstep(0.04, 0.24, cloudCover);

    float sunOnCloud = pow(max(dot(dir, sDir), 0.0), 3.0) * smoothstep(-0.18, 0.25, sDir.y);
    float cloudVolume = smoothstep(0.24, 0.78, field);
    vec3 clouds = mix(cloudShadowColor, cloudLitColor, 0.22 + cloudVolume * 0.58 + sunOnCloud * 0.22);
    sky = mix(sky, clouds, cloudMask * 0.88);

    // Sun disc & subtle daylight halo (zero overblown bloom)
    if (sDir.y > -0.12) {
      float sunDot = max(dot(dir, sDir), 0.0);
      float visAbove = smoothstep(-0.10, 0.03, sDir.y);
      float sunDisc = smoothstep(0.99935, 0.99990, sunDot) * (1.0 - cloudCover * 0.76) * visAbove;
      float sunHalo = pow(sunDot, 22.0) * (1.0 - cloudCover * 0.52) * visAbove;
      sky += sunColor * (sunDisc * 0.72 + sunHalo * 0.15);
    }

    gl_FragColor = vec4(sky, 1.0);
    #include <colorspace_fragment>
  }
`;

const RAIN_VERT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform vec3 uCamPos;
  uniform float uBoxSpan;
  uniform float uTime;
  attribute vec3 aDropOrigin;
  attribute float aDropEnd;
  attribute float aDropSpeed;
  varying float vAlpha;

  void main() {
    float fall = uTime * aDropSpeed;
    vec3 cell = fract(aDropOrigin - uCamPos / uBoxSpan + vec3(fall * 0.09, -fall, fall * 0.04)) - 0.5;
    vec3 worldBase = uCamPos + cell * uBoxSpan;
    float streakLen = max(0.18, uBoxSpan * 0.038);
    vec3 worldPos = worldBase + vec3(-0.09, 1.0, -0.04) * (aDropEnd * streakLen);
    float edgeFade = 1.0 - smoothstep(0.36, 0.50, max(abs(cell.x), max(abs(cell.y), abs(cell.z))));
    vAlpha = edgeFade * (0.28 + 0.34 * (1.0 - aDropEnd));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

const RAIN_FRAG = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  uniform vec3 uPrecipColor;
  varying float vAlpha;

  void main() {
    gl_FragColor = vec4(uPrecipColor, vAlpha);
    #include <logdepthbuf_fragment>
  }
`;

const SNOW_VERT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform vec3 uCamPos;
  uniform float uBoxSpan;
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aFlakeSeed;
  varying float vAlpha;

  void main() {
    float spd = 0.14 + fract(aFlakeSeed * 13.7) * 0.12;
    float fall = uTime * spd;
    float swayX = sin(uTime * 1.4 + aFlakeSeed * 41.0) * 0.022;
    float swayZ = cos(uTime * 1.1 + aFlakeSeed * 29.0) * 0.022;
    vec3 cell = fract(position - uCamPos / uBoxSpan + vec3(swayX + fall * 0.06, -fall, swayZ)) - 0.5;
    vec3 worldPos = uCamPos + cell * uBoxSpan;
    float edgeFade = 1.0 - smoothstep(0.35, 0.49, max(abs(cell.x), max(abs(cell.y), abs(cell.z))));
    vAlpha = edgeFade * 0.82;

    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    float sizePx = (2.4 + fract(aFlakeSeed * 7.3) * 2.2) * uPixelRatio;
    gl_PointSize = clamp(sizePx * (uBoxSpan * 0.28 / max(0.5, -mvPos.z)), 1.6, 7.5 * uPixelRatio);
    gl_Position = projectionMatrix * mvPos;
    #include <logdepthbuf_vertex>
  }
`;

const SNOW_FRAG = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  uniform vec3 uPrecipColor;
  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv);
    if (d > 0.5) discard;
    float soft = 1.0 - smoothstep(0.18, 0.5, d);
    gl_FragColor = vec4(uPrecipColor, vAlpha * soft);
    #include <logdepthbuf_fragment>
  }
`;

export const WEATHER_PRESETS = {
  clear:    { label: '晴朗', cloudCover: 0.22, puffRatio: 0.36, cloudScaleY: 0.90, fogMul: 0.88, sunMul: 1.04, ambMul: 1.00 },
  cloudy:   { label: '多云', cloudCover: 0.56, puffRatio: 0.78, cloudScaleY: 1.06, fogMul: 1.08, sunMul: 0.90, ambMul: 1.02 },
  overcast: { label: '阴天', cloudCover: 0.86, puffRatio: 1.00, cloudScaleY: 1.16, fogMul: 1.48, sunMul: 0.52, ambMul: 0.94 },
  rain:     { label: '降雨', cloudCover: 0.93, puffRatio: 1.00, cloudScaleY: 1.22, fogMul: 2.15, sunMul: 0.36, ambMul: 0.82 },
  snow:     { label: '降雪', cloudCover: 0.88, puffRatio: 0.96, cloudScaleY: 1.12, fogMul: 1.95, sunMul: 0.50, ambMul: 0.98 },
  fog:      { label: '海雾', cloudCover: 0.70, puffRatio: 0.82, cloudScaleY: 0.95, fogMul: 3.60, sunMul: 0.62, ambMul: 0.96 }
};

const _cA = new THREE.Color();
const _cB = new THREE.Color();

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export class WeatherSky {
  constructor(scene, sunPos = new THREE.Vector3(-290, 370, 230)) {
    this.timeHours = 14.5;
    this.weatherMode = 'clear';
    this._precipHiddenInTunnel = false;

    this.material = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        zenithColor: { value: new THREE.Color(0x5b96cc) },
        horizonColor: { value: new THREE.Color(0xdbe9f2) },
        cloudLitColor: { value: new THREE.Color(0xf8fafc) },
        cloudShadowColor: { value: new THREE.Color(0xb6c5d1) },
        sunColor: { value: new THREE.Color(0xfff5e0) },
        sunDirection: { value: sunPos.clone().normalize() },
        moonDirection: { value: sunPos.clone().negate().normalize() },
        cloudCover: { value: 0.24 },
        cloudTime: { value: 0 },
        starIntensity: { value: 0 },
        moonIntensity: { value: 0 }
      }
    });

    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1450, 32, 16), this.material);
    this.mesh.name = 'WeatherSkyDome';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;

    // 1 Single-Draw-Call InstancedMesh for all 196 volumetric 3D cloud puffs (down from 40 individual meshes!)
    this.cloudRoot = new THREE.Group();
    this.cloudRoot.name = 'WeatherSkyClouds';
    this.cloudRoot.renderOrder = -999;

    this.cloudGeometry = new THREE.SphereGeometry(1, 16, 12);
    this._baseCloudOpacity = 0.46;
    this.cloudMaterial = new THREE.MeshLambertMaterial({
      color: 0xf4f7fa,
      emissive: 0x000000,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      fog: false
    });
    this._cloudSpecs = [];
    this.cloudInstMesh = null;
    this._buildInstancedCloudBanks();

    // Zero-CPU GPU Vertex-Wrapped Rain & Snow Systems (1 draw call only when active!)
    this._rainMesh = this._buildGpuRainMesh(2100);
    this._snowMesh = this._buildGpuSnowMesh(2000);
    this._rainMesh.visible = false;
    this._snowMesh.visible = false;

    scene.add(this.mesh);
    scene.add(this.cloudRoot);
    scene.add(this._rainMesh);
    scene.add(this._snowMesh);
  }

  _buildInstancedCloudBanks() {
    const specs = [];
    const bankCount = 28;
    for (let b = 0; b < bankCount; b++) {
      const ring = b % 3;
      const angle = (b / bankCount) * Math.PI * 2 + (ring * 0.37);
      // Keep 3D cumulus puffs strictly out on the high distant horizon so they never sit between camera and ground!
      const radius = 1040 + ring * 230 + ((b * 73) % 110);
      const baseY = 315 + ring * 54 + ((b * 29) % 34);
      const cx = Math.sin(angle) * radius;
      const cz = Math.cos(angle) * radius;
      const cosA = Math.cos(-angle);
      const sinA = Math.sin(-angle);

      const puffsInBank = 7;
      for (let p = 0; p < puffsInBank; p++) {
        const u = (p - (puffsInBank - 1) * 0.5);
        const lx = u * 30 + Math.sin(b * 3.1 + p * 1.7) * 9;
        const lz = Math.cos(b * 2.3 + p * 2.1) * 20;
        const arch = 1.0 - Math.min(1.0, Math.abs(u) / 3.6) * 0.48;
        const ly = (p % 2) * 8 * arch;
        specs.push({
          x: cx + lx * cosA - lz * sinA,
          y: baseY + ly,
          z: cz + lx * sinA + lz * cosA,
          sx: (46 + ((b + p) % 3) * 15) * (0.75 + 0.35 * arch),
          sy: (14 + ((b + p * 2) % 3) * 5.5) * arch,
          sz: (32 + ((b * 2 + p) % 3) * 11) * (0.75 + 0.35 * arch)
        });
      }
    }

    // Shuffle deterministically so `cloudInstMesh.count` thinning distributes evenly 360° around the sky!
    for (let i = specs.length - 1; i > 0; i--) {
      const j = ((i * 2654435761) >>> 0) % (i + 1);
      const tmp = specs[i];
      specs[i] = specs[j];
      specs[j] = tmp;
    }

    this._cloudSpecs = specs;
    const inst = new THREE.InstancedMesh(this.cloudGeometry, this.cloudMaterial, specs.length);
    inst.frustumCulled = false;
    inst.renderOrder = -999;
    this._syncCloudMatrices(1.0);
    this.cloudInstMesh = inst;
    this.cloudRoot.add(inst);
  }

  _syncCloudMatrices(scaleYMul = 1.0) {
    if (!this.cloudInstMesh) return;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < this._cloudSpecs.length; i++) {
      const s = this._cloudSpecs[i];
      dummy.position.set(s.x, s.y, s.z);
      dummy.scale.set(s.sx, s.sy * scaleYMul, s.sz);
      dummy.updateMatrix();
      this.cloudInstMesh.setMatrixAt(i, dummy.matrix);
    }
    this.cloudInstMesh.instanceMatrix.needsUpdate = true;
  }

  _buildGpuRainMesh(dropCount) {
    const origins = new Float32Array(dropCount * 6);
    const ends = new Float32Array(dropCount * 2);
    const speeds = new Float32Array(dropCount * 2);
    const dummyPos = new Float32Array(dropCount * 6);

    for (let i = 0; i < dropCount; i++) {
      const ox = (((i * 73856093) >>> 0) % 10000) / 10000;
      const oy = (((i * 19349663) >>> 0) % 10000) / 10000;
      const oz = (((i * 83492791) >>> 0) % 10000) / 10000;
      const spd = 1.35 + ((((i * 26544357) >>> 0) % 1000) / 1000) * 0.65;

      const i6 = i * 6;
      origins[i6] = ox; origins[i6 + 1] = oy; origins[i6 + 2] = oz;
      origins[i6 + 3] = ox; origins[i6 + 4] = oy; origins[i6 + 5] = oz;
      ends[i * 2] = 0.0;
      ends[i * 2 + 1] = 1.0;
      speeds[i * 2] = spd;
      speeds[i * 2 + 1] = spd;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(dummyPos, 3));
    geo.setAttribute('aDropOrigin', new THREE.BufferAttribute(origins, 3));
    geo.setAttribute('aDropEnd', new THREE.BufferAttribute(ends, 1));
    geo.setAttribute('aDropSpeed', new THREE.BufferAttribute(speeds, 1));

    const mat = new THREE.ShaderMaterial({
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uBoxSpan: { value: 24.0 },
        uTime: { value: 0.0 },
        uPrecipColor: { value: new THREE.Color(0xc9dcf0) }
      }
    });

    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    lines.renderOrder = 48;
    return lines;
  }

  _buildGpuSnowMesh(flakeCount) {
    const pos = new Float32Array(flakeCount * 3);
    const seeds = new Float32Array(flakeCount);
    for (let i = 0; i < flakeCount; i++) {
      pos[i * 3]     = (((i * 73856093) >>> 0) % 10000) / 10000;
      pos[i * 3 + 1] = (((i * 19349663) >>> 0) % 10000) / 10000;
      pos[i * 3 + 2] = (((i * 83492791) >>> 0) % 10000) / 10000;
      seeds[i] = (((i * 26544357) >>> 0) % 10000) / 10000;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aFlakeSeed', new THREE.BufferAttribute(seeds, 1));

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    const mat = new THREE.ShaderMaterial({
      vertexShader: SNOW_VERT,
      fragmentShader: SNOW_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uBoxSpan: { value: 22.0 },
        uTime: { value: 0.0 },
        uPixelRatio: { value: dpr },
        uPrecipColor: { value: new THREE.Color(0xf4f8ff) }
      }
    });

    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 48;
    return pts;
  }

  /**
   * Evaluates 24-hour celestial sun/moon orbit, sky/cloud colors, fog density & night city-light factor,
   * updating sky dome & 3D cloud uniforms and returning lighting values for RailwayScene.
   */
  applyAtmosphere(timeHours, weatherMode = 'clear') {
    const h = ((timeHours % 24) + 24) % 24;
    this.timeHours = h;
    const preset = WEATHER_PRESETS[weatherMode] ? weatherMode : 'clear';
    const prevMode = this.weatherMode;
    this.weatherMode = preset;
    const wp = WEATHER_PRESETS[preset];

    // Solar orbit: 06:00 sunrise (+X East), 12:00 high noon (+Z South), 18:00 sunset (-X West)
    const phase = ((h - 6.0) / 24.0) * Math.PI * 2;
    const sunElev = Math.sin(phase) * 0.86;
    const sunHoriz = Math.cos(phase);
    const sunDir = new THREE.Vector3(
      sunHoriz * 0.88,
      sunElev,
      Math.max(0.22, Math.sin(phase) * 0.55 + 0.30) * (sunElev >= 0 ? 1 : -0.6)
    ).normalize();
    const moonDir = new THREE.Vector3(-sunDir.x * 0.92, Math.max(0.24, -sunElev * 0.92 + 0.18), -sunDir.z * 0.85).normalize();

    // Smooth day / twilight / night blend weights
    const dayFactor = smoothstep(-0.06, 0.24, sunElev);
    const twilight = smoothstep(-0.22, -0.02, sunElev) * (1.0 - smoothstep(0.04, 0.26, sunElev));
    const nightFactor = 1.0 - smoothstep(-0.18, 0.08, sunElev);

    // Sky dome Zenith & Horizon colors across Day -> Golden Hour -> Deep Midnight
    const zenithDay = _cA.setHex(preset === 'rain' ? 0x4b5c6e : preset === 'overcast' ? 0x677c91 : 0x5591c8);
    const zenithColor = new THREE.Color().copy(zenithDay);
    if (twilight > 0.001) {
      zenithColor.lerp(_cB.setHex(0x2e4573), twilight * (1.0 - wp.cloudCover * 0.45));
    }
    if (nightFactor > 0.001) {
      zenithColor.lerp(_cB.setHex(preset === 'rain' ? 0x090e17 : 0x0b1426), nightFactor);
    }

    const horizDay = _cA.setHex(
      preset === 'rain' ? 0x8999a8 :
      preset === 'overcast' ? 0xb5c2cd :
      preset === 'fog' ? 0xd5e1e8 :
      0xdbe9f2
    );
    const horizonColor = new THREE.Color().copy(horizDay);
    if (twilight > 0.001) {
      const duskHex = h < 12 ? 0xf0a375 : 0xe87a4d; // Peach dawn vs fiery amber-coral sunset
      horizonColor.lerp(_cB.setHex(duskHex), twilight * (1.0 - wp.cloudCover * 0.52));
    }
    if (nightFactor > 0.001) {
      horizonColor.lerp(_cB.setHex(preset === 'rain' ? 0x111924 : 0x18273e), nightFactor);
    }

    // Cloud lit & shadow colors
    const cloudLit = new THREE.Color(preset === 'rain' ? 0x9aa8b5 : preset === 'overcast' ? 0xd2dbe3 : 0xf8fafc);
    const cloudShad = new THREE.Color(preset === 'rain' ? 0x566473 : preset === 'overcast' ? 0x8b9aa8 : 0xb5c4d1);
    if (twilight > 0.001) {
      cloudLit.lerp(_cB.setHex(0xffb88c), twilight * 0.78);
      cloudShad.lerp(_cB.setHex(0x5d5372), twilight * 0.68);
    }
    if (nightFactor > 0.001) {
      cloudLit.lerp(_cB.setHex(0x28364d), nightFactor);
      cloudShad.lerp(_cB.setHex(0x131c2b), nightFactor);
    }

    // Sun / directional light color (warm golden-ivory daylight key)
    const sunCol = new THREE.Color(0xfff2da);
    if (twilight > 0.001) {
      sunCol.lerp(_cB.setHex(0xff9254), twilight * 0.88);
    }

    const u = this.material.uniforms;
    u.zenithColor.value.copy(zenithColor);
    u.horizonColor.value.copy(horizonColor);
    u.cloudLitColor.value.copy(cloudLit);
    u.cloudShadowColor.value.copy(cloudShad);
    u.sunColor.value.copy(sunCol);
    u.sunDirection.value.copy(sunDir);
    u.moonDirection.value.copy(moonDir);
    u.cloudCover.value = wp.cloudCover;
    u.starIntensity.value = nightFactor * Math.max(0, 1.0 - wp.cloudCover * 0.92);
    u.moonIntensity.value = nightFactor * Math.max(0.15, 1.0 - wp.cloudCover * 0.78);

    // Update 3D Instanced Cumulus Cloud Banks
    if (this.cloudInstMesh) {
      this.cloudInstMesh.count = Math.max(12, Math.round(this._cloudSpecs.length * wp.puffRatio));
      if (prevMode !== preset) {
        this._syncCloudMatrices(wp.cloudScaleY);
      }
      this.cloudMaterial.color.copy(cloudLit);
      // Warm urban skyglow underbelly on clouds at night
      this.cloudMaterial.emissive.setHex(0x2a2430).multiplyScalar(nightFactor * 0.28);
      this._baseCloudOpacity = Math.min(0.68, 0.34 + wp.cloudCover * 0.32);
      this.cloudMaterial.opacity = this._baseCloudOpacity;
    }

    // Precipitation visibility & night tint
    const wantRain = preset === 'rain' && !this._precipHiddenInTunnel;
    const wantSnow = preset === 'snow' && !this._precipHiddenInTunnel;
    this._rainMesh.visible = wantRain;
    this._snowMesh.visible = wantSnow;
    if (wantRain) {
      this._rainMesh.material.uniforms.uPrecipColor.value
        .setHex(0xc9def2)
        .lerp(_cB.setHex(0x6e88a6), nightFactor * 0.65);
    }
    if (wantSnow) {
      this._snowMesh.material.uniforms.uPrecipColor.value
        .setHex(0xf6faff)
        .lerp(_cB.setHex(0xa8bdd6), nightFactor * 0.45);
    }

    // Directional key light switches smoothly from Sun (day/dusk) to crisp silver-blue Moon (night)
    const mainLightDir = nightFactor > 0.78 ? moonDir : sunDir;
    const mainLightColor = new THREE.Color().copy(sunCol).lerp(_cB.setHex(0x8fb0dc), smoothstep(0.45, 0.92, nightFactor));
    const mainLightIntensity =
      (dayFactor * 2.08 + twilight * 0.96) * wp.sunMul +
      nightFactor * 0.34 * Math.max(0.45, wp.sunMul);

    const hemiSky = new THREE.Color(0xd5e4f5)
      .lerp(_cA.setHex(0xd99b7e), twilight * 0.55)
      .lerp(_cB.setHex(0x243858), nightFactor);
    const hemiGround = new THREE.Color(0x8a9183)
      .lerp(_cA.setHex(0x6e5c54), twilight * 0.45)
      .lerp(_cB.setHex(0x141c28), nightFactor);
    const hemiIntensity = (0.58 * (1.0 - nightFactor * 0.58)) * wp.ambMul;

    const fillIntensity = (0.14 * (1.0 - nightFactor * 0.50)) * wp.ambMul;
    const fogColor = new THREE.Color().copy(horizonColor).lerp(zenithColor, 0.14);
    const fogDensity = 0.00032 * wp.fogMul;

    const skyReflectColor = new THREE.Color(0x74aeb6)
      .lerp(_cA.setHex(0xd97d54), twilight * 0.72)
      .lerp(_cB.setHex(0x16243b), nightFactor);

    return {
      sunDir,
      mainLightDir,
      mainLightColor,
      mainLightIntensity,
      hemiSky,
      hemiGround,
      hemiIntensity,
      fillIntensity,
      fogColor,
      fogDensity,
      nightFactor,
      twilightFactor: twilight,
      dayFactor,
      skyReflectColor
    };
  }

  setTunnelSuppressed(inTunnel) {
    this._precipHiddenInTunnel = Boolean(inTunnel);
    this.mesh.visible = !inTunnel;
    this.cloudRoot.visible = !inTunnel;
    this._rainMesh.visible = !inTunnel && this.weatherMode === 'rain';
    this._snowMesh.visible = !inTunnel && this.weatherMode === 'snow';
  }

  advance(deltaSeconds, cameraPos, camDistance = 30) {
    const dt = Math.max(0, deltaSeconds);
    const windMul = this.weatherMode === 'rain' ? 1.55 : this.weatherMode === 'cloudy' ? 1.15 : 0.72;
    this.material.uniforms.cloudTime.value += dt * windMul;
    this.cloudRoot.rotation.y += dt * 0.0022 * windMul;

    const zoomFade = smoothstep(280, 480, camDistance);
    this.cloudRoot.visible = !this._precipHiddenInTunnel && zoomFade > 0.01;
    this.cloudMaterial.opacity = this._baseCloudOpacity * zoomFade;

    if (cameraPos) {
      this.mesh.position.copy(cameraPos);
      this.cloudRoot.position.set(cameraPos.x, 0, cameraPos.z);

      const boxSpan = Math.max(4.5, Math.min(115.0, camDistance * 1.15));
      if (this._rainMesh.visible) {
        const ru = this._rainMesh.material.uniforms;
        ru.uCamPos.value.copy(cameraPos);
        ru.uBoxSpan.value = boxSpan;
        ru.uTime.value += dt;
      }
      if (this._snowMesh.visible) {
        const su = this._snowMesh.material.uniforms;
        su.uCamPos.value.copy(cameraPos);
        su.uBoxSpan.value = boxSpan * 0.85;
        su.uTime.value += dt;
      }
    }
  }

  dispose() {
    this.mesh.removeFromParent();
    this.cloudRoot.removeFromParent();
    this._rainMesh.removeFromParent();
    this._snowMesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.cloudGeometry.dispose();
    this.cloudMaterial.dispose();
    this._rainMesh.geometry.dispose();
    this._rainMesh.material.dispose();
    this._snowMesh.geometry.dispose();
    this._snowMesh.material.dispose();
  }
}
