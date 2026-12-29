import * as THREE from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

/**
 * Pure, testable movement & lens helpers inspired by Sunfall's camera controller
 * and the architectural photography guidelines in floor-plan-to-3d-guide.pdf.
 */

export type DampState2D = { x: number; z: number };

export function dampExp(current: number, target: number, lambda: number, dt: number): number {
  const k = 1 - Math.exp(-Math.max(0, dt) * lambda);
  return current + (target - current) * k;
}

export function stepWalkVelocity(
  vel: DampState2D,
  targetX: number,
  targetZ: number,
  dt: number,
  response = 9.0
): DampState2D {
  const k = 1 - Math.exp(-Math.max(0, dt) * response);
  const nx = vel.x + (targetX - vel.x) * k;
  const nz = vel.z + (targetZ - vel.z) * k;
  if (Math.hypot(nx, nz) < 0.01 && Math.hypot(targetX, targetZ) < 0.01) {
    return { x: 0, z: 0 };
  }
  return { x: nx, z: nz };
}

export function shortestAngleDeltaDeg(currentDeg: number, targetDeg: number): number {
  let diff = ((targetDeg - currentDeg + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

export function zoomFromWheelDelta(currentZoom: number, deltaY: number, isPinch = false): number {
  const clampedDelta = Math.max(-120, Math.min(120, deltaY));
  const next = currentZoom * Math.exp(-clampedDelta * (isPinch ? 0.008 : 0.0013));
  const bounded = Math.max(0.8, Math.min(2.2, next));
  return Math.abs(bounded - 1.0) < 0.02 ? 1.0 : bounded;
}

export function computeAdaptivePixelScale(
  currentScale: number,
  medianFrameMs: number,
  baseDpr: number,
  targetMs = 22.0
): number {
  if (!Number.isFinite(medianFrameMs) || medianFrameMs <= 0) return currentScale;
  if (medianFrameMs > targetMs) {
    return Math.max(0.65, currentScale * 0.88);
  }
  if (medianFrameMs < targetMs * 0.72) {
    return Math.min(baseDpr, currentScale * 1.06);
  }
  return currentScale;
}

export type CinemaFinishUniforms = {
  tDiffuse: { value: THREE.Texture | null };
  uWhiteBalance: { value: THREE.Vector3 };
  uGlowStrength: { value: number };
  uVignette: { value: number };
  uGrain: { value: number };
  uSeed: { value: number };
  uFade: { value: number };
  uResolution: { value: THREE.Vector2 };
  uSunScreen: { value: THREE.Vector2 };
  uSunShaftStrength: { value: number };
  uSunShaftColor: { value: THREE.Color };
};

/**
 * Post-processing cinematic finishing pass inspired by Sunfall's `Un` shader:
 * - Photographer white-balance tint per time-of-day
 * - Soft directional sun-shaft screen glow when facing the sun
 * - Wide gentle optical vignette (never heavy)
 * - Subtle luminance-weighted film grain to eliminate sky gradient banding
 * - Smooth fade-in on initial scene reveal
 */
export function createCinemaFinishPass(w: number, h: number): ShaderPass {
  const shader = {
    uniforms: {
      tDiffuse: { value: null },
      uFade: { value: 0.0 },
      uGlowStrength: { value: 0.045 },
      uGrain: { value: 0.0042 },
      uResolution: { value: new THREE.Vector2(Math.max(1, w), Math.max(1, h)) },
      uSeed: { value: 0 },
      uSunScreen: { value: new THREE.Vector2(0.5, 0.7) },
      uSunShaftColor: { value: new THREE.Color(0xffe2b0) },
      uSunShaftStrength: { value: 0.14 },
      uVignette: { value: 0.15 },
      uWhiteBalance: { value: new THREE.Vector3(1.0, 1.0, 1.0) },
    } satisfies CinemaFinishUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform vec3 uWhiteBalance;
      uniform float uGlowStrength;
      uniform float uVignette;
      uniform float uGrain;
      uniform float uSeed;
      uniform float uFade;
      uniform vec2 uResolution;
      uniform vec2 uSunScreen;
      uniform float uSunShaftStrength;
      uniform vec3 uSunShaftColor;
      varying vec2 vUv;

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      float luma(vec3 c) {
        return dot(c, vec3(0.2126, 0.7152, 0.0722));
      }

      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;

        // Subtle crepuscular sun glow veil along view-to-sun screen vector (only when sun is forward)
        if (uSunShaftStrength > 0.002) {
          float aspect = uResolution.x / max(1.0, uResolution.y);
          vec2 delta = (vUv - uSunScreen) * vec2(aspect, 1.0);
          float dist = length(delta);
          float halo = exp(-dist * 2.15) * 0.55 + exp(-dist * 5.8) * 0.35;
          // Radial 6-tap bright-sky bleed for soft photographic light wrap
          vec2 stepUv = (uSunScreen - vUv) * 0.045;
          vec3 shaft = vec3(0.0);
          float wSum = 0.0;
          for (int i = 1; i <= 5; i++) {
            float fi = float(i);
            vec2 sp = clamp(vUv + stepUv * fi, 0.002, 0.998);
            vec3 tap = texture2D(tDiffuse, sp).rgb;
            float hi = smoothstep(0.62, 1.35, luma(tap));
            float w = 1.0 - fi * 0.16;
            shaft += tap * hi * w;
            wSum += w;
          }
          shaft /= max(wSum, 1.0);
          c += (shaft * 0.75 + uSunShaftColor * halo * 0.16) * uSunShaftStrength;
        }

        // Subtle photographer white balance
        c = max(c * uWhiteBalance, 0.0);

        // Wide, gentle optical vignette (aspect-aware like Sunfall)
        vec2 q = vUv * 2.0 - 1.0;
        float r2 = min(q.x * q.x + q.y * q.y * 0.62 * min(1.0, uResolution.y / max(1.0, uResolution.x) * 1.7778), 2.0);
        c *= exp2(-uVignette * pow(r2, 1.32));

        // Smooth startup fade-in
        c *= clamp(uFade, 0.0, 1.0);

        // Subtle luminance-weighted film grain (eliminates sky gradient banding)
        if (uGrain > 0.0001) {
          float y = clamp(luma(c), 0.0, 1.0);
          float g1 = hash12(gl_FragCoord.xy + vec2(uSeed * 1.37, uSeed * 2.91)) - 0.5;
          float g2 = hash12(floor(gl_FragCoord.xy * 0.5) + vec2(uSeed * 0.73, 19.3)) - 0.5;
          float n = (g1 * 0.7 + g2 * 0.3);
          float weight = 0.35 + 1.15 * sqrt(clamp(y * (1.0 - y), 0.0, 0.25) * 4.0);
          c += n * uGrain * weight;
        }

        // Fine 8-bit dither to prevent banding
        c += (hash12(gl_FragCoord.xy + 7.13) - 0.5) / 255.0;

        gl_FragColor = vec4(max(c, 0.0), 1.0);
      }
    `,
  };
  return new ShaderPass(shader);
}

export type FoliageShaderUniforms = {
  uWindTime: { value: number };
  uWindAmp: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uTranslucency: { value: number };
};

/**
 * Patches foliage MeshStandardMaterial with Sunfall-inspired botanical realism:
 * - Multi-frequency breeze + crown-tip flutter (0 amplitude when prefers-reduced-motion)
 * - Two-sided backlit subsurface translucency toward the sun
 * - Waxy leaf Fresnel sheen tinted by sky color
 * - Subtle vertical crown self-occlusion + organic world-space tonal variation
 */
export function patchFoliageShader(
  mat: THREE.MeshStandardMaterial,
  uniforms: FoliageShaderUniforms,
  options?: { isPalm?: boolean; translucency?: number }
) {
  const isPalm = options?.isPalm ?? false;
  const localTrans = options?.translucency ?? uniforms.uTranslucency.value;
  const prevCompile = mat.onBeforeCompile;

  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);
    shader.uniforms.uWindTime = uniforms.uWindTime;
    shader.uniforms.uWindAmp = uniforms.uWindAmp;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uSkyColor = uniforms.uSkyColor;
    shader.uniforms.uTranslucency = { value: localTrans };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uWindTime;
uniform float uWindAmp;
varying vec3 vLeafWorldPos;
varying vec3 vLeafWorldNormal;
varying float vLeafHeightMask;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 _lOrig = instanceMatrix[3].xyz;
#else
  vec3 _lOrig = vec3(0.0);
#endif
float _wSlow = uWindTime * 1.15 + _lOrig.x * 0.085 + _lOrig.z * 0.095;
float _wGust = sin(uWindTime * 0.42 + _lOrig.x * 0.03 + _lOrig.z * 0.025) * 0.65 + 0.55;
float _wFlutter = sin(uWindTime * 3.1 + position.x * 2.4 + position.z * 1.9 + _lOrig.x * 0.37) * 0.28;
${
  isPalm
    ? "float _hMask = clamp(length(position.xz) * 0.35, 0.0, 1.0);"
    : "float _hMask = clamp(position.y * 0.48 + 0.52, 0.0, 1.0);"
}
transformed.x += (sin(_wSlow) * _wGust + _wFlutter * 0.5) * uWindAmp * _hMask;
transformed.y += cos(_wSlow * 1.7 + position.x * 1.3) * uWindAmp * ${isPalm ? "0.42" : "0.14"} * _hMask;
transformed.z += (cos(_wSlow * 0.81) * _wGust * 0.72 + _wFlutter * 0.4) * uWindAmp * _hMask;
vLeafHeightMask = _hMask;`
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
#ifdef USE_INSTANCING
  vec4 _lWp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
  vLeafWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
#else
  vec4 _lWp = modelMatrix * vec4(transformed, 1.0);
  vLeafWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
#endif
vLeafWorldPos = _lWp.xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform float uTranslucency;
varying vec3 vLeafWorldPos;
varying vec3 vLeafWorldNormal;
varying float vLeafHeightMask;`
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
// Organic multi-scale foliage tone breakup & crown self-occlusion
float _lVar = sin(vLeafWorldPos.x * 0.65 + vLeafWorldPos.z * 0.45) * 0.06
            + sin(vLeafWorldPos.x * 2.1 - vLeafWorldPos.y * 1.7) * 0.035;
float _lAo = mix(0.68, 1.08, vLeafHeightMask);
diffuseColor.rgb *= clamp((1.0 + _lVar) * _lAo, 0.58, 1.18);`
      )
      .replace(
        "#include <dithering_fragment>",
        `{
  vec3 _lV = normalize(cameraPosition - vLeafWorldPos);
  vec3 _lN = normalize(vLeafWorldNormal);
  vec3 _lS = normalize(uSunDir);
  float _lSunUp = smoothstep(-0.08, 0.16, _lS.y);
  // Two-sided translucent backlight glow (Sunfall leaf shader technique)
  float _back = pow(clamp(dot(-_lV, _lS), 0.0, 1.0), 2.8);
  float _wrap = clamp((-dot(_lN, _lS) + 0.35) / 1.35, 0.0, 1.0);
  vec3 _sss = diffuseColor.rgb * uSunColor * (_back * 0.72 + _wrap * 0.24) * uTranslucency * _lSunUp;
  // Waxy leaf Fresnel sky sheen
  float _nv = clamp(abs(dot(_lN, _lV)), 0.0, 1.0);
  float _fres = 0.04 + 0.36 * pow(1.0 - _nv, 4.0);
  vec3 _wax = uSkyColor * _fres * (0.28 + 0.72 * vLeafHeightMask) * (0.25 + 0.75 * _lSunUp) * 0.28;
  gl_FragColor.rgb += _sss + _wax;
}
#include <dithering_fragment>`
      );
  };

  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey ? `${prevKey()}|` : ""}sunfall-foliage-${isPalm ? "palm" : "broad"}-v1`;
}

/**
 * Generates a soft radial contact-shadow texture placed gently beneath trees & palms
 * so trunks feel grounded on sidewalks, lawns, and plazas (floor-plan-to-3d-guide Rule #2).
 */
export function buildTreeContactShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, "rgba(18, 22, 16, 0.38)");
  grad.addColorStop(0.42, "rgba(18, 22, 16, 0.20)");
  grad.addColorStop(0.75, "rgba(18, 22, 16, 0.06)");
  grad.addColorStop(1.0, "rgba(18, 22, 16, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export type AtmosphereMotes = {
  points: THREE.Points;
  material: THREE.ShaderMaterial;
  dispose: () => void;
};

/**
 * Subtle sunlit dust/pollen motes drifting gently around the viewer (never gimmicky).
 * Automatically adapts opacity and tint between golden morning light and quiet night.
 */
export function createAtmosphereMotes(count = 220): AtmosphereMotes {
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const r0 = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
    const r1 = Math.sin(i * 78.233 + 1.2345) * 43758.5453;
    const r2 = Math.sin(i * 45.164 + 7.8912) * 43758.5453;
    const rx = r0 - Math.floor(r0);
    const ry = r1 - Math.floor(r1);
    const rz = r2 - Math.floor(r2);
    pos[i * 3 + 0] = (rx - 0.5) * 140;
    pos[i * 3 + 1] = 0.8 + ry * 24;
    pos[i * 3 + 2] = (rz - 0.5) * 140;
    seed[i] = rx * 6.28318 + ry * 11.3;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));

  const material = new THREE.ShaderMaterial({
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
    uniforms: {
      uAnchor: { value: new THREE.Vector3(0, 0, 0) },
      uColor: { value: new THREE.Color(0xfff0cc) },
      uOpacity: { value: 0.24 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uTime;
      uniform vec3 uAnchor;
      varying float vTwinkle;
      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.28 + aSeed) * 2.4;
        p.y += sin(uTime * 0.42 + aSeed * 1.7) * 0.9;
        p.z += cos(uTime * 0.24 + aSeed * 0.8) * 2.4;
        // Wrap smoothly around camera anchor in a 140x140 m volume
        vec3 rel = mod(p - uAnchor + 70.0, 140.0) - 70.0;
        vec3 world = vec3(uAnchor.x + rel.x, max(uAnchor.y - 4.0, 0.0) + position.y, uAnchor.z + rel.z);
        vec4 mv = modelViewMatrix * vec4(world, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(24.0 / max(1.0, -mv.z), 1.5, 4.5);
        vTwinkle = 0.45 + 0.55 * sin(uTime * 1.6 + aSeed * 3.1);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vTwinkle;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float alpha = smoothstep(0.5, 0.08, d) * vTwinkle * uOpacity;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });

  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  points.renderOrder = 5;

  return {
    dispose: () => {
      geo.dispose();
      material.dispose();
    },
    material,
    points,
  };
}

export type CoastalFlock = {
  group: THREE.Group;
  update: (elapsed: number) => void;
  dispose: () => void;
};

/**
 * Calm soaring coastal birds high over Bahía de Asunción for living sky depth.
 */
export function createCoastalBirds(centerX: number, centerZ: number, waterY: number, count = 14): CoastalFlock {
  const group = new THREE.Group();
  const birds: Array<{
    mesh: THREE.Group;
    leftWing: THREE.Mesh;
    rightWing: THREE.Mesh;
    radiusX: number;
    radiusZ: number;
    alt: number;
    speed: number;
    phase: number;
  }> = [];

  const wingGeo = new THREE.BufferGeometry();
  wingGeo.setAttribute(
    "position",
    new THREE.Float32BufferAttribute([
      0, 0, 0.25,
      0.78, 0.04, -0.05,
      0.22, 0, -0.28,
    ], 3)
  );
  wingGeo.computeVertexNormals();
  const birdMat = new THREE.MeshBasicMaterial({ color: 0x2b3440, side: THREE.DoubleSide });

  for (let i = 0; i < count; i++) {
    const bird = new THREE.Group();
    const leftWing = new THREE.Mesh(wingGeo, birdMat);
    const rightWing = new THREE.Mesh(wingGeo, birdMat);
    leftWing.scale.x = -1;
    bird.add(leftWing, rightWing);
    const scale = 0.85 + (i % 4) * 0.18;
    bird.scale.setScalar(scale);
    group.add(bird);

    birds.push({
      alt: waterY + 26 + (i % 5) * 9,
      leftWing,
      mesh: bird,
      phase: (i / count) * Math.PI * 2,
      radiusX: 160 + (i % 6) * 48,
      radiusZ: 75 + (i % 4) * 32,
      rightWing,
      speed: 0.06 + (i % 3) * 0.022,
    });
  }

  return {
    dispose: () => {
      wingGeo.dispose();
      birdMat.dispose();
    },
    group,
    update: (elapsed: number) => {
      for (const b of birds) {
        const ang = elapsed * b.speed + b.phase;
        const x = centerX + Math.cos(ang) * b.radiusX;
        const z = centerZ + Math.sin(ang) * b.radiusZ;
        const nx = centerX + Math.cos(ang + 0.05) * b.radiusX;
        const nz = centerZ + Math.sin(ang + 0.05) * b.radiusZ;
        b.mesh.position.set(x, b.alt + Math.sin(elapsed * 0.7 + b.phase) * 2.2, z);
        b.mesh.lookAt(nx, b.mesh.position.y, nz);
        const flap = Math.sin(elapsed * 5.2 + b.phase * 4.0) * 0.42;
        b.leftWing.rotation.z = flap;
        b.rightWing.rotation.z = -flap;
      }
    },
  };
}

export type WalkRipple = {
  group: THREE.Group;
  trigger: (x: number, y: number, z: number) => void;
  update: (dt: number, activeTarget: boolean) => void;
  dispose: () => void;
};

/**
 * Crisp expanding ring marker for Sunfall-style click-on-ground walking.
 */
export function createWalkRipple(): WalkRipple {
  const group = new THREE.Group();
  const outerGeo = new THREE.RingGeometry(0.42, 0.56, 32);
  outerGeo.rotateX(-Math.PI / 2);
  const innerGeo = new THREE.CircleGeometry(0.16, 20);
  innerGeo.rotateX(-Math.PI / 2);

  const outerMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    depthWrite: false,
    opacity: 0,
    side: THREE.DoubleSide,
    transparent: true,
  });
  const innerMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    depthWrite: false,
    opacity: 0,
    side: THREE.DoubleSide,
    transparent: true,
  });

  const outer = new THREE.Mesh(outerGeo, outerMat);
  const inner = new THREE.Mesh(innerGeo, innerMat);
  group.add(outer, inner);
  group.visible = false;

  let pulseAge = 10;

  return {
    dispose: () => {
      outerGeo.dispose();
      innerGeo.dispose();
      outerMat.dispose();
      innerMat.dispose();
    },
    group,
    trigger: (x: number, y: number, z: number) => {
      group.position.set(x, y + 0.14, z);
      group.visible = true;
      pulseAge = 0;
    },
    update: (dt: number, activeTarget: boolean) => {
      if (!group.visible) return;
      pulseAge += dt;
      if (pulseAge < 1.1) {
        const t = pulseAge / 1.1;
        const ease = 1 - Math.pow(1 - t, 3);
        const s = 0.5 + ease * 1.9;
        outer.scale.set(s, s, s);
        outerMat.opacity = (1 - t) * 0.85;
        innerMat.opacity = activeTarget ? 0.65 : (1 - t) * 0.5;
      } else if (activeTarget) {
        const s = 1.0 + Math.sin(pulseAge * 4.0) * 0.12;
        outer.scale.set(s, s, s);
        outerMat.opacity = 0.55;
        innerMat.opacity = 0.55;
      } else {
        outerMat.opacity = 0;
        innerMat.opacity = 0;
        group.visible = false;
      }
    },
  };
}

/**
 * Generates subtle low tropical shrub geometry for park/plaza understory.
 */
export function buildShrubClusterGeo(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const lump = 1 + 0.18 * Math.sin(x * 4.3 + z * 3.1) * Math.cos(y * 2.7 - x * 2.1);
    // Flatten base gently so shrubs hug soil naturally
    const sy = y < 0 ? y * 0.42 : y * 0.72;
    pos.setXYZ(i, x * lump * 1.18, sy * lump + 0.34, z * lump * 1.08);
  }
  geo.computeVertexNormals();
  return geo;
}
