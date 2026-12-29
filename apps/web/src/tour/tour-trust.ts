/**
 * Pure DOM-free, zero-Three.js trustworthy coverage polygon & clipping utilities.
 * Limits the playable 3D replica to Centro Histórico + Costanera where OSM building
 * heights/levels are dense and verifiable, excluding outer empty road-stub tiles,
 * Chacarita's 0%-measured NE slope, and the low-confidence SW margin.
 * Uses only erasable TypeScript syntax so Node v24 `--test` runs it directly.
 */

export type Pt2 = [number, number];

export type TrustBuildingInput = {
  cx: number;
  cz: number;
  src: "measured" | "levels" | "estimated";
  id?: string;
};

export type TrustStats = {
  totalInZone: number;
  measuredInZone: number;
  levelsInZone: number;
  estimatedInZone: number;
  realPct: number;
  excludedBuildings: number;
  excludedChacarita: number;
  excludedOther: number;
};

/**
 * Verified Centro Histórico + Costanera Civic Corridor polygon in ENU (x=East, z=South).
 * Computed directly from real OSM height coverage (`measured` + `levels`) while retaining:
 * - Panteón Nacional (170.7, 54.6), Calle Palma, Plaza de los Héroes/Libertad/O'Leary/Democracia
 * - Palacio de López (-53.2, -490.4), Jardín Trasero, Parque Bicentenario
 * - Congreso / Diputados (91.8, -335.6), Senadores (171.1, -295.9)
 * - El Cabildo (322.7, -224.2), Plaza de Armas, Plaza del Cabildo
 * - Catedral Metropolitana (429.7, -26.1), Plaza de la Independencia, Teatro Municipal
 * - Iglesia de la Encarnación (-199.9, 285.6), Costanera José Asunción Flores & Cartel ASUNCIÓN (-61.1, -607.0)
 *
 * Excludes:
 * - Chacarita / Ricardo Brugada dense NE slope (x > 260..460, z < -110, ~2% measured)
 * - Empty outer road-stub tiles (-4_*, 3_*, 4_*, *_3, -3_-4)
 * - Far SW low-confidence corner (x < -380, z > 340, ~14% measured)
 * - Deep bay water beyond the pier/boats (z < -695)
 */
export const TRUSTED_ZONE_POLY: readonly Pt2[] = [
  // North waterfront edge (west Puerto/Aduanas -> Palacio -> Bicentenario -> Playa/Muelle)
  [-650, -640],
  [-480, -655],
  [-240, -675],
  [20, -692],
  [280, -678],
  [335, -625],
  // Step south around Chacarita NE slope (0% measured heights) while keeping Cabildo & Plaza del Cabildo generously framed
  [300, -490],
  [235, -455],
  [235, -355],
  [415, -325],
  [470, -255],
  [470, -125],
  // Swing east to keep Catedral Metropolitana (429.7, -26.1) + Plaza Independencia
  [495, -105],
  [505, 115],
  // East/SE corridor (high measured coverage: Plaza Uruguaya edge, BBVA, Ministerio Justicia)
  [585, 175],
  [615, 675],
  // South border (well-measured Centro Sur)
  [-260, 675],
  // Cut out SW low-confidence corner (x < -400, z > 390, 6-22% measured)
  [-380, 480],
  [-420, 385],
  [-655, 365],
];

/**
 * Axis-aligned bounding box of `TRUSTED_ZONE_POLY` for fast rejection & terrain/camera clamping.
 */
export function getPolyBounds(poly: readonly Pt2[]): {
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
} {
  let xMin = Infinity;
  let xMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const [x, z] of poly) {
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  return { xMax, xMin, zMax, zMin };
}

export function isPointInTrustPoly(x: number, z: number, poly: readonly Pt2[] = TRUSTED_ZONE_POLY): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function closestPointOnSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): Pt2 {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-8) return [ax, az];
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return [ax + dx * t, az + dz * t];
}

/**
 * Clamps `(x, z)` cleanly to the interior of `poly` (or its boundary edge if outside).
 */
