/**
 * Pure DOM-free, zero-Three.js terrain grading, Costanera shoreline derivation,
 * and watertight interior-subdivided polygon triangulation.
 * Uses only erasable TypeScript syntax so Node v24 `--test` and scripts/bake-city-sdf.mjs import it directly.
 */

export const BAY_WATER_Y = 1.6;
export const BAY_BED_Y = -2.2;
export const SHORE_MARGIN_M = 10.0;

export const CIVIC_PLAZA_NAMES: Record<string, true> = {
  "explanada madre de ciudades": true,
  "plaza comuneros": true,
  "plaza constitucion": true,
  "plaza de armas": true,
  "plaza de la democracia": true,
  "plaza de la independencia": true,
  "plaza de la libertad": true,
  "plaza de los desaparecidos": true,
  "plaza de los héroes": true,
  "plaza del cabildo": true,
  "plaza isabel la católica": true,
  "plaza italia": true,
  "plaza juan de salazar": true,
  "plaza juan emiliano o'leary": true,
  "plaza mariscal francisco solano lópez": true,
  "plaza uruguaya": true,
  "plazoleta teniente primero andres herreros baez": true,
};

export type TerrainGrid = {
  n: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  baseElevM: number;
  maxRelM: number;
  source: string;
  heights: number[];
};

export type RoadInput = {
  id: string;
  pts: Array<[number, number]>;
  kind: string;
  w: number;
  name?: string;
};

export type BuildingInput = {
  id: string;
  pts: Array<[number, number]>;
  cx: number;
  cz: number;
};

export type ShorelineProfile = {
  xMin: number;
  xMax: number;
  step: number;
  zValues: number[];
};

export type TriangulatedPolygon = {
  vertices: Array<[number, number]>;
  triangles: Array<[number, number, number]>;
};

const VEHICULAR_KINDS: Record<string, true> = {
  living_street: true,
  primary: true,
  residential: true,
  secondary: true,
  service: true,
  tertiary: true,
  trunk: true,
  unclassified: true,
};

const WATERFRONT_PATH_IDS: Record<string, true> = {
  hw1189162602: true,
  hw699798253: true,
  hw764307309: true,
};

function sampleGrid(dem: TerrainGrid, x: number, z: number): number {
  const { n, xMin, xMax, zMin, zMax, heights } = dem;
  const tx = (x - xMin) / (xMax - xMin);
  const tz = (z - zMin) / (zMax - zMin);
  const fx = Math.min(n - 1, Math.max(0, tx * (n - 1)));
  const fz = Math.min(n - 1, Math.max(0, tz * (n - 1)));
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const ix1 = Math.min(n - 1, ix + 1);
  const iz1 = Math.min(n - 1, iz + 1);
  const dx = fx - ix;
  const dz = fz - iz;
  return (
    heights[iz * n + ix] * (1 - dx) * (1 - dz) +
    heights[iz * n + ix1] * dx * (1 - dz) +
    heights[iz1 * n + ix] * (1 - dx) * dz +
    heights[iz1 * n + ix1] * dx * dz
  );
}

/**
 * Derives a smooth Costanera shoreline Z(x) profile from real trunk Costanera ways
 * and waterfront promenade paths, keeping shoreZ strictly north (<= minZ - 6) of every
 * real Costanera road vertex.
 */
