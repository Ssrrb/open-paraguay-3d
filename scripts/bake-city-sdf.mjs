import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { buildGradedDem, deriveCostaneraShoreline } from "../apps/web/src/tour/tour-terrain.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const vendorCpp = path.join(repoRoot, "scripts/vendor/bake_sdf.cpp");
const cacheDir = path.join(repoRoot, ".cache");
const bakeBin = path.join(cacheDir, "bake_sdf");
const dataTourDir = path.join(repoRoot, "data/asuncion/tour");
const outDir = path.join(repoRoot, "apps/web/public/sdf");
const objPath = "/tmp/asuncion_city_sdf.obj";
const rawF16 = path.join(outDir, "centro.f16");
const outGz = path.join(outDir, "centro.f16.gz");
const outMeta = path.join(outDir, "centro.json");

const dupList = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "apps/web/src/tour/duplicate-landmark-ids.json"), "utf8")
);
const DUPLICATE_PART_IDS = new Set(dupList);

const BESPOKE_HEIGHTS = {
  w164810076: 29.0, // Catedral Metropolitana
  w524249086: 29.0, // Panteón de los Héroes
  w957263953: 24.0, // Palacio de López
  w164810570: 12.5, // El Cabildo
  w945166162: 18.0, // Cámara de Diputados
  w945167481: 16.0, // Cámara de Senadores
  w174310050: 22.0, // Iglesia de la Encarnación
  w277951940: 16.0, // Teatro Municipal
};

function signedAreaXZ(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    a += x0 * z1 - x1 * z0;
  }
  return a * 0.5;
}

function dedupeRing(raw) {
  const out = [];
  for (const p of raw) {
    if (out.length === 0 || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 0.05) {
      out.push([p[0], p[1]]);
    }
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 0.05) {
    out.pop();
  }
  return out;
}

function segsIntersect(a, b, c, d) {
  const ccw = (p1, p2, p3) => (p3[1] - p1[1]) * (p2[0] - p1[0]) > (p2[1] - p1[1]) * (p3[0] - p1[0]);
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}

function isSelfIntersecting(pts) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = pts[j];
      const d = pts[(j + 1) % n];
      if (segsIntersect(a, b, c, d)) return true;
    }
  }
  return false;
}

function orientRingCcwXZ(pts) {
  // In XZ viewed from +Y looking down, (x0*z1 - x1*z0) < 0 corresponds to CCW around +Y!
  // Check cross((b-a), (c-a))_y = (bz-az)*(cx-ax) - (bx-ax)*(cz-az) = -(dx1*dz2 - dz1*dx2).
  // So if signedAreaXZ > 0, reverse to get positive +Y normal on top cap via (i0, i1, i2) order.
  const copy = pts.map(([x, z]) => [x, z]);
  if (signedAreaXZ(copy) > 0) copy.reverse();
  return copy;
}

function pointInTriXZ(p, a, b, c) {
  const cross = (o, u, v) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function earClipXZ(ring) {
  // Expects ring oriented so signedAreaXZ < 0 (CCW viewed from +Y).
  const idx = ring.map((_, i) => i);
  const tris = [];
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
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross >= -1e-6) continue; // Reflex or collinear in CCW-from-+Y (negative cross)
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

function aabbRing(pts) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (maxX - minX < 0.2 || maxZ - minZ < 0.2) return null;
  // Already CCW viewed from +Y (signedAreaXZ < 0)
  return [[minX, minZ], [minX, maxZ], [maxX, maxZ], [maxX, minZ]];
}

