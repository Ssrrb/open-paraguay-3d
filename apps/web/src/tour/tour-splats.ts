import { shouldSkipDuplicateLandmark } from "./tour-landmarks";
import * as THREE from "three";
import { sampleDem, type TourBuilding, type TourTerrain, type TourTile } from "./tour-types";

export type GaussianSplatPoint = {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  r: number;
  g: number;
  b: number;
  a: number;
};

/**
 * Loads a standard antimatter15 `.splat` binary file (32 bytes per splat):
 *   float32[3] position, float32[3] scale, uint8[4] rgba, uint8[4] quat(wxyz normalized)
 */
export function parseDotSplat(buf: ArrayBuffer, maxSplats = 60000): GaussianSplatPoint[] {
  const bytes = buf.byteLength;
  const stride = 32;
  const count = Math.min(maxSplats, Math.floor(bytes / stride));
  const dv = new DataView(buf);
  const out: GaussianSplatPoint[] = [];
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    out.push({
      a: dv.getUint8(o + 27) / 255,
      b: dv.getUint8(o + 26) / 255,
      g: dv.getUint8(o + 25) / 255,
      r: dv.getUint8(o + 24) / 255,
      sx: Math.max(0.05, dv.getFloat32(o + 12, true)),
      sy: Math.max(0.05, dv.getFloat32(o + 16, true)),
      sz: Math.max(0.05, dv.getFloat32(o + 20, true)),
      x: dv.getFloat32(o + 0, true),
      y: dv.getFloat32(o + 4, true),
      z: dv.getFloat32(o + 8, true),
    });
  }
  return out;
}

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

/**
 * Generates compact, crisp multi-ellipsoid Gaussian splats for ONLY tree canopies
 * (lapachos, jacarandas, and green urban trees) for clean Hybrid mode without blurring facades.
 */
export function synthesizeFoliageSplats(
  dem: TourTerrain,
  validTrees: Array<[number, number, number]>
): GaussianSplatPoint[] {
  const splats: GaussianSplatPoint[] = [];
  for (let i = 0; i < validTrees.length; i++) {
    const [x, z, th] = validTrees[i];
    const baseY = sampleDem(dem, x, z);
    const h = Math.max(4.4, Math.min(12.0, th));
    const rad = h * 0.36;
    const mod = Math.abs(Math.round(x * 3 + z * 5)) % 14;
    const baseCol: [number, number, number] =
      mod === 0 ? [0.88, 0.42, 0.6] : mod === 5 ? [0.5, 0.44, 0.86] : [0.24, 0.52, 0.2];

    splats.push({
      a: 0.96,
      b: 0.2,
      g: 0.29,
      r: 0.4,
      sx: 0.28,
      sy: h * 0.38,
      sz: 0.28,
      x,
      y: baseY + h * 0.34,
      z,
    });

    // 7 tight overlapping leaf clusters per tree crown
    for (let k = 0; k < 7; k++) {
      const a = (k / 6) * Math.PI * 2 + i * 0.9;
      const rr = k === 0 ? 0 : rad * 0.48;
      const shade = 0.84 + ((k * 19 + i) % 9) * 0.032;
      splats.push({
        a: 0.92,
        b: Math.min(1, baseCol[2] * shade),
        g: Math.min(1, baseCol[1] * shade),
        r: Math.min(1, baseCol[0] * shade),
        sx: rad * (k === 0 ? 0.72 : 0.56),
        sy: rad * (k === 0 ? 0.58 : 0.48),
        sz: rad * (k === 0 ? 0.72 : 0.56),
        x: x + Math.cos(a) * rr,
        y: baseY + h * 0.74 + (k === 0 ? rad * 0.26 : ((k % 3) - 1) * rad * 0.2),
        z: z + Math.sin(a) * rr,
      });
    }
  }
  return splats;
}

