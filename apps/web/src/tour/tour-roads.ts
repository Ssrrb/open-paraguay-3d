/**
 * Pure DOM-free, zero-Three.js hierarchical road network generator:
 * mitered ribbons, cross-slope curb skirts, intersection aprons, end-caps,
 * real stepped staircases, cycleways, and oriented zebra crosswalks.
 * Uses only erasable TypeScript syntax so Node v24 `--test` runs it directly.
 */

export type RoadTerrainGrid = {
  n: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  heights: number[];
};

export type RoadNetworkInput = {
  id: string;
  pts: Array<[number, number]>;
  kind: string;
  w: number;
  surf?: string;
  lanes?: number;
  name?: string;
};

export type RoadBucketArrays = {
  pos: Float32Array;
  nrm: Float32Array;
  uv: Float32Array;
};

export type RoadSurfaceBucket =
  | "asphaltLane"
  | "asphaltPlain"
  | "cobble"
  | "cycleway"
  | "earth"
  | "steps";

export type RoadLayer = {
  yOff: number;
  hasSidewalk: boolean;
  sidewalkPad: number;
  vehicular: boolean;
  marked: boolean;
  surface: RoadSurfaceBucket;
};

export type VehicularSeg = {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  halfW: number;
  yOff: number;
  roadId?: string;
  hasSidewalk?: boolean;
  sidewalkPad?: number;
};

export type RoadNetworkResult = {
  asphaltLane: RoadBucketArrays;
  asphaltPlain: RoadBucketArrays;
  cobble: RoadBucketArrays;
  cycleway: RoadBucketArrays;
  earth: RoadBucketArrays;
  sidewalk: RoadBucketArrays;
  curbCap: RoadBucketArrays;
  curbSkirt: RoadBucketArrays;
  tactile: RoadBucketArrays;
  ironDetail: RoadBucketArrays;
  steps: RoadBucketArrays;
  crossings: RoadBucketArrays;
  vehicularSegs: VehicularSeg[];
};

export const CURB_HEIGHT_M = 0.15;
export const CURB_CAP_WIDTH_M = 0.22;
export const SIDEWALK_Y_OFF = 0.37;

const LAYER_BY_KIND: Record<string, RoadLayer> = {
  cycleway: { hasSidewalk: false, marked: false, sidewalkPad: 0, surface: "cycleway", vehicular: false, yOff: 0.288 },
  footway: { hasSidewalk: false, marked: false, sidewalkPad: 0, surface: "cobble", vehicular: false, yOff: 0.34 },
  living_street: { hasSidewalk: true, marked: false, sidewalkPad: 1.7, surface: "asphaltPlain", vehicular: true, yOff: 0.22 },
  path: { hasSidewalk: false, marked: false, sidewalkPad: 0, surface: "cobble", vehicular: false, yOff: 0.31 },
  pedestrian: { hasSidewalk: false, marked: false, sidewalkPad: 0, surface: "cobble", vehicular: false, yOff: 0.36 },
  primary: { hasSidewalk: true, marked: true, sidewalkPad: 2.2, surface: "asphaltLane", vehicular: true, yOff: 0.255 },
  residential: { hasSidewalk: true, marked: false, sidewalkPad: 1.9, surface: "asphaltPlain", vehicular: true, yOff: 0.22 },
  secondary: { hasSidewalk: true, marked: false, sidewalkPad: 2.0, surface: "asphaltPlain", vehicular: true, yOff: 0.245 },
  service: { hasSidewalk: false, marked: false, sidewalkPad: 0, surface: "asphaltPlain", vehicular: true, yOff: 0.20 },
  steps: { hasSidewalk: false, marked: false, sidewalkPad: 0, surface: "steps", vehicular: false, yOff: 0.36 },
  tertiary: { hasSidewalk: true, marked: false, sidewalkPad: 1.9, surface: "asphaltPlain", vehicular: true, yOff: 0.235 },
  trunk: { hasSidewalk: false, marked: true, sidewalkPad: 0, surface: "asphaltLane", vehicular: true, yOff: 0.27 },
  unclassified: { hasSidewalk: true, marked: false, sidewalkPad: 1.7, surface: "asphaltPlain", vehicular: true, yOff: 0.22 },
};

const DEFAULT_LAYER: RoadLayer = LAYER_BY_KIND.residential;

export function getRoadLayer(kind: string): RoadLayer {
  return LAYER_BY_KIND[kind] ?? DEFAULT_LAYER;
}

type MutableBucket = {
  pos: number[];
  nrm: number[];
  uv: number[];
};

function makeBucket(): MutableBucket {
  return { nrm: [], pos: [], uv: [] };
}

function finalizeBucket(b: MutableBucket): RoadBucketArrays {
  return {
    nrm: new Float32Array(b.nrm),
    pos: new Float32Array(b.pos),
    uv: new Float32Array(b.uv),
  };
}

function sampleDemLocal(dem: RoadTerrainGrid, x: number, z: number): number {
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

function pushTri(
  bucket: MutableBucket,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  au: number, av: number,
  bu: number, bv: number,
  cu: number, cv: number,
  forceUpY = false
) {
  let x1 = bx, y1 = by, z1 = bz, u1 = bu, v1 = bv;
  let x2 = cx, y2 = cy, z2 = cz, u2 = cu, v2 = cv;
  const abx = x1 - ax, aby = y1 - ay, abz = z1 - az;
  const acx = x2 - ax, acy = y2 - ay, acz = z2 - az;
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return;
  if (forceUpY && ny < 0) {
    const tx = x1, ty = y1, tz = z1, tu = u1, tv = v1;
    x1 = x2; y1 = y2; z1 = z2; u1 = u2; v1 = v2;
    x2 = tx; y2 = ty; z2 = tz; u2 = tu; v2 = tv;
    nx = -nx; ny = -ny; nz = -nz;
  }
  nx /= len; ny /= len; nz /= len;
  bucket.pos.push(ax, ay, az, x1, y1, z1, x2, y2, z2);
  bucket.nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  bucket.uv.push(au, av, u1, v1, u2, v2);
}

function pushSkirtQuad(
  bucket: MutableBucket,
  ax: number, ayTop: number, ayBot: number, az: number,
  bx: number, byTop: number, byBot: number, bz: number,
  dist0: number, dist1: number,
  outNx: number, outNz: number,
  uScaleM = 4.0,
  vScaleM = 2.2
) {
  const segL = Math.hypot(bx - ax, bz - az);
  if (segL < 0.05) return;
  const h0 = ayTop - ayBot;
  const h1 = byTop - byBot;
  if (h0 < 0.02 && h1 < 0.02) return;
  const u0 = dist0 / uScaleM;
  const u1 = dist1 / uScaleM;
  const v0 = Math.max(0.05, h0 / vScaleM);
  const v1 = Math.max(0.05, h1 / vScaleM);

  // Check outward winding relative to (outNx, outNz)
  const dx = bx - ax;
  const dz = bz - az;
  // Normal of (topA, topB, botB) is (dx, dy, dz) x (0, -h1, 0) = (dz*h1, 0, -dx*h1)
  const testDot = dz * outNx - dx * outNz;
  if (testDot >= 0) {
    pushTri(bucket, ax, ayTop, az, bx, byTop, bz, bx, byBot, bz, u0, v0, u1, v1, u1, 0, false);
    pushTri(bucket, ax, ayTop, az, bx, byBot, bz, ax, ayBot, az, u0, v0, u1, 0, u0, 0, false);
  } else {
    pushTri(bucket, bx, byTop, bz, ax, ayTop, az, ax, ayBot, az, u1, v1, u0, v0, u0, 0, false);
    pushTri(bucket, bx, byTop, bz, ax, ayBot, az, bx, byBot, bz, u1, v1, u0, 0, u1, 0, false);
  }
}

function subdividePolyline(pts: Array<[number, number]>, maxSegLen = 5.0): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (out.length === 0) {
      out.push([p[0], p[1]]);
      continue;
    }
    const prev = out[out.length - 1];
    const segLen = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    if (segLen < 0.15) continue;
    const steps = Math.max(1, Math.ceil(segLen / maxSegLen));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      out.push([prev[0] + (p[0] - prev[0]) * t, prev[1] + (p[1] - prev[1]) * t]);
    }
  }
  return out;
}

