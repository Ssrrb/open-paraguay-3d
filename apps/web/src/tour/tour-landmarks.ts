import * as THREE from "three";
import { sampleDem, type TourBuilding, type TourTerrain } from "./tour-types";

/**
 * Duplicate overlapping OSM landmark footprints that should be skipped
 * in favor of the primary detailed footprint.
 */
const DUPLICATE_PART_IDS: Record<string, true> = {
  // Catedral Metropolitana overlapping coarse box & unnamed building:part polygons
  w583058267: true,
  w764028682: true,
  w764028683: true,
  w764028684: true,
  // Panteón de los Héroes unnamed building:part polygons inside footprint
  w524284416: true,
  w524304009: true,
  w524304012: true,
  w524323196: true,
  w524323199: true,
  w524329437: true,
};

export function shouldSkipDuplicateLandmark(b: TourBuilding): boolean {
  return Boolean(DUPLICATE_PART_IDS[b.id]);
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
    b.id === "w277951940" // Teatro Municipal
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

/**
 * Shared reusable material palette for bespoke landmarks (disposed with scene).
 */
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
    glass: mkMat(0x3a6484, 0.25, 0.45),
    darkArch: mkMat(0x28303a, 0.9),
    concrete: mkMat(0xd7d8d6, 0.78),
    redFlag: mkMat(0xd52b1e, 0.8),
    blueFlag: mkMat(0x0038a8, 0.8),
    whiteFlag: mkMat(0xffffff, 0.8),
    copper: mkMat(0x6c877c, 0.48, 0.32),
    brick: mkMat(0x9e5942, 0.86),
  };
}

