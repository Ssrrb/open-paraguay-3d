export type RoofKind = "gable" | "hipped" | "parapet";

export type RoofGeometryArrays = {
  kind: RoofKind;
  roofPos: Float32Array;
  roofNrm: Float32Array;
  roofUv: Float32Array;
  gablePos: Float32Array;
  gableNrm: Float32Array;
  gableUv: Float32Array;
  eavePos?: Float32Array;
  eaveNrm?: Float32Array;
  eaveUv?: Float32Array;
  gutterPos?: Float32Array;
  gutterNrm?: Float32Array;
  gutterUv?: Float32Array;
};

type Vec2 = [number, number];
type Vec3 = [number, number, number];

function signedAreaXZ(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    a += x0 * z1 - x1 * z0;
  }
  return a * 0.5;
}

function dedupeRing(raw: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const [x, z] of raw) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (out.length === 0 || Math.hypot(x - out[out.length - 1][0], z - out[out.length - 1][1]) > 0.08) {
      out.push([x, z]);
    }
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 0.08) {
    out.pop();
  }
  return out;
}

function isConvex(ring: Vec2[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const c = ring[(i + 2) % n];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-5) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return sign !== 0;
}

function pointInPolygonXZLocal(x: number, z: number, pts: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    const hit = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function pushTri(
  pos: number[],
  nrm: number[],
  uv: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  uvA: Vec2,
  uvB: Vec2,
  uvC: Vec2,
  expectedUpSign = 0
) {
  let p0 = a;
  let p1 = b;
  let p2 = c;
  let u0 = uvA;
  let u1 = uvB;
  let u2 = uvC;

  let abx = p1[0] - p0[0];
  let aby = p1[1] - p0[1];
  let abz = p1[2] - p0[2];
  let acx = p2[0] - p0[0];
  let acy = p2[1] - p0[1];
  let acz = p2[2] - p0[2];
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  let len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return;

  if (expectedUpSign !== 0 && ny * expectedUpSign < 0) {
    p1 = c;
    p2 = b;
    u1 = uvC;
    u2 = uvB;
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }

  nx /= len;
  ny /= len;
  nz /= len;
  pos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
  nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  uv.push(u0[0], u0[1], u1[0], u1[1], u2[0], u2[1]);
}

function pointInTriXZ(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const cross = (o: Vec2, u: Vec2, v: Vec2) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function earClipCcw(ring: Vec2[]): Array<[number, number, number]> | null {
  const idx = ring.map((_, i) => i);
  const tris: Array<[number, number, number]> = [];
  let guard = ring.length * ring.length + 12;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i - 1 + idx.length) % idx.length];
      const i1 = idx[i];
      const i2 = idx[(i + 1) % idx.length];
      const a = ring[i0];
      const b = ring[i1];
      const c = ring[i2];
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

function pushOrientedQuad(
  pos: number[],
  nrm: number[],
  uv: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  ua: Vec2,
  ub: Vec2,
  uc: Vec2,
  ud: Vec2,
  expN: Vec3
) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  if (nx * expN[0] + ny * expN[1] + nz * expN[2] >= 0) {
    pushTri(pos, nrm, uv, a, b, c, ua, ub, uc);
    pushTri(pos, nrm, uv, a, c, d, ua, uc, ud);
  } else {
    pushTri(pos, nrm, uv, a, d, c, ua, ud, uc);
    pushTri(pos, nrm, uv, a, c, b, ua, uc, ub);
  }
}

