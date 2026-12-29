import { shouldSkipDuplicateLandmark } from "./tour-landmarks";
import {
  EWA_STRIDE_FLOATS,
  packDotSplatToEwa52B,
  parseStreetShotsBin,
  quatToCov3,
  type EwaSplatBuffer,
  type EwaSplatSource,
} from "./tour-splats-core";
import * as THREE from "three";
import { sampleDem, type TourBuilding, type TourTerrain, type TourTile } from "./tour-types";

export {
  EWA_STRIDE_FLOATS,
  packDotSplatToEwa52B,
  parseStreetShotsBin,
  quatToCov3,
  type EwaSplatBuffer,
  type EwaSplatSource,
};

const STYLE_PALETTE: Record<string, [number, number, number]> = {
  apartments: [0.81, 0.78, 0.74],
  church: [0.92, 0.88, 0.8],
  colonial: [0.84, 0.75, 0.61],
  commercial: [0.74, 0.77, 0.8],
  heritage: [0.9, 0.84, 0.73],
  landmark_catedral: [0.95, 0.92, 0.85],
  landmark_congreso: [0.68, 0.79, 0.87],
  landmark_palacio: [0.96, 0.93, 0.87],
  landmark_panteon: [0.91, 0.83, 0.67],
  tower: [0.28, 0.48, 0.64],
};

function pushEwaSplat(
  out: number[],
  px: number,
  py: number,
  pz: number,
  alpha: number,
  cov: [number, number, number, number, number, number],
  r: number,
  g: number,
  b: number
) {
  out.push(px, py, pz, alpha, cov[0], cov[1], cov[2], cov[3], cov[4], cov[5], r, g, b);
}

/**
 * Generates compact rounded-ellipsoid 52 B EWA Gaussian splats for ONLY tree canopies
 * (lapachos, jacarandas, green urban trees) for clean Hybrid mode without blurring facades.
 */
export function synthesizeFoliageSplatsEwa(
  dem: TourTerrain,
  validTrees: Array<[number, number, number]>
): EwaSplatBuffer {
  const out: number[] = [];
  for (let i = 0; i < validTrees.length; i++) {
    const [x, z, th] = validTrees[i];
    const baseY = sampleDem(dem, x, z);
    const h = Math.max(4.4, Math.min(12.0, th));
    const rad = h * 0.36;
    const mod = Math.abs(Math.round(x * 3 + z * 5)) % 14;
    const baseCol: [number, number, number] =
      mod === 0 ? [0.88, 0.42, 0.6] : mod === 5 ? [0.5, 0.44, 0.86] : [0.24, 0.52, 0.2];

    // Trunk ellipsoid
    pushEwaSplat(
      out,
      x,
      baseY + h * 0.34,
      z,
      0.96,
      quatToCov3(1, 0, 0, 0, 0.22, h * 0.32, 0.22),
      0.4,
      0.29,
      0.2
    );

    // 7 organic crown ellipsoids per tree
    for (let k = 0; k < 7; k++) {
      const a = (k / 6) * Math.PI * 2 + i * 0.9;
      const rr = k === 0 ? 0 : rad * 0.46;
      const shade = 0.84 + ((k * 19 + i) % 9) * 0.032;
      const sx = rad * (k === 0 ? 0.58 : 0.45);
      const sy = rad * (k === 0 ? 0.46 : 0.38);
      const sz = rad * (k === 0 ? 0.58 : 0.45);
      const qy = Math.sin(a * 0.5);
      const qw = Math.cos(a * 0.5);
      pushEwaSplat(
        out,
        x + Math.cos(a) * rr,
        baseY + h * 0.74 + (k === 0 ? rad * 0.24 : ((k % 3) - 1) * rad * 0.18),
        z + Math.sin(a) * rr,
        0.92,
        quatToCov3(qw, 0, qy, 0, sx, sy, sz),
        Math.min(1, baseCol[0] * shade),
        Math.min(1, baseCol[1] * shade),
        Math.min(1, baseCol[2] * shade)
      );
    }
  }

  return {
    count: out.length / EWA_STRIDE_FLOATS,
    data: new Float32Array(out),
    source: "synthesized",
  };
}