export function deriveCostaneraShoreline(roads: RoadInput[]): ShorelineProfile {
  const bucketStep = 20;
  const coreMinX = -940;
  const coreMaxX = 1180;
  const coreCount = Math.floor((coreMaxX - coreMinX) / bucketStep) + 1;
  const rawMinZ = new Array<number>(coreCount).fill(Infinity);
  const roadMinZ = new Array<number>(coreCount).fill(Infinity);

  for (const r of roads) {
    const isCostaneraTrunk = r.kind === "trunk" && Boolean(r.name && /costanera/i.test(r.name));
    const isWaterfrontPath = Boolean(WATERFRONT_PATH_IDS[r.id]);
    if (!isCostaneraTrunk && !isWaterfrontPath) continue;
    for (const [x, z] of r.pts) {
      if (x < coreMinX - bucketStep || x > coreMaxX + bucketStep) continue;
      const bi = Math.max(0, Math.min(coreCount - 1, Math.round((x - coreMinX) / bucketStep)));
      if (z < roadMinZ[bi]) roadMinZ[bi] = z;
      if (z < rawMinZ[bi]) rawMinZ[bi] = z;
    }
  }

  // Linearly interpolate empty buckets between populated samples
  const populated: number[] = [];
  for (let i = 0; i < coreCount; i++) {
    if (Number.isFinite(rawMinZ[i])) populated.push(i);
  }

  const filled = new Array<number>(coreCount).fill(-610);
  if (populated.length > 0) {
    const first = populated[0];
    const last = populated[populated.length - 1];
    for (let i = 0; i <= first; i++) filled[i] = rawMinZ[first] - SHORE_MARGIN_M;
    for (let i = last; i < coreCount; i++) filled[i] = rawMinZ[last] - SHORE_MARGIN_M;
    for (let p = 0; p < populated.length - 1; p++) {
      const a = populated[p];
      const b = populated[p + 1];
      const za = rawMinZ[a] - SHORE_MARGIN_M;
      const zb = rawMinZ[b] - SHORE_MARGIN_M;
      filled[a] = za;
      for (let i = a + 1; i < b; i++) {
        const t = (i - a) / (b - a);
        filled[i] = za + (zb - za) * t;
      }
    }
    filled[last] = rawMinZ[last] - SHORE_MARGIN_M;
  }

  // Gaussian smoothing (sigma = 35 m)
  const sigma = 35;
  const radius = Math.ceil((sigma * 3) / bucketStep);
  const smoothed = new Array<number>(coreCount);
  for (let i = 0; i < coreCount; i++) {
    let wSum = 0;
    let zSum = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = Math.max(0, Math.min(coreCount - 1, i + k));
      const d = k * bucketStep;
      const w = Math.exp(-(d * d) / (2 * sigma * sigma));
      zSum += filled[j] * w;
      wSum += w;
    }
    smoothed[i] = zSum / wSum;
  }

  // Clamp so shoreZ never crosses south of any real Costanera road vertex (margin >= 6 m)
  // Check +/- 1 bucket as well so linear interpolation between adjacent buckets never violates margin
  const clamped = smoothed.slice();
  for (let i = 0; i < coreCount; i++) {
    let limit = Infinity;
    for (let k = -1; k <= 1; k++) {
      const j = i + k;
      if (j >= 0 && j < coreCount && Number.isFinite(roadMinZ[j])) {
        const m = roadMinZ[j] - 6.0;
        if (m < limit) limit = m;
      }
    }
    if (Number.isFinite(limit) && clamped[i] > limit) {
      clamped[i] = limit;
    }
  }

  // Extend flatly west to -4600 and east to +4600 on uniform 20 m step grid
  const xMin = -4600;
  const xMax = 4600;
  const count = Math.floor((xMax - xMin) / bucketStep) + 1;
  const zValues = new Array<number>(count);
  const westVal = clamped[0];
  const eastVal = clamped[coreCount - 1];
  for (let i = 0; i < count; i++) {
    const x = xMin + i * bucketStep;
    if (x <= coreMinX) zValues[i] = westVal;
    else if (x >= coreMaxX) zValues[i] = eastVal;
    else {
      const fi = (x - coreMinX) / bucketStep;
      const i0 = Math.floor(fi);
      const i1 = Math.min(coreCount - 1, i0 + 1);
      const t = fi - i0;
      zValues[i] = clamped[i0] + (clamped[i1] - clamped[i0]) * t;
    }
  }

  return { step: bucketStep, xMax, xMin, zValues };
}

export function sampleShoreZ(shoreline: ShorelineProfile, x: number): number {
  const { xMin, step, zValues } = shoreline;
  const fx = (x - xMin) / step;
  const maxIdx = zValues.length - 1;
  if (fx <= 0) return zValues[0];
  if (fx >= maxIdx) return zValues[maxIdx];
  const i0 = Math.floor(fx);
  const t = fx - i0;
  return zValues[i0] + (zValues[i0 + 1] - zValues[i0]) * t;
}

export function sampleShoreTangent(shoreline: ShorelineProfile, x: number): [number, number] {
  const d = 12;
  const z0 = sampleShoreZ(shoreline, x - d);
  const z1 = sampleShoreZ(shoreline, x + d);
  const dx = d * 2;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz) || 1;
  return [dx / len, dz / len];
}

function pointToSegDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { distSq: number; t: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-8) {
    const ex = px - ax;
    const ez = pz - az;
    return { distSq: ex * ex + ez * ez, t: 0 };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  const cx = ax + dx * t;
  const cz = az + dz * t;
  const ex = px - cx;
  const ez = pz - cz;
  return { distSq: ex * ex + ez * ez, t };
}

/**
 * Builds a graded 192x192 DEM (~9 m cells) from raw DEM:
 * 1) Bilinear upsample + 1 clamped Laplacian smoothing pass (maxDelta = 0.45 m)
 * 2) Vehicular corridor roadbed grading (±28 m longitudinal smoothing, coastal >= BAY_WATER_Y + 1.4 m)
 * 3) Coastal building safety pads (cz < -520 clamped >= BAY_WATER_Y + 0.85 m)
 * 4) Bay basin carve north of shoreline down to BAY_BED_Y = -2.2 m
 */
export function buildGradedDem(
  rawDem: TerrainGrid,
  roads: RoadInput[],
  buildings: BuildingInput[],
  shoreline: ShorelineProfile
): TerrainGrid {
  const N = 192;
  const { xMin, xMax, zMin, zMax } = rawDem;
  const dxCell = (xMax - xMin) / (N - 1);
  const dzCell = (zMax - zMin) / (N - 1);

  const up = new Float32Array(N * N);
  for (let iz = 0; iz < N; iz++) {
    const z = zMin + iz * dzCell;
    for (let ix = 0; ix < N; ix++) {
      const x = xMin + ix * dxCell;
      up[iz * N + ix] = sampleGrid(rawDem, x, z);
    }
  }

  // 1. One clamped Laplacian smoothing pass (maxDelta = 0.45 m)
  const smooth = new Float32Array(N * N);
  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      const c = up[iz * N + ix];
      let sum = 0;
      let cnt = 0;
      if (ix > 0) { sum += up[iz * N + (ix - 1)]; cnt++; }
      if (ix < N - 1) { sum += up[iz * N + (ix + 1)]; cnt++; }
      if (iz > 0) { sum += up[(iz - 1) * N + ix]; cnt++; }
      if (iz < N - 1) { sum += up[(iz + 1) * N + ix]; cnt++; }
      const avg = cnt > 0 ? sum / cnt : c;
      const delta = Math.max(-0.45, Math.min(0.45, avg - c));
      smooth[iz * N + ix] = c + delta * 0.6;
    }
  }

  const baseGrid: TerrainGrid = {
    ...rawDem,
    heights: Array.from(smooth),
    n: N,
  };

  // 2. Corridor roadbed grading
  const roadWeightSum = new Float32Array(N * N);
  const roadHeightSum = new Float32Array(N * N);
  const roadMaxWeight = new Float32Array(N * N);

  const coastalMinRoadY = BAY_WATER_Y + 1.4; // 3.0 m
  const smoothWinM = 28.0;
  const sampleStepM = 4.0;

  for (const r of roads) {
    if (!VEHICULAR_KINDS[r.kind] || r.pts.length < 2) continue;

    // Resample polyline at <= 4 m intervals
    const sx: number[] = [];
    const sz: number[] = [];
    const sd: number[] = [];
    let dist = 0;
    sx.push(r.pts[0][0]);
    sz.push(r.pts[0][1]);
    sd.push(0);

    for (let i = 0; i < r.pts.length - 1; i++) {
      const [ax, az] = r.pts[i];
      const [bx, bz] = r.pts[i + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 0.05) continue;
      const steps = Math.max(1, Math.ceil(segLen / sampleStepM));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        sx.push(ax + (bx - ax) * t);
        sz.push(az + (bz - az) * t);
        dist += segLen / steps;
        sd.push(dist);
      }
    }
    if (sx.length < 2) continue;

    // Sample & smooth longitudinally (±28 m for grid streets, ±55 m x 2 passes for Costanera trunk)
    const isTrunk = r.kind === "trunk";
    const winM = isTrunk ? 55.0 : smoothWinM;
    const rawY = new Float32Array(sx.length);
    for (let i = 0; i < sx.length; i++) {
      rawY[i] = sampleGrid(baseGrid, sx[i], sz[i]);
    }
    const smoothPass = (src: Float32Array): Float32Array => {
      const dst = new Float32Array(src.length);
      let lo = 0;
      let hi = 0;
      let runSum = 0;
      for (let i = 0; i < src.length; i++) {
        const d = sd[i];
        while (hi < src.length && sd[hi] <= d + winM) {
          runSum += src[hi];
          hi++;
        }
        while (lo < i && sd[lo] < d - winM) {
          runSum -= src[lo];
          lo++;
        }
        let avg = runSum / Math.max(1, hi - lo);
        if (sz[i] < -500 && avg < coastalMinRoadY) {
          avg = coastalMinRoadY;
        }
        dst[i] = avg;
      }
      return dst;
    };
    const targetY = isTrunk ? smoothPass(smoothPass(rawY)) : smoothPass(rawY);

    const halfW = Math.max(1.8, r.w * 0.5);
    const flatR = halfW + 1.8;
    const outerR = halfW + (isTrunk ? 12.0 : 9.0);
    const outerR2 = outerR * outerR;
    const blendSpan = outerR - flatR;

    for (let i = 0; i < sx.length - 1; i++) {
      const ax = sx[i];
      const az = sz[i];
      const bx = sx[i + 1];
      const bz = sz[i + 1];
      const ya = targetY[i];
      const yb = targetY[i + 1];

      const ix0 = Math.max(0, Math.floor((Math.min(ax, bx) - outerR - xMin) / dxCell));
      const ix1 = Math.min(N - 1, Math.ceil((Math.max(ax, bx) + outerR - xMin) / dxCell));
      const iz0 = Math.max(0, Math.floor((Math.min(az, bz) - outerR - zMin) / dzCell));
      const iz1 = Math.min(N - 1, Math.ceil((Math.max(az, bz) + outerR - zMin) / dzCell));

      for (let iz = iz0; iz <= iz1; iz++) {
        const gz = zMin + iz * dzCell;
        const row = iz * N;
        for (let ix = ix0; ix <= ix1; ix++) {
          const gx = xMin + ix * dxCell;
          const { distSq, t } = pointToSegDistSq(gx, gz, ax, az, bx, bz);
          if (distSq > outerR2) continue;
          const d = Math.sqrt(distSq);
          let w = 1.0;
          if (d > flatR) {
            const u = (d - flatR) / blendSpan;
            w = 0.5 * (1 + Math.cos(Math.PI * u));
          }
          const idx = row + ix;
          const ty = ya + (yb - ya) * t;
          // Higher priority when cell is inside flat zone to avoid wide skirts dragging crown
          const pw = w * w + 1e-4;
          roadHeightSum[idx] += ty * pw;
          roadWeightSum[idx] += pw;
          if (w > roadMaxWeight[idx]) roadMaxWeight[idx] = w;
        }
      }
    }
  }

  const heights = new Float32Array(smooth);
  for (let i = 0; i < heights.length; i++) {
    const maxW = roadMaxWeight[i];
    if (maxW > 0 && roadWeightSum[i] > 0) {
      const roadY = roadHeightSum[i] / roadWeightSum[i];
      heights[i] = heights[i] + (roadY - heights[i]) * maxW;
    }
  }

  // 3. Helper for coastal building safety pad (cz < -520 -> >= BAY_WATER_Y + 0.85 m)
  const safetyY = BAY_WATER_Y + 0.85; // 2.45 m
  const applyCoastalBuildingPads = () => {
    for (const b of buildings) {
      if (b.cz >= -520 || b.pts.length < 3) continue;
      let bx0 = Infinity;
      let bx1 = -Infinity;
      let bz0 = Infinity;
      let bz1 = -Infinity;
      for (const [x, z] of b.pts) {
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (z < bz0) bz0 = z;
        if (z > bz1) bz1 = z;
      }
      const pad = 4.0;
      const ix0 = Math.max(0, Math.floor((bx0 - pad - xMin) / dxCell));
      const ix1 = Math.min(N - 1, Math.ceil((bx1 + pad - xMin) / dxCell));
      const iz0 = Math.max(0, Math.floor((bz0 - pad - zMin) / dzCell));
      const iz1 = Math.min(N - 1, Math.ceil((bz1 + pad - zMin) / dzCell));
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const idx = iz * N + ix;
          if (heights[idx] < safetyY) heights[idx] = safetyY;
        }
      }
    }
  };
  applyCoastalBuildingPads();

  // 4. Bay basin carve north of shoreline
  const postRoadGrid: TerrainGrid = { ...rawDem, heights: Array.from(heights), n: N };
  for (let iz = 0; iz < N; iz++) {
    const z = zMin + iz * dzCell;
    for (let ix = 0; ix < N; ix++) {
      const x = xMin + ix * dxCell;
      const shoreZ = sampleShoreZ(shoreline, x);
      const carveStart = shoreZ - 2.0;
      if (z >= carveStart) continue;
      const distNorth = carveStart - z;
      const isBeach = x >= 120 && x <= 640;
      const rampLen = isBeach ? 36.0 : 18.0;
      const t = Math.min(1, distNorth / rampLen);
      const s = t * t * (3 - 2 * t);
      const bankY = Math.max(BAY_WATER_Y + 0.5, sampleGrid(postRoadGrid, x, shoreZ));
      const carvedY = bankY + (BAY_BED_Y - bankY) * s;
      const idx = iz * N + ix;
      if (carvedY < heights[idx]) heights[idx] = carvedY;
    }
  }

  // Re-enforce coastal building pads so no building footprint is ever carved underwater
  applyCoastalBuildingPads();

  let maxRelM = rawDem.maxRelM;
  for (let i = 0; i < heights.length; i++) {
    if (heights[i] > maxRelM) maxRelM = heights[i];
  }

  return {
    baseElevM: rawDem.baseElevM,
    heights: Array.from(heights),
    maxRelM,
    n: N,
    source: `${rawDem.source}+graded`,
    xMax,
    xMin,
    zMax,
    zMin,
  };
}