function emitEaveEdge(
  eavePos: number[],
  eaveNrm: number[],
  eaveUv: number[],
  gutterPos: number[],
  gutterNrm: number[],
  gutterUv: number[],
  a: Vec3,
  b: Vec3,
  outNx: number,
  outNz: number,
  soffitInwardM: number,
  withGutter: boolean
) {
  const segL = Math.hypot(b[0] - a[0], b[2] - a[2]);
  if (segL < 0.15) return;
  const fasciaH = 0.14;
  const uMax = segL / 1.8;

  // Vertical fascia trim board along eave edge
  const aBot: Vec3 = [a[0], a[1] - fasciaH, a[2]];
  const bBot: Vec3 = [b[0], b[1] - fasciaH, b[2]];
  pushOrientedQuad(
    eavePos, eaveNrm, eaveUv,
    aBot, bBot, b, a,
    [0, 0], [uMax, 0], [uMax, 0.2], [0, 0.2],
    [outNx, 0, outNz]
  );

  // Dark underside soffit strip back toward wall plane (visible looking up at street level)
  if (soffitInwardM > 0.05) {
    const aIn: Vec3 = [a[0] - outNx * soffitInwardM, a[1] - fasciaH + 0.02, a[2] - outNz * soffitInwardM];
    const bIn: Vec3 = [b[0] - outNx * soffitInwardM, b[1] - fasciaH + 0.02, b[2] - outNz * soffitInwardM];
    pushOrientedQuad(
      eavePos, eaveNrm, eaveUv,
      aBot, bBot, bIn, aIn,
      [0, 0], [uMax, 0], [uMax, 0.4], [0, 0.4],
      [0, -1, 0]
    );
  }

  // Galvanized/zinc half-box rain gutter trough along low eaves
  if (withGutter) {
    const gOut = 0.11;
    const gH = 0.11;
    const yGTop = a[1] - 0.02;
    const yGBot = yGTop - gH;
    const yGBotB = b[1] - 0.02 - gH;
    const yGTopB = b[1] - 0.02;
    const i0B: Vec3 = [a[0], yGBot, a[2]];
    const i1B: Vec3 = [b[0], yGBotB, b[2]];
    const o0B: Vec3 = [a[0] + outNx * gOut, yGBot, a[2] + outNz * gOut];
    const o1B: Vec3 = [b[0] + outNx * gOut, yGBotB, b[2] + outNz * gOut];
    const o0T: Vec3 = [a[0] + outNx * gOut, yGTop, a[2] + outNz * gOut];
    const o1T: Vec3 = [b[0] + outNx * gOut, yGTopB, b[2] + outNz * gOut];
    const gu = segL / 1.4;
    // Outer lip
    pushOrientedQuad(gutterPos, gutterNrm, gutterUv, o0B, o1B, o1T, o0T, [0, 0], [gu, 0], [gu, 0.25], [0, 0.25], [outNx, 0, outNz]);
    // Bottom trough
    pushOrientedQuad(gutterPos, gutterNrm, gutterUv, i0B, i1B, o1B, o0B, [0, 0], [gu, 0], [gu, 0.25], [0, 0.25], [0, -1, 0]);
    // Top rim lip (thin specular catch in sun)
    const i0T: Vec3 = [a[0], yGTop, a[2]];
    const i1T: Vec3 = [b[0], yGTopB, b[2]];
    pushOrientedQuad(gutterPos, gutterNrm, gutterUv, i0T, i1T, o1T, o0T, [0, 0], [gu, 0], [gu, 0.2], [0, 0.2], [0, 1, 0]);
  }
}