type RibbonOpts = {
  pts: Array<[number, number]>;
  halfW: number;
  yOff: number;
  unitU: boolean;
  emitSkirt: boolean;
  target: MutableBucket;
  skirtBucket: MutableBucket;
  matchCrossSlope?: boolean;
};

function emitMiteredRibbon(dem: RoadTerrainGrid, opts: RibbonOpts) {
  const { pts, halfW, yOff, unitU, emitSkirt, target, skirtBucket, matchCrossSlope = false } = opts;
  const n = pts.length;
  if (n < 2) return;

  const miterLimit = 1.8;
  const leftX = new Float64Array(n);
  const leftZ = new Float64Array(n);
  const rightX = new Float64Array(n);
  const rightZ = new Float64Array(n);
  const topLY = new Float64Array(n);
  const topRY = new Float64Array(n);
  const rawLY = new Float64Array(n);
  const rawRY = new Float64Array(n);
  const distAcc = new Float64Array(n);
  const outNX = new Float64Array(n);
  const outNZ = new Float64Array(n);

  for (let i = 1; i < n; i++) {
    distAcc[i] = distAcc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }

  type CornerBevel = {
    ix: number;
    outerLeft: boolean;
    x0: number;
    z0: number;
    x1: number;
    z1: number;
    y0: number;
    y1: number;
    v: number;
  };
  const bevels: CornerBevel[] = [];

  for (let i = 0; i < n; i++) {
    const [cx, cz] = pts[i];
    let n0x = 0, n0z = 0, n1x = 0, n1z = 0;
    let has0 = false, has1 = false;

    if (i > 0) {
      const dx = cx - pts[i - 1][0];
      const dz = cz - pts[i - 1][1];
      const L = Math.hypot(dx, dz) || 1;
      n0x = -dz / L;
      n0z = dx / L;
      has0 = true;
    }
    if (i < n - 1) {
      const dx = pts[i + 1][0] - cx;
      const dz = pts[i + 1][1] - cz;
      const L = Math.hypot(dx, dz) || 1;
      n1x = -dz / L;
      n1z = dx / L;
      has1 = true;
    }

    let mx = 0, mz = 0, scale = 1.0;
    if (has0 && !has1) {
      mx = n0x; mz = n0z;
    } else if (!has0 && has1) {
      mx = n1x; mz = n1z;
    } else {
      const bx = n0x + n1x;
      const bz = n0z + n1z;
      const bLen = Math.hypot(bx, bz);
      if (bLen < 1e-4) {
        mx = n0x; mz = n0z;
      } else {
        mx = bx / bLen;
        mz = bz / bLen;
        const dot = Math.abs(n0x * mx + n0z * mz);
        const turnCos = Math.max(-1, Math.min(1, n0x * n1x + n0z * n1z));
        const turnAngle = Math.acos(turnCos);
        if (dot < 0.05 || 1 / dot > miterLimit) {
          scale = miterLimit;
          if (turnAngle > (65 * Math.PI) / 180) {
            // Left turn? cross((prev dir), (next dir)) in XZ: prevDir=(n0z,-n0x), nextDir=(n1z,-n1x)
            const crossY = n0x * n1z - n0z * n1x;
            const outerLeft = crossY > 0;
            const sign = outerLeft ? 1 : -1;
            const centerY = sampleDemLocal(dem, cx, cz);
            const p0x = cx + sign * n0x * halfW;
            const p0z = cz + sign * n0z * halfW;
            const p1x = cx + sign * n1x * halfW;
            const p1z = cz + sign * n1z * halfW;
            bevels.push({
              ix: i,
              outerLeft,
              v: distAcc[i] / 8.0,
              x0: p0x,
              x1: p1x,
              y0: Math.max(centerY * 0.7 + sampleDemLocal(dem, p0x, p0z) * 0.3, centerY - 0.18) + yOff,
              y1: Math.max(centerY * 0.7 + sampleDemLocal(dem, p1x, p1z) * 0.3, centerY - 0.18) + yOff,
              z0: p0z,
              z1: p1z,
            });
          }
        } else {
          scale = 1 / dot;
        }
      }
    }

    const ox = mx * halfW * scale;
    const oz = mz * halfW * scale;
    leftX[i] = cx + ox;
    leftZ[i] = cz + oz;
    rightX[i] = cx - ox;
    rightZ[i] = cz - oz;
    outNX[i] = mx;
    outNZ[i] = mz;

    const cY = sampleDemLocal(dem, cx, cz);
    const lY = sampleDemLocal(dem, leftX[i], leftZ[i]);
    const rY = sampleDemLocal(dem, rightX[i], rightZ[i]);
    rawLY[i] = lY;
    rawRY[i] = rY;
    if (matchCrossSlope) {
      // Sample outward along the road cross-section so parallel cycleways (e.g. Ciclovía Palma)
      // never dip beneath an adjacent road centerline on a cross-slope.
      const pPosY = sampleDemLocal(dem, cx + mx * 2.6, cz + mz * 2.6);
      const pNegY = sampleDemLocal(dem, cx - mx * 2.6, cz - mz * 2.6);
      const refY = Math.max(cY, lY, rY, (pPosY + pNegY) * 0.5, pPosY - 0.04, pNegY - 0.04);
      topLY[i] = refY + yOff;
      topRY[i] = refY + yOff;
    } else {
      // Always clear the highest terrain sample between centerline and edge so convex hill crests never poke through asphalt
      topLY[i] = Math.max(cY, cY * 0.65 + lY * 0.35, cY - 0.08) + yOff;
      topRY[i] = Math.max(cY, cY * 0.65 + rY * 0.35, cY - 0.08) + yOff;
    }
  }

  const uMax = unitU ? 1.0 : (halfW * 2.0) / 6.0;
  for (let i = 0; i < n - 1; i++) {
    const v0 = distAcc[i] / 8.0;
    const v1 = distAcc[i + 1] / 8.0;

    pushTri(
      target,
      leftX[i], topLY[i], leftZ[i],
      leftX[i + 1], topLY[i + 1], leftZ[i + 1],
      rightX[i], topRY[i], rightZ[i],
      0, v0, 0, v1, uMax, v0,
      true
    );
    pushTri(
      target,
      rightX[i], topRY[i], rightZ[i],
      leftX[i + 1], topLY[i + 1], leftZ[i + 1],
      rightX[i + 1], topRY[i + 1], rightZ[i + 1],
      uMax, v0, 0, v1, uMax, v1,
      true
    );

    if (emitSkirt) {
      const lDrop = topLY[i] - rawLY[i] > 0.06 || topLY[i + 1] - rawLY[i + 1] > 0.06;
      if (lDrop) {
        const bot0 = Math.max(topLY[i] - 4.5, Math.min(rawLY[i], rawRY[i]) - 0.65);
        const bot1 = Math.max(topLY[i + 1] - 4.5, Math.min(rawLY[i + 1], rawRY[i + 1]) - 0.65);
        pushSkirtQuad(
          skirtBucket,
          leftX[i], topLY[i], bot0, leftZ[i],
          leftX[i + 1], topLY[i + 1], bot1, leftZ[i + 1],
          distAcc[i], distAcc[i + 1],
          outNX[i], outNZ[i]
        );
      }
      const rDrop = topRY[i] - rawRY[i] > 0.06 || topRY[i + 1] - rawRY[i + 1] > 0.06;
      if (rDrop) {
        const bot0 = Math.max(topRY[i] - 4.5, Math.min(rawLY[i], rawRY[i]) - 0.65);
        const bot1 = Math.max(topRY[i + 1] - 4.5, Math.min(rawLY[i + 1], rawRY[i + 1]) - 0.65);
        pushSkirtQuad(
          skirtBucket,
          rightX[i], topRY[i], bot0, rightZ[i],
          rightX[i + 1], topRY[i + 1], bot1, rightZ[i + 1],
          distAcc[i], distAcc[i + 1],
          -outNX[i], -outNZ[i]
        );
      }
    }
  }

  for (const bv of bevels) {
    const [cx, cz] = pts[bv.ix];
    const cy = sampleDemLocal(dem, cx, cz) + yOff;
    const uEdge = bv.outerLeft ? 0 : uMax;
    pushTri(
      target,
      cx, cy, cz,
      bv.x0, bv.y0, bv.z0,
      bv.x1, bv.y1, bv.z1,
      uMax * 0.5, bv.v, uEdge, bv.v, uEdge, bv.v,
      true
    );
  }
}

