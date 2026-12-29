import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import duplicateIds from "./duplicate-landmark-ids.json";
import {
  sampleDem,
  type TourBuilding,
  type TourMonumentSlot,
  type TourTerrain,
} from "./tour-types";

/**
 * Shared single-source-of-truth duplicate overlapping OSM landmark footprints
 * skipped in favor of the primary detailed footprint (also read by scripts/bake-city-sdf.mjs).
 */
const DUPLICATE_PART_IDS = new Set<string>(duplicateIds);

export const MONUMENT_GLB_CONFIG: Record<string, TourMonumentSlot> = {
  w164810076: { id: "w164810076", file: "catedral.glb", realH: 29, rotOffsetY: 0 },
  w524249086: { id: "w524249086", file: "panteon.glb", realH: 29, rotOffsetY: 0 },
  w957263953: { id: "w957263953", file: "palacio.glb", realH: 24, rotOffsetY: Math.PI / 2 },
  w164810570: { id: "w164810570", file: "cabildo.glb", realH: 12.5, rotOffsetY: 0 },
};

const gltfCache = new Map<string, Promise<GLTF>>();
const gltfLoader = new GLTFLoader();

function loadCachedGltf(url: string): Promise<GLTF> {
  const existing = gltfCache.get(url);
  if (existing) return existing;
  const { promise, resolve, reject } = Promise.withResolvers<GLTF>();
  gltfLoader.load(url, resolve, undefined, reject);
  gltfCache.set(url, promise);
  return promise;
}

export function clearMonumentCache(): void {
  gltfCache.clear();
}

export function shouldSkipDuplicateLandmark(b: TourBuilding): boolean {
  return DUPLICATE_PART_IDS.has(b.id);
}

export function isBespokeLandmark(b: TourBuilding): boolean {
  return (
    b.id === "w164810076" || // Catedral Metropolitana
    b.id === "w524249086" || // Panteón de los Héroes
    b.id === "w957263953" || // Palacio de López
    b.id === "w164810570" || // El Cabildo
    b.id === "w945166162" || // Cámara de Diputados
    b.id === "w945167481" || // Cámara de Senadores
    b.id === "w174310050" || // Iglesia de la Encarnación
    b.id === "w277951940" || // Teatro Municipal
    b.id === "w259358008" || // Hotel Guaraní (triangular modernist tower)
    b.id === "w133149686" // Hotel Guaraní (modernist podium)
  );
}

function orientAxes(pts: Array<[number, number]>, cx: number, cz: number) {
  let bestLen = 0;
  let bestAng = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    const L = Math.hypot(x1 - x0, z1 - z0);
    if (L > bestLen) {
      bestLen = L;
      bestAng = Math.atan2(z1 - z0, x1 - x0);
    }
  }
  const ca = Math.cos(bestAng);
  const sa = Math.sin(bestAng);
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const [x, z] of pts) {
    const dx = x - cx;
    const dz = z - cz;
    const u = dx * ca + dz * sa;
    const v = -dx * sa + dz * ca;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  return {
    ang: bestAng,
    len: Math.max(8, uMax - uMin),
    wid: Math.max(8, vMax - vMin),
  };
}

function minCornerDem(dem: TourTerrain, pts: Array<[number, number]>, fallback: number): number {
  let m = fallback;
  for (const [x, z] of pts) {
    const h = sampleDem(dem, x, z);
    if (h < m) m = h;
  }
  return m;
}

function signedArea2D(pts: Array<[number, number]>): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    a += x0 * z1 - x1 * z0;
  }
  return a * 0.5;
}

/** Offsets a 2D XZ polygon outward (positive delta) or inward (negative delta) with clamped miters. */
function offsetPolygon2D(pts: Array<[number, number]>, delta: number): Array<[number, number]> {
  const n = pts.length;
  if (n < 3) return pts;
  const ccw = signedArea2D(pts) > 0;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const d0x = curr[0] - prev[0];
    const d0z = curr[1] - prev[1];
    const l0 = Math.hypot(d0x, d0z) || 1;
    // Outward normal in XZ (since +Y is up, screen-right for CCW edge (dx,dz) is (dz, -dx))
    const n0x = ccw ? d0z / l0 : -d0z / l0;
    const n0z = ccw ? -d0x / l0 : d0x / l0;

    const d1x = next[0] - curr[0];
    const d1z = next[1] - curr[1];
    const l1 = Math.hypot(d1x, d1z) || 1;
    const n1x = ccw ? d1z / l1 : -d1z / l1;
    const n1z = ccw ? -d1x / l1 : d1x / l1;

    const bx = n0x + n1x;
    const bz = n0z + n1z;
    const bLen = Math.hypot(bx, bz);
    if (bLen < 1e-4) {
      out.push([curr[0] + n0x * delta, curr[1] + n0z * delta]);
    } else {
      const mx = bx / bLen;
      const mz = bz / bLen;
      const dot = Math.max(0.45, Math.abs(mx * n0x + mz * n0z));
      const scale = Math.min(2.0, 1 / dot);
      out.push([curr[0] + mx * delta * scale, curr[1] + mz * delta * scale]);
    }
  }
  return out;
}