export function sampleTerrainSlope(
  dem: TerrainGrid,
  x: number,
  z: number
): { nx: number; ny: number; nz: number; slopeRad: number; grade: number } {
  const e = 4.0;
  const hL = sampleGrid(dem, x - e, z);
  const hR = sampleGrid(dem, x + e, z);
  const hD = sampleGrid(dem, x, z - e);
  const hU = sampleGrid(dem, x, z + e);
  const dx = (hR - hL) / (2 * e);
  const dz = (hU - hD) / (2 * e);
  const len = Math.hypot(dx, 1, dz) || 1;
  const nx = -dx / len;
  const ny = 1 / len;
  const nz = -dz / len;
  const grade = Math.hypot(dx, dz);
  return { grade, nx, ny, nz, slopeRad: Math.atan(grade) };
}

function signedAreaXZ(pts: Array<[number, number]>): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    a += x0 * z1 - x1 * z0;
  }
  return a * 0.5;
}

function dedupeRing(raw: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [x, z] of raw) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (out.length === 0 || Math.hypot(x - out[out.length - 1][0], z - out[out.length - 1][1]) > 0.05) {
      out.push([x, z]);
    }
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 0.05) {
    out.pop();
  }
  return out;
}

function pointInTriXZ(
  p: [number, number],
  a: [number, number],
  b: [number, number],
  c: [number, number]
): boolean {
  const cross = (o: [number, number], u: [number, number], v: [number, number]) =>
    (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function earClipCcwXZ(ring: Array<[number, number]>): Array<[number, number, number]> | null {
  const idx = ring.map((_, i) => i);
  const tris: Array<[number, number, number]> = [];
  let guard = ring.length * ring.length + 16;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i - 1 + idx.length) % idx.length];
      const i1 = idx[i];
      const i2 = idx[(i + 1) % idx.length];
      const a = ring[i0];
      const b = ring[i1];
      const c = ring[i2];
      // CCW viewed from +Y means negative 2D cross product (signedAreaXZ < 0)
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross >= -1e-6) continue;
      let contains = false;
      for (let j = 0; j < idx.length; j++) {
        const k = idx[j];
        if (k === i0 || k === i1 || k === i2) continue;
        if (pointInTriXZ(ring[k], a, b, c)) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      tris.push([i0, i1, i2]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) return null;
  }
  if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
  return tris;
}