/**
 * Generates dense, small-scale (1.0–2.4 m) surface-sampled 3D Gaussian ellipsoids
 * from real Asunción building walls, roofs, roads, and trees (no blurry giant blobs!).
 */
export function synthesizeCitySplats(
  tiles: TourTile[],
  dem: TourTerrain,
  validTrees: Array<[number, number, number]>,
  maxSplats = 52000
): GaussianSplatPoint[] {
  const splats: GaussianSplatPoint[] = synthesizeFoliageSplats(dem, validTrees);
  const bldgs: TourBuilding[] = [];
  for (const t of tiles) {
    for (const b of t.buildings) {
      if (shouldSkipDuplicateLandmark(b) || b.pts.length < 3) continue;
      bldgs.push(b);
    }
  }

  // Spread splat budget evenly across ALL buildings so northern landmarks (Palacio, Costanera) are always dense!
  const remaining = Math.max(0, maxSplats - splats.length);
  const avgPerBldg = Math.max(4, Math.floor(remaining / Math.max(1, bldgs.length)));

  for (let bi = 0; bi < bldgs.length && splats.length < maxSplats; bi++) {
    const b = bldgs[bi];
    const baseCol = STYLE_PALETTE[b.style] ?? STYLE_PALETTE.colonial;
    const isLm = b.style.startsWith("landmark_");
    const bBudget = isLm ? Math.max(48, avgPerBldg * 4) : avgPerBldg;
    let used = 0;
    const h = b.id === "w164810076" ? 24 : b.id === "w524249086" ? 26 : b.id === "w957263953" ? 20 : b.h;
    const tint = 0.86 + (Math.abs(Math.round(b.cx * 11 + b.cz * 7)) % 14) * 0.022;
    const roofCol: [number, number, number] =
      b.roof === "pitched" ? [0.64, 0.33, 0.23] : b.roof === "dome" ? [0.83, 0.79, 0.7] : [0.7, 0.68, 0.64];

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

    // 2–6 compact roof splats covering the footprint evenly
    const rxN = isLm ? 4 : bw > 22 ? 2 : 1;
    const rzN = isLm ? 4 : bd > 22 ? 2 : 1;
    for (let ix = 0; ix < rxN && used < bBudget; ix++) {
      for (let iz = 0; iz < rzN && used < bBudget; iz++) {
        splats.push({
          a: 0.96,
          b: roofCol[2],
          g: roofCol[1],
          r: roofCol[0],
          sx: (bw / rxN) * 0.56,
          sy: 0.75,
          sz: (bd / rzN) * 0.56,
          x: minX + ((ix + 0.5) / rxN) * bw,
          y: b.y + h + 0.3,
          z: minZ + ((iz + 0.5) / rzN) * bd,
        });
        used += 1;
      }
    }

    // Perimeter facade splats distributed cleanly around every edge
    const edgeBudget = Math.max(2, bBudget - used);
    const edgeStep = Math.max(1, Math.floor(b.pts.length / Math.max(2, Math.min(b.pts.length, edgeBudget))));
    const wallRows = isLm ? 3 : h > 12 ? 2 : 1;
    for (let pi = 0; pi < b.pts.length && used < bBudget && splats.length < maxSplats; pi += edgeStep) {
      const [x0, z0] = b.pts[pi];
      const [x1, z1] = b.pts[(pi + 1) % b.pts.length];
      const segL = Math.hypot(x1 - x0, z1 - z0);
      if (segL < 1.2) continue;
      const px = (x0 + x1) * 0.5;
      const pz = (z0 + z1) * 0.5;
      for (let r = 0; r < wallRows && used < bBudget && splats.length < maxSplats; r++) {
        const winVar = (pi + r) % 2 === 0 ? 1.0 : 0.8;
        splats.push({
          a: 0.96,
          b: Math.min(1, baseCol[2] * tint * winVar),
          g: Math.min(1, baseCol[1] * tint * winVar),
          r: Math.min(1, baseCol[0] * tint * winVar),
          sx: Math.min(4.8, Math.max(1.8, segL * 0.58)),
          sy: Math.min(4.2, Math.max(1.8, (h / wallRows) * 0.66)),
          sz: Math.min(4.8, Math.max(1.8, segL * 0.58)),
          x: px,
          y: b.y + ((r + 0.5) / wallRows) * h,
          z: pz,
        });
        used += 1;
      }
    }
  }
  return splats;
}

