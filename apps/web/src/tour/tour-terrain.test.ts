import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BAY_BED_Y,
  BAY_WATER_Y,
  buildGradedDem,
  deriveCostaneraShoreline,
  sampleShoreZ,
  triangulatePolygonOnGrid,
  type RoadInput,
  type TerrainGrid,
} from "./tour-terrain.ts";

function makeFlatDem(n = 48, height = 10): TerrainGrid {
  return {
    baseElevM: 52,
    heights: new Array<number>(n * n).fill(height),
    maxRelM: 40,
    n,
    source: "test",
    xMax: 800,
    xMin: -800,
    zMax: 800,
    zMin: -800,
  };
}

function sampleLocal(dem: TerrainGrid, x: number, z: number): number {
  const { n, xMin, xMax, zMin, zMax, heights } = dem;
  const fx = Math.min(n - 1, Math.max(0, ((x - xMin) / (xMax - xMin)) * (n - 1)));
  const fz = Math.min(n - 1, Math.max(0, ((z - zMin) / (zMax - zMin)) * (n - 1)));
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

function pointInPoly(x: number, z: number, pts: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], zi = pts[i][1];
    const xj = pts[j][0], zj = pts[j][1];
    const hit = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

test("deriveCostaneraShoreline stays monotonic in X and strictly north of Costanera road points", () => {
  const roads: RoadInput[] = [
    {
      id: "hw446005125",
      kind: "trunk",
      name: "Costanera José Asunción Flores",
      pts: [
        [-400, -590],
        [-200, -610],
        [0, -625],
        [200, -640],
        [500, -615],
      ],
      w: 10,
    },
    {
      id: "hw764307309",
      kind: "footway",
      pts: [
        [-300, -605],
        [100, -650],
        [400, -630],
      ],
      w: 3,
    },
  ];

  const shoreline = deriveCostaneraShoreline(roads);
  assert.ok(shoreline.step > 0);
  assert.equal(shoreline.xMin, -4600);
  assert.equal(shoreline.xMax, 4600);
  assert.ok(shoreline.zValues.length > 400);

  for (const r of roads) {
    for (const [x, z] of r.pts) {
      const sz = sampleShoreZ(shoreline, x);
      assert.ok(
        sz <= z - 5.9,
        `expected shoreline at x=${x} (${sz.toFixed(2)}) <= road z - 6 (${(z - 6).toFixed(2)})`
      );
    }
  }
});

test("buildGradedDem carves bay bed, enforces coastal building pad, and flattens extreme cross-slope", () => {
  const raw = makeFlatDem(48, 8.0);
  // Carve a steep > 3.6 m cross-slope cliff across z = -100..+100 near x = 0 (hw446005123-like)
  for (let iz = 0; iz < raw.n; iz++) {
    const z = raw.zMin + (iz / (raw.n - 1)) * (raw.zMax - raw.zMin);
    for (let ix = 0; ix < raw.n; ix++) {
      const x = raw.xMin + (ix / (raw.n - 1)) * (raw.xMax - raw.xMin);
      if (Math.abs(x) < 220 && Math.abs(z) < 60) {
        raw.heights[iz * raw.n + ix] = z < 0 ? 12.0 : 8.0; // 4 m cross-slope jump!
      }
      // Dip coastal anomaly near (366, -598) to 0.4 m
      if (z < -520 && x > 320 && x < 410) {
        raw.heights[iz * raw.n + ix] = 0.4;
      }
    }
  }

  const roads: RoadInput[] = [
    {
      id: "hw446005123",
      kind: "trunk",
      name: "Costanera José Asunción Flores",
      pts: [
        [-160, 0],
        [160, 0],
      ],
      w: 12,
    },
    {
      id: "hw764307309",
      kind: "footway",
      pts: [
        [-500, -610],
        [500, -610],
      ],
      w: 3,
    },
  ];
  const buildings = [
    {
      cx: 366,
      cz: -598,
      id: "w784570682",
      pts: [
        [356, -606],
        [376, -606],
        [376, -590],
        [356, -590],
      ],
    },
  ];

  const shoreline = deriveCostaneraShoreline(roads);
  const graded = buildGradedDem(raw, roads, buildings, shoreline);
  assert.equal(graded.n, 192);

  // Bay cells far north of shoreline reach BAY_BED_Y
  const bayY = sampleLocal(graded, 0, -750);
  assert.ok(bayY < BAY_BED_Y + 0.15, `expected bay bed near ${BAY_BED_Y}, got ${bayY}`);

  // Coastal building safety pad stays >= BAY_WATER_Y + 0.85
  const bldgY = sampleLocal(graded, 366, -598);
  assert.ok(bldgY >= BAY_WATER_Y + 0.84, `expected safety pad >= 2.45, got ${bldgY}`);

  // Roadbed cross-slope across +/-5 m of trunk centerline drops from 4.0 m to < 0.8 m
  const crossDrop = Math.abs(sampleLocal(graded, 0, -5) - sampleLocal(graded, 0, 5));
  assert.ok(crossDrop < 0.8, `expected graded roadbed cross-slope < 0.8 m, got ${crossDrop.toFixed(3)} m`);
});

test("triangulatePolygonOnGrid creates interior vertices and CCW +Y triangles for convex and concave plazas", () => {
  const square: Array<[number, number]> = [
    [0, 0],
    [32, 0],
    [32, 32],
    [0, 32],
  ];
  const lShape: Array<[number, number]> = [
    [0, 0],
    [30, 0],
    [30, 12],
    [12, 12],
    [12, 30],
    [0, 30],
  ];

  for (const [label, ring] of [
    ["square", square],
    ["lShape", lShape],
  ] as const) {
    const res = triangulatePolygonOnGrid(ring, 8);
    assert.ok(res.triangles.length >= 12, `${label}: expected subdivided triangles, got ${res.triangles.length}`);
    assert.ok(res.vertices.length > ring.length, `${label}: expected interior/subdivided vertices`);

    for (const [i0, i1, i2] of res.triangles) {
      const a = res.vertices[i0];
      const b = res.vertices[i1];
      const c = res.vertices[i2];
      const crossY = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
      assert.ok(crossY > 0, `${label}: triangle must be CCW (+Y normal), got crossY=${crossY}`);
      const mx = (a[0] + b[0] + c[0]) / 3;
      const mz = (a[1] + b[1] + c[1]) / 3;
      assert.ok(pointInPoly(mx, mz, ring), `${label}: triangle centroid (${mx.toFixed(2)}, ${mz.toFixed(2)}) escaped polygon`);
    }
  }
});