function sampleDem(dem, x, z) {
  const { n, xMin, xMax, zMin, zMax, heights } = dem;
  const tx = (x - xMin) / (xMax - xMin);
  const tz = (z - zMin) / (zMax - zMin);
  const fx = Math.min(n - 1, Math.max(0, tx * (n - 1)));
  const fz = Math.min(n - 1, Math.max(0, tz * (n - 1)));
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const ix1 = Math.min(n - 1, ix + 1), iz1 = Math.min(n - 1, iz + 1);
  const dx = fx - ix, dz = fz - iz;
  return (
    heights[iz * n + ix] * (1 - dx) * (1 - dz) +
    heights[iz * n + ix1] * dx * (1 - dz) +
    heights[iz1 * n + ix] * (1 - dx) * dz +
    heights[iz1 * n + ix1] * dx * dz
  );
}

// 1. Compile bake_sdf.cpp if missing or stale
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });
const needBuild =
  !fs.existsSync(bakeBin) ||
  fs.statSync(vendorCpp).mtimeMs > fs.statSync(bakeBin).mtimeMs;
if (needBuild) {
  console.log("[sdf] Compiling scripts/vendor/bake_sdf.cpp -> .cache/bake_sdf");
  const comp = spawnSync("c++", ["-O3", "-std=c++17", "-pthread", vendorCpp, "-o", bakeBin], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: "inherit",
  });
  if (comp.status !== 0) process.exit(comp.status ?? 1);
}

// 2. Build closed outward-wound OBJ of all buildings + graded terrain slab
const rawDem = JSON.parse(fs.readFileSync(path.join(dataTourDir, "terrain_dem.json"), "utf8"));
const tilesDir = path.join(dataTourDir, "tiles");
const tileFiles = fs.readdirSync(tilesDir).filter((f) => f.endsWith(".json")).sort();
const allTiles = tileFiles.map((tf) => JSON.parse(fs.readFileSync(path.join(tilesDir, tf), "utf8")));
const allRoads = allTiles.flatMap((t) => t.roads);
const allBuildings = allTiles.flatMap((t) => t.buildings.filter((b) => !DUPLICATE_PART_IDS.has(b.id)));
const shoreline = deriveCostaneraShoreline(allRoads);
const dem = buildGradedDem(rawDem, allRoads, allBuildings, shoreline);
console.log(`[sdf] Graded DEM ${dem.n}x${dem.n} built from ${allRoads.length} roads & ${allBuildings.length} buildings`);

const vLines = [];
const fLines = [];
let vCount = 0;

function pushV(x, y, z) {
  vLines.push(`v ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`);
  return ++vCount;
}

function pushTri(a, b, c) {
  // Check non-zero area? Caller ensures valid closed manifold prisms.
  fLines.push(`f ${a} ${b} ${c}`);
}

let bldgCount = 0;
let obbFallbackCount = 0;
let skippedCount = 0;