/**
 * Lightweight WebGL2 Gaussian Splatting renderer using InstancedBufferGeometry +
 * sharp screen-space Gaussian falloff shader (exp(-3.6 * r²)) with depth testing.
 */
export class GaussianSplatLayer {
  readonly mesh: THREE.Mesh;
  readonly count: number;
  private geo: THREE.InstancedBufferGeometry;
  private mat: THREE.ShaderMaterial;

  constructor(splats: GaussianSplatPoint[], isPhotogrammetric = false) {
    this.count = splats.length;
    const base = new THREE.PlaneGeometry(2, 2);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = base.index;
    this.geo.attributes.position = base.attributes.position;
    this.geo.attributes.uv = base.attributes.uv;
    this.geo.instanceCount = this.count;

    const centers = new Float32Array(this.count * 3);
    const scales = new Float32Array(this.count * 3);
    const colors = new Float32Array(this.count * 4);

    for (let i = 0; i < this.count; i++) {
      const s = splats[i];
      centers[i * 3 + 0] = s.x;
      centers[i * 3 + 1] = s.y;
      centers[i * 3 + 2] = s.z;
      scales[i * 3 + 0] = s.sx;
      scales[i * 3 + 1] = s.sy;
      scales[i * 3 + 2] = s.sz;
      colors[i * 4 + 0] = s.r;
      colors[i * 4 + 1] = s.g;
      colors[i * 4 + 2] = s.b;
      colors[i * 4 + 3] = s.a;
    }

    this.geo.setAttribute("aCenter", new THREE.InstancedBufferAttribute(centers, 3));
    this.geo.setAttribute("aScale", new THREE.InstancedBufferAttribute(scales, 3));
    this.geo.setAttribute("aColor", new THREE.InstancedBufferAttribute(colors, 4));

    this.mat = new THREE.ShaderMaterial({
      blending: THREE.NormalBlending,
      depthTest: true,
      depthWrite: true,
      transparent: true,
      uniforms: {
        uOpacity: { value: isPhotogrammetric ? 1.0 : 0.98 },
        uScaleBoost: { value: 1.0 },
      },
      vertexShader: `
        attribute vec3 aCenter;
        attribute vec3 aScale;
        attribute vec4 aColor;
        uniform float uScaleBoost;
        varying vec2 vQuad;
        varying vec4 vColor;
        void main() {
          vQuad = position.xy;
          vColor = aColor;
          vec4 mvCenter = modelViewMatrix * vec4(aCenter, 1.0);
          float rx = max(aScale.x, aScale.z) * uScaleBoost;
          float ry = aScale.y * uScaleBoost;
          mvCenter.xy += position.xy * vec2(rx, ry);
          gl_Position = projectionMatrix * mvCenter;
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        varying vec2 vQuad;
        varying vec4 vColor;
        void main() {
          float r2 = dot(vQuad, vQuad);
          if (r2 > 1.0) discard;
          // Crisp 2D Gaussian kernel (sharp core, natural soft rim, zero muddy fog)
          float gauss = exp(-3.4 * r2);
          float alpha = smoothstep(0.06, 0.45, gauss) * vColor.a * uOpacity;
          if (alpha < 0.08) discard;
          vec3 col = vColor.rgb * (0.92 + 0.16 * gauss);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  setOpacity(opacity: number, scaleBoost = 1.0) {
    this.mat.uniforms.uOpacity.value = opacity;
    this.mat.uniforms.uScaleBoost.value = scaleBoost;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}