/**
 * Builds an oriented, high-fidelity multi-part architectural landmark.
 * Returns { group, pickMesh, info } so clicking/hovering still reports accurate metadata.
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
  // Rotate local +X along the footprint's longest edge
  group.rotation.y = -ang;

  let realH = b.h;
  let pickBox: THREE.Mesh;

  if (b.id === "w164810076") {
    // --- CATEDRAL METROPOLITANA DE NUESTRA SEÑORA DE LA ASUNCIÓN ---
    // Monumental neoclassical cathedral: stepped plinth, portico + 6 columns + pediment,
    // twin 29m stepped bell towers with arched belfries, vaulted nave, clerestory & apse dome.
    realH = 29;
    const L = Math.min(len, 66);
    const W = Math.min(wid, 28);
    const naveH = 14.5;
    const aisleH = 9.5;

    // Deep stepped plinth
    addBox(group, L + 3, skirt + 1.8, W + 3, 0, (-skirt + 1.8) / 2, 0, mat.stone);
    // Side aisles
    addBox(group, L * 0.86, aisleH, W, 1.5, 1.8 + aisleH / 2, 0, mat.ivory);
    // Central raised nave
    addBox(group, L * 0.84, naveH, W * 0.56, 2.0, 1.8 + naveH / 2, 0, mat.cream);
    // Cornice bands
    addBox(group, L * 0.86 + 0.6, 0.8, W + 0.6, 1.5, 1.8 + aisleH, 0, mat.trim);
    addBox(group, L * 0.84 + 0.8, 1.0, W * 0.56 + 0.8, 2.0, 1.8 + naveH, 0, mat.trim);

    // Pitched terracotta roofs on nave & aisles
    addGableRoof(group, L * 0.84 + 0.4, W * 0.58, 4.2, 1.8 + naveH + 0.4, mat.terracotta);
    for (const s of [-1, 1]) {
      const lean = new THREE.Mesh(new THREE.BoxGeometry(L * 0.86, 0.5, W * 0.25), mat.terracotta);
      lean.position.set(1.5, 1.8 + aisleH + 0.7, s * (W * 0.37));
      lean.rotation.x = s * 0.22;
      lean.castShadow = true;
      lean.receiveShadow = true;
      group.add(lean);
    }

    // Side clerestory arched windows
    for (let i = -3; i <= 3; i++) {
      for (const s of [-1, 1]) {
        addBox(group, 1.6, 3.2, 0.25, 2 + i * 6.8, 1.8 + naveH - 3.0, s * (W * 0.28 + 0.05), mat.darkArch, false);
        addBox(group, 1.7, 3.4, 0.25, 2 + i * 6.8, 1.8 + aisleH * 0.52, s * (W * 0.5 + 0.05), mat.darkArch, false);
      }
    }

    // Grand Front Facade (at -X end facing Independencia Nacional)
    const fx = -L * 0.42;
    addBox(group, 3.5, naveH + 1.0, W * 0.62, fx, 1.8 + (naveH + 1.0) / 2, 0, mat.ivory);
    // Triangular pediment over portico
    const ped = new THREE.Shape();
    ped.moveTo(-W * 0.32, 0);
    ped.lineTo(0, 4.2);
    ped.lineTo(W * 0.32, 0);
    ped.closePath();
    const pedGeo = new THREE.ExtrudeGeometry(ped, { bevelEnabled: false, depth: 2.2 });
    pedGeo.rotateY(Math.PI / 2);
    const pedMesh = new THREE.Mesh(pedGeo, mat.trim);
    pedMesh.position.set(fx - 3.4, 1.8 + naveH - 0.1, 0);
    pedMesh.castShadow = true;
    group.add(pedMesh);

    // 6 Neoclassical Portico Columns + Steps
    addBox(group, 3.2, 1.2, W * 0.6, fx - 2.9, 1.8, 0, mat.stone);
    for (let c = 0; c < 6; c++) {
      const cz = (c - 2.5) * (W * 0.095);
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.54, naveH - 0.6, 12), mat.trim);
      col.position.set(fx - 2.6, 1.8 + (naveH - 0.6) / 2, cz);
      col.castShadow = true;
      group.add(col);
    }
    // Main recessed doors
    addBox(group, 0.6, 5.4, 3.6, fx - 1.6, 1.8 + 2.7, 0, mat.darkArch, false);
    for (const s of [-1, 1]) {
      addBox(group, 0.6, 4.2, 2.1, fx - 1.6, 1.8 + 2.1, s * 4.8, mat.darkArch, false);
    }

    // Iconic Twin Bell Towers flanking the facade
    for (const s of [-1, 1]) {
      const tz = s * (W * 0.36);
      // Lower tower body
      addBox(group, 6.2, 17.5, 6.2, fx + 0.5, 1.8 + 17.5 / 2, tz, mat.ivory);
      addBox(group, 6.9, 0.8, 6.9, fx + 0.5, 1.8 + 17.5, tz, mat.trim);
      // Clock medallion
      const clk = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 0.3, 18), mat.trim);
      clk.rotation.z = Math.PI / 2;
      clk.position.set(fx - 2.65, 1.8 + 14.5, tz);
      group.add(clk);
      // Belfry chamber with 4 arched openings
      addBox(group, 4.8, 6.8, 4.8, fx + 0.5, 1.8 + 17.5 + 3.4, tz, mat.cream);
      addBox(group, 5.2, 3.4, 1.8, fx + 0.5, 1.8 + 17.5 + 3.5, tz, mat.darkArch, false);
      addBox(group, 1.8, 3.4, 5.2, fx + 0.5, 1.8 + 17.5 + 3.5, tz, mat.darkArch, false);
      // Corner pilasters on belfry
      addBox(group, 5.6, 0.7, 5.6, fx + 0.5, 1.8 + 24.3, tz, mat.trim);
      // Tapered neoclassical cap + cross
      const spire = new THREE.Mesh(new THREE.ConeGeometry(3.2, 4.5, 4), mat.dome);
      spire.rotation.y = Math.PI / 4;
      spire.position.set(fx + 0.5, 1.8 + 26.8, tz);
      spire.castShadow = true;
      group.add(spire);
      addBox(group, 0.25, 2.6, 0.25, fx + 0.5, 1.8 + 29.8, tz, mat.gold, false);
      addBox(group, 0.25, 0.25, 1.5, fx + 0.5, 1.8 + 30.3, tz, mat.gold, false);
    }

    // Crossing Dome & Lantern near apse (+X end)
    const domeX = L * 0.22;
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(5.0, 5.3, 4.8, 16), mat.cream);
    drum.position.set(domeX, 1.8 + naveH + 2.4, 0);
    drum.castShadow = true;
    group.add(drum);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(5.0, 20, 14, 0, Math.PI * 2, 0, Math.PI / 2), mat.dome);
    dome.position.set(domeX, 1.8 + naveH + 4.8, 0);
    dome.castShadow = true;
    group.add(dome);
    const lantern = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.3, 2.4, 12), mat.trim);
    lantern.position.set(domeX, 1.8 + naveH + 10.6, 0);
    group.add(lantern);
    pickBox = addBox(group, L, 20, W, 0, 10, 0, mat.ivory, false);
    pickBox.visible = false;
  } else if (b.id === "w524249086") {
    // --- PANTEÓN NACIONAL DE LOS HÉROES ---
    // Iconic cruciform neoclassical mausoleum (~29 m total) on Palma y Chile.
    realH = 29;
    const s = Math.min(len, wid) * 0.92; // ~16.5m
    addBox(group, s + 5, skirt + 1.4, s + 5, 0, (-skirt + 1.4) / 2, 0, mat.stone);
    // Cruciform neoclassical hall
    addBox(group, s * 1.15, 10.5, s * 0.62, 0, 1.4 + 5.25, 0, mat.ochre);
    addBox(group, s * 0.62, 10.5, s * 1.15, 0, 1.4 + 5.25, 0, mat.ochre);
    addBox(group, s * 0.92, 11.2, s * 0.92, 0, 1.4 + 5.6, 0, mat.cream);
    // Balustraded cornice
    addBox(group, s * 0.98, 1.2, s * 0.98, 0, 1.4 + 11.2, 0, mat.trim);

    // 4-Column Corinthian Portico on both front axes
    for (const faceZ of [-1, 1]) {
      const pz = faceZ * (s * 0.54);
      for (let c = -1.5; c <= 1.5; c += 1) {
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 9.8, 12), mat.trim);
        col.position.set(c * 2.2, 1.4 + 4.9, pz);
        col.castShadow = true;
        group.add(col);
      }
      const ped = new THREE.Shape();
      ped.moveTo(-4.4, 0);
      ped.lineTo(0, 2.5);
      ped.lineTo(4.4, 0);
      ped.closePath();
      const pg = new THREE.ExtrudeGeometry(ped, { bevelEnabled: false, depth: 0.9 });
      const pm = new THREE.Mesh(pg, mat.trim);
      pm.position.set(0, 1.4 + 10.2, pz - (faceZ > 0 ? 0.5 : 0.4));
      pm.castShadow = true;
      group.add(pm);
    }

    // Tall windowed drum with pilasters
    const drumR = s * 0.34;
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(drumR, drumR * 1.05, 7.6, 24), mat.cream);
    drum.position.set(0, 1.4 + 11.6 + 3.8, 0);
    drum.castShadow = true;
    group.add(drum);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const pil = new THREE.Mesh(new THREE.BoxGeometry(0.55, 7.2, 0.55), mat.trim);
      pil.position.set(Math.cos(a) * (drumR + 0.15), 1.4 + 15.4, Math.sin(a) * (drumR + 0.15));
      pil.rotation.y = -a;
      group.add(pil);
      if (i % 2 === 0) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.8, 0.35), mat.darkArch);
        win.position.set(Math.cos(a + Math.PI / 12) * (drumR + 0.1), 1.4 + 15.4, Math.sin(a + Math.PI / 12) * (drumR + 0.1));
        win.rotation.y = -(a + Math.PI / 12) + Math.PI / 2;
        group.add(win);
      }
    }
    const drumCap = new THREE.Mesh(new THREE.CylinderGeometry(drumR + 0.45, drumR + 0.45, 0.7, 24), mat.trim);
    drumCap.position.set(0, 1.4 + 19.3, 0);
    group.add(drumCap);

    // Ribbed dome + lantern cupola + cross
    const dome = new THREE.Mesh(new THREE.SphereGeometry(drumR, 28, 16, 0, Math.PI * 2, 0, Math.PI / 2), mat.dome);
    dome.position.set(0, 1.4 + 19.6, 0);
    dome.castShadow = true;
    group.add(dome);
    const lantern = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.4, 3.2, 12), mat.trim);
    lantern.position.set(0, 1.4 + 19.6 + drumR + 1.0, 0);
    group.add(lantern);
    const lCap = new THREE.Mesh(new THREE.ConeGeometry(1.35, 1.8, 12), mat.dome);
    lCap.position.set(0, 1.4 + 19.6 + drumR + 3.4, 0);
    group.add(lCap);
    addBox(group, 0.22, 2.2, 0.22, 0, 1.4 + 19.6 + drumR + 5.1, 0, mat.gold, false);
    addBox(group, 1.3, 0.22, 0.22, 0, 1.4 + 19.6 + drumR + 5.5, 0, mat.gold, false);

    pickBox = addBox(group, s, 24, s, 0, 12, 0, mat.ivory, false);
    pickBox.visible = false;
  } else if (b.id === "w957263953") {
    // --- PALACIO DE LÓPEZ (Presidential Palace) ---
    // Iconic U-shaped white/cream neoclassical palace facing Bahía de Asunción with central watchtower & flag.
    realH = 24;
    const W = Math.min(len, 62);
    const D = Math.min(wid, 36);
    const wingH = 11.2;

    addBox(group, W + 4, skirt + 1.4, D + 4, 0, (-skirt + 1.4) / 2, 0, mat.stone);
    // Main central facade body
    addBox(group, W, wingH, D * 0.42, 0, 1.4 + wingH / 2, -D * 0.18, mat.ivory);
    // Two U-shaped side wings with pitched terracotta roofs aligned along each wing
    for (const s of [-1, 1]) {
      addBox(group, W * 0.24, wingH + 0.5, D * 0.72, s * (W * 0.38), 1.4 + (wingH + 0.5) / 2, D * 0.08, mat.ivory);
      addBox(group, W * 0.26, 0.8, D * 0.75, s * (W * 0.38), 1.4 + wingH + 0.6, D * 0.08, mat.trim);
      const wingRoof = addGableRoof(group, D * 0.7, W * 0.23, 2.2, 1.4 + wingH + 1.0, mat.terracotta);
      wingRoof.position.set(s * (W * 0.38), 1.4 + wingH + 1.0, D * 0.08);
      wingRoof.rotation.y = Math.PI / 2;
    }
    // Parapet cornice across main body
    addBox(group, W + 0.8, 0.9, D * 0.45, 0, 1.4 + wingH + 0.2, -D * 0.18, mat.trim);
    // Colonnade arched bays facing Bahía & front plaza
    for (let i = -5; i <= 5; i++) {
      for (const fz of [-1, 1]) {
        const zpos = -D * 0.18 + fz * (D * 0.21 + 0.06);
        addBox(group, 1.9, 3.8, 0.3, i * 4.4, 1.4 + 2.4, zpos, mat.darkArch, false);
        addBox(group, 1.9, 3.4, 0.3, i * 4.4, 1.4 + 7.6, zpos, mat.darkArch, false);
      }
    }
    // Iconic Central 4-Story Square Watchtower (~24 m)
    const tw = 9.4;
    addBox(group, tw, 21.5, tw, 0, 1.4 + 10.75, -D * 0.18, mat.ivory);
    addBox(group, tw + 0.9, 0.9, tw + 0.9, 0, 1.4 + 15.8, -D * 0.18, mat.trim);
    addBox(group, tw + 0.9, 0.9, tw + 0.9, 0, 1.4 + 21.5, -D * 0.18, mat.trim);
    for (const side of [
      [0, tw / 2 + 0.08, 0],
      [0, -tw / 2 - 0.08, 0],
      [tw / 2 + 0.08, 0, Math.PI / 2],
      [-tw / 2 - 0.08, 0, Math.PI / 2],
    ]) {
      const a = addBox(group, 2.6, 3.4, 0.35, side[0], 1.4 + 18.6, -D * 0.18 + side[1], mat.darkArch, false);
      a.rotation.y = side[2];
    }
    const tCap = new THREE.Mesh(new THREE.ConeGeometry(6.1, 3.0, 4), mat.dome);
    tCap.rotation.y = Math.PI / 4;
    tCap.position.set(0, 1.4 + 23.4, -D * 0.18);
    tCap.castShadow = true;
    group.add(tCap);

    // Paraguayan Tricolor Flag on mast
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 7.5, 6), mat.trim);
    pole.position.set(0, 1.4 + 28.0, -D * 0.18);
    group.add(pole);
    addBox(group, 3.6, 0.65, 0.12, 1.9, 1.4 + 31.1, -D * 0.18, mat.redFlag, false);
    addBox(group, 3.6, 0.65, 0.12, 1.9, 1.4 + 30.45, -D * 0.18, mat.whiteFlag, false);
    addBox(group, 3.6, 0.65, 0.12, 1.9, 1.4 + 29.8, -D * 0.18, mat.blueFlag, false);

    pickBox = addBox(group, W, 18, D, 0, 9, 0, mat.ivory, false);
    pickBox.visible = false;
  } else if (b.id === "w164810570") {
    // --- EL CABILDO (Historic 1844 White Colonial Neoclassical Cultural Center) ---
    realH = 12.5;
    const L = Math.min(len, 42);
    const W = Math.min(wid, 18);
    addBox(group, L + 2, skirt + 0.8, W + 2, 0, (-skirt + 0.8) / 2, 0, mat.stone);
    addBox(group, L, 9.2, W, 0, 0.8 + 4.6, 0, mat.ivory);
    addBox(group, L + 0.6, 0.6, W + 0.6, 0, 0.8 + 9.2, 0, mat.trim);
    // Terracotta pitched roof
    addGableRoof(group, L + 0.4, W + 0.6, 3.2, 0.8 + 9.5, mat.terracotta);
    // Ground-floor arched gallery + upper shuttered balcony doors
    for (let i = -4; i <= 4; i++) {
      for (const s of [-1, 1]) {
        addBox(group, 2.2, 3.4, 0.25, i * 4.1, 0.8 + 2.0, s * (W / 2 + 0.05), mat.darkArch, false);
        addBox(group, 1.5, 2.6, 0.25, i * 4.1, 0.8 + 6.6, s * (W / 2 + 0.05), mat.darkArch, false);
      }
    }
    // Central white triangular pediment
    const ped = new THREE.Shape();
    ped.moveTo(-4.8, 0);
    ped.lineTo(0, 2.4);
    ped.lineTo(4.8, 0);
    ped.closePath();
    const pg = new THREE.ExtrudeGeometry(ped, { bevelEnabled: false, depth: 0.9 });
    for (const s of [-1, 1]) {
      const pm = new THREE.Mesh(pg, mat.trim);
      pm.position.set(0, 0.8 + 9.4, s * (W / 2));
      group.add(pm);
    }
    pickBox = addBox(group, L, 12, W, 0, 6, 0, mat.ivory, false);
    pickBox.visible = false;
  } else if (b.id === "w945166162" || b.id === "w945167481") {
    // --- CONGRESO NACIONAL / PALACIO LEGISLATIVO ---
    // Modern white-concrete & reflective cyan curtain-glass civic complex.
    realH = b.id === "w945166162" ? 18 : 16;
    const L = Math.min(len, 58);
    const W = Math.min(wid, 38);
    addBox(group, L + 2, skirt + 1.0, W + 2, 0, (-skirt + 1.0) / 2, 0, mat.concrete);
    // Main glass volume
    addBox(group, L * 0.88, realH - 2.0, W * 0.82, 0, 1.0 + (realH - 2.0) / 2, 0, mat.glass);
    // White architectural structural exoskeleton & cantilevered roof cornice
    addBox(group, L, 1.8, W, 0, 1.0 + realH - 1.1, 0, mat.concrete);
    addBox(group, L * 0.94, 0.9, W * 0.9, 0, 1.0 + realH * 0.45, 0, mat.concrete);
    for (let i = -4; i <= 4; i++) {
      addBox(group, 1.2, realH - 1.2, W * 0.88, i * (L * 0.105), 1.0 + (realH - 1.2) / 2, 0, mat.concrete, false);
    }
    pickBox = addBox(group, L, realH, W, 0, realH / 2, 0, mat.concrete, false);
    pickBox.visible = false;
  } else if (b.id === "w174310050") {
    // --- IGLESIA DE LA ENCARNACIÓN ---
    realH = 22;
    const L = Math.min(len, 54);
    const W = Math.min(wid, 30);
    addBox(group, L + 2, skirt + 1.2, W + 2, 0, (-skirt + 1.2) / 2, 0, mat.stone);
    addBox(group, L * 0.88, 12.5, W, 0, 1.2 + 6.25, 0, mat.brick);
    addBox(group, L * 0.82, 17.5, W * 0.56, 0, 1.2 + 8.75, 0, mat.cream);
    addGableRoof(group, L * 0.82, W * 0.58, 4.6, 1.2 + 17.5, mat.terracotta);
    for (let i = -2; i <= 2; i++) {
      for (const s of [-1, 1]) {
        addBox(group, 1.8, 4.2, 0.3, i * 7.5, 1.2 + 13.0, s * (W * 0.28 + 0.05), mat.darkArch, false);
      }
    }
    pickBox = addBox(group, L, 20, W, 0, 10, 0, mat.cream, false);
    pickBox.visible = false;
  } else {
    // --- TEATRO MUNICIPAL IGNACIO ALBERTO PANE ---
    realH = 16;
    const L = Math.min(len, 46);
    const W = Math.min(wid, 28);
    addBox(group, L + 2, skirt + 0.8, W + 2, 0, (-skirt + 0.8) / 2, 0, mat.stone);
    addBox(group, L, 12.8, W, 0, 0.8 + 6.4, 0, mat.ochre);
    addBox(group, L + 0.7, 0.9, W + 0.7, 0, 0.8 + 12.8, 0, mat.trim);
    addGableRoof(group, L * 0.92, W * 0.86, 3.0, 0.8 + 13.2, mat.terracotta);
    for (let i = -3; i <= 3; i++) {
      addBox(group, 2.0, 4.4, 0.3, i * 4.8, 0.8 + 2.6, W / 2 + 0.05, mat.darkArch, false);
      addBox(group, 1.8, 3.6, 0.3, i * 4.8, 0.8 + 8.6, W / 2 + 0.05, mat.darkArch, false);
    }
    pickBox = addBox(group, L, 14, W, 0, 7, 0, mat.ochre, false);
    pickBox.visible = false;
  }

  const enriched: TourBuilding = { ...b, h: realH, src: "measured" };
  pickBox.userData = { building: enriched };
  return { building: enriched, group, pickMesh: pickBox };
}