for (const tile of allTiles) {
  for (const b of tile.buildings) {
    if (DUPLICATE_PART_IDS.has(b.id) || !b.pts || b.pts.length < 3) continue;
    let ring = dedupeRing(b.pts);
    if (ring.length < 3) {
      skippedCount++;
      continue;
    }
    const area = Math.abs(signedAreaXZ(ring));
    if (area < 1.0) {
      skippedCount++;
      continue;
    }
    let tris = null;
    if (!isSelfIntersecting(ring)) {
      ring = orientRingCcwXZ(ring);
      tris = earClipXZ(ring);
    }
    if (!tris) {
      const box = aabbRing(ring);
      if (!box) {
        skippedCount++;
        continue;
      }
      ring = orientRingCcwXZ(box);
      tris = earClipXZ(ring);
      obbFallbackCount++;
    }
    if (!tris) {
      skippedCount++;
      continue;
    }

    const h = BESPOKE_HEIGHTS[b.id] ?? b.h;
    let minG = Infinity;
    let maxG = -Infinity;
    let sumG = 0;
    let cntG = 0;
    for (let i = 0; i < ring.length; i++) {
      const p0 = ring[i];
      const p1 = ring[(i + 1) % ring.length];
      for (const [sx, sz] of [p0, [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5]]) {
        const gy = sampleDem(dem, sx, sz);
        if (gy < minG) minG = gy;
        if (gy > maxG) maxG = gy;
        sumG += gy;
        cntG++;
      }
    }
    const cgy = sampleDem(dem, b.cx, b.cz);
    if (cgy < minG) minG = cgy;
    if (cgy > maxG) maxG = cgy;
    const avgG = (sumG + cgy) / (cntG + 1);
    const slopeDelta = maxG - minG;
    const plinthTopY =
      slopeDelta > 1.2
        ? Math.min(maxG + 0.25, avgG + Math.min(2.2, slopeDelta * 0.45))
        : maxG + 0.15;
    const y0 = minG - 2.4;
    const y1 = Math.max(plinthTopY + 3.0, b.y + h);
    if (y1 <= y0 + 0.5) continue;

    const bot = ring.map(([x, z]) => pushV(x, y0, z));
    const top = ring.map(([x, z]) => pushV(x, y1, z));
    const n = ring.length;

    // Ring is CCW viewed from +Y: (a, b, c) has cross((b-a),(c-a)) with positive Y!
    // Verify: for ring (0,0) -> (0,1) -> (1,1) -> (1,0):
    //   signedAreaXZ = 0*1-0*0 + 0*1-1*1 + 1*0-1*1 + 1*0-0*0 = -2 (< 0).
    //   (top[0], top[1], top[2]): ab=(0,0,1), ac=(1,0,1), ab x ac = (0*1 - 1*0, 1*1 - 0*1, ...) = (0, +1, 0)!
    for (const [i0, i1, i2] of tris) {
      pushTri(top[i0], top[i1], top[i2]); // +Y outward
      pushTri(bot[i0], bot[i2], bot[i1]); // -Y outward
    }
    // Side walls: edge i -> j=(i+1)%n goes forward along CCW-from-+Y boundary.
    // Right-hand outward normal of wall quad (bot[i], bot[j], top[j], top[i]):
    //   (bot[j]-bot[i]) x (top[i]-bot[i]) for (0,0)->(0,1) is (0,0,1) x (0,1,0) = (-1, 0, 0) outward!
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      pushTri(bot[i], bot[j], top[j]);
      pushTri(bot[i], top[j], top[i]);
    }
    bldgCount++;
  }
}

// Closed 48x48 terrain heightfield slab covering x: [-680, 640], z: [-704, 696], bottom y = -6.0
const G = 48;
const xLo = -680, xHi = 640;
const zLo = -704, zHi = 696;
const yBot = -6.0;
const topGrid = [];
const botGrid = [];
for (let iz = 0; iz <= G; iz++) {
  const z = zLo + (iz / G) * (zHi - zLo);
  for (let ix = 0; ix <= G; ix++) {
    const x = xLo + (ix / G) * (xHi - xLo);
    const y = Math.max(yBot + 0.5, sampleDem(dem, x, z));
    topGrid.push(pushV(x, y, z));
    botGrid.push(pushV(x, yBot, z));
  }
}
const stride = G + 1;
const gid = (arr, ix, iz) => arr[iz * stride + ix];