function emitGableWing(
  q: [Vec2, Vec2, Vec2, Vec2],
  yTop: number,
  ridgeH: number,
  extStart: number,
  extEnd: number,
  emitStartGable: boolean,
  emitEndGable: boolean,
  roofPos: number[],
  roofNrm: number[],
  roofUv: number[],
  gablePos: number[],
  gableNrm: number[],
  gableUv: number[],
  eavePos: number[],
  eaveNrm: number[],
  eaveUv: number[],
  gutterPos: number[],
  gutterNrm: number[],
  gutterUv: number[]
) {
  const avgA = 0.5 * (Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) + Math.hypot(q[2][0] - q[3][0], q[2][1] - q[3][1]));
  const avgB = 0.5 * (Math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1]) + Math.hypot(q[0][0] - q[3][0], q[0][1] - q[3][1]));
  const r0Base: Vec2 = [0.5 * (q[3][0] + q[0][0]), 0.5 * (q[3][1] + q[0][1])];
  const r1Base: Vec2 = [0.5 * (q[1][0] + q[2][0]), 0.5 * (q[1][1] + q[2][1])];
  const r0Top: Vec3 = [r0Base[0], yTop + ridgeH, r0Base[1]];
  const r1Top: Vec3 = [r1Base[0], yTop + ridgeH, r1Base[1]];

  const rdx = r1Base[0] - r0Base[0];
  const rdz = r1Base[1] - r0Base[1];
  const rL = Math.hypot(rdx, rdz) || 1;
  const rux = rdx / rL;
  const ruz = rdz / rL;
  // Side outward normals relative to ridge axis (q0->q1 is one eave side, q2->q3 opposite)
  const side0x = -ruz;
  const side0z = rux;
  const side1x = ruz;
  const side1z = -rux;
  const testSide = (q[0][0] - r0Base[0]) * side0x + (q[0][1] - r0Base[1]) * side0z;
  const n01x = testSide >= 0 ? side0x : side1x;
  const n01z = testSide >= 0 ? side0z : side1z;
  const n23x = -n01x;
  const n23z = -n01z;

  const r0Ext: Vec3 = [r0Base[0] - rux * extStart, yTop + ridgeH, r0Base[1] - ruz * extStart];
  const r1Ext: Vec3 = [r1Base[0] + rux * extEnd, yTop + ridgeH, r1Base[1] + ruz * extEnd];

  const ovEave = 0.35;
  const ov0: Vec2 = [q[0][0] + n01x * ovEave - rux * extStart, q[0][1] + n01z * ovEave - ruz * extStart];
  const ov1: Vec2 = [q[1][0] + n01x * ovEave + rux * extEnd, q[1][1] + n01z * ovEave + ruz * extEnd];
  const ov2: Vec2 = [q[2][0] + n23x * ovEave + rux * extEnd, q[2][1] + n23z * ovEave + ruz * extEnd];
  const ov3: Vec2 = [q[3][0] + n23x * ovEave - rux * extStart, q[3][1] + n23z * ovEave - ruz * extStart];
  const eaveY = yTop - 0.1;

  const uScale = avgA / 6.0;
  const vScale = Math.hypot(0.5 * avgB, ridgeH) / 4.5;

  // Sloped terracotta side 1 & side 2
  pushTri(roofPos, roofNrm, roofUv, [ov0[0], eaveY, ov0[1]], [ov1[0], eaveY, ov1[1]], r1Ext, [0, 0], [uScale, 0], [uScale, vScale], 1);
  pushTri(roofPos, roofNrm, roofUv, [ov0[0], eaveY, ov0[1]], r1Ext, r0Ext, [0, 0], [uScale, vScale], [0, vScale], 1);
  pushTri(roofPos, roofNrm, roofUv, [ov2[0], eaveY, ov2[1]], [ov3[0], eaveY, ov3[1]], r0Ext, [0, 0], [uScale, 0], [uScale, vScale], 1);
  pushTri(roofPos, roofNrm, roofUv, [ov2[0], eaveY, ov2[1]], r0Ext, r1Ext, [0, 0], [uScale, vScale], [0, vScale], 1);

  // Fascia boards, dark underside soffits & galvanized rain gutters along both low eaves
  emitEaveEdge(eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv, [ov0[0], eaveY, ov0[1]], [ov1[0], eaveY, ov1[1]], n01x, n01z, ovEave + 0.04, true);
  emitEaveEdge(eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv, [ov2[0], eaveY, ov2[1]], [ov3[0], eaveY, ov3[1]], n23x, n23z, ovEave + 0.04, true);

  // Gable rake fascia boards (no gutters on inclined rakes)
  if (extStart > 0.05) {
    emitEaveEdge(eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv, [ov3[0], eaveY, ov3[1]], r0Ext, -rux, -ruz, 0.25, false);
    emitEaveEdge(eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv, r0Ext, [ov0[0], eaveY, ov0[1]], -rux, -ruz, 0.25, false);
  }
  if (extEnd > 0.05) {
    emitEaveEdge(eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv, [ov1[0], eaveY, ov1[1]], r1Ext, rux, ruz, 0.25, false);
    emitEaveEdge(eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv, r1Ext, [ov2[0], eaveY, ov2[1]], rux, ruz, 0.25, false);
  }

  // Terracotta ridge cap beam (cumbrera)
  const rNxBot = -ruz * 0.18;
  const rNzBot = rux * 0.18;
  const rNxTop = -ruz * 0.08;
  const rNzTop = rux * 0.08;
  const capBot = yTop + ridgeH - 0.04;
  const capTop = yTop + ridgeH + 0.16;
  const c0L: Vec3 = [r0Ext[0] + rNxBot, capBot, r0Ext[2] + rNzBot];
  const c0R: Vec3 = [r0Ext[0] - rNxBot, capBot, r0Ext[2] - rNzBot];
  const c1L: Vec3 = [r1Ext[0] + rNxBot, capBot, r1Ext[2] + rNzBot];
  const c1R: Vec3 = [r1Ext[0] - rNxBot, capBot, r1Ext[2] - rNzBot];
  const t0L: Vec3 = [r0Ext[0] + rNxTop, capTop, r0Ext[2] + rNzTop];
  const t0R: Vec3 = [r0Ext[0] - rNxTop, capTop, r0Ext[2] - rNzTop];
  const t1L: Vec3 = [r1Ext[0] + rNxTop, capTop, r1Ext[2] + rNzTop];
  const t1R: Vec3 = [r1Ext[0] - rNxTop, capTop, r1Ext[2] - rNzTop];
  pushTri(roofPos, roofNrm, roofUv, t0L, t1L, t1R, [0, 0], [uScale, 0], [uScale, 0.2], 1);
  pushTri(roofPos, roofNrm, roofUv, t0L, t1R, t0R, [0, 0], [uScale, 0.2], [0, 0.2], 1);
  pushTri(roofPos, roofNrm, roofUv, c0L, c1L, t1L, [0, 0], [uScale, 0], [uScale, 0.15], 1);
  pushTri(roofPos, roofNrm, roofUv, c0L, t1L, t0L, [0, 0], [uScale, 0.15], [0, 0.15], 1);
  pushTri(roofPos, roofNrm, roofUv, c1R, c0R, t0R, [0, 0], [uScale, 0], [uScale, 0.15], 1);
  pushTri(roofPos, roofNrm, roofUv, c1R, t0R, t1R, [0, 0], [uScale, 0.15], [0, 0.15], 1);

  // Solid plaster UV border on gable ends so night windows never bleed onto roof triangles
  const pUv: Vec2 = [0.01, 0.99];
  if (emitStartGable) {
    pushTri(gablePos, gableNrm, gableUv, [q[3][0], yTop, q[3][1]], [q[0][0], yTop, q[0][1]], r0Top, pUv, pUv, pUv);
  }
  if (emitEndGable) {
    pushTri(gablePos, gableNrm, gableUv, [q[1][0], yTop, q[1][1]], [q[2][0], yTop, q[2][1]], r1Top, pUv, pUv, pUv);
  }
}