/**
 * Generates surface-aligned anisotropic 52 B EWA 3D Gaussian ellipsoids from real
 * Asunción building walls (thin along normal, broad along tangent), roofs, and trees.
 */
export function synthesizeCitySplatsEwa(
  tiles: TourTile[],
  dem: TourTerrain,
  validTrees: Array<[number, number, number]>,
  maxSplats = 64000
): EwaSplatBuffer {
  const fol = synthesizeFoliageSplatsEwa(dem, validTrees);
  const out: number[] = Array.from(fol.data);
  let count = fol.count;

  const bldgs: TourBuilding[] = [];
  for (const t of tiles) {
    for (const b of t.buildings) {
      if (shouldSkipDuplicateLandmark(b) || b.pts.length < 3) continue;
      bldgs.push(b);
    }
  }

  const remaining = Math.max(0, maxSplats - count);
  const avgPerBldg = Math.max(4, Math.floor(remaining / Math.max(1, bldgs.length)));

  for (let bi = 0; bi < bldgs.length && count < maxSplats; bi++) {
    const b = bldgs[bi];
    const baseCol = STYLE_PALETTE[b.style] ?? STYLE_PALETTE.colonial;
    const isLm = b.style.startsWith("landmark_");
    const bBudget = isLm ? Math.max(48, avgPerBldg * 4) : avgPerBldg;
    let used = 0;
    const h =
      b.id === "w164810076" ? 29 : b.id === "w524249086" ? 29 : b.id === "w957263953" ? 24 : b.h;
    const tint = 0.86 + (Math.abs(Math.round(b.cx * 11 + b.cz * 7)) % 14) * 0.022;
    const roofCol: [number, number, number] =
      b.roof === "pitched"
        ? [0.64, 0.33, 0.23]
        : b.roof === "dome"
          ? [0.83, 0.79, 0.7]
          : [0.7, 0.68, 0.64];

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [px, pz] of b.pts) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    const bw = Math.max(3, maxX - minX);
    const bd = Math.max(3, maxZ - minZ);

    // Compact horizontal roof splats aligned to XZ plane (prevents blurry oversized puffs at 2.5 sigma)
    const rxN = isLm ? 6 : Math.min(4, Math.max(1, Math.round(bw / 8)));
    const rzN = isLm ? 6 : Math.min(4, Math.max(1, Math.round(bd / 8)));
    const roofCov = quatToCov3(
      1,
      0,
      0,
      0,
      Math.min(3.8, (bw / rxN) * 0.56),
      0.26,
      Math.min(3.8, (bd / rzN) * 0.56)
    );
    for (let ix = 0; ix < rxN && used < bBudget && count < maxSplats; ix++) {
      for (let iz = 0; iz < rzN && used < bBudget && count < maxSplats; iz++) {
        pushEwaSplat(
          out,
          minX + ((ix + 0.5) / rxN) * bw,
          b.y + h + 0.12,
          minZ + ((iz + 0.5) / rzN) * bd,
          0.98,
          roofCov,
          roofCol[0],
          roofCol[1],
          roofCol[2]
        );
        used++;
        count++;
      }
    }

    // Wall-tangent-aligned anisotropic splats (thin along outward normal!)
    const edgeBudget = Math.max(2, bBudget - used);
    const edgeStep = Math.max(
      1,
      Math.floor(b.pts.length / Math.max(2, Math.min(b.pts.length, edgeBudget)))
    );
    const wallRows = isLm ? 4 : h > 12 ? 3 : 2;
    for (let pi = 0; pi < b.pts.length && used < bBudget && count < maxSplats; pi += edgeStep) {
      const [x0, z0] = b.pts[pi];
      const [x1, z1] = b.pts[(pi + 1) % b.pts.length];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const segL = Math.hypot(dx, dz);
      if (segL < 1.2) continue;
      const px = (x0 + x1) * 0.5;
      const pz = (z0 + z1) * 0.5;
      const yaw = Math.atan2(-dz, dx);
      const qw = Math.cos(yaw * 0.5);
      const qy = Math.sin(yaw * 0.5);
      const sx = Math.min(3.6, Math.max(1.1, segL * 0.52));
      const sy = Math.min(2.8, Math.max(1.0, (h / wallRows) * 0.54));
      const sz = 0.22; // Thin along wall normal
      const cov = quatToCov3(qw, 0, qy, 0, sx, sy, sz);

      for (let r = 0; r < wallRows && used < bBudget && count < maxSplats; r++) {
        const winVar = (pi + r) % 2 === 0 ? 1.0 : 0.82;
        pushEwaSplat(
          out,
          px,
          b.y + ((r + 0.5) / wallRows) * h,
          pz,
          0.95,
          cov,
          Math.min(1, baseCol[0] * tint * winVar),
          Math.min(1, baseCol[1] * tint * winVar),
          Math.min(1, baseCol[2] * tint * winVar)
        );
        used++;
        count++;
      }
    }
  }

  return {
    count,
    data: new Float32Array(out),
    source: "synthesized",
  };
}