function emitApronDisc(
  dem: RoadTerrainGrid,
  bucket: MutableBucket,
  cx: number,
  cz: number,
  radius: number,
  yOff: number,
  segments = 12
) {
  const cy = sampleDemLocal(dem, cx, cz) + yOff;
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * radius;
    const z0 = cz + Math.sin(a0) * radius;
    const x1 = cx + Math.cos(a1) * radius;
    const z1 = cz + Math.sin(a1) * radius;
    const y0 = sampleDemLocal(dem, x0, z0) + yOff;
    const y1 = sampleDemLocal(dem, x1, z1) + yOff;
    pushTri(
      bucket,
      cx, cy, cz,
      x0, y0, z0,
      x1, y1, z1,
      cx / 6.0, cz / 6.0, x0 / 6.0, z0 / 6.0, x1 / 6.0, z1 / 6.0,
      true
    );
  }
}

function emitEndCap(
  dem: RoadTerrainGrid,
  bucket: MutableBucket,
  cx: number,
  cz: number,
  dirX: number,
  dirZ: number,
  radius: number,
  yOff: number,
  segments = 8
) {
  const cy = sampleDemLocal(dem, cx, cz) + yOff;
  const baseAng = Math.atan2(dirZ, dirX);
  for (let i = 0; i < segments; i++) {
    const a0 = baseAng - Math.PI * 0.5 + (i / segments) * Math.PI;
    const a1 = baseAng - Math.PI * 0.5 + ((i + 1) / segments) * Math.PI;
    const x0 = cx + Math.cos(a0) * radius;
    const z0 = cz + Math.sin(a0) * radius;
    const x1 = cx + Math.cos(a1) * radius;
    const z1 = cz + Math.sin(a1) * radius;
    const y0 = sampleDemLocal(dem, x0, z0) + yOff;
    const y1 = sampleDemLocal(dem, x1, z1) + yOff;
    pushTri(
      bucket,
      cx, cy, cz,
      x0, y0, z0,
      x1, y1, z1,
      cx / 6.0, cz / 6.0, x0 / 6.0, z0 / 6.0, x1 / 6.0, z1 / 6.0,
      true
    );
  }
}

