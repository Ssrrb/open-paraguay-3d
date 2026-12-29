/**
 * Pure DOM-free, zero-Three.js procedural architectural kit generator:
 * deterministic per-building/roof vertex tinting, corner-snapped bay UVs,
 * and merged 3D trim/balcony/awning/portal/downspout geometry buckets.
 * Uses only erasable TypeScript syntax so Node v24 `--test` runs it directly.
 */

export type KitBucket = {
  pos: number[];
  nrm: number[];
  uv: number[];
  col: number[];
};

export type BuildingKitBuckets = {
  trimStone: KitBucket;
  wroughtIron: KitBucket;
  timberDoor: KitBucket;
  awningRed: KitBucket;
  awningGreen: KitBucket;
  gutterMetal: KitBucket;
};

export type BuildingKitInput = {
  id: string;
  pts: Array<[number, number]>;
  plinthTopY: number;
  roofY: number;
  facadeH: number;
  style: string;
  wallMatKey?: string;
  roofKind: "flat" | "pitched" | "metal";
  floorHeightM: number;
  bayWidthM: number;
};

type Vec2 = [number, number];
type Vec3 = [number, number, number];
type Color3 = [number, number, number];

export function createKitBucket(): KitBucket {
  return { col: [], nrm: [], pos: [], uv: [] };
}

export function createBuildingKitBuckets(): BuildingKitBuckets {
  return {
    awningGreen: createKitBucket(),
    awningRed: createKitBucket(),
    gutterMetal: createKitBucket(),
    timberDoor: createKitBucket(),
    trimStone: createKitBucket(),
    wroughtIron: createKitBucket(),
  };
}