const TEX_WIDTH = 1024;
const SPLATS_PER_ROW = TEX_WIDTH / 4; // 4 RGBA float texels per splat -> 256 splats/row
const SORT_BINS = 65536;

/**
 * Clean-room WebGL2 StreetShots 52 B EWA Gaussian Splat renderer:
 * - Packs 52 B (13 floats) into 1024 x rows RGBA Float DataTexture (4 texels/splat)
 * - Projects 2D covariance Sigma_2d = J W Sigma W^T J^T + 0.3 I with Cholesky quad expansion
 * - CPU 65,536-bin counting sort triggered only on meaningful view angle or translation change
 */
export class GaussianSplatLayer {
  readonly mesh: THREE.Mesh;
  readonly count: number;
  readonly source: EwaSplatSource;

  private geo: THREE.InstancedBufferGeometry;
  private mat: THREE.ShaderMaterial;
  private dataTex: THREE.DataTexture;
  private indexAttr: THREE.InstancedBufferAttribute;
  private positions: Float32Array;
  private sortIndices: Float32Array;
  private binCounts = new Uint32Array(SORT_BINS);
  private binOffsets = new Uint32Array(SORT_BINS);
  private depthKeys: Uint16Array;
  private lastSortAxis = new THREE.Vector3(0, 0, 0);
  private lastSortPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private tmpForward = new THREE.Vector3();