function emitStaircase(
  dem: RoadTerrainGrid,
  stepsBucket: MutableBucket,
  skirtBucket: MutableBucket,
  pts: Array<[number, number]>,
  halfW: number
) {
  if (pts.length < 2) return;
  const pStart = pts[0];
  const pEnd = pts[pts.length - 1];
  const yStart = sampleDemLocal(dem, pStart[0], pStart[1]) + 0.16;
  const yEnd = sampleDemLocal(dem, pEnd[0], pEnd[1]) + 0.16;
  const dyTotal = yEnd - yStart;

  // Cumulative horizontal length along steps polyline
  const cumLen = [0];
  for (let i = 1; i < pts.length; i++) {
    cumLen.push(cumLen[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const totalLen = cumLen[cumLen.length - 1];
  if (totalLen < 0.4) return;

  const sampleAt = (s: number): [number, number, number, number] => {
    const clamped = Math.max(0, Math.min(totalLen, s));
    for (let i = 0; i < pts.length - 1; i++) {
      if (clamped <= cumLen[i + 1] || i === pts.length - 2) {
        const segL = Math.max(1e-5, cumLen[i + 1] - cumLen[i]);
        const t = (clamped - cumLen[i]) / segL;
        const dx = (pts[i + 1][0] - pts[i][0]) / segL;
        const dz = (pts[i + 1][1] - pts[i][1]) / segL;
        return [
          pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
          pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
          dx,
          dz,
        ];
      }
    }
    return [pEnd[0], pEnd[1], 1, 0];
  };

  let stepCount = 4;
  if (Math.abs(dyTotal) > 0.35) {
    stepCount = Math.max(4, Math.ceil(Math.abs(dyTotal) / 0.18));
    // Keep riser >= 0.14 m when total rise allows
    if (Math.abs(dyTotal) / stepCount < 0.14) {
      stepCount = Math.max(4, Math.floor(Math.abs(dyTotal) / 0.14));
    }
  } else {
    stepCount = Math.max(4, Math.ceil(totalLen / 1.1));
  }

  const cheekW = 0.22;
  const ds = totalLen / stepCount;
  const dyStep = dyTotal / stepCount;

  for (let i = 0; i < stepCount; i++) {
    const s0 = i * ds;
    const s1 = (i + 1) * ds;
    const [x0, z0, tx0, tz0] = sampleAt(s0);
    const [x1, z1, tx1, tz1] = sampleAt(s1);
    const n0x = -tz0, n0z = tx0;
    const n1x = -tz1, n1z = tx1;

    const yPrev = yStart + dyStep * i;
    const yTread = yStart + dyStep * (i + 1);
    const topY = Math.max(yPrev, yTread);
    const lowY = Math.min(yPrev, yTread);

    const l0x = x0 + n0x * halfW, l0z = z0 + n0z * halfW;
    const r0x = x0 - n0x * halfW, r0z = z0 - n0z * halfW;
    const l1x = x1 + n1x * halfW, l1z = z1 + n1z * halfW;
    const r1x = x1 - n1x * halfW, r1z = z1 - n1z * halfW;

    // Horizontal tread (guaranteed level Y!)
    pushTri(stepsBucket, l0x, topY, l0z, l1x, topY, l1z, r0x, topY, r0z, 0, i * 0.25, 0, (i + 1) * 0.25, halfW / 2, i * 0.25, true);
    pushTri(stepsBucket, r0x, topY, r0z, l1x, topY, l1z, r1x, topY, r1z, halfW / 2, i * 0.25, 0, (i + 1) * 0.25, halfW / 2, (i + 1) * 0.25, true);

    // Vertical riser facing downhill
    if (Math.abs(dyStep) > 0.02) {
      if (dyStep > 0) {
        pushSkirtQuad(stepsBucket, l0x, topY, lowY, l0z, r0x, topY, lowY, r0z, 0, halfW * 2, -tx0, -tz0);
      } else {
        pushSkirtQuad(stepsBucket, l1x, topY, lowY, l1z, r1x, topY, lowY, r1z, 0, halfW * 2, tx1, tz1);
      }
    }

    // Twin stone cheek walls extending 0.5 m into terrain
    const g0L = sampleDemLocal(dem, l0x, l0z) - 0.5;
    const g1L = sampleDemLocal(dem, l1x, l1z) - 0.5;
    const g0R = sampleDemLocal(dem, r0x, r0z) - 0.5;
    const g1R = sampleDemLocal(dem, r1x, r1z) - 0.5;
    const cwTop = topY + 0.25;

    // Left cheek outer, inner, top
    const lo0x = l0x + n0x * cheekW, lo0z = l0z + n0z * cheekW;
    const lo1x = l1x + n1x * cheekW, lo1z = l1z + n1z * cheekW;
    pushSkirtQuad(skirtBucket, lo0x, cwTop, g0L, lo0z, lo1x, cwTop, g1L, lo1z, s0, s1, n0x, n0z);
    pushSkirtQuad(skirtBucket, l0x, cwTop, lowY - 0.1, l0z, l1x, cwTop, lowY - 0.1, l1z, s0, s1, -n0x, -n0z);
    pushTri(skirtBucket, lo0x, cwTop, lo0z, lo1x, cwTop, lo1z, l0x, cwTop, l0z, 0, s0 / 4, 0, s1 / 4, 0.2, s0 / 4, true);
    pushTri(skirtBucket, l0x, cwTop, l0z, lo1x, cwTop, lo1z, l1x, cwTop, l1z, 0.2, s0 / 4, 0, s1 / 4, 0.2, s1 / 4, true);

    // Right cheek outer, inner, top
    const ro0x = r0x - n0x * cheekW, ro0z = r0z - n0z * cheekW;
    const ro1x = r1x - n1x * cheekW, ro1z = r1z - n1z * cheekW;
    pushSkirtQuad(skirtBucket, ro0x, cwTop, g0R, ro0z, ro1x, cwTop, g1R, ro1z, s0, s1, -n0x, -n0z);
    pushSkirtQuad(skirtBucket, r0x, cwTop, lowY - 0.1, r0z, r1x, cwTop, lowY - 0.1, r1z, s0, s1, n0x, n0z);
    pushTri(skirtBucket, ro0x, cwTop, ro0z, ro1x, cwTop, ro1z, r0x, cwTop, r0z, 0, s0 / 4, 0, s1 / 4, 0.2, s0 / 4, true);
    pushTri(skirtBucket, r0x, cwTop, r0z, ro1x, cwTop, ro1z, r1x, cwTop, r1z, 0.2, s0 / 4, 0, s1 / 4, 0.2, s1 / 4, true);
  }
}

function pointToSegClosest(
  px: number,
  pz: number,
  s: VehicularSeg
): { dist: number; sx: number; sz: number } {
  const dx = s.x1 - s.x0;
  const dz = s.z1 - s.z0;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-8) return { dist: Math.hypot(px - s.x0, pz - s.z0), sx: s.x0, sz: s.z0 };
  const t = Math.max(0, Math.min(1, ((px - s.x0) * dx + (pz - s.z0) * dz) / l2));
  const sx = s.x0 + dx * t;
  const sz = s.z0 + dz * t;
  return { dist: Math.hypot(px - sx, pz - sz), sx, sz };
}

/**
 * Snaps each crossing to the nearest vehicular road segment within 14 m (fallback 18 m, else skip)
 * and emits 5 crisp white rectangular zebra stripes oriented along the road tangent.
 */
function buildZebraCrossingsInternal(
  crossings: Array<[number, number]>,
  vehicularSegs: VehicularSeg[],
  dem: RoadTerrainGrid
): { bucket: RoadBucketArrays; snapped: Array<[number, number]> } {
  const bucket = makeBucket();
  const snapped: Array<[number, number]> = [];
  if (crossings.length === 0 || vehicularSegs.length === 0) {
    return { bucket: finalizeBucket(bucket), snapped };
  }

  for (const [cx, cz] of crossings) {
    let best: VehicularSeg | null = null;
    let bestDist = 18.0;
    let snapX = cx;
    let snapZ = cz;
    for (const seg of vehicularSegs) {
      if (
        cx < Math.min(seg.x0, seg.x1) - 18 ||
        cx > Math.max(seg.x0, seg.x1) + 18 ||
        cz < Math.min(seg.z0, seg.z1) - 18 ||
        cz > Math.max(seg.z0, seg.z1) + 18
      ) {
        continue;
      }
      const res = pointToSegClosest(cx, cz, seg);
      if (res.dist < bestDist) {
        bestDist = res.dist;
        best = seg;
        snapX = res.sx;
        snapZ = res.sz;
      }
    }
    if (!best) continue;
    snapped.push([snapX, snapZ]);

    const dx = best.x1 - best.x0;
    const dz = best.z1 - best.z0;
    const L = Math.hypot(dx, dz) || 1;
    const tx = dx / L;
    const tz = dz / L;
    const nx = -tz;
    const nz = tx;

    const stripeCount = 5;
    const maxSpan = Math.min(4.05, Math.max(2.0, best.halfW * 1.75));
    const scaleAcross = maxSpan / 4.05;
    const stripeW = 0.45 * scaleAcross;
    const pitch = 0.9 * scaleAcross; // stripeW + 0.45 gap
    const halfStripeLen = Math.min(4.2, best.halfW * 1.65) * 0.5;
    // Always draw zebra stripes cleanly above both asphalt aprons and flush cycleways
    const yOff = Math.max(best.yOff, getRoadLayer("cycleway").yOff) + 0.024;

    for (let k = 0; k < stripeCount; k++) {
      const offsetAcross = (k - 2) * pitch;
      const mx = snapX + nx * offsetAcross;
      const mz = snapZ + nz * offsetAcross;
      const hw = stripeW * 0.5;

      const ax = mx - tx * halfStripeLen - nx * hw;
      const az = mz - tz * halfStripeLen - nz * hw;
      const bx = mx + tx * halfStripeLen - nx * hw;
      const bz = mz + tz * halfStripeLen - nz * hw;
      const cx0 = mx + tx * halfStripeLen + nx * hw;
      const cz0 = mz + tz * halfStripeLen + nz * hw;
      const dx0 = mx - tx * halfStripeLen + nx * hw;
      const dz0 = mz - tz * halfStripeLen + nz * hw;

      const ay = sampleDemLocal(dem, ax, az) + yOff;
      const by = sampleDemLocal(dem, bx, bz) + yOff;
      const cy0 = sampleDemLocal(dem, cx0, cz0) + yOff;
      const dy0 = sampleDemLocal(dem, dx0, dz0) + yOff;

      pushTri(bucket, ax, ay, az, bx, by, bz, cx0, cy0, cz0, 0, 0, 1, 0, 1, 1, true);
      pushTri(bucket, ax, ay, az, cx0, cy0, cz0, dx0, dy0, dz0, 0, 0, 1, 1, 0, 1, true);
    }
  }

  return { bucket: finalizeBucket(bucket), snapped };
}

export function buildZebraCrossings(
  crossings: Array<[number, number]>,
  vehicularSegs: VehicularSeg[],
  dem: RoadTerrainGrid
): RoadBucketArrays {
  return buildZebraCrossingsInternal(crossings, vehicularSegs, dem).bucket;
}

type SidewalkRun = {
  roadId: string;
  pts: Array<[number, number]>;
  halfW: number;
  yOff: number;
  sidewalkPad: number;
};

function emitManholeDisc(
  dem: RoadTerrainGrid,
  bucket: MutableBucket,
  cx: number,
  cz: number,
  yOff: number,
  radius = 0.38,
  segments = 10
) {
  const cy = sampleDemLocal(dem, cx, cz) + yOff;
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * radius;
    const z0 = cz + Math.sin(a0) * radius;
    const x1 = cx + Math.cos(a1) * radius;
    const z1 = cz + Math.sin(a1) * radius;
    pushTri(
      bucket,
      cx, cy, cz,
      x0, cy, z0,
      x1, cy, z1,
      0.5, 0.5,
      0.5 + Math.cos(a0) * 0.45, 0.5 + Math.sin(a0) * 0.45,
      0.5 + Math.cos(a1) * 0.45, 0.5 + Math.sin(a1) * 0.45,
      true
    );
  }
}

function emitStormDrainGrate(
  dem: RoadTerrainGrid,
  bucket: MutableBucket,
  cx: number,
  cz: number,
  tx: number,
  tz: number,
  nx: number,
  nz: number,
  yOff: number
) {
  // 0.55 m across road x 0.85 m along curb
  const hwAcross = 0.275;
  const hwAlong = 0.425;
  const y = sampleDemLocal(dem, cx, cz) + yOff;
  const ax = cx - tx * hwAlong - nx * hwAcross;
  const az = cz - tz * hwAlong - nz * hwAcross;
  const bx = cx + tx * hwAlong - nx * hwAcross;
  const bz = cz + tz * hwAlong - nz * hwAcross;
  const cx0 = cx + tx * hwAlong + nx * hwAcross;
  const cz0 = cz + tz * hwAlong + nz * hwAcross;
  const dx0 = cx - tx * hwAlong + nx * hwAcross;
  const dz0 = cz - tz * hwAlong + nz * hwAcross;
  pushTri(bucket, ax, y, az, bx, y, bz, cx0, y, cz0, 0, 0, 1, 0, 1, 1, true);
  pushTri(bucket, ax, y, az, cx0, y, cz0, dx0, y, dz0, 0, 0, 1, 1, 0, 1, true);
}

function emitRaisedSidewalksAndDrains(
  dem: RoadTerrainGrid,
  swRuns: SidewalkRun[],
  segGrid: Map<string, VehicularSeg[]>,
  segCell: number,
  snappedCrossings: Array<[number, number]>,
  isInsideBuilding: (x: number, z: number) => boolean,
  buckets: {
    sidewalk: MutableBucket;
    curbCap: MutableBucket;
    curbSkirt: MutableBucket;
    tactile: MutableBucket;
    ironDetail: MutableBucket;
  }
) {
  const isBlockedByOtherRoad = (px: number, pz: number, selfRoadId: string, padM: number): boolean => {
    const gx = Math.floor(px / segCell);
    const gz = Math.floor(pz / segCell);
    const near = segGrid.get(`${gx}_${gz}`);
    if (!near) return false;
    for (const other of near) {
      if (other.roadId === selfRoadId) continue;
      if (pointToSegClosest(px, pz, other).dist <= other.halfW + padM) {
        return true;
      }
    }
    return false;
  };

  // Spatial hash for snapped zebra crossings (cell = 10 m) for fast ramp/tactile lookup
  const crossCell = 10;
  const crossGrid = new Map<string, Array<[number, number]>>();
  for (const sc of snappedCrossings) {
    const key = `${Math.floor(sc[0] / crossCell)}_${Math.floor(sc[1] / crossCell)}`;
    const list = crossGrid.get(key);
    if (list) list.push(sc);
    else crossGrid.set(key, [sc]);
  }
  const hasNearbyCrossing = (px: number, pz: number, radius = 2.4): boolean => {
    const gx = Math.floor(px / crossCell);
    const gz = Math.floor(pz / crossCell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const list = crossGrid.get(`${ix}_${iz}`);
        if (!list) continue;
        for (const [cx, cz] of list) {
          if (Math.hypot(cx - px, cz - pz) <= radius) return true;
        }
      }
    }
    return false;
  };

  const miterLimit = 1.8;
  const rampLenMax = 1.6;
  const tactileWidth = 0.45;
  const drainSpacing = 38.0;

  for (const rawRun of swRuns) {
    const pts = subdividePolyline(rawRun.pts, 2.5);
    const { halfW, yOff, sidewalkPad, roadId } = rawRun;
    const n = pts.length;
    if (n < 2) continue;
    const capOuterDist = halfW + CURB_CAP_WIDTH_M;
    const swOuterDist = Math.max(capOuterDist + 0.35, halfW + sidewalkPad);
    const deckWidthM = swOuterDist - capOuterDist;

    const mxArr = new Float64Array(n);
    const mzArr = new Float64Array(n);
    const scArr = new Float64Array(n);
    const distAcc = new Float64Array(n);
    const cYArr = new Float64Array(n);

    for (let i = 1; i < n; i++) {
      distAcc[i] = distAcc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }

    for (let i = 0; i < n; i++) {
      const [cx, cz] = pts[i];
      cYArr[i] = sampleDemLocal(dem, cx, cz);
      let n0x = 0, n0z = 0, n1x = 0, n1z = 0;
      let has0 = false, has1 = false;
      if (i > 0) {
        const dx = cx - pts[i - 1][0];
        const dz = cz - pts[i - 1][1];
        const L = Math.hypot(dx, dz) || 1;
        n0x = -dz / L;
        n0z = dx / L;
        has0 = true;
      }
      if (i < n - 1) {
        const dx = pts[i + 1][0] - cx;
        const dz = pts[i + 1][1] - cz;
        const L = Math.hypot(dx, dz) || 1;
        n1x = -dz / L;
        n1z = dx / L;
        has1 = true;
      }
      let mx = 0, mz = 0, scale = 1.0;
      if (has0 && !has1) {
        mx = n0x; mz = n0z;
      } else if (!has0 && has1) {
        mx = n1x; mz = n1z;
      } else {
        const bx = n0x + n1x;
        const bz = n0z + n1z;
        const bLen = Math.hypot(bx, bz);
        if (bLen < 1e-4) {
          mx = n0x; mz = n0z;
        } else {
          mx = bx / bLen;
          mz = bz / bLen;
          const dot = Math.abs(n0x * mx + n0z * mz);
          scale = dot < 0.05 || 1 / dot > miterLimit ? miterLimit : 1 / dot;
        }
      }
      mxArr[i] = mx;
      mzArr[i] = mz;
      scArr[i] = scale;
    }

    for (const side of [1, -1] as const) {
      const capInX = new Float64Array(n);
      const capInZ = new Float64Array(n);
      const capOutX = new Float64Array(n);
      const capOutZ = new Float64Array(n);
      const swOutX = new Float64Array(n);
      const swOutZ = new Float64Array(n);
      const roadEdgeY = new Float64Array(n);
      const rawOutY = new Float64Array(n);

      const skipBuilding = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const [cx, cz] = pts[i];
        const sx = side * mxArr[i] * scArr[i];
        const sz = side * mzArr[i] * scArr[i];
        capInX[i] = cx + sx * halfW;
        capInZ[i] = cz + sz * halfW;
        capOutX[i] = cx + sx * capOuterDist;
        capOutZ[i] = cz + sz * capOuterDist;

        // Clamp sidewalk outer edge flush to adjacent building facades so sidewalks never stab through walls
        let effOuterDist = swOuterDist;
        if (isInsideBuilding(cx + sx * effOuterDist, cz + sz * effOuterDist)) {
          if (isInsideBuilding(capOutX[i], capOutZ[i])) {
            skipBuilding[i] = 1;
            effOuterDist = capOuterDist;
          } else {
            let lo = capOuterDist;
            let hi = swOuterDist;
            for (let it = 0; it < 5; it++) {
              const mid = (lo + hi) * 0.5;
              if (isInsideBuilding(cx + sx * mid, cz + sz * mid)) hi = mid;
              else lo = mid;
            }
            effOuterDist = Math.max(capOuterDist, lo - 0.06);
          }
        }
        swOutX[i] = cx + sx * effOuterDist;
        swOutZ[i] = cz + sz * effOuterDist;
        const rEdgeDem = sampleDemLocal(dem, capInX[i], capInZ[i]);
        roadEdgeY[i] = Math.max(cYArr[i], cYArr[i] * 0.65 + rEdgeDem * 0.35, cYArr[i] - 0.08) + yOff;
        rawOutY[i] = sampleDemLocal(dem, swOutX[i], swOutZ[i]);
      }

      // 1. Determine which sub-segments are trimmed at cross-street intersections
      const skipSeg = new Uint8Array(n - 1);
      for (let i = 0; i < n - 1; i++) {
        if (skipBuilding[i] && skipBuilding[i + 1]) {
          skipSeg[i] = 1;
          continue;
        }
        const ax = pts[i][0], az = pts[i][1];
        const bx = pts[i + 1][0], bz = pts[i + 1][1];
        const dx = bx - ax, dz = bz - az;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.05) {
          skipSeg[i] = 1;
          continue;
        }
        const snx = side * (-dz / segLen);
        const snz = side * (dx / segLen);
        const midX = 0.5 * (ax + bx) + snx * (halfW + 0.65);
        const midZ = 0.5 * (az + bz) + snz * (halfW + 0.65);
        const p0x = ax + dx * 0.2 + snx * (halfW + 0.25);
        const p0z = az + dz * 0.2 + snz * (halfW + 0.25);
        const p1x = ax + dx * 0.8 + snx * (halfW + 0.25);
        const p1z = az + dz * 0.8 + snz * (halfW + 0.25);
        const pOutMidX = 0.5 * (swOutX[i] + swOutX[i + 1]);
        const pOutMidZ = 0.5 * (swOutZ[i] + swOutZ[i + 1]);
        const cInMidX = 0.5 * (capInX[i] + capInX[i + 1]);
        const cInMidZ = 0.5 * (capInZ[i] + capInZ[i + 1]);
        // Thorough corner + inner-edge + outer-edge clearance check so sidewalks never stab across angled intersections
        if (
          isBlockedByOtherRoad(midX, midZ, roadId, 0.55) ||
          isBlockedByOtherRoad(p0x, p0z, roadId, 0.35) ||
          isBlockedByOtherRoad(p1x, p1z, roadId, 0.35) ||
          isBlockedByOtherRoad(pOutMidX, pOutMidZ, roadId, 0.25) ||
          isBlockedByOtherRoad(swOutX[i], swOutZ[i], roadId, 0.15) ||
          isBlockedByOtherRoad(swOutX[i + 1], swOutZ[i + 1], roadId, 0.15) ||
          isBlockedByOtherRoad(capInX[i], capInZ[i], roadId, 0.22) ||
          isBlockedByOtherRoad(capInX[i + 1], capInZ[i + 1], roadId, 0.22) ||
          isBlockedByOtherRoad(cInMidX, cInMidZ, roadId, 0.28)
        ) {
          skipSeg[i] = 1;
        }
      }

      // Track storm drain emission per side (stagger opposite side by half period)
      let nextDrainDist = side === 1 ? 12.0 : 12.0 + drainSpacing * 0.5;

      for (let i = 0; i < n - 1; i++) {
        if (skipSeg[i]) continue;
        const d0 = distAcc[i];
        const d1 = distAcc[i + 1];
        const segLen = d1 - d0;
        if (segLen < 0.05) continue;

        const rdx = pts[i + 1][0] - pts[i][0];
        const rdz = pts[i + 1][1] - pts[i][1];
        const tx = rdx / segLen;
        const tz = rdz / segLen;
        const segOutNx = -side * mxArr[i];
        const segOutNz = -side * mzArr[i];
        const segSideNx = side * (-tz);
        const segSideNz = side * tx;

        // Check storm drain placement inside street gutter (halfW - 0.36)
        while (nextDrainDist <= d1) {
          if (nextDrainDist >= d0) {
            const t = (nextDrainDist - d0) / segLen;
            const gx = pts[i][0] + rdx * t + segSideNx * Math.max(0.35, halfW - 0.36);
            const gz = pts[i][1] + rdz * t + segSideNz * Math.max(0.35, halfW - 0.36);
            if (!isBlockedByOtherRoad(gx, gz, roadId, 0.5)) {
              emitStormDrainGrate(dem, buckets.ironDetail, gx, gz, tx, tz, segSideNx, segSideNz, yOff + 0.018);
            }
          }
          nextDrainDist += drainSpacing;
        }

        const gapStart = i > 0 && skipSeg[i - 1] === 1;
        const gapEnd = i < n - 2 && skipSeg[i + 1] === 1;
        const midInnerX = 0.5 * (capInX[i] + capInX[i + 1]);
        const midInnerZ = 0.5 * (capInZ[i] + capInZ[i + 1]);
        const crossingNear = hasNearbyCrossing(midInnerX, midInnerZ, 2.4);

        const lerpSlice = (t: number) => ({
          ciX: capInX[i] + (capInX[i + 1] - capInX[i]) * t,
          ciZ: capInZ[i] + (capInZ[i + 1] - capInZ[i]) * t,
          coX: capOutX[i] + (capOutX[i + 1] - capOutX[i]) * t,
          coZ: capOutZ[i] + (capOutZ[i + 1] - capOutZ[i]) * t,
          soX: swOutX[i] + (swOutX[i + 1] - swOutX[i]) * t,
          soZ: swOutZ[i] + (swOutZ[i + 1] - swOutZ[i]) * t,
          rY: roadEdgeY[i] + (roadEdgeY[i + 1] - roadEdgeY[i]) * t,
          rawY: rawOutY[i] + (rawOutY[i + 1] - rawOutY[i]) * t,
          d: d0 + segLen * t,
        });

        const emitSliceQuad = (tA: number, tB: number, hA: number, hB: number) => {
          const A = lerpSlice(tA);
          const B = lerpSlice(tB);
          const topA = A.rY + hA;
          const topB = B.rY + hB;

          // Street-facing vertical granite curb face (pointing toward road centerline)
          pushSkirtQuad(
            buckets.curbSkirt,
            A.ciX, topA, A.rY - 0.05, A.ciZ,
            B.ciX, topB, B.rY - 0.05, B.ciZ,
            A.d, B.d,
            segOutNx, segOutNz,
            1.4, 0.25
          );

          // Granite curb coping cap (CURB_CAP_WIDTH_M wide)
          const uCap0 = A.d / 1.4;
          const uCap1 = B.d / 1.4;
          pushTri(buckets.curbCap, A.ciX, topA, A.ciZ, B.ciX, topB, B.ciZ, B.coX, topB, B.coZ, uCap0, 0, uCap1, 0, uCap1, 1, true);
          pushTri(buckets.curbCap, A.ciX, topA, A.ciZ, B.coX, topB, B.coZ, A.coX, topA, A.coZ, uCap0, 0, uCap1, 1, uCap0, 1, true);

          // Sidewalk baldosa calcárea deck (world-metric UVs: u = across/1.8, v = dist/1.8)
          const uDeckMax = deckWidthM / 1.8;
          const v0 = A.d / 1.8;
          const v1 = B.d / 1.8;
          pushTri(buckets.sidewalk, A.coX, topA, A.coZ, B.coX, topB, B.coZ, B.soX, topB, B.soZ, 0, v0, 0, v1, uDeckMax, v1, true);
          pushTri(buckets.sidewalk, A.coX, topA, A.coZ, B.soX, topB, B.soZ, A.soX, topA, A.soZ, 0, v0, uDeckMax, v1, uDeckMax, v0, true);

          // Outer retaining skirt wherever outer edge exceeds raw DEM + 0.06 m
          if (topA - A.rawY > 0.06 || topB - B.rawY > 0.06) {
            const botA = Math.max(topA - 4.5, Math.min(A.rawY, A.rY - 0.15) - 0.65);
            const botB = Math.max(topB - 4.5, Math.min(B.rawY, B.rY - 0.15) - 0.65);
            pushSkirtQuad(
              buckets.curbSkirt,
              A.soX, topA, botA, A.soZ,
              B.soX, topB, botB, B.soZ,
              A.d, B.d,
              -segOutNx, -segOutNz
            );
          }
        };

        const emitTactileStrip = (tA: number, tB: number, hA: number, hB: number) => {
          const A = lerpSlice(tA);
          const B = lerpSlice(tB);
          const yA = A.rY + hA + 0.008;
          const yB = B.rY + hB + 0.008;
          const uMax = deckWidthM / 0.45;
          const vLen = Math.max(0.5, (B.d - A.d) / 0.45);
          pushTri(buckets.tactile, A.coX, yA, A.coZ, B.coX, yB, B.coZ, B.soX, yB, B.soZ, 0, 0, 0, vLen, uMax, vLen, true);
          pushTri(buckets.tactile, A.coX, yA, A.coZ, B.soX, yB, B.soZ, A.soX, yA, A.soZ, 0, 0, uMax, vLen, uMax, 0, true);
        };

        const rampT = Math.min(0.45, rampLenMax / segLen);
        const tacT = Math.min(0.18, tactileWidth / segLen);
        const rampBotH = 0.015;

        if (gapStart && !gapEnd) {
          emitSliceQuad(0, rampT, rampBotH, CURB_HEIGHT_M);
          emitSliceQuad(rampT, 1, CURB_HEIGHT_M, CURB_HEIGHT_M);
          emitTactileStrip(rampT, Math.min(1, rampT + tacT), CURB_HEIGHT_M, CURB_HEIGHT_M);
        } else if (gapEnd && !gapStart) {
          const rStart = 1 - rampT;
          emitSliceQuad(0, rStart, CURB_HEIGHT_M, CURB_HEIGHT_M);
          emitSliceQuad(rStart, 1, CURB_HEIGHT_M, rampBotH);
          emitTactileStrip(Math.max(0, rStart - tacT), rStart, CURB_HEIGHT_M, CURB_HEIGHT_M);
        } else if (gapStart && gapEnd) {
          emitSliceQuad(0, 0.35, rampBotH, CURB_HEIGHT_M);
          emitSliceQuad(0.35, 0.65, CURB_HEIGHT_M, CURB_HEIGHT_M);
          emitSliceQuad(0.65, 1, CURB_HEIGHT_M, rampBotH);
          emitTactileStrip(0.35, 0.65, CURB_HEIGHT_M, CURB_HEIGHT_M);
        } else {
          emitSliceQuad(0, 1, CURB_HEIGHT_M, CURB_HEIGHT_M);
          if (crossingNear) {
            const tMid = 0.5;
            const halfTac = Math.min(0.25, (tactileWidth * 0.5) / segLen);
            emitTactileStrip(tMid - halfTac, tMid + halfTac, CURB_HEIGHT_M, CURB_HEIGHT_M);
            // Sloped curb-edge crossing apron across the curb cap facing the zebra
            const cA = lerpSlice(Math.max(0, tMid - 0.8 / segLen));
            const cB = lerpSlice(Math.min(1, tMid + 0.8 / segLen));
            pushTri(
              buckets.sidewalk,
              cA.ciX, cA.rY + rampBotH, cA.ciZ,
              cB.ciX, cB.rY + rampBotH, cB.ciZ,
              cB.coX, cB.rY + CURB_HEIGHT_M + 0.004, cB.coZ,
              0, cA.d / 1.8, 0, cB.d / 1.8, 0.2, cB.d / 1.8,
              true
            );
            pushTri(
              buckets.sidewalk,
              cA.ciX, cA.rY + rampBotH, cA.ciZ,
              cB.coX, cB.rY + CURB_HEIGHT_M + 0.004, cB.coZ,
              cA.coX, cA.rY + CURB_HEIGHT_M + 0.004, cA.coZ,
              0, cA.d / 1.8, 0.2, cB.d / 1.8, 0.2, cA.d / 1.8,
              true
            );
          }
        }
      }
    }
  }
}