function shapeFromLocalXZ(pts: Array<[number, number]>): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(pts[0][0], -pts[0][1]);
  for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], -pts[i][1]);
  s.closePath();
  return s;
}

function extrudeXZ(pts: Array<[number, number]>, yBot: number, height: number, mat: THREE.Material, castShadow = true): THREE.Mesh {
  const geo = new THREE.ExtrudeGeometry(shapeFromLocalXZ(pts), {
    bevelEnabled: false,
    depth: Math.max(0.08, height),
    steps: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, yBot, 0);
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = castShadow;
  m.receiveShadow = true;
  return m;
}

function mkMat(color: number, roughness = 0.78, metalness = 0.04) {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness });
}

function addBox(
  g: THREE.Group,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
  shadow = true
) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  g.add(m);
  return m;
}

function addGableRoof(
  g: THREE.Group,
  length: number,
  width: number,
  height: number,
  yBase: number,
  mat: THREE.Material
) {
  const s = new THREE.Shape();
  s.moveTo(-width / 2, 0);
  s.lineTo(0, height);
  s.lineTo(width / 2, 0);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { bevelEnabled: false, depth: length, steps: 1 });
  geo.translate(0, 0, -length / 2);
  geo.rotateY(Math.PI / 2);
  const m = new THREE.Mesh(geo, mat);
  m.position.y = yBase;
  m.castShadow = true;
  m.receiveShadow = true;
  g.add(m);
  return m;
}

function landmarkMats() {
  return {
    ivory: mkMat(0xefe8d9, 0.8),
    cream: mkMat(0xe7dbc6, 0.82),
    ochre: mkMat(0xdec59a, 0.8),
    trim: mkMat(0xfaf6ee, 0.72),
    stone: mkMat(0xcac0ad, 0.86),
    terracotta: mkMat(0xa85239, 0.84),
    dome: mkMat(0xd4cbb8, 0.56, 0.14),
    gold: mkMat(0xc8a24b, 0.35, 0.75),
    glass: mkMat(0x3a6e92, 0.14, 0.62),
    darkArch: mkMat(0x28303a, 0.9),
    iron: mkMat(0x252930, 0.48, 0.72),
    concrete: mkMat(0xd7d8d6, 0.8),
    redFlag: mkMat(0xd52b1e, 0.8),
    blueFlag: mkMat(0x0038a8, 0.8),
    whiteFlag: mkMat(0xffffff, 0.8),
    brick: mkMat(0x9e5942, 0.86),
  };
}

let warnedMonumentFiles = new Set<string>();

/**
 * Asynchronously loads a Sculta+Hullyeah conditioned GLB monument into `group`,
 * replacing procedural fallback meshes cleanly while keeping `pickMesh` intact.
 */
export async function loadMonumentGlb(
  b: TourBuilding,
  group: THREE.Group,
  pickMesh: THREE.Mesh,
  onMesh?: (mesh: THREE.Mesh) => void,
  basePath = import.meta.env.BASE_URL
): Promise<boolean> {
  const slot = MONUMENT_GLB_CONFIG[b.id];
  if (!slot) return false;
  const url = `${basePath.replace(/\/+$/, "")}/monuments/${slot.file}`;
  try {
    const gltf = await loadCachedGltf(url);
    const clone = gltf.scene.clone(true);
    clone.rotation.y = slot.rotOffsetY;
    if (slot.scale && slot.scale !== 1) clone.scale.setScalar(slot.scale);

    // Replace procedural fallback children while preserving the invisible pickMesh
    const toRemove = group.children.filter((ch) => ch !== pickMesh);
    for (const ch of toRemove) {
      ch.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          const ms = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of ms) m?.dispose();
        }
      });
      group.remove(ch);
    }

    clone.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        // Clone materials per landmark instance only when needed for safe disposal
        const ms = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of ms) {
          if (m instanceof THREE.MeshStandardMaterial) {
            // Balance Hullyeah baked self-AO with macro Fast-SDF-AO to avoid dark base seams
            m.aoMapIntensity = 0.52;
            m.needsUpdate = true;
          }
        }
        onMesh?.(obj);
      }
    });

    group.add(clone);
    return true;
  } catch (err) {
    if (!warnedMonumentFiles.has(slot.file)) {
      warnedMonumentFiles.add(slot.file);
      console.warn(`[monuments] Retaining procedural fallback for ${slot.file}:`, err);
    }
    return false;
  }
}

/**
 * Builds an oriented multi-part architectural landmark.
 * Priority monuments start with a lightweight procedural placeholder and swap in
 * Sculta+Hullyeah GLBs once loaded; the other 4 bespoke landmarks use upgraded detail.
 */