  constructor(buffer: EwaSplatBuffer, hybrid = false) {
    this.count = buffer.count;
    this.source = buffer.source;
    const rows = Math.max(1, Math.ceil(this.count / SPLATS_PER_ROW));
    const texData = new Float32Array(TEX_WIDTH * rows * 4);
    this.positions = new Float32Array(this.count * 3);
    this.depthKeys = new Uint16Array(this.count);
    this.sortIndices = new Float32Array(this.count);

    for (let i = 0; i < this.count; i++) {
      const s = i * EWA_STRIDE_FLOATS;
      const t = i * 16;
      const px = buffer.data[s + 0];
      const py = buffer.data[s + 1];
      const pz = buffer.data[s + 2];
      this.positions[i * 3 + 0] = px;
      this.positions[i * 3 + 1] = py;
      this.positions[i * 3 + 2] = pz;
      this.sortIndices[i] = i;

      // Texel 0: (px, py, pz, alpha)
      texData[t + 0] = px;
      texData[t + 1] = py;
      texData[t + 2] = pz;
      texData[t + 3] = buffer.data[s + 3];
      // Texel 1: (cxx, cxy, cxz, cyy)
      texData[t + 4] = buffer.data[s + 4];
      texData[t + 5] = buffer.data[s + 5];
      texData[t + 6] = buffer.data[s + 6];
      texData[t + 7] = buffer.data[s + 7];
      // Texel 2: (cyz, czz, r, g)
      texData[t + 8] = buffer.data[s + 8];
      texData[t + 9] = buffer.data[s + 9];
      texData[t + 10] = buffer.data[s + 10];
      texData[t + 11] = buffer.data[s + 11];
      // Texel 3: (b, 0, 0, 0)
      texData[t + 12] = buffer.data[s + 12];
      texData[t + 13] = 0;
      texData[t + 14] = 0;
      texData[t + 15] = 0;
    }

    this.dataTex = new THREE.DataTexture(texData, TEX_WIDTH, rows, THREE.RGBAFormat, THREE.FloatType);
    this.dataTex.minFilter = THREE.NearestFilter;
    this.dataTex.magFilter = THREE.NearestFilter;
    this.dataTex.generateMipmaps = false;
    this.dataTex.needsUpdate = true;

    const base = new THREE.PlaneGeometry(2, 2);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = base.index;
    this.geo.attributes.position = base.attributes.position;
    this.geo.attributes.uv = base.attributes.uv;
    this.geo.instanceCount = this.count;

    this.indexAttr = new THREE.InstancedBufferAttribute(this.sortIndices, 1);
    this.indexAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute("aSplatIndex", this.indexAttr);

    this.mat = new THREE.ShaderMaterial({
      blending: THREE.NormalBlending,
      depthTest: true,
      depthWrite: false,
      transparent: true,
      uniforms: {
        uHybrid: { value: hybrid ? 1.0 : 0.0 },
        uOpacity: { value: 1.0 },
        uScreenSize: { value: new THREE.Vector2(1280, 720) },
        uSplatTex: { value: this.dataTex },
        uTexHeight: { value: rows },
      },
      vertexShader: /* glsl */ `
        attribute float aSplatIndex;
        uniform sampler2D uSplatTex;
        uniform float uTexHeight;
        uniform vec2 uScreenSize;
        uniform float uHybrid;
        varying vec2 vUvSigma;
        varying vec4 vColor;
        varying float vHybridFade;

        vec4 fetchTexel(int idx, int slot) {
          int tx = (idx % 256) * 4 + slot;
          int ty = idx / 256;
          return texelFetch(uSplatTex, ivec2(tx, ty), 0);
        }

        void main() {
          int idx = int(aSplatIndex + 0.5);
          vec4 t0 = fetchTexel(idx, 0);
          vec4 t1 = fetchTexel(idx, 1);
          vec4 t2 = fetchTexel(idx, 2);
          vec4 t3 = fetchTexel(idx, 3);

          vec3 worldPos = t0.xyz;
          vec4 viewPos = modelViewMatrix * vec4(worldPos, 1.0);
          float d = -viewPos.z;
          if (d < 0.6 || d > 180.0 || abs(viewPos.x) > d * 1.6) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vUvSigma = vec2(0.0);
            vColor = vec4(0.0);
            vHybridFade = 0.0;
            return;
          }

          mat3 cov3 = mat3(
            t1.x, t1.y, t1.z,
            t1.y, t1.w, t2.x,
            t1.z, t2.x, t2.y
          );

          float fx = projectionMatrix[0][0] * 0.5 * uScreenSize.x;
          float fy = projectionMatrix[1][1] * 0.5 * uScreenSize.y;
          float invZ = 1.0 / d;
          float invZ2 = invZ * invZ;

          // Perspective Jacobian J (cols = columns of 3x2) in GLSL column-major mat3
          mat3 W = mat3(modelViewMatrix);
          mat3 covCam = W * cov3 * transpose(W);

          vec3 j0 = vec3(fx * invZ, 0.0, viewPos.x * fx * invZ2);
          vec3 j1 = vec3(0.0, fy * invZ, viewPos.y * fy * invZ2);

          float sxx = dot(j0, covCam * j0) + 0.3;
          float sxy = dot(j0, covCam * j1);
          float syy = dot(j1, covCam * j1) + 0.3;

          // Cholesky decomposition [[l, 0], [m, n]] of symmetric 2x2 covariance
          float l = sqrt(max(sxx, 1e-4));
          float m = sxy / l;
          float disc = max(syy - m * m, 1e-4);
          float n = sqrt(disc);

          vec2 quadSigma = position.xy * 2.5;
          vec2 offsetPx = vec2(l * quadSigma.x, m * quadSigma.x + n * quadSigma.y);
          float pxLen = length(offsetPx);
          float maxPx = max(uScreenSize.x, uScreenSize.y) * 0.14;
          if (pxLen > maxPx) {
            offsetPx *= maxPx / pxLen;
          }

          vec4 clip = projectionMatrix * viewPos;
          if (uHybrid > 0.5) {
            clip.z += 0.3 * clip.w * 0.004;
          }
          clip.xy += (offsetPx * 2.0 / max(uScreenSize, vec2(1.0))) * clip.w;
          gl_Position = clip;

          vUvSigma = quadSigma;
          vColor = vec4(t2.zw, t3.x, t0.w);
          float approxSize = max(l, n) * 2.0;
          vHybridFade = uHybrid > 0.5
            ? mix(1.0, 0.46, 1.0 - smoothstep(0.002, 0.008, approxSize / max(uScreenSize.y, 1.0)))
            : 1.0;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec2 vUvSigma;
        varying vec4 vColor;
        varying float vHybridFade;

        void main() {
          float r2 = dot(vUvSigma, vUvSigma);
          if (r2 > 6.25) discard;
          float alpha = smoothstep(0.05, 0.42, exp(-1.1 * r2)) * vColor.a * uOpacity * vHybridFade;
          if (alpha < 0.04) discard;
          gl_FragColor = vec4(vColor.rgb, alpha);
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  setViewportSize(width: number, height: number) {
    this.mat.uniforms.uScreenSize.value.set(Math.max(1, width), Math.max(1, height));
  }

  setMode(opacity: number, hybrid: boolean) {
    this.mat.uniforms.uOpacity.value = opacity;
    this.mat.uniforms.uHybrid.value = hybrid ? 1.0 : 0.0;
  }

  /**
   * 65,536-bin CPU counting sort back-to-front along camera forward axis.
   * Only runs when camera orientation or position changes meaningfully.
   */
  updateSort(camera: THREE.Camera) {
    if (this.count <= 1) return;
    camera.getWorldDirection(this.tmpForward);
    if (
      this.lastSortAxis.dot(this.tmpForward) >= 0.999995 &&
      camera.position.distanceToSquared(this.lastSortPos) <= 4.0
    ) {
      return;
    }
    this.lastSortAxis.copy(this.tmpForward);
    this.lastSortPos.copy(camera.position);

    const fx = this.tmpForward.x;
    const fy = this.tmpForward.y;
    const fz = this.tmpForward.z;
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;

    let minD = Infinity;
    let maxD = -Infinity;
    const pos = this.positions;
    const n = this.count;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const d = (pos[o] - cx) * fx + (pos[o + 1] - cy) * fy + (pos[o + 2] - cz) * fz;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
    const invSpan = maxD > minD ? (SORT_BINS - 1) / (maxD - minD) : 0;

    this.binCounts.fill(0);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const d = (pos[o] - cx) * fx + (pos[o + 1] - cy) * fy + (pos[o + 2] - cz) * fz;
      // Higher bin = farther -> drawn FIRST (back-to-front)
      const bin = Math.max(0, Math.min(SORT_BINS - 1, Math.floor((maxD - d) * invSpan)));
      this.depthKeys[i] = bin;
      this.binCounts[bin]++;
    }

    let acc = 0;
    for (let b = 0; b < SORT_BINS; b++) {
      this.binOffsets[b] = acc;
      acc += this.binCounts[b];
    }

    const out = this.sortIndices;
    for (let i = 0; i < n; i++) {
      const bin = this.depthKeys[i];
      out[this.binOffsets[bin]++] = i;
    }
    this.indexAttr.needsUpdate = true;
  }

  dispose() {
    this.dataTex.dispose();
    this.geo.dispose();
    this.mat.dispose();
  }
}