function hashId(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hash01(seed: number): number {
  let x = (seed ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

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

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Computes corner-snapped horizontal bay UV span for a vertical facade edge.
 * Default `baysPerTile = 2` matches the high-density 2x2 facade atlas.
 */
export function computeWallEdgeBayUvs(
  segLen: number,
  bayWidthM: number,
  baysPerTile = 2
): { nBays: number; uMax: number } {
  const safeLen = Number.isFinite(segLen) && segLen > 0 ? segLen : 0;
  const safeBay = Number.isFinite(bayWidthM) && bayWidthM > 0.2 ? bayWidthM : 3.2;
  const safePerTile = Number.isFinite(baysPerTile) && baysPerTile >= 1 ? baysPerTile : 2;
  const nBays = Math.max(1, Math.round(safeLen / safeBay));
  return { nBays, uMax: nBays / safePerTile };
}

/**
 * Deterministic subtle per-building facade color multiplier (non-black, non-neon).
 */
export function buildBuildingTint(id: string, wallMatKey: string): Color3 {
  const h = hashId(`${id}|${wallMatKey}`);
  const r0 = hash01(h + 11);
  const r1 = hash01(h + 37);
  const r2 = hash01(h + 71);
  const isGlass = wallMatKey === "tower_glass";
  const lum = isGlass ? 0.90 + r0 * 0.12 : 0.86 + r0 * 0.17;
  const warmShift = isGlass ? (r1 - 0.5) * 0.05 : (r1 - 0.45) * 0.08;
  const tintB = isGlass ? 0.03 * r2 : -warmShift * 0.75 + (r2 - 0.5) * 0.03;
  return [
    clamp(lum + warmShift, 0.78, 1.05),
    clamp(lum + warmShift * 0.2 + (r2 - 0.5) * 0.025, 0.78, 1.05),
    clamp(lum + tintB, 0.76, 1.05),
  ];
}

/**
 * Deterministic subtle per-building roof color multiplier.
 */
export function buildRoofTint(id: string, roofKind: "flat" | "pitched" | "metal"): Color3 {
  const h = hashId(`roof|${id}|${roofKind}`);
  const r0 = hash01(h + 13);
  const r1 = hash01(h + 59);
  if (roofKind === "pitched") {
    const base = 0.86 + r0 * 0.18;
    const redPush = (r1 - 0.4) * 0.1;
    return [
      clamp(base + redPush * 0.7, 0.8, 1.06),
      clamp(base - redPush * 0.35, 0.74, 1.02),
      clamp(base - redPush * 0.6, 0.7, 0.98),
    ];
  }
  if (roofKind === "metal") {
    const base = 0.82 + r0 * 0.2;
    const cool = (r1 - 0.5) * 0.06;
    return [clamp(base - cool * 0.5, 0.76, 1.04), clamp(base, 0.78, 1.04), clamp(base + cool, 0.78, 1.06)];
  }
  const base = 0.82 + r0 * 0.18;
  const warm = (r1 - 0.5) * 0.04;
  return [clamp(base + warm, 0.76, 1.02), clamp(base, 0.76, 1.02), clamp(base - warm, 0.74, 1.02)];
}

function pushQuad(
  bucket: KitBucket,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  ua: Vec2,
  ub: Vec2,
  uc: Vec2,
  ud: Vec2,
  expectedNrm: Vec3,
  col: Color3
) {
  let p1 = b;
  let p3 = d;
  let u1 = ub;
  let u3 = ud;

  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const acx = c[0] - a[0];
  const acy = c[1] - a[1];
  const acz = c[2] - a[2];
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return;

  if (nx * expectedNrm[0] + ny * expectedNrm[1] + nz * expectedNrm[2] < 0) {
    p1 = d;
    p3 = b;
    u1 = ud;
    u3 = ub;
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  nx /= len;
  ny /= len;
  nz /= len;

  bucket.pos.push(
    a[0], a[1], a[2], p1[0], p1[1], p1[2], c[0], c[1], c[2],
    a[0], a[1], a[2], c[0], c[1], c[2], p3[0], p3[1], p3[2]
  );
  for (let i = 0; i < 6; i++) {
    bucket.nrm.push(nx, ny, nz);
    bucket.col.push(col[0], col[1], col[2]);
  }
  bucket.uv.push(
    ua[0], ua[1], u1[0], u1[1], uc[0], uc[1],
    ua[0], ua[1], uc[0], uc[1], u3[0], u3[1]
  );
}

/**
 * Emits an oriented rectangular prism anchored at (cx, yBot, cz) extending
 * along edge tangent `t` (`[-hw, +hw]`), outward normal `n` (`[d0, d1]`), and Y (`[yBot, yTop]`).
 */
function pushWallBox(
  bucket: KitBucket,
  cx: number,
  cz: number,
  tx: number,
  tz: number,
  nx: number,
  nz: number,
  hw: number,
  d0: number,
  d1: number,
  yBot: number,
  yTop: number,
  uvScale: number,
  col: Color3,
  emitBack = false
) {
  const mk = (s: number, d: number, y: number): Vec3 => [
    cx + tx * s + nx * d,
    y,
    cz + tz * s + nz * d,
  ];
  const fBL = mk(-hw, d1, yBot);
  const fBR = mk(hw, d1, yBot);
  const fTR = mk(hw, d1, yTop);
  const fTL = mk(-hw, d1, yTop);

  const bBL = mk(-hw, d0, yBot);
  const bBR = mk(hw, d0, yBot);
  const bTR = mk(hw, d0, yTop);
  const bTL = mk(-hw, d0, yTop);

  const uW = (hw * 2) / uvScale;
  const uD = Math.max(0.05, (d1 - d0) / uvScale);
  const vH = Math.max(0.05, (yTop - yBot) / uvScale);

  // Front face (+n)
  pushQuad(bucket, fBL, fBR, fTR, fTL, [0, 0], [uW, 0], [uW, vH], [0, vH], [nx, 0, nz], col);
  // Top face (+y)
  pushQuad(bucket, fTL, fTR, bTR, bTL, [0, 0], [uW, 0], [uW, uD], [0, uD], [0, 1, 0], col);
  // Bottom face (-y)
  pushQuad(bucket, bBL, bBR, fBR, fBL, [0, 0], [uW, 0], [uW, uD], [0, uD], [0, -1, 0], col);
  // Left face (-t)
  pushQuad(bucket, bBL, fBL, fTL, bTL, [0, 0], [uD, 0], [uD, vH], [0, vH], [-tx, 0, -tz], col);
  // Right face (+t)
  pushQuad(bucket, fBR, bBR, bTR, fTR, [0, 0], [uD, 0], [uD, vH], [0, vH], [tx, 0, tz], col);
  if (emitBack) {
    pushQuad(bucket, bBR, bBL, bTL, bTR, [0, 0], [uW, 0], [uW, vH], [0, vH], [-nx, 0, -nz], col);
  }
}

function selectCenteredBays(nBays: number, maxCount: number, skipIndex = -1): number[] {
  const candidates: number[] = [];
  for (let i = 0; i < nBays; i++) {
    if (i !== skipIndex) candidates.push(i);
  }
  const mid = (nBays - 1) * 0.5;
  candidates.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  return candidates.slice(0, Math.min(maxCount, candidates.length)).sort((a, b) => a - b);
}

/**
 * Emits deterministic 3D architectural kits snapped cleanly to building edges and bay centers.
 */
export function buildBuildingKitDetails(
  input: BuildingKitInput,
  isEdgeStreetFacing: (midX: number, midZ: number, outNx: number, outNz: number) => boolean,
  out: BuildingKitBuckets
): void {
  const ring = dedupeRing(input.pts);
  if (ring.length < 3) return;
  // Normalize to CCW viewed from +Y (signedAreaXZ < 0) so (-dz, dx) always points outward
  if (signedAreaXZ(ring) > 0) ring.reverse();

  const h = hashId(input.id);
  const { plinthTopY, roofY, facadeH, style, roofKind, floorHeightM, bayWidthM } = input;
  const matKey = input.wallMatKey ?? style;
  const n = ring.length;

  const isColonial = style === "colonial" || matKey.startsWith("colonial_");
  const isHeritage = style === "heritage" || matKey === "heritage_neoclassic";
  const isArtDeco = matKey === "art_deco";
  const isCommercial = style === "commercial" || matKey.startsWith("commercial_");
  const isChurch = style === "church" || matKey === "church_stone";
  const isApartments = style === "apartments" || matKey === "apartments_balcony";
  const isTowerConcrete = matKey === "tower_concrete";

  const stoneCol: Color3 = [
    0.92 + hash01(h + 3) * 0.1,
    0.90 + hash01(h + 7) * 0.09,
    0.86 + hash01(h + 19) * 0.09,
  ];
  const ironCol: Color3 = [0.88, 0.90, 0.94];
  const doorCol: Color3 = [
    0.82 + hash01(h + 23) * 0.2,
    0.72 + hash01(h + 29) * 0.16,
    0.62 + hash01(h + 31) * 0.14,
  ];
  const awningCol: Color3 = [
    0.92 + hash01(h + 41) * 0.1,
    0.90 + hash01(h + 43) * 0.1,
    0.88 + hash01(h + 47) * 0.1,
  ];
  const gutterCol: Color3 = [0.86, 0.90, 0.92];

  const floors = Math.max(1, Math.floor(facadeH / Math.max(2.4, floorHeightM)));
  const isPitched = roofKind === "pitched" || roofKind === "metal";
  const allowPilasters = isColonial || isHeritage || isChurch || isArtDeco;
  const allowCornice = (!isPitched && facadeH >= 4.2) || (roofKind === "flat" && (isHeritage || isColonial));
  const allowBelt = facadeH >= 6.8;
  const allowBalconies =
    ((isApartments || isHeritage || isTowerConcrete || isCommercial) && facadeH >= 8.2) ||
    (isColonial && facadeH >= 6.8);
  const allowAwnings = isCommercial || (isColonial && (h & 1) === 0);
  const allowPortal = (isColonial || isHeritage || isCommercial) && facadeH < 16.0;
  const allowWindowTrim = (isColonial || isHeritage || isCommercial) && facadeH < 18.0;
  const awningBucket = (h & 2) === 0 ? out.awningRed : out.awningGreen;

  // Precompute edge lengths, tangents, and outward normals
  const edges: Array<{
    a: Vec2;
    b: Vec2;
    segL: number;
    tx: number;
    tz: number;
    nx: number;
    nz: number;
    street: boolean;
  }> = [];

  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const segL = Math.hypot(dx, dz);
    if (segL < 0.5) {
      edges.push({ a, b, nx: 0, nz: 0, segL: 0, street: false, tx: 0, tz: 0 });
      continue;
    }
    const tx = dx / segL;
    const tz = dz / segL;
    const nx = -tz;
    const nz = tx;
    const midX = (a[0] + b[0]) * 0.5;
    const midZ = (a[1] + b[1]) * 0.5;
    edges.push({
      a,
      b,
      nx,
      nz,
      segL,
      street: isEdgeStreetFacing(midX, midZ, nx, nz),
      tx,
      tz,
    });
  }

  // Corner pilasters / quoins on sharp corners (> 55 deg turn, adjacent edges >= 3.0 m)
  if (allowPilasters) {
    const cosLimit = Math.cos((55 * Math.PI) / 180);
    for (let i = 0; i < n; i++) {
      const prev = edges[(i - 1 + n) % n];
      const curr = edges[i];
      if (prev.segL < 3.0 || curr.segL < 3.0) continue;
      const turnDot = prev.tx * curr.tx + prev.tz * curr.tz;
      if (turnDot > cosLimit) continue;
      let bx = prev.nx + curr.nx;
      let bz = prev.nz + curr.nz;
      const bLen = Math.hypot(bx, bz);
      if (bLen < 1e-4) continue;
      bx /= bLen;
      bz /= bLen;
      // Tangent perpendicular to bisector normal
      const btx = -bz;
      const btz = bx;
      pushWallBox(
        out.trimStone,
        curr.a[0], curr.a[1],
        btx, btz,
        bx, bz,
        0.17, -0.09, 0.09,
        plinthTopY, roofY,
        1.8, stoneCol,
        true
      );
    }
  }

  // Corner downspouts on pitched houses (1-2 street-facing corners)
  if (isPitched) {
    let emitted = 0;
    for (let i = 0; i < n && emitted < 2; i++) {
      const curr = edges[i];
      if (!curr.street || curr.segL < 2.2) continue;
      const dx = curr.a[0] + curr.tx * 0.18 + curr.nx * 0.055;
      const dz = curr.a[1] + curr.tz * 0.18 + curr.nz * 0.055;
      pushWallBox(
        out.gutterMetal,
        dx, dz,
        curr.tx, curr.tz,
        curr.nx, curr.nz,
        0.045, -0.045, 0.045,
        plinthTopY, roofY - 0.1,
        1.0, gutterCol,
        true
      );
      emitted++;
    }
  }

  for (let i = 0; i < n; i++) {
    const e = edges[i];
    if (e.segL < 0.5) continue;
    const midX = (e.a[0] + e.b[0]) * 0.5;
    const midZ = (e.a[1] + e.b[1]) * 0.5;
    const hw = e.segL * 0.5;

    // 1. Cornice & parapet coping
    if (allowCornice) {
      pushWallBox(
        out.trimStone,
        midX, midZ, e.tx, e.tz, e.nx, e.nz,
        hw + 0.08, -0.02, 0.24,
        roofY - 0.18, roofY + 0.04,
        2.0, stoneCol
      );
      pushWallBox(
        out.trimStone,
        midX, midZ, e.tx, e.tz, e.nx, e.nz,
        hw + 0.14, -0.04, 0.36,
        roofY + 0.04, roofY + 0.22,
        2.0, stoneCol
      );
    }

    // 2. Belt / stringcourse moldings
    if (allowBelt) {
      const y1 = plinthTopY + floorHeightM;
      if (y1 < roofY - 0.8) {
        pushWallBox(
          out.trimStone,
          midX, midZ, e.tx, e.tz, e.nx, e.nz,
          hw + 0.05, -0.02, 0.16,
          y1 - 0.11, y1 + 0.11,
          2.0, stoneCol
        );
      }
      if ((isHeritage || isArtDeco) && facadeH >= 11.0) {
        for (let f = 3; f < floors; f += 2) {
          const yf = plinthTopY + f * floorHeightM;
          if (yf >= roofY - 1.2) break;
          pushWallBox(
            out.trimStone,
            midX, midZ, e.tx, e.tz, e.nx, e.nz,
            hw + 0.05, -0.02, 0.16,
            yf - 0.11, yf + 0.11,
            2.0, stoneCol
          );
        }
      }
    }

    if (!e.street) continue;

    const { nBays } = computeWallEdgeBayUvs(e.segL, bayWidthM, 2);
    const actualBayW = e.segL / nBays;
    const bayCenterXZ = (bayIdx: number): Vec2 => {
      const dist = (bayIdx + 0.5) * actualBayW;
      return [e.a[0] + e.tx * dist, e.a[1] + e.tz * dist];
    };

    // 3. Portal & timber door (1 centered bay on street-facing edges >= 4.2 m)
    if (allowPortal && e.segL >= 4.2) {
      const [bx, bz] = bayCenterXZ(Math.floor(nBays * 0.5));
      const doorW = Math.min(1.55, actualBayW * 0.48);
      const doorH = Math.min(2.65, floorHeightM - 0.65);
      const halfDoorW = doorW * 0.5;
      // Threshold step
      pushWallBox(
        out.trimStone,
        bx, bz, e.tx, e.tz, e.nx, e.nz,
        halfDoorW + 0.28, -0.02, 0.36,
        plinthTopY, plinthTopY + 0.16,
        1.5, stoneCol
      );
      // Left & right stone jambs
      pushWallBox(
        out.trimStone,
        bx - e.tx * (halfDoorW + 0.11), bz - e.tz * (halfDoorW + 0.11), e.tx, e.tz, e.nx, e.nz,
        0.11, -0.02, 0.14,
        plinthTopY + 0.16, plinthTopY + doorH,
        1.5, stoneCol
      );
      pushWallBox(
        out.trimStone,
        bx + e.tx * (halfDoorW + 0.11), bz + e.tz * (halfDoorW + 0.11), e.tx, e.tz, e.nx, e.nz,
        0.11, -0.02, 0.14,
        plinthTopY + 0.16, plinthTopY + doorH,
        1.5, stoneCol
      );
      // Stone lintel
      pushWallBox(
        out.trimStone,
        bx, bz, e.tx, e.tz, e.nx, e.nz,
        halfDoorW + 0.28, -0.02, 0.18,
        plinthTopY + doorH, plinthTopY + doorH + 0.26,
        1.5, stoneCol
      );
      // Double oak leaf offset outward 0.05 m to prevent z-fighting
      pushWallBox(
        out.timberDoor,
        bx, bz, e.tx, e.tz, e.nx, e.nz,
        halfDoorW, 0.05, 0.11,
        plinthTopY + 0.16, plinthTopY + doorH,
        1.6, doorCol
      );
      // Thin center astragal bead
      pushWallBox(
        out.wroughtIron,
        bx, bz, e.tx, e.tz, e.nx, e.nz,
        0.025, 0.11, 0.135,
        plinthTopY + 0.16, plinthTopY + doorH,
        0.8, ironCol
      );
    }

    // 4. Shopfront awnings (max 2 per street edge >= 4.5 m)
    if (allowAwnings && e.segL >= 4.5) {
      const awBays = selectCenteredBays(nBays, 2);
      const awTopY = plinthTopY + 2.85;
      const proj = 1.05;
      const slopeDrop = proj * Math.tan((22 * Math.PI) / 180);
      const awBotY = awTopY - slopeDrop;
      const valanceH = 0.24;

      for (const bi of awBays) {
        const [bx, bz] = bayCenterXZ(bi);
        const awHW = Math.min(1.45, actualBayW * 0.41);
        const uSpan = (awHW * 2) / 1.0;

        // Sloped canvas canopy top & underside
        const tL: Vec3 = [bx - e.tx * awHW + e.nx * 0.04, awTopY, bz - e.tz * awHW + e.nz * 0.04];
        const tR: Vec3 = [bx + e.tx * awHW + e.nx * 0.04, awTopY, bz + e.tz * awHW + e.nz * 0.04];
        const fR: Vec3 = [bx + e.tx * awHW + e.nx * proj, awBotY, bz + e.tz * awHW + e.nz * proj];
        const fL: Vec3 = [bx - e.tx * awHW + e.nx * proj, awBotY, bz - e.tz * awHW + e.nz * proj];
        pushQuad(awningBucket, fL, fR, tR, tL, [0, 0], [uSpan, 0], [uSpan, 1], [0, 1], [e.nx * 0.37, 0.93, e.nz * 0.37], awningCol);
        pushQuad(awningBucket, tL, tR, fR, fL, [0, 1], [uSpan, 1], [uSpan, 0], [0, 0], [-e.nx * 0.37, -0.93, -e.nz * 0.37], awningCol);

        // Hanging front valance flap
        const vBL: Vec3 = [fL[0], awBotY - valanceH, fL[2]];
        const vBR: Vec3 = [fR[0], awBotY - valanceH, fR[2]];
        pushQuad(awningBucket, vBL, vBR, fR, fL, [0, 0], [uSpan, 0], [uSpan, 0.28], [0, 0.28], [e.nx, 0, e.nz], awningCol);
        pushQuad(awningBucket, vBR, vBL, fL, fR, [uSpan, 0], [0, 0], [0, 0.28], [uSpan, 0.28], [-e.nx, 0, -e.nz], awningCol);

        // Twin wrought-iron side support arms
        for (const side of [-1, 1]) {
          const sx = bx + e.tx * side * (awHW - 0.04);
          const sz = bz + e.tz * side * (awHW - 0.04);
          pushWallBox(
            out.wroughtIron,
            sx, sz, e.tx, e.tz, e.nx, e.nz,
            0.025, 0.02, proj,
            awBotY - 0.04, awBotY + 0.02,
            0.8, ironCol
          );
        }
      }
    }

    // 5. Wrought-iron balconies (max 3 per street edge >= 4.8 m)
    if (allowBalconies && e.segL >= 4.8 && floors >= 2) {
      const balcBays = selectCenteredBays(nBays, 3);
      let emittedBalc = 0;
      const maxFloorsBalc = balcBays.length < 2 ? Math.min(3, floors - 1) : 1;
      for (let f = 1; f <= maxFloorsBalc && emittedBalc < 3; f++) {
        const ySlabBot = plinthTopY + f * floorHeightM - 0.02;
        if (ySlabBot + 1.2 >= roofY) break;
        const ySlabTop = ySlabBot + 0.15;
        const railTop = ySlabTop + 0.94;
        const balcD = 0.82;

        for (const bi of balcBays) {
          if (emittedBalc >= 3) break;
          const [bx, bz] = bayCenterXZ(bi);
          const balcHW = Math.min(1.1, actualBayW * 0.42);
          // Stone balcony slab
          pushWallBox(
            out.trimStone,
            bx, bz, e.tx, e.tz, e.nx, e.nz,
            balcHW, -0.02, balcD,
            ySlabBot, ySlabTop,
            1.6, stoneCol
          );
          // 2 stone corbels
          for (const side of [-1, 1]) {
            const cx = bx + e.tx * side * (balcHW * 0.65);
            const cz = bz + e.tz * side * (balcHW * 0.65);
            pushWallBox(
              out.trimStone,
              cx, cz, e.tx, e.tz, e.nx, e.nz,
              0.09, -0.02, balcD * 0.65,
              ySlabBot - 0.28, ySlabBot,
              1.0, stoneCol
            );
          }
          // Front wrought-iron top & bottom rails
          pushWallBox(
            out.wroughtIron,
            bx, bz, e.tx, e.tz, e.nx, e.nz,
            balcHW - 0.02, balcD - 0.07, balcD - 0.02,
            railTop - 0.045, railTop,
            0.8, ironCol,
            true
          );
          pushWallBox(
            out.wroughtIron,
            bx, bz, e.tx, e.tz, e.nx, e.nz,
            balcHW - 0.02, balcD - 0.06, balcD - 0.025,
            ySlabTop + 0.06, ySlabTop + 0.1,
            0.8, ironCol,
            true
          );
          // Side rails
          for (const side of [-1, 1]) {
            const sx = bx + e.tx * side * (balcHW - 0.045);
            const sz = bz + e.tz * side * (balcHW - 0.045);
            pushWallBox(
              out.wroughtIron,
              sx, sz, e.tx, e.tz, e.nx, e.nz,
              0.025, 0.0, balcD - 0.02,
              railTop - 0.045, railTop,
              0.8, ironCol,
              true
            );
          }
          // 5 vertical balusters
          for (let k = 0; k < 5; k++) {
            const u = -1 + (k / 4) * 2;
            const kx = bx + e.tx * u * (balcHW - 0.06);
            const kz = bz + e.tz * u * (balcHW - 0.06);
            pushWallBox(
              out.wroughtIron,
              kx, kz, e.tx, e.tz, e.nx, e.nz,
              0.02, balcD - 0.065, balcD - 0.025,
              ySlabTop, railTop - 0.045,
              0.8, ironCol,
              true
            );
          }
          emittedBalc++;
        }
      }
    }

    // 6. Window sills & lintels (upper floors only; ground floor uses full-height storefronts/portals)
    if (allowWindowTrim && e.segL >= 4.2 && floors >= 2) {
      const trimBays = selectCenteredBays(nBays, 3, -1);
      const winHW = Math.min(0.76, actualBayW * 0.25);
      const winHH = Math.min(1.02, floorHeightM * 0.28);
      const maxTrimFloors = Math.min(3, floors - 1);
      for (let f = 1; f <= maxTrimFloors; f++) {
        const yMid = plinthTopY + (f + 0.5) * floorHeightM;
        if (yMid + winHH + 0.2 >= roofY) break;
        for (const bi of trimBays) {
          const [bx, bz] = bayCenterXZ(bi);
          // Sill
          pushWallBox(
            out.trimStone,
            bx, bz, e.tx, e.tz, e.nx, e.nz,
            winHW + 0.14, -0.02, 0.15,
            yMid - winHH - 0.12, yMid - winHH,
            1.4, stoneCol
          );
          // Lintel
          pushWallBox(
            out.trimStone,
            bx, bz, e.tx, e.tz, e.nx, e.nz,
            winHW + 0.16, -0.02, 0.12,
            yMid + winHH, yMid + winHH + 0.18,
            1.4, stoneCol
          );
        }
      }
    }
  }
}