export function buildBespokeLandmark(
  b: TourBuilding,
  dem: TourTerrain
): { group: THREE.Group; pickMesh: THREE.Mesh; building: TourBuilding } {
  const mat = landmarkMats();
  const group = new THREE.Group();
  const { ang, len, wid } = orientAxes(b.pts, b.cx, b.cz);
  const baseDem = minCornerDem(dem, b.pts, b.y);
  const skirt = Math.max(2.5, b.y - baseDem + 2.5);

  group.position.set(b.cx, b.y, b.cz);
  group.rotation.y = -ang;

  let realH = b.h;
  let pickBox: THREE.Mesh;

  if (b.id === "w164810076") {
    // --- CATEDRAL METROPOLITANA (fallback while catedral.glb streams in) ---
    realH = 29;
    const L = Math.min(len, 66);
    const W = Math.min(wid, 28);
    const naveH = 14.5;
    addBox(group, L + 3, skirt + 1.8, W + 3, 0, (-skirt + 1.8) / 2, 0, mat.stone);
    addBox(group, L * 0.86, 9.5, W, 1.5, 1.8 + 4.75, 0, mat.ivory);
    addBox(group, L * 0.84, naveH, W * 0.56, 2.0, 1.8 + naveH / 2, 0, mat.cream);
    addGableRoof(group, L * 0.84 + 0.4, W * 0.58, 4.2, 1.8 + naveH + 0.4, mat.terracotta);
    for (const s of [-1, 1]) {
      addBox(group, 6.2, 24.3, 6.2, -L * 0.42 + 0.5, 1.8 + 12.15, s * (W * 0.36), mat.ivory);
    }
    const dome = new THREE.Mesh(new THREE.SphereGeometry(5.0, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat.dome);
    dome.position.set(L * 0.22, 1.8 + naveH + 4.8, 0);
    group.add(dome);
    pickBox = addBox(group, L, 20, W, 0, 10, 0, mat.ivory, false);
    pickBox.visible = false;
  } else if (b.id === "w524249086") {
    // --- PANTEÓN NACIONAL DE LOS HÉROES (fallback while panteon.glb streams in) ---
    realH = 29;
    const s = Math.min(len, wid) * 0.92;
    addBox(group, s + 5, skirt + 1.4, s + 5, 0, (-skirt + 1.4) / 2, 0, mat.stone);
    addBox(group, s * 0.92, 11.2, s * 0.92, 0, 1.4 + 5.6, 0, mat.cream);
    const drumR = s * 0.34;
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(drumR, drumR * 1.05, 7.6, 16), mat.cream);
    drum.position.set(0, 1.4 + 15.4, 0);
    group.add(drum);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(drumR, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat.dome);
    dome.position.set(0, 1.4 + 19.6, 0);
    group.add(dome);
    pickBox = addBox(group, s, 24, s, 0, 12, 0, mat.ivory, false);
    pickBox.visible = false;
  } else if (b.id === "w957263953") {
    // --- PALACIO DE LÓPEZ (fallback while palacio.glb streams in) ---
    realH = 24;
    const W = Math.min(len, 62);
    const D = Math.min(wid, 36);
    addBox(group, W + 4, skirt + 1.4, D + 4, 0, (-skirt + 1.4) / 2, 0, mat.stone);
    addBox(group, W, 11.2, D * 0.42, 0, 1.4 + 5.6, 0, mat.ivory);
    addBox(group, 9.4, 21.5, 9.4, 0, 1.4 + 10.75, 0, mat.ivory);
    pickBox = addBox(group, W, 18, D, 0, 9, 0, mat.ivory, false);
    pickBox.visible = false;
  } else if (b.id === "w164810570") {
    // --- EL CABILDO (fallback while cabildo.glb streams in) ---
    realH = 12.5;
    const L = Math.min(len, 42);
    const W = Math.min(wid, 18);
    addBox(group, L + 2, skirt + 0.8, W + 2, 0, (-skirt + 0.8) / 2, 0, mat.stone);
    addBox(group, L, 9.2, W, 0, 0.8 + 4.6, 0, mat.ivory);
    addGableRoof(group, L + 0.4, W + 0.6, 3.2, 0.8 + 9.5, mat.terracotta);
    pickBox = addBox(group, L, 12, W, 0, 6, 0, mat.ivory, false);
    pickBox.visible = false;
  } else if (b.id === "w945166162" || b.id === "w945167481") {
    // --- CONGRESO NACIONAL: CÁMARA DE DIPUTADOS & SENADORES ---
    // Built directly from the real joined OSM polygon footprints (aligned 1:1 along their shared seam),
    // anchored cleanly into the 9.1 m barranca slope, matching the real contemporary glass & white-fascia architecture.
    const isSenadores = b.id === "w945167481";
    const COMMON_DATUM_Y = 22.8;
    const baseOffset = COMMON_DATUM_Y - b.y;
    const wallH = isSenadores ? 15.2 : 13.8;
    realH = wallH;

    group.rotation.y = 0;
    const worldPts = b.pts.map(([px, pz]) => [px, pz] as [number, number]);
    const localPts: Array<[number, number]> = worldPts.map(([px, pz]) => [px - b.cx, pz - b.cz]);

    const darkGlass = mkMat(0x1b2e3a, 0.14, 0.72);
    const whiteFascia = mkMat(0xe2e3e0, 0.68, 0.08);
    const warmSoffit = mkMat(0xcac4b8, 0.82, 0.04);
    const roofDeck = mkMat(0x5d6266, 0.9, 0.06);
    const darkStone = mkMat(0x8e8980, 0.86, 0.05);
    const steelRail = mkMat(0x4b535c, 0.42, 0.76);
    const skylightGlass = mkMat(0x3a647c, 0.16, 0.65);

    const minDem = minCornerDem(dem, worldPts, b.y);
    const plinthBot = minDem - 3.2 - b.y;
    const plinthTop = baseOffset + 1.1;

    // Detect the shared internal seam between Diputados & Senadores so columns/railings skip it cleanly
    const isSeamMid = (wx: number, wz: number): boolean => {
      // Seam runs approx from [82.2, -277.1] to [139.25, -343.1]
      const ax = 82.2, az = -277.1, bx = 139.25, bz = -343.1;
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((wx - ax) * dx + (wz - az) * dz) / l2));
      return Math.hypot(wx - (ax + t * dx), wz - (az + t * dz)) < 4.5;
    };

    // 1. Slope-anchored stone retaining plinth matching real polygon (+0.85 m stepped apron)
    const plinthPts = offsetPolygon2D(localPts, 0.85);
    group.add(extrudeXZ(plinthPts, plinthBot, plinthTop - plinthBot, darkStone, true));

    // Subtle ground entry slab hugging the footprint (+0.25 m)
    const slabPts = offsetPolygon2D(localPts, 0.25);
    group.add(extrudeXZ(slabPts, plinthTop - 0.12, 0.36, whiteFascia, false));

    // 2. Recessed dark charcoal-emerald reflective curtain-wall glass core
    const glassPts = offsetPolygon2D(localPts, -1.25);
    const coreBot = plinthTop + 0.22;
    const coreH = wallH - 1.55;
    group.add(extrudeXZ(glassPts, coreBot, coreH, darkGlass, true));

    // 3. Horizontal concrete floor slab bands & exterior white catwalk maintenance rails
    const floors = isSenadores ? 4 : 3;
    const bandPts = offsetPolygon2D(localPts, -0.95);
    const railPts = offsetPolygon2D(localPts, -0.32);
    for (let fl = 1; fl <= floors; fl++) {
      const fy = coreBot + (fl / (floors + 0.35)) * coreH;
      group.add(extrudeXZ(bandPts, fy, 0.42, whiteFascia, false));
      // Sleek aluminum balcony rail along exposed edges
      for (let i = 0; i < railPts.length; i++) {
        const j = (i + 1) % railPts.length;
        const [x0, z0] = railPts[i];
        const [x1, z1] = railPts[j];
        const mx = (x0 + x1) * 0.5 + b.cx;
        const mz = (z0 + z1) * 0.5 + b.cz;
        if (isSeamMid(mx, mz)) continue;
        const segL = Math.hypot(x1 - x0, z1 - z0);
        if (segL < 1.2) continue;
        const ang = Math.atan2(z1 - z0, x1 - x0);
        const rail = new THREE.Mesh(new THREE.BoxGeometry(segL, 0.08, 0.08), steelRail);
        rail.position.set((x0 + x1) * 0.5, fy + 1.15, (z0 + z1) * 0.5);
        rail.rotation.y = -ang;
        group.add(rail);
        const midBar = new THREE.Mesh(new THREE.BoxGeometry(segL, 0.05, 0.05), steelRail);
        midBar.position.set((x0 + x1) * 0.5, fy + 0.78, (z0 + z1) * 0.5);
        midBar.rotation.y = -ang;
        group.add(midBar);
      }
    }

    // 4. Perimeter structural white columns & glass mullions along non-seam edges
    const colPts = offsetPolygon2D(localPts, -0.55);
    const colGeo = new THREE.BoxGeometry(0.68, coreH + 0.4, 0.68);
    const mullionGeo = new THREE.BoxGeometry(0.18, coreH, 0.24);
    for (let i = 0; i < colPts.length; i++) {
      const j = (i + 1) % colPts.length;
      const [ax, az] = colPts[i];
      const [bx, bz] = colPts[j];
      const segL = Math.hypot(bx - ax, bz - az);
      const midWx = (ax + bx) * 0.5 + b.cx;
      const midWz = (az + bz) * 0.5 + b.cz;
      if (isSeamMid(midWx, midWz) || segL < 2.2) continue;
      const ang = Math.atan2(bz - az, bx - ax);

      const nCols = Math.max(1, Math.round(segL / 9.0));
      for (let c = 0; c <= nCols; c++) {
        const t = c / nCols;
        const cm = new THREE.Mesh(colGeo, whiteFascia);
        cm.position.set(ax + (bx - ax) * t, coreBot + coreH * 0.5, az + (bz - az) * t);
        cm.rotation.y = -ang;
        cm.castShadow = true;
        cm.receiveShadow = true;
        group.add(cm);
      }

      const [gx0, gz0] = glassPts[i];
      const [gx1, gz1] = glassPts[j];
      const nMul = Math.max(2, Math.round(segL / 3.2));
      for (let mIdx = 1; mIdx < nMul; mIdx++) {
        const t = mIdx / nMul;
        const mm = new THREE.Mesh(mullionGeo, steelRail);
        mm.position.set(gx0 + (gx1 - gx0) * t, coreBot + coreH * 0.5, gz0 + (gz1 - gz0) * t);
        mm.rotation.y = -ang;
        group.add(mm);
      }
    }

    // 5. Iconic wide cantilevered overhanging white fascia roof canopy + recessed dark roof deck
    const canopyY = coreBot + coreH;
    const canopyPts = offsetPolygon2D(localPts, 0.95);
    const soffitPts = offsetPolygon2D(localPts, 0.85);
    group.add(extrudeXZ(soffitPts, canopyY - 0.16, 0.24, warmSoffit, false));
    group.add(extrudeXZ(canopyPts, canopyY + 0.08, 1.05, whiteFascia, true));

    // Recessed dark membrane roof deck + perimeter parapet reveal
    const deckPts = offsetPolygon2D(localPts, -0.45);
    group.add(extrudeXZ(deckPts, canopyY + 1.08, 0.2, roofDeck, false));

    // 6. Cleanly separated skylight atrium (with mullion bars) & low rooftop penthouse volume
    const coreDeckY = canopyY + 1.26;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const toLocalXZ = (u: number, v: number): [number, number] => [u * ca - v * sa, u * sa + v * ca];

    const atriumLen = Math.min(len * 0.34, 21);
    const atriumWid = Math.min(wid * 0.22, 10);
    const [axPos, azPos] = toLocalXZ(isSenadores ? 9 : -8, isSenadores ? -3 : 3);
    const atrium = new THREE.Mesh(new THREE.BoxGeometry(atriumLen, 1.25, atriumWid), whiteFascia);
    atrium.position.set(axPos, coreDeckY + 0.62, azPos);
    atrium.rotation.y = -ang;
    atrium.castShadow = true;
    atrium.receiveShadow = true;
    group.add(atrium);
    const skyCap = new THREE.Mesh(new THREE.BoxGeometry(atriumLen - 1.1, 0.2, atriumWid - 1.1), skylightGlass);
    skyCap.position.set(axPos, coreDeckY + 1.3, azPos);
    skyCap.rotation.y = -ang;
    group.add(skyCap);
    // Crisp white skylight glazing ribs
    for (let s = -2; s <= 2; s++) {
      const [rx, rz] = toLocalXZ((isSenadores ? 9 : -8) + s * ((atriumLen - 1.6) / 5), isSenadores ? -3 : 3);
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.26, atriumWid - 1.0), whiteFascia);
      rib.position.set(rx, coreDeckY + 1.34, rz);
      rib.rotation.y = -ang;
      group.add(rib);
    }

    // Separate low technical penthouse volume strictly opposite the skylight atrium (no overlap!)
    const mechLen = Math.min(len * 0.22, 14);
    const mechWid = Math.min(wid * 0.2, 9);
    const [mxPos, mzPos] = toLocalXZ(isSenadores ? -13 : 12, isSenadores ? 4 : -4);
    const mechMesh = new THREE.Mesh(new THREE.BoxGeometry(mechLen, isSenadores ? 1.9 : 1.55, mechWid), whiteFascia);
    mechMesh.position.set(mxPos, coreDeckY + (isSenadores ? 0.95 : 0.78), mzPos);
    mechMesh.rotation.y = -ang;
    mechMesh.castShadow = true;
    mechMesh.receiveShadow = true;
    group.add(mechMesh);
    const mechCap = new THREE.Mesh(new THREE.BoxGeometry(mechLen - 0.8, 0.16, mechWid - 0.8), roofDeck);
    mechCap.position.set(mxPos, coreDeckY + (isSenadores ? 1.94 : 1.6), mzPos);
    mechCap.rotation.y = -ang;
    group.add(mechCap);

    // 7. Paraguayan flag hoisted on a sleek plaza-level civic mast outside the Senadores corner
    if (isSenadores) {
      const fx = 28;
      const fz = 16;
      const fGround = sampleDem(dem, b.cx + fx, b.cz + fz) - b.y;
      const mastH = 14.5;
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, mastH, 10), whiteFascia);
      mast.position.set(fx, fGround + mastH * 0.5, fz);
      mast.castShadow = true;
      group.add(mast);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.72, 0.65, 10), darkStone);
      base.position.set(fx, fGround + 0.32, fz);
      group.add(base);
      addBox(group, 3.4, 0.62, 0.08, fx + 1.7, fGround + mastH - 0.55, fz, mat.redFlag, false);
      addBox(group, 3.4, 0.62, 0.08, fx + 1.7, fGround + mastH - 1.17, fz, mat.whiteFlag, false);
      addBox(group, 3.4, 0.62, 0.08, fx + 1.7, fGround + mastH - 1.79, fz, mat.blueFlag, false);
    }

    pickBox = extrudeXZ(localPts, plinthBot, coreBot + coreH + 1.3 - plinthBot, whiteFascia, false);
    pickBox.visible = false;
    group.add(pickBox);
  } else if (b.id === "w174310050") {
    // --- IGLESIA DE LA ENCARNACIÓN ---
    // Brick/cream basilica, stepped podium, 6 arched clerestory bays, crossing drum + dome + lantern,
    // front portico pilasters & pediment, pitched tile roof.
    realH = 22;
    const L = Math.min(len, 54);
    const W = Math.min(wid, 30);
    // Stepped podium
    addBox(group, L + 3.2, skirt + 1.2, W + 3.2, 0, (-skirt + 1.2) / 2, 0, mat.stone);
    addBox(group, L + 1.2, 0.55, W + 1.2, 0, 1.15, 0, mat.stone);
    // Side aisles & central nave
    addBox(group, L * 0.88, 11.4, W, 0, 1.4 + 5.7, 0, mat.brick);
    addBox(group, L * 0.88 + 0.7, 0.75, W + 0.7, 0, 1.4 + 11.4, 0, mat.trim);
    addBox(group, L * 0.82, 16.5, W * 0.56, 0, 1.4 + 8.25, 0, mat.cream);
    addBox(group, L * 0.82 + 0.8, 0.85, W * 0.56 + 0.8, 0, 1.4 + 16.5, 0, mat.trim);
    // Pitched terracotta roof
    addGableRoof(group, L * 0.82 + 0.6, W * 0.59, 4.2, 1.4 + 16.9, mat.terracotta);
    // 6 arched clerestory bays per side
    for (let i = 0; i < 6; i++) {
      const bx = (i - 2.5) * (L * 0.125);
      for (const s of [-1, 1]) {
        addBox(group, 1.75, 3.6, 0.3, bx, 1.4 + 13.6, s * (W * 0.28 + 0.08), mat.darkArch, false);
        addBox(group, 1.85, 3.8, 0.3, bx, 1.4 + 5.8, s * (W * 0.5 + 0.08), mat.darkArch, false);
        addBox(group, 0.7, 10.6, 0.5, bx + 3.2, 1.4 + 5.3, s * (W * 0.5 + 0.2), mat.trim, false);
      }
    }
    // Front portico pilasters, recessed portal & triangular pediment
    const fx = -L * 0.43;
    addBox(group, 2.2, 16.2, W * 0.58, fx, 1.4 + 8.1, 0, mat.cream);
    for (let c = -2; c <= 2; c++) {
      addBox(group, 0.9, 13.2, 0.9, fx - 1.35, 1.4 + 6.6, c * (W * 0.11), mat.trim);
    }
    addBox(group, 0.7, 5.2, 3.4, fx - 1.1, 1.4 + 2.6, 0, mat.darkArch, false);
    const ped = new THREE.Shape();
    ped.moveTo(-W * 0.31, 0);
    ped.lineTo(0, 3.8);
    ped.lineTo(W * 0.31, 0);
    ped.closePath();
    const pedGeo = new THREE.ExtrudeGeometry(ped, { bevelEnabled: false, depth: 1.6 });
    pedGeo.rotateY(Math.PI / 2);
    const pedMesh = new THREE.Mesh(pedGeo, mat.trim);
    pedMesh.position.set(fx - 1.6, 1.4 + 16.4, 0);
    pedMesh.castShadow = true;
    group.add(pedMesh);

    // Crossing drum + dome + lantern
    const dx = L * 0.16;
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 5.5, 4.4, 20), mat.cream);
    drum.position.set(dx, 1.4 + 19.2, 0);
    drum.castShadow = true;
    group.add(drum);
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(5.15, 22, 14, 0, Math.PI * 2, 0, Math.PI / 2),
      mat.terracotta
    );
    dome.position.set(dx, 1.4 + 21.4, 0);
    dome.castShadow = true;
    group.add(dome);
    const lantern = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.3, 2.6, 12), mat.trim);
    lantern.position.set(dx, 1.4 + 27.2, 0);
    group.add(lantern);

    pickBox = addBox(group, L, 22, W, 0, 11, 0, mat.cream, false);
    pickBox.visible = false;
  } else if (b.id === "w259358008") {
    // --- HOTEL GUARANÍ ESPLENDOR (iconic 1961 triangular modernist tower, real OSM footprint) ---
    realH = 44;
    const travertine = mkMat(0xd5ccc0, 0.78);
    const slabMat = mkMat(0xe2ddd2, 0.72);
    const bronzeGlass = mkMat(0x2f4350, 0.16, 0.58);
    const brassAccent = mkMat(0xc4a25e, 0.36, 0.68);
    const darkCore = mkMat(0x262e36, 0.85);

    // Undo parent rotation so the real OSM triangle aligns 1:1 with Plaza de la Democracia
    group.rotation.y = 0;
    const localPts: Array<[number, number]> = b.pts.map(([px, pz]) => [px - b.cx, pz - b.cz]);
    const triShape = new THREE.Shape();
    triShape.moveTo(localPts[0][0], -localPts[0][1]);
    for (let i = 1; i < localPts.length; i++) triShape.lineTo(localPts[i][0], -localPts[i][1]);
    triShape.closePath();

    // Inner recessed bronze curtain-wall core (inset slightly from slab edges)
    const coreShape = new THREE.Shape();
    coreShape.moveTo(localPts[0][0] * 0.90, -localPts[0][1] * 0.90);
    for (let i = 1; i < localPts.length; i++) {
      coreShape.lineTo(localPts[i][0] * 0.90, -localPts[i][1] * 0.90);
    }
    coreShape.closePath();

    const towerStart = 8.4;
    const towerH = 34.0;
    const coreGeo = new THREE.ExtrudeGeometry(coreShape, { bevelEnabled: false, depth: towerH + skirt, steps: 1 });
    coreGeo.rotateX(-Math.PI / 2);
    coreGeo.translate(0, -skirt + 0.5, 0);
    const coreMesh = new THREE.Mesh(coreGeo, bronzeGlass);
    coreMesh.castShadow = true;
    coreMesh.receiveShadow = true;
    group.add(coreMesh);

    // 13 crisp horizontal mid-century balcony/brise-soleil floor slabs wrapping the triangle
    const floors = 13;
    const slabGeo = new THREE.ExtrudeGeometry(triShape, { bevelEnabled: false, depth: 0.52, steps: 1 });
    slabGeo.rotateX(-Math.PI / 2);
    for (let fl = 0; fl <= floors; fl++) {
      const fy = towerStart + (fl / floors) * towerH;
      const sm = new THREE.Mesh(slabGeo, fl === floors ? slabMat : travertine);
      sm.position.y = fy;
      sm.castShadow = true;
      sm.receiveShadow = true;
      group.add(sm);
    }

    // Vertical structural mullions & corner columns along all 3 faces
    for (let i = 0; i < localPts.length; i++) {
      const [ax, az] = localPts[i];
      const [bx, bz] = localPts[(i + 1) % localPts.length];
      // Rounded chamfered corner pier
      const pier = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.25, towerH + 1.2, 10), slabMat);
      pier.position.set(ax * 0.94, towerStart + towerH * 0.5, az * 0.94);
      pier.castShadow = true;
      pier.receiveShadow = true;
      group.add(pier);

      const segCount = 6;
      for (let s = 1; s < segCount; s++) {
        const t = s / segCount;
        const fx = ax + (bx - ax) * t;
        const fz = az + (bz - az) * t;
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.32, towerH, 0.32), travertine);
        fin.position.set(fx * 0.96, towerStart + towerH * 0.5, fz * 0.96);
        fin.castShadow = true;
        group.add(fin);
      }
    }

    // Cantilevered rooftop penthouse & warm modernist crown trim
    const crownShape = new THREE.Shape();
    crownShape.moveTo(localPts[0][0] * 1.06, -localPts[0][1] * 1.06);
    for (let i = 1; i < localPts.length; i++) {
      crownShape.lineTo(localPts[i][0] * 1.06, -localPts[i][1] * 1.06);
    }
    crownShape.closePath();
    const crownGeo = new THREE.ExtrudeGeometry(crownShape, { bevelEnabled: false, depth: 0.72, steps: 1 });
    crownGeo.rotateX(-Math.PI / 2);
    const crown = new THREE.Mesh(crownGeo, slabMat);
    crown.position.y = towerStart + towerH + 0.55;
    crown.castShadow = true;
    crown.receiveShadow = true;
    group.add(crown);

    const mechGeo = new THREE.ExtrudeGeometry(coreShape, { bevelEnabled: false, depth: 3.1, steps: 1 });
    mechGeo.rotateX(-Math.PI / 2);
    const mech = new THREE.Mesh(mechGeo, darkCore);
    mech.scale.set(0.55, 1, 0.55);
    mech.position.y = towerStart + towerH + 1.25;
    mech.castShadow = true;
    group.add(mech);

    const trimRing = new THREE.Mesh(crownGeo, brassAccent);
    trimRing.scale.set(1.01, 0.28, 1.01);
    trimRing.position.y = towerStart + towerH + 1.15;
    group.add(trimRing);

    pickBox = addBox(group, 42, realH, 42, 0, realH * 0.5, 0, travertine, false);
    pickBox.visible = false;
  } else if (b.id === "w133149686") {
    // --- HOTEL GUARANÍ PODIUM (real 6-corner OSM footprint facing Plaza de la Democracia) ---
    realH = 9.2;
    const stone = mkMat(0xcac2b5, 0.84);
    const cream = mkMat(0xddd6c9, 0.76);
    const lobbyGlass = mkMat(0x324858, 0.14, 0.6);

    group.rotation.y = 0;
    const localPts: Array<[number, number]> = b.pts.map(([px, pz]) => [px - b.cx, pz - b.cz]);
    const podShape = new THREE.Shape();
    podShape.moveTo(localPts[0][0], -localPts[0][1]);
    for (let i = 1; i < localPts.length; i++) podShape.lineTo(localPts[i][0], -localPts[i][1]);
    podShape.closePath();

    // Recessed ground-floor glass lobby band
    const glassShape = new THREE.Shape();
    glassShape.moveTo(localPts[0][0] * 0.96, -localPts[0][1] * 0.96);
    for (let i = 1; i < localPts.length; i++) glassShape.lineTo(localPts[i][0] * 0.96, -localPts[i][1] * 0.96);
    glassShape.closePath();

    const baseGeo = new THREE.ExtrudeGeometry(glassShape, { bevelEnabled: false, depth: 5.2 + skirt, steps: 1 });
    baseGeo.rotateX(-Math.PI / 2);
    const baseMesh = new THREE.Mesh(baseGeo, lobbyGlass);
    baseMesh.position.y = -skirt + 0.2;
    baseMesh.castShadow = true;
    baseMesh.receiveShadow = true;
    group.add(baseMesh);

    const upperGeo = new THREE.ExtrudeGeometry(podShape, { bevelEnabled: false, depth: 3.6, steps: 1 });
    upperGeo.rotateX(-Math.PI / 2);
    const upperMesh = new THREE.Mesh(upperGeo, cream);
    upperMesh.position.y = 5.2;
    upperMesh.castShadow = true;
    upperMesh.receiveShadow = true;
    group.add(upperMesh);

    const parapetGeo = new THREE.ExtrudeGeometry(podShape, { bevelEnabled: false, depth: 0.65, steps: 1 });
    parapetGeo.rotateX(-Math.PI / 2);
    const parapet = new THREE.Mesh(parapetGeo, stone);
    parapet.position.y = 8.8;
    parapet.castShadow = true;
    parapet.receiveShadow = true;
    group.add(parapet);

    pickBox = addBox(group, 65, realH, 65, 0, realH * 0.5, 0, cream, false);
    pickBox.visible = false;
  } else {
    // --- TEATRO MUNICIPAL IGNACIO ALBERTO PANE ---
    // Ochre neoclassical facade with arched ground gallery, upper balcony doors + dark iron railing slabs,
    // projecting cornice, pilasters, triangular pediment, pitched terracotta roof.
    realH = 16;
    const L = Math.min(len, 46);
    const W = Math.min(wid, 28);
    addBox(group, L + 2.4, skirt + 0.9, W + 2.4, 0, (-skirt + 0.9) / 2, 0, mat.stone);
    addBox(group, L, 12.8, W, 0, 0.9 + 6.4, 0, mat.ochre);
    // Belt & projecting cornice
    addBox(group, L + 0.7, 0.55, W + 0.7, 0, 0.9 + 5.8, 0, mat.trim);
    addBox(group, L + 1.1, 0.95, W + 1.1, 0, 0.9 + 12.8, 0, mat.trim);
    // Pitched terracotta roof
    addGableRoof(group, L * 0.94, W * 0.88, 3.2, 0.9 + 13.25, mat.terracotta);
    // Arched ground gallery, upper balcony doors, iron railings & pilasters on front/back
    for (let i = -3; i <= 3; i++) {
      const bx = i * (L * 0.125);
      for (const s of [-1, 1]) {
        const zf = s * (W / 2 + 0.08);
        addBox(group, 2.1, 4.3, 0.35, bx, 0.9 + 2.4, zf, mat.darkArch, false);
        addBox(group, 1.85, 3.5, 0.35, bx, 0.9 + 8.6, zf, mat.darkArch, false);
        // Balcony slab + dark iron railing
        addBox(group, 2.7, 0.28, 0.9, bx, 0.9 + 6.45, zf + s * 0.35, mat.trim);
        addBox(group, 2.6, 0.85, 0.14, bx, 0.9 + 7.0, zf + s * 0.72, mat.iron, false);
        // Fluted pilasters between bays
        if (i < 3) {
          addBox(group, 0.68, 12.0, 0.45, bx + L * 0.0625, 0.9 + 6.0, zf + s * 0.14, mat.trim);
        }
      }
    }
    // Central triangular pediment on front facade
    const ped = new THREE.Shape();
    ped.moveTo(-7.2, 0);
    ped.lineTo(0, 2.9);
    ped.lineTo(7.2, 0);
    ped.closePath();
    const pedGeo = new THREE.ExtrudeGeometry(ped, { bevelEnabled: false, depth: 1.4 });
    for (const s of [-1, 1]) {
      const pm = new THREE.Mesh(pedGeo, mat.trim);
      pm.position.set(0, 0.9 + 13.0, s * (W / 2 - 0.5) - (s > 0 ? 0.2 : 1.2));
      pm.castShadow = true;
      group.add(pm);
    }

    pickBox = addBox(group, L, 16, W, 0, 8, 0, mat.ochre, false);
    pickBox.visible = false;
  }

  const enriched: TourBuilding = { ...b, h: realH, src: "measured" };
  pickBox.userData = { building: enriched };
  return { building: enriched, group, pickMesh: pickBox };
}