function clusterSortedValues(vals: number[], tol = 0.45): number[] {
  const sorted = vals.slice().sort((a, b) => a - b);
  const clusters: number[][] = [];
  for (const v of sorted) {
    const last = clusters[clusters.length - 1];
    if (!last || Math.abs(v - last[last.length - 1]) > tol) clusters.push([v]);
    else last.push(v);
  }
  return clusters.map((c) => c.reduce((s, x) => s + x, 0) / c.length);
}

/**
 * Splits an orthogonal 6-vertex concave L-shaped ring into two non-overlapping
 * oriented rectangles along the longest edge axis (null if non-orthogonal or degenerate).
 */
function tryDecomposeLShape(
  ring: Vec2[]
): { main: [Vec2, Vec2, Vec2, Vec2]; wing: [Vec2, Vec2, Vec2, Vec2]; wingJoinsAtStart: boolean; ridgeH: number } | null {
  if (ring.length !== 6) return null;
  // Find unique reflex vertex (cross > 0 for CCW-from-+Y ring where signedAreaXZ < 0)
  let reflexIdx = -1;
  let reflexCount = 0;
  let bestLen = -1;
  let ux = 1;
  let uz = 0;
  for (let i = 0; i < 6; i++) {
    const a = ring[(i + 5) % 6];
    const b = ring[i];
    const c = ring[(i + 1) % 6];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (cross > 1e-4) {
      reflexIdx = i;
      reflexCount++;
    }
    const dx = c[0] - b[0];
    const dz = c[1] - b[1];
    const L = Math.hypot(dx, dz);
    if (L > bestLen) {
      bestLen = L;
      ux = dx / L;
      uz = dz / L;
    }
  }
  if (reflexCount !== 1 || reflexIdx < 0 || bestLen < 1.5) return null;

  // Reject skewed footprints (> 18 deg from axis pair)
  const cosMaxSkew = Math.cos((18 * Math.PI) / 180);
  const vx = -uz;
  const vz = ux;
  for (let i = 0; i < 6; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % 6];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const L = Math.hypot(dx, dz);
    if (L < 0.15) return null;
    const du = Math.abs((dx / L) * ux + (dz / L) * uz);
    const dv = Math.abs((dx / L) * vx + (dz / L) * vz);
    if (Math.max(du, dv) < cosMaxSkew) return null;
  }

  const origin = ring[reflexIdx];
  const localU: number[] = [];
  const localV: number[] = [];
  for (const [x, z] of ring) {
    const rx = x - origin[0];
    const rz = z - origin[1];
    localU.push(rx * ux + rz * uz);
    localV.push(rx * vx + rz * vz);
  }
  const us = clusterSortedValues(localU, 0.55);
  const vs = clusterSortedValues(localV, 0.55);
  if (us.length !== 3 || vs.length !== 3) return null;

  const toWorld = (u: number, v: number): Vec2 => [
    origin[0] + u * ux + v * vx,
    origin[1] + u * uz + v * vz,
  ];

  // Identify which of the 4 quadrants around (us[1], vs[1]) is the empty notch outside the L
  const quads: Array<{ iu: 0 | 1; iv: 0 | 1; inside: boolean }> = [
    { iu: 0, iv: 0, inside: false },
    { iu: 1, iv: 0, inside: false },
    { iu: 0, iv: 1, inside: false },
    { iu: 1, iv: 1, inside: false },
  ];
  let outsideCount = 0;
  let notch: { iu: 0 | 1; iv: 0 | 1 } | null = null;
  for (const qd of quads) {
    const mu = 0.5 * (us[qd.iu] + us[qd.iu + 1]);
    const mv = 0.5 * (vs[qd.iv] + vs[qd.iv + 1]);
    const [wx, wz] = toWorld(mu, mv);
    qd.inside = pointInPolygonXZLocal(wx, wz, ring);
    if (!qd.inside) {
      outsideCount++;
      notch = { iu: qd.iu, iv: qd.iv };
    }
  }
  if (outsideCount !== 1 || !notch) return null;

  const uSpan0 = us[1] - us[0];
  const uSpan1 = us[2] - us[1];
  const vSpan0 = vs[1] - vs[0];
  const vSpan1 = vs[2] - vs[1];
  if (Math.min(uSpan0, uSpan1, vSpan0, vSpan1) < 1.2) return null;

  // Occupied horizontal row is iv = 1 - notch.iv; occupied vertical col is iu = 1 - notch.iu
  const rowIv = notch.iv === 0 ? 1 : 0;
  const colIu = notch.iu === 0 ? 1 : 0;

  const uFull = us[2] - us[0];
  const vFull = vs[2] - vs[0];
  const rowWidth = vs[rowIv + 1] - vs[rowIv];
  const colWidth = us[colIu + 1] - us[colIu];
  const useRowAsMain = uFull >= vFull;

  // Helper builds a CCW-oriented quad with ridge along its first edge (q[0]->q[1])
  const rectAlongU = (uA: number, uB: number, vA: number, vB: number): [Vec2, Vec2, Vec2, Vec2] => [
    toWorld(uA, vB),
    toWorld(uB, vB),
    toWorld(uB, vA),
    toWorld(uA, vA),
  ];
  const rectAlongV = (uA: number, uB: number, vA: number, vB: number): [Vec2, Vec2, Vec2, Vec2] => [
    toWorld(uA, vA),
    toWorld(uA, vB),
    toWorld(uB, vB),
    toWorld(uB, vA),
  ];

  let main: [Vec2, Vec2, Vec2, Vec2];
  let wing: [Vec2, Vec2, Vec2, Vec2];
  let wingJoinsAtStart: boolean;
  let ridgeSpan: number;

  if (useRowAsMain) {
    // Main wing spans full U across vs[rowIv..rowIv+1]
    main = rectAlongU(us[0], us[2], vs[rowIv], vs[rowIv + 1]);
    // Secondary wing runs along V in us[colIu..colIu+1] from vs[rowIv+0.5] outward to notch side
    const vMidMain = 0.5 * (vs[rowIv] + vs[rowIv + 1]);
    if (notch.iv === 1) {
      wing = rectAlongV(us[colIu], us[colIu + 1], vMidMain, vs[2]);
      wingJoinsAtStart = true;
    } else {
      wing = rectAlongV(us[colIu], us[colIu + 1], vs[0], vMidMain);
      wingJoinsAtStart = false;
    }
    ridgeSpan = Math.min(rowWidth, colWidth);
  } else {
    main = rectAlongV(us[colIu], us[colIu + 1], vs[0], vs[2]);
    const uMidMain = 0.5 * (us[colIu] + us[colIu + 1]);
    if (notch.iu === 1) {
      wing = rectAlongU(uMidMain, us[2], vs[rowIv], vs[rowIv + 1]);
      wingJoinsAtStart = true;
    } else {
      wing = rectAlongU(us[0], uMidMain, vs[rowIv], vs[rowIv + 1]);
      wingJoinsAtStart = false;
    }
    ridgeSpan = Math.min(colWidth, rowWidth);
  }

  const ridgeH = Math.max(0.85, Math.min(4.2, 0.5 * ridgeSpan * Math.tan((24 * Math.PI) / 180)));
  return { main, ridgeH, wing, wingJoinsAtStart };
}