for (let iz = 0; iz < G; iz++) {
  for (let ix = 0; ix < G; ix++) {
    const t00 = gid(topGrid, ix, iz);
    const t10 = gid(topGrid, ix + 1, iz);
    const t01 = gid(topGrid, ix, iz + 1);
    const t11 = gid(topGrid, ix + 1, iz + 1);
    // +Y outward: (t00, t01, t11) and (t00, t11, t10)
    pushTri(t00, t01, t11);
    pushTri(t00, t11, t10);

    const b00 = gid(botGrid, ix, iz);
    const b10 = gid(botGrid, ix + 1, iz);
    const b01 = gid(botGrid, ix, iz + 1);
    const b11 = gid(botGrid, ix + 1, iz + 1);
    // -Y outward
    pushTri(b00, b11, b01);
    pushTri(b00, b10, b11);
  }
}
// Perimeter walls closing terrain slab
for (let ix = 0; ix < G; ix++) {
  // North edge (iz=0, outward -Z): going +X -> (t10 - t00) x (b00 - t00) = (+X) x (-Y) = -Z
  pushTri(gid(topGrid, ix, 0), gid(topGrid, ix + 1, 0), gid(botGrid, ix + 1, 0));
  pushTri(gid(topGrid, ix, 0), gid(botGrid, ix + 1, 0), gid(botGrid, ix, 0));
  // South edge (iz=G, outward +Z)
  pushTri(gid(topGrid, ix + 1, G), gid(topGrid, ix, G), gid(botGrid, ix, G));
  pushTri(gid(topGrid, ix + 1, G), gid(botGrid, ix, G), gid(botGrid, ix + 1, G));
}
for (let iz = 0; iz < G; iz++) {
  // West edge (ix=0, outward -X): going +Z -> (+Z) x (-Y) = +X, so reverse!
  pushTri(gid(topGrid, 0, iz + 1), gid(topGrid, 0, iz), gid(botGrid, 0, iz));
  pushTri(gid(topGrid, 0, iz + 1), gid(botGrid, 0, iz), gid(botGrid, 0, iz + 1));
  // East edge (ix=G, outward +X)
  pushTri(gid(topGrid, G, iz), gid(topGrid, G, iz + 1), gid(botGrid, G, iz + 1));
  pushTri(gid(topGrid, G, iz), gid(botGrid, G, iz + 1), gid(botGrid, G, iz));
}

fs.writeFileSync(objPath, `${vLines.join("\n")}\n${fLines.join("\n")}\n`);
console.log(
  `[sdf] Wrote ${objPath}: ${bldgCount} buildings (${obbFallbackCount} OBB fallbacks, ${skippedCount} skipped), ${vCount} verts, ${fLines.length} tris`
);

// 3. Bake + brute-force validate 2000 random voxels
const dims = [224, 56, 224];
const min = [-680, -2, -704];
const span = [1320, 120, 1400];
console.log("[sdf] Running bake_sdf with --validate 2000...");
const bakeRes = spawnSync(
  bakeBin,
  [
    "--obj", objPath,
    "--lo", String(min[0]), String(min[1]), String(min[2]),
    "--span", String(span[0]), String(span[1]), String(span[2]),
    "--res-xyz", String(dims[0]), String(dims[1]), String(dims[2]),
    "--clip", "24.0",
    "--reach", "16.0",
    "--f16",
    "--validate", "2000",
    "--out", rawF16,
  ],
  { cwd: repoRoot, encoding: "utf8", stdio: "inherit" }
);
if (bakeRes.status !== 0) {
  console.error(`[sdf] bake_sdf failed with exit ${bakeRes.status}`);
  process.exit(bakeRes.status ?? 1);
}

// 4. Verify raw byte count and gzip -9
const rawBytes = fs.readFileSync(rawF16);
const expectedBytes = dims[0] * dims[1] * dims[2] * 2;
if (rawBytes.length !== expectedBytes) {
  throw new Error(`Expected ${expectedBytes} bytes in centro.f16, got ${rawBytes.length}`);
}
const gzBytes = zlib.gzipSync(rawBytes, { level: 9 });
fs.writeFileSync(outGz, gzBytes);
fs.unlinkSync(rawF16);

const meta = {
  dims,
  min,
  span,
  format: "f16",
  radius: 14.0,
  bias: 0.85,
  intensity: 0.68,
};
fs.writeFileSync(outMeta, `${JSON.stringify(meta, null, 2)}\n`);
console.log(
  `[sdf] OK ${outGz} (${(gzBytes.length / 1024).toFixed(1)} KB from ${(rawBytes.length / 1024 / 1024).toFixed(2)} MB raw) + centro.json`
);
