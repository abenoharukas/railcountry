import * as THREE from 'three';

/**
 * Procedural Gradient Sky Dome + Soft Volumetric Cloud Banks
 * Ported from transport-simulator (src/world/WeatherSky.ts), tuned for railcountry's
 * sunlit architectural miniature palette without heavy Bloom post-processing.
 */

const VERTEX_SHADER = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 zenithColor;
  uniform vec3 horizonColor;
  uniform vec3 cloudLitColor;
  uniform vec3 cloudShadowColor;
  uniform vec3 sunColor;
  uniform vec3 sunDirection;
  uniform float cloudCover;
  uniform float cloudTime;
  varying vec3 vDirection;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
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
    float horizon = smoothstep(-0.14, 0.58, dir.y);
    vec3 sky = mix(horizonColor, zenithColor, horizon);

    vec2 cloudUv = vec2(atan(dir.z, dir.x) * 0.85, dir.y * 2.6) + vec2(cloudTime * 0.006, cloudTime * 0.0015);
    float field = cloudField(cloudUv);
    float threshold = mix(0.90, 0.36, cloudCover);
    float softness = mix(0.09, 0.18, cloudCover);
    float cloudShape = smoothstep(threshold - softness, threshold + softness, field);
    float ceiling = smoothstep(-0.04, 0.22, dir.y) * (1.0 - smoothstep(0.92, 1.0, dir.y) * 0.25);
    float cloudMask = cloudShape * ceiling * smoothstep(0.05, 0.28, cloudCover);

    float sunOnCloud = pow(max(dot(dir, normalize(sunDirection)), 0.0), 3.0);
    float cloudVolume = smoothstep(0.24, 0.78, field);
    vec3 clouds = mix(cloudShadowColor, cloudLitColor, 0.22 + cloudVolume * 0.58 + sunOnCloud * 0.20);
    sky = mix(sky, clouds, cloudMask * 0.88);

    float sunDot = max(dot(dir, normalize(sunDirection)), 0.0);
    float sunDisc = smoothstep(0.99935, 0.99992, sunDot) * (1.0 - cloudCover * 0.7);
    float sunHalo = pow(sunDot, 22.0) * (1.0 - cloudCover * 0.45);
    gl_FragColor = vec4(sky + sunColor * (sunDisc * 0.65 + sunHalo * 0.14), 1.0);
    #include <colorspace_fragment>
  }
`;

export class WeatherSky {
  constructor(scene, sunPos = new THREE.Vector3(-290, 370, 230)) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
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
        cloudCover: { value: 0.34 },
        cloudTime: { value: 0 }
      }
    });

    // Keep radius within camera.far (which starts at 1900 units)
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1450, 32, 16), this.material);
    this.mesh.name = 'WeatherSkyDome';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;

    this.cloudRoot = new THREE.Group();
    this.cloudRoot.name = 'WeatherSkyClouds';
    this.cloudRoot.renderOrder = -999;

    this.cloudGeometry = new THREE.SphereGeometry(1, 20, 14);
    this.cloudMaterial = new THREE.MeshLambertMaterial({
      color: 0xf4f7fa,
      transparent: true,
      opacity: 0.46,
      depthWrite: true,
      fog: false
    });
    this._buildCloudBanks();

    scene.add(this.mesh);
    scene.add(this.cloudRoot);
  }

  _buildCloudBanks() {
    for (let bankIndex = 0; bankIndex < 10; bankIndex++) {
      const angle = (bankIndex / 10) * Math.PI * 2 + 0.22;
      const radius = 620 + (bankIndex % 3) * 180;
      const bank = new THREE.Group();
      bank.position.set(
        Math.sin(angle) * radius,
        240 + (bankIndex % 3) * 45,
        Math.cos(angle) * radius
      );
      bank.rotation.y = -angle;
      for (let puffIndex = 0; puffIndex < 4; puffIndex++) {
        const puff = new THREE.Mesh(this.cloudGeometry, this.cloudMaterial);
        const offset = puffIndex - 1.5;
        puff.position.set(
          offset * 42,
          (puffIndex % 2) * 12,
          Math.sin((bankIndex + 1) * (puffIndex + 2)) * 18
        );
        puff.scale.set(
          56 + (puffIndex % 2) * 16,
          18 + (puffIndex % 3) * 6,
          36 + (puffIndex % 2) * 10
        );
        puff.renderOrder = -999;
        bank.add(puff);
      }
      this.cloudRoot.add(bank);
    }
  }

  advance(deltaSeconds, cameraPos) {
    const dt = Math.max(0, deltaSeconds);
    this.material.uniforms.cloudTime.value += dt * 0.65;
    this.cloudRoot.rotation.y += dt * 0.0025;
    if (cameraPos) {
      this.mesh.position.copy(cameraPos);
      this.cloudRoot.position.set(cameraPos.x, 0, cameraPos.z);
    }
  }

  dispose() {
    this.mesh.removeFromParent();
    this.cloudRoot.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.cloudGeometry.dispose();
    this.cloudMaterial.dispose();
  }
}