type EndpointNode = {
  x: number;
  z: number;
  degree: number;
  maxYOff: number;
  maxHalfW: number;
  dirX: number;
  dirZ: number;
  roadIds: Set<string>;
};

export function buildRoadNetworkGeometry(
  roads: RoadNetworkInput[],
  dem: RoadTerrainGrid,
  isInsideBuilding: (x: number, z: number) => boolean = () => false,
  crossings: Array<[number, number]> = [],
  isInsidePark: (x: number, z: number) => boolean = () => false
): RoadNetworkResult {
  const buckets: Record<
    RoadSurfaceBucket | "sidewalk" | "curbCap" | "curbSkirt" | "tactile" | "ironDetail",
    MutableBucket
  > = {
    asphaltLane: makeBucket(),
    asphaltPlain: makeBucket(),
    cobble: makeBucket(),
    curbCap: makeBucket(),
    curbSkirt: makeBucket(),
    cycleway: makeBucket(),
    earth: makeBucket(),
    ironDetail: makeBucket(),
    sidewalk: makeBucket(),
    steps: makeBucket(),
    tactile: makeBucket(),
  };

  const vehicularSegs: VehicularSeg[] = [];
  const sidewalkRuns: SidewalkRun[] = [];
  const deferredFootways: Array<{
    run: Array<[number, number]>;
    halfW: number;
    yOff: number;
    inPark: boolean;
    targetKey: RoadSurfaceBucket;
  }> = [];
  const endpoints: EndpointNode[] = [];
  const endpointGrid = new Map<string, EndpointNode[]>();
  const snapTol = 0.35;
  const gridCell = 2.0;

  const registerEndpoint = (
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    halfW: number,
    yOff: number,
    roadId: string
  ) => {
    const gx = Math.floor(x / gridCell);
    const gz = Math.floor(z / gridCell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const list = endpointGrid.get(`${ix}_${iz}`);
        if (!list) continue;
        for (const node of list) {
          if (Math.hypot(node.x - x, node.z - z) <= snapTol) {
            node.degree += 1;
            node.maxYOff = Math.max(node.maxYOff, yOff);
            node.maxHalfW = Math.max(node.maxHalfW, halfW);
            node.roadIds.add(roadId);
            return;
          }
        }
      }
    }
    const node: EndpointNode = {
      degree: 1,
      dirX,
      dirZ,
      maxHalfW: halfW,
      maxYOff: yOff,
      roadIds: new Set([roadId]),
      x,
      z,
    };
    endpoints.push(node);
    const key = `${gx}_${gz}`;
    const list = endpointGrid.get(key);
    if (list) list.push(node);
    else endpointGrid.set(key, [node]);
  };

  for (const r of roads) {
    if (!r.pts || r.pts.length < 2) continue;
    const layer = getRoadLayer(r.kind);
    const halfW = Math.max(0.8, r.w * 0.5);

    if (r.kind === "steps") {
      emitStaircase(dem, buckets.steps, buckets.curbSkirt, r.pts, halfW);
      continue;
    }

    const isPalmaHeritageEarly = Boolean(r.name && /^palma$/i.test(r.name.trim()));
    const sub = subdividePolyline(r.pts, isPalmaHeritageEarly || r.kind === "cycleway" ? 2.0 : 3.5);
    if (sub.length < 2) continue;

    // Split service/pedestrian/cycleway polylines around building footprints (and suppress unnamed service stubs inside gardens/parks)
    const shouldClipBuildings =
      r.kind === "service" ||
      r.kind === "pedestrian" ||
      r.kind === "footway" ||
      r.kind === "path" ||
      r.kind === "cycleway";
    const suppressParkService = r.kind === "service" && !r.name;
    const isParkPath = r.kind === "footway" || r.kind === "path";
    const runs: Array<{ pts: Array<[number, number]>; inPark: boolean }> = [];
    let current: Array<[number, number]> = [];
    let currentInPark = false;

    for (let i = 0; i < sub.length - 1; i++) {
      const a = sub[i];
      const b = sub[i + 1];
      const mx = (a[0] + b[0]) * 0.5;
      const mz = (a[1] + b[1]) * 0.5;
      if (shouldClipBuildings && isInsideBuilding(mx, mz)) {
        if (current.length >= 2) runs.push({ inPark: currentInPark, pts: current });
        current = [];
        continue;
      }
      const inPark = isInsidePark(mx, mz);
      if (suppressParkService && inPark) {
        if (current.length >= 2) runs.push({ inPark: currentInPark, pts: current });
        current = [];
        continue;
      }
      if (isParkPath && current.length >= 2 && inPark !== currentInPark) {
        current.push(a);
        runs.push({ inPark: currentInPark, pts: current });
        current = [a, b];
        currentInPark = inPark;
        continue;
      }
      if (current.length === 0) {
        current.push(a);
        currentInPark = inPark;
      }
      current.push(b);
    }
    if (current.length >= 2) runs.push({ inPark: currentInPark, pts: current });

    let targetKey: RoadSurfaceBucket = layer.surface;
    const isPalmaHeritage = Boolean(r.name && /^palma$/i.test(r.name.trim()));
    if (r.surf === "unpaved") {
      targetKey = "earth";
    } else if (
      r.kind !== "trunk" &&
      (r.surf === "cobblestone" || r.surf === "paving_stones" || r.surf === "sett" || isPalmaHeritage)
    ) {
      targetKey = "cobble";
    } else if (r.kind === "primary" && r.w < 10.5) {
      targetKey = "asphaltPlain";
    }

    for (const runObj of runs) {
      const run = runObj.pts;
      // Flush narrower stone garden paths inside parks instead of raised cobblestone highways
      const effHalfW = isParkPath && runObj.inPark ? Math.min(halfW, 0.72) : halfW;
      // Keep Calle Palma cobblestone cleanly above residential/tertiary cross-street asphalt aprons (0.228-0.243)
      // while remaining strictly beneath Ciclovía Palma (0.288) and sidewalks (0.37).
      const effYOff =
        isParkPath && runObj.inPark
          ? 0.168
          : isPalmaHeritage
            ? 0.252
            : layer.yOff;
      if (isParkPath) {
        // Defer footway/path connectors until vehicularSegs/segGrid exist so street-crossing
        // connectors (`footway=crossing`) never lay raised cobblestone slabs over zebra stripes.
        deferredFootways.push({
          halfW: effHalfW,
          inPark: runObj.inPark,
          run,
          targetKey,
          yOff: effYOff,
        });
        continue;
      }
      emitMiteredRibbon(dem, {
        emitSkirt: true,
        halfW: effHalfW,
        matchCrossSlope: r.kind === "cycleway",
        pts: run,
        skirtBucket: buckets.curbSkirt,
        target: buckets[targetKey],
        unitU: targetKey === "asphaltLane" || targetKey === "cycleway",
        yOff: effYOff,
      });

      if (layer.hasSidewalk) {
        sidewalkRuns.push({
          halfW,
          pts: run,
          roadId: r.id,
          sidewalkPad: layer.sidewalkPad,
          yOff: layer.yOff,
        });
      }

      if (layer.vehicular) {
        for (let i = 0; i < run.length - 1; i++) {
          vehicularSegs.push({
            halfW,
            hasSidewalk: layer.hasSidewalk,
            roadId: r.id,
            sidewalkPad: layer.sidewalkPad,
            x0: run[i][0],
            x1: run[i + 1][0],
            yOff: layer.yOff,
            z0: run[i][1],
            z1: run[i + 1][1],
          });
        }

        const p0 = run[0];
        const p1 = run[1];
        const l0 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
        registerEndpoint(p0[0], p0[1], (p0[0] - p1[0]) / l0, (p0[1] - p1[1]) / l0, halfW, layer.yOff, r.id);

        const pe = run[run.length - 1];
        const pp = run[run.length - 2];
        const le = Math.hypot(pe[0] - pp[0], pe[1] - pp[1]) || 1;
        registerEndpoint(pe[0], pe[1], (pe[0] - pp[0]) / le, (pe[1] - pp[1]) / le, halfW, layer.yOff, r.id);
      }
    }
  }

  // Build spatial grid over vehicular segments for T-junction apron detection
  const segCell = 20;
  const segGrid = new Map<string, VehicularSeg[]>();
  for (const s of vehicularSegs) {
    const minX = Math.floor((Math.min(s.x0, s.x1) - s.halfW - 2) / segCell);
    const maxX = Math.floor((Math.max(s.x0, s.x1) + s.halfW + 2) / segCell);
    const minZ = Math.floor((Math.min(s.z0, s.z1) - s.halfW - 2) / segCell);
    const maxZ = Math.floor((Math.max(s.z0, s.z1) + s.halfW + 2) / segCell);
    for (let gx = minX; gx <= maxX; gx++) {
      for (let gz = minZ; gz <= maxZ; gz++) {
        const key = `${gx}_${gz}`;
        const list = segGrid.get(key);
        if (list) list.push(s);
        else segGrid.set(key, [s]);
      }
    }
  }

  // Clip deferred footway/path connectors out of vehicular carriageways so raised cobblestone
  // ribbons never obscure zebra crosswalks or leave dead-end stubs inside intersections.
  const isInsideVehicularRoad = (px: number, pz: number, padM = 0.35): boolean => {
    const near = segGrid.get(`${Math.floor(px / segCell)}_${Math.floor(pz / segCell)}`);
    if (!near) return false;
    for (const seg of near) {
      if (pointToSegClosest(px, pz, seg).dist <= seg.halfW + padM) return true;
    }
    return false;
  };
  const polylineLength = (pts: Array<[number, number]>): number => {
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return total;
  };
  for (const fw of deferredFootways) {
    const fine = subdividePolyline(fw.run, 1.5);
    const clippedRuns: Array<Array<[number, number]>> = [];
    let cur: Array<[number, number]> = [];
    for (let i = 0; i < fine.length - 1; i++) {
      const a = fine[i];
      const b = fine[i + 1];
      const mx = (a[0] + b[0]) * 0.5;
      const mz = (a[1] + b[1]) * 0.5;
      if (isInsideVehicularRoad(mx, mz, 0.35) || isInsideVehicularRoad(a[0], a[1], 0.22) || isInsideVehicularRoad(b[0], b[1], 0.22)) {
        if (cur.length >= 2) clippedRuns.push(cur);
        cur = [];
        continue;
      }
      if (cur.length === 0) cur.push(a);
      cur.push(b);
    }
    if (cur.length >= 2) clippedRuns.push(cur);
    for (const segRun of clippedRuns) {
      if (polylineLength(segRun) < 1.2) continue;
      emitMiteredRibbon(dem, {
        emitSkirt: !fw.inPark,
        halfW: fw.halfW,
        pts: segRun,
        skirtBucket: buckets.curbSkirt,
        target: buckets[fw.targetKey],
        unitU: false,
        yOff: fw.yOff,
      });
    }
  }

  for (const ep of endpoints) {
    let isJunction = ep.degree >= 2;
    let maxYOff = ep.maxYOff;
    let maxHalfW = ep.maxHalfW;

    const near = segGrid.get(`${Math.floor(ep.x / segCell)}_${Math.floor(ep.z / segCell)}`);
    if (near) {
      for (const s of near) {
        const { dist } = pointToSegClosest(ep.x, ep.z, s);
        if (dist <= s.halfW + 1.5) {
          const d0 = Math.hypot(ep.x - s.x0, ep.z - s.z0);
          const d1 = Math.hypot(ep.x - s.x1, ep.z - s.z1);
          if (d0 > 0.5 && d1 > 0.5) {
            isJunction = true;
          }
          if (s.yOff > maxYOff) maxYOff = s.yOff;
          if (s.halfW > maxHalfW) maxHalfW = s.halfW;
        }
      }
    }

    if (isJunction) {
      // Slightly raised plain asphalt apron cleanly hides overlapping lane stripes & prevents Z-fighting
      emitApronDisc(dem, buckets.asphaltPlain, ep.x, ep.z, maxHalfW * 1.12, maxYOff + 0.008, 14);
      emitManholeDisc(dem, buckets.ironDetail, ep.x, ep.z, maxYOff + 0.022, 0.38, 10);
    } else {
      emitEndCap(dem, buckets.asphaltPlain, ep.x, ep.z, ep.dirX, ep.dirZ, ep.maxHalfW, ep.maxYOff - 0.002, 8);
    }
  }

  // Also emit junction aprons where two distinct vehicular segments cross in their interiors
  const emittedCrossAprons = new Set<string>();
  for (let i = 0; i < vehicularSegs.length; i++) {
    const a = vehicularSegs[i];
    const gx = Math.floor(((a.x0 + a.x1) * 0.5) / segCell);
    const gz = Math.floor(((a.z0 + a.z1) * 0.5) / segCell);
    const near = segGrid.get(`${gx}_${gz}`);
    if (!near) continue;
    const adx = a.x1 - a.x0;
    const adz = a.z1 - a.z0;
    for (const b of near) {
      if (b.roadId === a.roadId) continue;
      const bdx = b.x1 - b.x0;
      const bdz = b.z1 - b.z0;
      const denom = adx * bdz - adz * bdx;
      if (Math.abs(denom) < 1e-6) continue;
      const qpx = b.x0 - a.x0;
      const qpz = b.z0 - a.z0;
      const t = (qpx * bdz - qpz * bdx) / denom;
      const u = (qpx * adz - qpz * adx) / denom;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
        const ix = a.x0 + adx * t;
        const iz = a.z0 + adz * t;
        const key = `${Math.round(ix / 3)}_${Math.round(iz / 3)}`;
        if (emittedCrossAprons.has(key)) continue;
        emittedCrossAprons.add(key);
        const topY = Math.max(a.yOff, b.yOff) + 0.008;
        const rApron = Math.max(a.halfW, b.halfW) * 1.15;
        emitApronDisc(dem, buckets.asphaltPlain, ix, iz, rApron, topY, 14);
        emitManholeDisc(dem, buckets.ironDetail, ix, iz, topY + 0.014, 0.38, 10);
      }
    }
  }

  const zebra = buildZebraCrossingsInternal(crossings, vehicularSegs, dem);
  emitRaisedSidewalksAndDrains(dem, sidewalkRuns, segGrid, segCell, zebra.snapped, isInsideBuilding, buckets);

  return {
    asphaltLane: finalizeBucket(buckets.asphaltLane),
    asphaltPlain: finalizeBucket(buckets.asphaltPlain),
    cobble: finalizeBucket(buckets.cobble),
    crossings: zebra.bucket,
    curbCap: finalizeBucket(buckets.curbCap),
    curbSkirt: finalizeBucket(buckets.curbSkirt),
    cycleway: finalizeBucket(buckets.cycleway),
    earth: finalizeBucket(buckets.earth),
    ironDetail: finalizeBucket(buckets.ironDetail),
    sidewalk: finalizeBucket(buckets.sidewalk),
    steps: finalizeBucket(buckets.steps),
    tactile: finalizeBucket(buckets.tactile),
    vehicularSegs,
  };
}