/**
 * Watertight ear-clipping + conformant red-green edge-midpoint subdivision.
 * Guarantees:
 * - Zero vertices outside `ring` (works for both convex and concave polygons)
 * - Interior vertices at <= `spacingM` edge length for smooth DEM terrain draping
 * - Zero T-junction cracks between adjacent triangles
 * - CCW winding viewed from +Y (normal.y > 0) and skips degenerate tris < 0.01 m²
 */
export function triangulatePolygonOnGrid(
  rawRing: Array<[number, number]>,
  spacingM = 8
): TriangulatedPolygon {
  const ring = dedupeRing(rawRing);
  if (ring.length < 3) return { triangles: [], vertices: [] };

  // Normalize to CCW viewed from +Y (signedAreaXZ < 0)
  if (signedAreaXZ(ring) > 0) ring.reverse();

  const initialTris = earClipCcwXZ(ring);
  if (!initialTris || initialTris.length === 0) return { triangles: [], vertices: [] };

  const vertices: Array<[number, number]> = ring.map(([x, z]) => [x, z]);
  let tris: Array<[number, number, number]> = initialTris;
  const maxPasses = 5;

  for (let pass = 0; pass < maxPasses; pass++) {
    const midCache = new Map<string, number>();
    const getMid = (a: number, b: number): number => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      const cached = midCache.get(key);
      if (cached !== undefined) return cached;
      const idx = vertices.length;
      vertices.push([
        (vertices[a][0] + vertices[b][0]) * 0.5,
        (vertices[a][1] + vertices[b][1]) * 0.5,
      ]);
      midCache.set(key, idx);
      return idx;
    };

    const nextTris: Array<[number, number, number]> = [];
    let anySplit = false;

    for (const [i0, i1, i2] of tris) {
      const a = vertices[i0];
      const b = vertices[i1];
      const c = vertices[i2];
      const s0 = Math.hypot(b[0] - a[0], b[1] - a[1]) > spacingM;
      const s1 = Math.hypot(c[0] - b[0], c[1] - b[1]) > spacingM;
      const s2 = Math.hypot(a[0] - c[0], a[1] - c[1]) > spacingM;
      const cnt = (s0 ? 1 : 0) + (s1 ? 1 : 0) + (s2 ? 1 : 0);

      if (cnt === 0) {
        nextTris.push([i0, i1, i2]);
      } else if (cnt === 3) {
        anySplit = true;
        const m0 = getMid(i0, i1);
        const m1 = getMid(i1, i2);
        const m2 = getMid(i2, i0);
        nextTris.push([i0, m0, m2], [m0, i1, m1], [m2, m1, i2], [m0, m1, m2]);
      } else if (cnt === 2) {
        anySplit = true;
        // Rotate so the single UNSPLIT edge is (b, c)
        let r0 = i0;
        let r1 = i1;
        let r2 = i2;
        if (!s0) { r0 = i2; r1 = i0; r2 = i1; }
        else if (!s2) { r0 = i1; r1 = i2; r2 = i0; }
        const m0 = getMid(r0, r1);
        const m2 = getMid(r2, r0);
        nextTris.push([r0, m0, m2], [m0, r1, r2], [m0, r2, m2]);
      } else {
        anySplit = true;
        // Rotate so the single SPLIT edge is (a, b)
        let r0 = i0;
        let r1 = i1;
        let r2 = i2;
        if (s1) { r0 = i1; r1 = i2; r2 = i0; }
        else if (s2) { r0 = i2; r1 = i0; r2 = i1; }
        const m0 = getMid(r0, r1);
        nextTris.push([r0, m0, r2], [m0, r1, r2]);
      }
    }

    tris = nextTris;
    if (!anySplit) break;
  }

  // Enforce CCW viewed from +Y and skip degenerate triangles (< 0.01 m²)
  const cleanTris: Array<[number, number, number]> = [];
  for (const [i0, i1, i2] of tris) {
    const a = vertices[i0];
    const b = vertices[i1];
    const c = vertices[i2];
    // Y component of cross(b-a, c-a) in XZ plane = (bz-az)*(cx-ax) - (bx-ax)*(cz-az)
    const crossY = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
    if (Math.abs(crossY) < 0.02) continue; // 2 * area < 0.02 -> area < 0.01 m²
    if (crossY > 0) cleanTris.push([i0, i1, i2]);
    else cleanTris.push([i0, i2, i1]);
  }

  return { triangles: cleanTris, vertices };
}