/**
 * Generates pure typed-array geometry for pitched gable, L-wing dual gable,
 * hipped (5+ convex), or coping-overhang parapet-deck roofs.
 * Zero Three.js or relative imports so Node v24 native `--test` runs directly.
 */
export function buildPitchedRoofGeometry(
  pts: Array<[number, number]>,
  yTop: number,
  _height: number,
  _id: string
): RoofGeometryArrays {
  const roofPos: number[] = [];
  const roofNrm: number[] = [];
  const roofUv: number[] = [];
  const gablePos: number[] = [];
  const gableNrm: number[] = [];
  const gableUv: number[] = [];
  const eavePos: number[] = [];
  const eaveNrm: number[] = [];
  const eaveUv: number[] = [];
  const gutterPos: number[] = [];
  const gutterNrm: number[] = [];
  const gutterUv: number[] = [];

  const pack = (kind: RoofKind): RoofGeometryArrays => ({
    eaveNrm: new Float32Array(eaveNrm),
    eavePos: new Float32Array(eavePos),
    eaveUv: new Float32Array(eaveUv),
    gableNrm: new Float32Array(gableNrm),
    gablePos: new Float32Array(gablePos),
    gableUv: new Float32Array(gableUv),
    gutterNrm: new Float32Array(gutterNrm),
    gutterPos: new Float32Array(gutterPos),
    gutterUv: new Float32Array(gutterUv),
    kind,
    roofNrm: new Float32Array(roofNrm),
    roofPos: new Float32Array(roofPos),
    roofUv: new Float32Array(roofUv),
  });

  const ring = dedupeRing(pts);
  if (ring.length < 3) return pack("parapet");

  // Normalize to CCW viewed from +Y (signedAreaXZ < 0)
  if (signedAreaXZ(ring) > 0) ring.reverse();

  let cx = 0;
  let cz = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    cx += x;
    cz += z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  cx /= ring.length;
  cz /= ring.length;

  const convex = isConvex(ring);

  // Case 1: 4-corner convex quad with opposite side ratios in [0.72, 1.38] -> true oriented gable roof
  if (ring.length === 4 && convex) {
    const l0 = Math.hypot(ring[1][0] - ring[0][0], ring[1][1] - ring[0][1]);
    const l1 = Math.hypot(ring[2][0] - ring[1][0], ring[2][1] - ring[1][1]);
    const l2 = Math.hypot(ring[3][0] - ring[2][0], ring[3][1] - ring[2][1]);
    const l3 = Math.hypot(ring[0][0] - ring[3][0], ring[0][1] - ring[3][1]);
    const ratioA = l0 / Math.max(1e-4, l2);
    const ratioB = l1 / Math.max(1e-4, l3);
    if (ratioA >= 0.72 && ratioA <= 1.38 && ratioB >= 0.72 && ratioB <= 1.38) {
      const avgA = 0.5 * (l0 + l2);
      const avgB = 0.5 * (l1 + l3);
      const q: [Vec2, Vec2, Vec2, Vec2] =
        avgA >= avgB ? [ring[0], ring[1], ring[2], ring[3]] : [ring[1], ring[2], ring[3], ring[0]];
      const spanShort = Math.min(avgA, avgB);
      const ridgeH = Math.max(0.85, Math.min(4.2, 0.5 * spanShort * Math.tan((24 * Math.PI) / 180)));

      emitGableWing(
        q, yTop, ridgeH, 0.35, 0.35, true, true,
        roofPos, roofNrm, roofUv, gablePos, gableNrm, gableUv,
        eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv
      );
      return pack("gable");
    }
  }

  // Case 2b: Concave 6-vertex orthogonal L-shape -> intersecting dual terracotta gable wings
  if (!convex && ring.length === 6) {
    const lSplit = tryDecomposeLShape(ring);
    if (lSplit) {
      emitGableWing(
        lSplit.main, yTop, lSplit.ridgeH, 0.35, 0.35, true, true,
        roofPos, roofNrm, roofUv, gablePos, gableNrm, gableUv,
        eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv
      );
      emitGableWing(
        lSplit.wing,
        yTop,
        lSplit.ridgeH,
        lSplit.wingJoinsAtStart ? 0 : 0.35,
        lSplit.wingJoinsAtStart ? 0.35 : 0,
        !lSplit.wingJoinsAtStart,
        lSplit.wingJoinsAtStart,
        roofPos, roofNrm, roofUv, gablePos, gableNrm, gableUv,
        eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv
      );
      return pack("gable");
    }
  }

  // Case 2 & 2c: Convex 5+ vertex polygon with centroid strictly inside -> low hipped terracotta cap
  if (convex && ring.length >= 5 && pointInPolygonXZLocal(cx, cz, ring)) {
    const minDim = Math.max(2, Math.min(maxX - minX, maxZ - minZ));
    const apexH = Math.max(0.75, Math.min(2.8, 0.22 * minDim));
    const apex: Vec3 = [cx, yTop + apexH, cz];
    const ovDist = 0.26;
    const ovRing: Vec2[] = ring.map(([x, z]) => {
      const dx = x - cx;
      const dz = z - cz;
      const L = Math.hypot(dx, dz) || 1;
      return [x + (dx / L) * ovDist, z + (dz / L) * ovDist];
    });
    const eaveY = yTop - 0.05;
    for (let i = 0; i < ovRing.length; i++) {
      const a = ovRing[i];
      const b = ovRing[(i + 1) % ovRing.length];
      const edgeL = Math.hypot(b[0] - a[0], b[1] - a[1]);
      pushTri(
        roofPos,
        roofNrm,
        roofUv,
        [a[0], eaveY, a[1]],
        [b[0], eaveY, b[1]],
        apex,
        [0, 0],
        [edgeL / 5.0, 0],
        [edgeL / 10.0, apexH / 3.0],
        1
      );
      if (edgeL > 0.2) {
        // Outward normal for CCW-from-+Y ring: (-dz, dx)
        const outNx = -(b[1] - a[1]) / edgeL;
        const outNz = (b[0] - a[0]) / edgeL;
        emitEaveEdge(
          eavePos, eaveNrm, eaveUv, gutterPos, gutterNrm, gutterUv,
          [a[0], eaveY, a[1]], [b[0], eaveY, b[1]],
          outNx, outNz, ovDist + 0.04, true
        );
      }
    }
    return pack("hipped");
  }

  // Case 3: Remaining concave/complex footprints -> 0.55 m parapet + 0.16 m projecting coping overhang lip
  const parapetH = 0.55;
  const wallThick = 0.28;
  const lipOut = 0.16;
  const lipH = 0.14;
  const deckY = yTop + 0.08;
  const tris = earClipCcw(ring);
  if (tris) {
    for (const [i0, i1, i2] of tris) {
      const a = ring[i0];
      const b = ring[i1];
      const c = ring[i2];
      pushTri(
        roofPos,
        roofNrm,
        roofUv,
        [a[0], deckY, a[1]],
        [b[0], deckY, b[1]],
        [c[0], deckY, c[1]],
        [a[0] / 6, a[1] / 6],
        [b[0] / 6, b[1] / 6],
        [c[0] / 6, c[1] / 6],
        1
      );
    }
  }

  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const segL = Math.hypot(dx, dz);
    if (segL < 0.2) continue;
    // Inward normal for CCW-from-+Y ring (a -> b): left-hand normal (+dz, -dx) points inside
    const nxIn = dz / segL;
    const nzIn = -dx / segL;
    const nxOut = -nxIn;
    const nzOut = -nzIn;
    const aIn: Vec2 = [a[0] + nxIn * wallThick, a[1] + nzIn * wallThick];
    const bIn: Vec2 = [b[0] + nxIn * wallThick, b[1] + nzIn * wallThick];
    const aOutLip: Vec2 = [a[0] + nxOut * lipOut, a[1] + nzOut * lipOut];
    const bOutLip: Vec2 = [b[0] + nxOut * lipOut, b[1] + nzOut * lipOut];
    const y0 = yTop;
    const y1 = yTop + parapetH;
    const yLipBot = y1 - lipH;
    // Pin parapet UVs to solid non-window plaster border (0.01, 0.99) so night emissive windows never bleed onto roof caps
    const pUv: Vec2 = [0.01, 0.99];
    // Outer parapet face
    pushOrientedQuad(gablePos, gableNrm, gableUv, [a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], yLipBot, b[1]], [a[0], yLipBot, a[1]], pUv, pUv, pUv, pUv, [nxOut, 0, nzOut]);
    // Inner parapet face
    pushOrientedQuad(gablePos, gableNrm, gableUv, [bIn[0], y0, bIn[1]], [aIn[0], y0, aIn[1]], [aIn[0], y1, aIn[1]], [bIn[0], y1, bIn[1]], pUv, pUv, pUv, pUv, [nxIn, 0, nzIn]);
    // Projecting 0.16 m coping overhang lip (outer face, soffit underside, top cap)
    pushOrientedQuad(gablePos, gableNrm, gableUv, [aOutLip[0], yLipBot, aOutLip[1]], [bOutLip[0], yLipBot, bOutLip[1]], [bOutLip[0], y1, bOutLip[1]], [aOutLip[0], y1, aOutLip[1]], pUv, pUv, pUv, pUv, [nxOut, 0, nzOut]);
    pushOrientedQuad(gablePos, gableNrm, gableUv, [a[0], yLipBot, a[1]], [b[0], yLipBot, b[1]], [bOutLip[0], yLipBot, bOutLip[1]], [aOutLip[0], yLipBot, aOutLip[1]], pUv, pUv, pUv, pUv, [0, -1, 0]);
    pushOrientedQuad(gablePos, gableNrm, gableUv, [aOutLip[0], y1, aOutLip[1]], [bOutLip[0], y1, bOutLip[1]], [bIn[0], y1, bIn[1]], [aIn[0], y1, aIn[1]], pUv, pUv, pUv, pUv, [0, 1, 0]);
  }

  return pack("parapet");
}
