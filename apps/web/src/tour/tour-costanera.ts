import * as THREE from "three";
import {
  BAY_BED_Y,
  BAY_WATER_Y,
  sampleShoreTangent,
  sampleShoreZ,
  type ShorelineProfile,
} from "./tour-terrain";
import type { TourMaterialBank } from "./tour-textures";
import { sampleDem, type TourTerrain } from "./tour-types";

export type CostaneraResult = {
  group: THREE.Group;
  waterMesh: THREE.Mesh;
  coastalLamps: Array<[number, number]>;
  palmCandidates: Array<[number, number, number]>;
  bayMinimapPoly: Array<[number, number]>;
  setNightGlow: (factor: number) => void;
  dispose: () => void;
};

/**
 * Builds the honest, mapped Costanera de Asunción waterfront:
 * - Bahía de Asunción water expanse bounded by the shoreline derived from real OSM trunk roads
 * - Continuous battered stone seawall, rip-rap embankment & 6 m waterfront promenade
 * - Coastal railings, bollards, lamps, benches & palm candidates along the real road edge
 *
 * Intentionally omits unmapped/invented beach props and the removed Cartel ASUNCIÓN sign.
 */
export function buildCostaneraHero(opts: {
  shoreline: ShorelineProfile;
  dem: TourTerrain;
  mats: TourMaterialBank;
  waterMat: THREE.ShaderMaterial;
  lampBulbMat: THREE.MeshStandardMaterial;
  canPlaceProp: (x: number, z: number, radius: number) => boolean;
}): CostaneraResult {
  const { shoreline, dem, mats, waterMat, lampBulbMat, canPlaceProp } = opts;
  const group = new THREE.Group();
  const localGeos: THREE.BufferGeometry[] = [];
  const localMats: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    localGeos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    localMats.push(m);
    return m;
  };

  const steelMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x2a313b, metalness: 0.65, roughness: 0.48 }));
  const woodMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x7a5130, roughness: 0.88 }));
  const concreteMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xb2ada4, roughness: 0.86 }));

  // 1. Bahía de Asunción water expanse (140 x 80 non-uniform grid, denser near shore)
  const wCols = 140;
  const wRows = 80;
  const wPos = new Float32Array((wCols + 1) * (wRows + 1) * 3);
  const wNrm = new Float32Array((wCols + 1) * (wRows + 1) * 3);
  const wUv = new Float32Array((wCols + 1) * (wRows + 1) * 2);
  const wShoreDist = new Float32Array((wCols + 1) * (wRows + 1));
  const wIdx: number[] = [];

  const xCoords = new Float32Array(wCols + 1);
  for (let ix = 0; ix <= wCols; ix++) {
    const t = ix / wCols;
    if (t <= 0.14) xCoords[ix] = -4600 + (t / 0.14) * (-1100 - -4600);
    else if (t <= 0.86) xCoords[ix] = -1100 + ((t - 0.14) / 0.72) * (1300 - -1100);
    else xCoords[ix] = 1300 + ((t - 0.86) / 0.14) * (4600 - 1300);
  }

  for (let iz = 0; iz <= wRows; iz++) {
    const v = iz / wRows;
    const zBlend = Math.pow(v, 2.15);
    for (let ix = 0; ix <= wCols; ix++) {
      const x = xCoords[ix];
      const shoreZ = sampleShoreZ(shoreline, x);
      const zStart = shoreZ + 18;
      const z = zStart + (-4600 - zStart) * zBlend;
      const k = iz * (wCols + 1) + ix;
      wPos[k * 3 + 0] = x;
      wPos[k * 3 + 1] = BAY_WATER_Y;
      wPos[k * 3 + 2] = z;
      wNrm[k * 3 + 0] = 0;
      wNrm[k * 3 + 1] = 1;
      wNrm[k * 3 + 2] = 0;
      wUv[k * 2 + 0] = x / 60;
      wUv[k * 2 + 1] = z / 60;
      wShoreDist[k] = Math.max(0, shoreZ - z);
    }
  }
  for (let iz = 0; iz < wRows; iz++) {
    for (let ix = 0; ix < wCols; ix++) {
      const a = iz * (wCols + 1) + ix;
      const b = a + 1;
      const c = a + (wCols + 1);
      const d = c + 1;
      wIdx.push(a, c, b, b, c, d);
    }
  }
  const waterGeo = trackGeo(new THREE.BufferGeometry());
  waterGeo.setAttribute("position", new THREE.BufferAttribute(wPos, 3));
  waterGeo.setAttribute("normal", new THREE.BufferAttribute(wNrm, 3));
  waterGeo.setAttribute("uv", new THREE.BufferAttribute(wUv, 2));
  waterGeo.setAttribute("aShoreDist", new THREE.BufferAttribute(wShoreDist, 1));
  waterGeo.setIndex(wIdx);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.renderOrder = 2;
  group.add(waterMesh);

  // 2. Continuous seawall, quay coping, stone rip-rap & 6.0 m waterfront promenade (-900..1100 every 6 m)
  const promStep = 6;
  const promX0 = -900;
  const promX1 = 1100;
  const promCount = Math.floor((promX1 - promX0) / promStep) + 1;
  const promXs = new Float32Array(promCount);
  const promZs = new Float32Array(promCount);
  const rawPromYs = new Float32Array(promCount);
  for (let i = 0; i < promCount; i++) {
    const x = promX0 + i * promStep;
    const sz = sampleShoreZ(shoreline, x);
    promXs[i] = x;
    promZs[i] = sz;
    rawPromYs[i] = Math.max(BAY_WATER_Y + 1.5, sampleDem(dem, x, sz + 3.0));
  }
  const promYs = new Float32Array(promCount);
  for (let i = 0; i < promCount; i++) {
    let sum = 0;
    let cnt = 0;
    for (let k = -4; k <= 4; k++) {
      const j = Math.max(0, Math.min(promCount - 1, i + k));
      sum += rawPromYs[j];
      cnt++;
    }
    promYs[i] = Math.max(BAY_WATER_Y + 1.5, sum / cnt);
  }

  const promPos: number[] = [];
  const promUv: number[] = [];
  const wallPos: number[] = [];
  const wallUv: number[] = [];
  const railMatrices: THREE.Matrix4[] = [];
  const bollardMatrices: THREE.Matrix4[] = [];

  const dummy = new THREE.Object3D();
  const promW = 6.0;

  const pushQuadXZ = (
    pArr: number[],
    uArr: number[],
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    u0: number, u1: number, v0: number, v1: number
  ) => {
    pArr.push(
      ax, ay, az, cx, cy, cz, bx, by, bz,
      bx, by, bz, cx, cy, cz, dx, dy, dz
    );
    uArr.push(u0, v0, u0, v1, u1, v0, u1, v0, u0, v1, u1, v1);
  };

  for (let i = 0; i < promCount - 1; i++) {
    const x0 = promXs[i], z0 = promZs[i], y0 = promYs[i];
    const x1 = promXs[i + 1], z1 = promZs[i + 1], y1 = promYs[i + 1];
    const u0 = x0 / 5.0;
    const u1 = x1 / 5.0;

    pushQuadXZ(
      promPos, promUv,
      x0, y0 + 0.20, z0,
      x1, y1 + 0.20, z1,
      x0, y0 + 0.20, z0 + promW,
      x1, y1 + 0.20, z1 + promW,
      u0, u1, 0, promW / 5.0
    );

    pushQuadXZ(
      wallPos, wallUv,
      x1, y1 + 0.24, z1,
      x0, y0 + 0.24, z0,
      x1, BAY_BED_Y, z1,
      x0, BAY_BED_Y, z0,
      u1, u0, (y0 - BAY_BED_Y) / 3.0, 0
    );

    pushQuadXZ(
      wallPos, wallUv,
      x0, y0 + 0.28, z0 - 0.12,
      x1, y1 + 0.28, z1 - 0.12,
      x0, y0 + 0.28, z0 + 0.35,
      x1, y1 + 0.28, z1 + 0.35,
      u0, u1, 0, 0.25
    );

    pushQuadXZ(
      wallPos, wallUv,
      x1, BAY_WATER_Y + 0.55, z1,
      x0, BAY_WATER_Y + 0.55, z0,
      x1, BAY_BED_Y, z1 - 5.5,
      x0, BAY_BED_Y, z0 - 5.5,
      u1, u0, 1.8, 0
    );

    const xm = (x0 + x1) * 0.5;
    const segDx = x1 - x0;
    const segDz = z1 - z0;
    const segLen = Math.hypot(segDx, segDz);
    const ang = Math.atan2(-segDz, segDx);
    for (const rh of [0.58, 1.02]) {
      dummy.position.set(xm, (y0 + y1) * 0.5 + 0.26 + rh, (z0 + z1) * 0.5 + 0.25);
      dummy.rotation.set(0, ang, 0);
      dummy.scale.set(segLen + 0.08, 0.07, 0.07);
      dummy.updateMatrix();
      railMatrices.push(dummy.matrix.clone());
    }
    dummy.position.set(x0, y0 + 0.26 + 0.52, z0 + 0.25);
    dummy.rotation.set(0, ang, 0);
    dummy.scale.set(0.09, 1.06, 0.09);
    dummy.updateMatrix();
    railMatrices.push(dummy.matrix.clone());

    if (i % 3 === 0 && canPlaceProp(x0, z0 + promW - 0.5, 0.5)) {
      dummy.position.set(x0, y0 + 0.56, z0 + promW - 0.5);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      bollardMatrices.push(dummy.matrix.clone());
    }
  }

  const promGeo = trackGeo(new THREE.BufferGeometry());
  promGeo.setAttribute("position", new THREE.Float32BufferAttribute(promPos, 3));
  promGeo.setAttribute("uv", new THREE.Float32BufferAttribute(promUv, 2));
  promGeo.computeVertexNormals();
  const promMesh = new THREE.Mesh(promGeo, mats.plazaFlagstone);
  promMesh.receiveShadow = true;
  group.add(promMesh);

  const wallGeo = trackGeo(new THREE.BufferGeometry());
  wallGeo.setAttribute("position", new THREE.Float32BufferAttribute(wallPos, 3));
  wallGeo.setAttribute("uv", new THREE.Float32BufferAttribute(wallUv, 2));
  wallGeo.computeVertexNormals();
  const wallMesh = new THREE.Mesh(wallGeo, mats.curbStone);
  wallMesh.receiveShadow = true;
  wallMesh.castShadow = true;
  group.add(wallMesh);

  if (railMatrices.length > 0) {
    const rGeo = trackGeo(new THREE.BoxGeometry(1, 1, 1));
    const rMesh = new THREE.InstancedMesh(rGeo, steelMat, railMatrices.length);
    railMatrices.forEach((mat4, idx) => rMesh.setMatrixAt(idx, mat4));
    rMesh.instanceMatrix.needsUpdate = true;
    group.add(rMesh);
  }

  if (bollardMatrices.length > 0) {
    const bGeo = trackGeo(new THREE.CylinderGeometry(0.14, 0.17, 0.85, 8));
    const bMesh = new THREE.InstancedMesh(bGeo, concreteMat, bollardMatrices.length);
    bollardMatrices.forEach((mat4, idx) => bMesh.setMatrixAt(idx, mat4));
    bMesh.instanceMatrix.needsUpdate = true;
    group.add(bMesh);
  }

  // 3. Costanera promenade LED streetlamps, benches & palm candidates
  const samplePromY = (x: number): number => {
    const idx = Math.max(0, Math.min(promCount - 1, Math.round((x - promX0) / promStep)));
    return promYs[idx];
  };

  const coastalLamps: Array<[number, number]> = [];
  const lampPoleGeo = trackGeo(new THREE.CylinderGeometry(0.08, 0.13, 7.6, 7));
  const lampArmGeo = trackGeo(new THREE.BoxGeometry(2.6, 0.1, 0.12));
  const lampBulbGeo = trackGeo(new THREE.SphereGeometry(0.22, 8, 6));

  for (let x = -860; x <= 1060; x += 32) {
    const sz = sampleShoreZ(shoreline, x);
    const lx = x;
    const lz = sz + 5.1;
    if (!canPlaceProp(lx, lz, 1.2)) continue;
    const ly = samplePromY(lx);
    coastalLamps.push([lx, lz]);

    const pole = new THREE.Mesh(lampPoleGeo, steelMat);
    pole.position.set(lx, ly + 3.8, lz);
    pole.castShadow = true;
    const [tx, tz] = sampleShoreTangent(shoreline, lx);
    const yaw = Math.atan2(-tz, tx);
    const arm = new THREE.Mesh(lampArmGeo, steelMat);
    arm.position.set(lx, ly + 7.55, lz);
    arm.rotation.y = yaw + Math.PI * 0.5;
    const b1 = new THREE.Mesh(lampBulbGeo, lampBulbMat);
    const b2 = new THREE.Mesh(lampBulbGeo, lampBulbMat);
    const offX = -tz * 1.2;
    const offZ = tx * 1.2;
    b1.position.set(lx + offX, ly + 7.45, lz + offZ);
    b2.position.set(lx - offX, ly + 7.45, lz - offZ);
    group.add(pole, arm, b1, b2);
  }

  for (let x = -720; x <= 900; x += 52) {
    const sz = sampleShoreZ(shoreline, x);
    const bx = x + 12;
    const bz = sz + 3.4;
    if (!canPlaceProp(bx, bz, 1.4)) continue;
    const by = samplePromY(bx);
    const [tx, tz] = sampleShoreTangent(shoreline, bx);
    const yaw = Math.atan2(-tz, tx);
    const seat = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.1, 0.14, 0.58)), woodMat);
    seat.position.set(bx, by + 0.6, bz);
    seat.rotation.y = yaw;
    seat.castShadow = true;
    const legL = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, 0.48, 0.5)), steelMat);
    const legR = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, 0.48, 0.5)), steelMat);
    legL.position.set(bx - tx * 0.8, by + 0.34, bz - tz * 0.8);
    legR.position.set(bx + tx * 0.8, by + 0.34, bz + tz * 0.8);
    legL.rotation.y = yaw;
    legR.rotation.y = yaw;
    group.add(seat, legL, legR);
  }

  const palmCandidates: Array<[number, number, number]> = [];
  for (let x = -720; x <= 760; x += 26) {
    const sz = sampleShoreZ(shoreline, x);
    palmCandidates.push([x, sz + 9.5, 8.2 + ((Math.abs(x) * 7) % 3) * 0.9]);
    if (x >= -130 && x <= 190) {
      palmCandidates.push([x + 11, sz + 24.0, 9.0 + ((Math.abs(x) * 11) % 3) * 0.8]);
    }
  }

  const bayMinimapPoly: Array<[number, number]> = [];
  for (let x = -900; x <= 1100; x += 40) {
    bayMinimapPoly.push([x, sampleShoreZ(shoreline, x)]);
  }
  bayMinimapPoly.push([1100, -1000], [-900, -1000]);

  return {
    bayMinimapPoly,
    coastalLamps,
    dispose: () => {
      for (const g of localGeos) g.dispose();
      for (const m of localMats) m.dispose();
    },
    group,
    palmCandidates,
    setNightGlow: () => {
      // Costanera street lamps are driven by shared lampBulbMat in tour-engine.ts
    },
    waterMesh,
  };
}