export function clampPointToTrustPoly(
  x: number,
  z: number,
  poly: readonly Pt2[] = TRUSTED_ZONE_POLY,
  insetM = 0
): Pt2 {
  if (isPointInTrustPoly(x, z, poly)) return [x, z];
  let bestX = x;
  let bestZ = z;
  let bestD2 = Infinity;
  let sumX = 0;
  let sumZ = 0;
  for (let i = 0; i < poly.length; i++) {
    sumX += poly[i][0];
    sumZ += poly[i][1];
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % poly.length];
    const [cx, cz] = closestPointOnSegment(x, z, ax, az, bx, bz);
    const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestX = cx;
      bestZ = cz;
    }
  }
  if (insetM > 0) {
    const centX = sumX / poly.length;
    const centZ = sumZ / poly.length;
    const vx = centX - bestX;
    const vz = centZ - bestZ;
    const L = Math.hypot(vx, vz) || 1;
    bestX += (vx / L) * Math.min(insetM, L * 0.5);
    bestZ += (vz / L) * Math.min(insetM, L * 0.5);
  }
  return [bestX, bestZ];
}

/**
 * Clips a single segment AB against `poly`, returning zero or more sub-segments strictly inside `poly`.
 * Uses exact boundary edge intersection parameters so clipped roads terminate flush at the trust border.
 */
function clipSegmentToPoly(a: Pt2, b: Pt2, poly: readonly Pt2[]): Array<[Pt2, Pt2]> {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const ts: number[] = [0, 1];

  for (let i = 0; i < poly.length; i++) {
    const [cx, cz] = poly[i];
    const [ex, ez] = poly[(i + 1) % poly.length];
    const sx = ex - cx;
    const sz = ez - cz;
    const denom = dx * sz - dz * sx;
    if (Math.abs(denom) < 1e-9) continue;
    const qpx = cx - a[0];
    const qpz = cz - a[1];
    const t = (qpx * sz - qpz * sx) / denom;
    const u = (qpx * dz - qpz * dx) / denom;
    if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      ts.push(t);
    }
  }

  ts.sort((p, q) => p - q);
  const runs: Array<[Pt2, Pt2]> = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if (t1 - t0 < 1e-4) continue;
    const tm = 0.5 * (t0 + t1);
    const mx = a[0] + dx * tm;
    const mz = a[1] + dz * tm;
    if (!isPointInTrustPoly(mx, mz, poly)) continue;
    runs.push([
      [a[0] + dx * t0, a[1] + dz * t0],
      [a[0] + dx * t1, a[1] + dz * t1],
    ]);
  }
  return runs;
}

/**
 * Splits and clips a polyline against `poly`, returning continuous inside runs.
 */
export function clipPolylineToTrustPoly(
  pts: readonly Pt2[],
  poly: readonly Pt2[] = TRUSTED_ZONE_POLY
): Pt2[][] {
  if (pts.length < 2) return [];
  const out: Pt2[][] = [];
  let current: Pt2[] = [];

  for (let i = 0; i < pts.length - 1; i++) {
    const segs = clipSegmentToPoly(pts[i], pts[i + 1], poly);
    if (segs.length === 0) {
      if (current.length >= 2) out.push(current);
      current = [];
      continue;
    }
    for (const [s0, s1] of segs) {
      if (current.length === 0) {
        current.push(s0, s1);
      } else {
        const last = current[current.length - 1];
        if (Math.hypot(last[0] - s0[0], last[1] - s0[1]) <= 0.15) {
          current.push(s1);
        } else {
          if (current.length >= 2) out.push(current);
          current = [s0, s1];
        }
      }
    }
  }
  if (current.length >= 2) out.push(current);
  return out;
}

export function computeTrustStats(
  buildings: readonly TrustBuildingInput[],
  poly: readonly Pt2[] = TRUSTED_ZONE_POLY
): TrustStats {
  let measuredInZone = 0;
  let levelsInZone = 0;
  let estimatedInZone = 0;
  let excludedChacarita = 0;
  let excludedOther = 0;

  for (const b of buildings) {
    if (isPointInTrustPoly(b.cx, b.cz, poly)) {
      if (b.src === "measured") measuredInZone++;
      else if (b.src === "levels") levelsInZone++;
      else estimatedInZone++;
    } else if (b.cx > 220 && b.cz < 120) {
      excludedChacarita++;
    } else {
      excludedOther++;
    }
  }

  const totalInZone = measuredInZone + levelsInZone + estimatedInZone;
  const realPct = totalInZone > 0 ? Math.round(((measuredInZone + levelsInZone) / totalInZone) * 100) : 0;

  return {
    estimatedInZone,
    excludedBuildings: excludedChacarita + excludedOther,
    excludedChacarita,
    excludedOther,
    levelsInZone,
    measuredInZone,
    realPct,
    totalInZone,
  };
}
