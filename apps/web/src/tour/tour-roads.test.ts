import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRoadNetworkGeometry,
  buildZebraCrossings,
  CURB_HEIGHT_M,
  getRoadLayer,
  SIDEWALK_Y_OFF,
  type RoadNetworkInput,
  type RoadTerrainGrid,
} from "./tour-roads.ts";

function makeDem(heightFn: (x: number, z: number) => number, n = 48): RoadTerrainGrid {
  const xMin = -100, xMax = 100, zMin = -100, zMax = 100;
  const heights = new Array<number>(n * n);
  for (let iz = 0; iz < n; iz++) {
    const z = zMin + (iz / (n - 1)) * (zMax - zMin);
    for (let ix = 0; ix < n; ix++) {
      const x = xMin + (ix / (n - 1)) * (xMax - xMin);
      heights[iz * n + ix] = heightFn(x, z);
    }
  }
  return { heights, n, xMax, xMin, zMax, zMin };
}

function assertFiniteNormals(arr: Float32Array, label: string) {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}: non-finite normal at ${i}`);
  }
}

test("getRoadLayer enforces strict vehicular hierarchy and raises sidewalks CURB_HEIGHT_M above roadways", () => {
  const ordered = [
    getRoadLayer("service").yOff,
    getRoadLayer("residential").yOff,
    getRoadLayer("tertiary").yOff,
    getRoadLayer("secondary").yOff,
    getRoadLayer("primary").yOff,
    getRoadLayer("trunk").yOff,
    getRoadLayer("cycleway").yOff,
  ];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.ok(
      ordered[i] < ordered[i + 1],
      `expected strict ordering at index ${i}: ${ordered[i]} < ${ordered[i + 1]}`
    );
  }
  assert.equal(SIDEWALK_Y_OFF, getRoadLayer("residential").yOff + CURB_HEIGHT_M);
  assert.ok(
    getRoadLayer("cycleway").yOff < getRoadLayer("primary").yOff + CURB_HEIGHT_M,
    "flush road-grade cycleway must sit below raised sidewalk deck"
  );
  assert.equal(getRoadLayer("cycleway").vehicular, false);
  assert.equal(getRoadLayer("cycleway").hasSidewalk, false);
  assert.equal(getRoadLayer("cycleway").surface, "cycleway");
});

test("buildRoadNetworkGeometry raises sidewalks above asphalt, trims cross-streets, emits curbs, ramps, and drains", () => {
  const dem = makeDem(() => 1.0);
  const roads: RoadNetworkInput[] = [
    {
      id: "main",
      kind: "primary",
      pts: [
        [-60, 0],
        [60, 0],
      ],
      w: 8,
    },
    {
      id: "cross",
      kind: "secondary",
      pts: [
        [0, -45],
        [0, 45],
      ],
      w: 7,
    },
  ];
  const res = buildRoadNetworkGeometry(roads, dem, () => false, [[10, 0]]);

  // Sidewalk vertices sit +CURB_HEIGHT_M above primary roadway (except ramp tapers at corners/crossings)
  assert.ok(res.sidewalk.pos.length > 0, "expected sidewalk geometry");
  assert.ok(res.curbCap.pos.length > 0, "expected granite curb coping cap");
  assert.ok(res.tactile.pos.length > 0, "expected tactile curb ramps at intersection/crossing");
  assert.ok(res.ironDetail.pos.length > 0, "expected storm drains and manhole covers");
  assertFiniteNormals(res.curbCap.nrm, "curbCap");
  assertFiniteNormals(res.tactile.nrm, "tactile");
  assertFiniteNormals(res.ironDetail.nrm, "ironDetail");

  let maxSwY = -Infinity;
  for (let i = 0; i < res.sidewalk.pos.length; i += 3) {
    const x = res.sidewalk.pos[i];
    const y = res.sidewalk.pos[i + 1];
    const z = res.sidewalk.pos[i + 2];
    if (y > maxSwY) maxSwY = y;
    // Zero sidewalk vertices inside intersecting roadway cores (primary |z|<3.8 or cross |x|<3.3)
    assert.equal(
      Math.abs(x) < 3.3 && Math.abs(z) < 3.8,
      false,
      `sidewalk leaked into intersection core at (${x.toFixed(2)}, ${z.toFixed(2)})`
    );
    // Away from ramp zones near crossing x=10 and cross-street x=0, main street north/south sidewalk = 1 + primary.yOff + CURB_HEIGHT_M
    if (Math.abs(x) > 25 && Math.abs(z) > 4.1) {
      assert.ok(
        Math.abs(y - (1.0 + getRoadLayer("primary").yOff + CURB_HEIGHT_M)) < 0.01,
        `expected raised sidewalk height at (${x.toFixed(1)}, ${z.toFixed(1)}), got ${y.toFixed(3)}`
      );
    }
  }
  assert.ok(
    Math.abs(maxSwY - (1.0 + getRoadLayer("primary").yOff + CURB_HEIGHT_M)) < 0.01,
    `expected max sidewalk height +CURB_HEIGHT_M above primary road, got ${maxSwY}`
  );

  // Verify street-facing vertical curb faces exist (horizontal normal |ny| < 0.1)
  let verticalCurbVerts = 0;
  for (let i = 0; i < res.curbSkirt.nrm.length; i += 3) {
    if (Math.abs(res.curbSkirt.nrm[i + 1]) < 0.1) verticalCurbVerts++;
  }
  assert.ok(verticalCurbVerts > 0, "expected vertical granite curb face normals");
});

test("buildRoadNetworkGeometry produces mitered 60° bend, T-junction apron, curb skirts, real stairs, and clips service inside buildings", () => {
  // Cross-sloped terrain along Z so road edge emits curbSkirt
  const dem = makeDem((x, z) => (x > 25 ? (x - 25) * 0.25 : 0) + (z > 0 ? 1.8 : 0));

  const roads: RoadNetworkInput[] = [
    // 60° bend wide primary avenue (>= 10.5 m -> asphaltLane)
    {
      id: "bend",
      kind: "primary",
      pts: [
        [-40, 0],
        [0, 0],
        [15, 25.98],
      ],
      w: 11,
    },
    // T-junction secondary road meeting bend interior at (-20, 0)
    {
      id: "stem",
      kind: "secondary",
      pts: [
        [-20, -35],
        [-20, 0],
      ],
      w: 7,
    },
    // Stairs climbing up the X slope
    {
      id: "stairs-1",
      kind: "steps",
      pts: [
        [25, -10],
        [45, -10],
      ],
      w: 3,
    },
    // Service way crossing a building footprint around x ∈ [-5, 5], z ∈ [-55, -45]
    {
      id: "svc-clip",
      kind: "service",
      pts: [
        [-20, -50],
        [20, -50],
      ],
      w: 4,
    },
  ];

  const isInsideBuilding = (x: number, z: number) => x >= -5 && x <= 5 && z >= -55 && z <= -45;
  const res = buildRoadNetworkGeometry(roads, dem, isInsideBuilding);

  assert.ok(res.asphaltLane.pos.length > 0, "expected asphaltLane triangles");
  assertFiniteNormals(res.asphaltLane.nrm, "asphaltLane");

  // T-junction emits asphaltPlain apron disc triangles (12 tris = 36 verts = 108 floats minimum)
  assert.ok(res.asphaltPlain.pos.length >= 12 * 9, "expected T-junction apron disc in asphaltPlain");
  assertFiniteNormals(res.asphaltPlain.nrm, "asphaltPlain");

  // Cross-sloped road emits vertical curbSkirt geometry
  assert.ok(res.curbSkirt.pos.length > 0, "expected curbSkirt on cross-sloped road");
  assertFiniteNormals(res.curbSkirt.nrm, "curbSkirt");

  // Stairs generate >= 4 discrete horizontal tread levels (y values with normal.y > 0.99)
  const treadYs = new Set<string>();
  for (let i = 0; i < res.steps.nrm.length; i += 3) {
    if (res.steps.nrm[i + 1] > 0.99) {
      treadYs.add(res.steps.pos[i + 1].toFixed(2));
    }
  }
  assert.ok(treadYs.size >= 4, `expected >= 4 discrete horizontal tread heights, got ${treadYs.size}`);

  // No asphaltPlain vertex inside the clipped service building footprint (x ∈ [-3, 3], z ∈ [-53, -47])
  for (let i = 0; i < res.asphaltPlain.pos.length; i += 3) {
    const x = res.asphaltPlain.pos[i];
    const z = res.asphaltPlain.pos[i + 2];
    const insideCore = x > -3 && x < 3 && z > -53 && z < -47;
    assert.equal(insideCore, false, `service road leaked into building at (${x.toFixed(2)}, ${z.toFixed(2)})`);
  }
});

test("buildRoadNetworkGeometry clamps sidewalks flush to adjacent buildings and routes unpaved/Palma surfaces", () => {
  const dem = makeDem(() => 1.0);
  const roads: RoadNetworkInput[] = [
    {
      id: "oliva",
      kind: "tertiary",
      name: "Oliva",
      pts: [
        [-40, 0],
        [40, 0],
      ],
      w: 8,
    },
    {
      id: "palma",
      kind: "residential",
      name: "Palma",
      pts: [
        [-40, 20],
        [40, 20],
      ],
      w: 7,
    },
    {
      id: "dirt",
      kind: "service",
      pts: [
        [-40, -25],
        [40, -25],
      ],
      surf: "unpaved",
      w: 4,
    },
  ];
  // Building flush 0.9 m north of Oliva curb (z ∈ [4.9, 12], x ∈ [-10, 10])
  const inBldg = (x: number, z: number) => x >= -10 && x <= 10 && z >= 4.9 && z <= 12;
  const res = buildRoadNetworkGeometry(roads, dem, inBldg);

  assert.ok(res.cobble.pos.length > 0, "expected Calle Palma to emit paving-stone/cobble geometry");
  assert.ok(res.earth.pos.length > 0, "expected unpaved service road to emit tierra colorada earth geometry");
  assert.equal(res.asphaltLane.pos.length, 0, "expected one-way tertiary Oliva to avoid highway center-lane markings");

  // Zero sidewalk vertices inside the adjacent building footprint
  for (let i = 0; i < res.sidewalk.pos.length; i += 3) {
    const x = res.sidewalk.pos[i];
    const z = res.sidewalk.pos[i + 2];
    assert.equal(
      x > -9.9 && x < 9.9 && z > 5.0 && z < 11.9,
      false,
      `sidewalk stabbed into building at (${x.toFixed(2)}, ${z.toFixed(2)})`
    );
  }
});

test("buildZebraCrossings emits 5 oriented stripes aligned to road tangent and skips crossings > 18 m away", () => {
  const dem = makeDem(() => 2.0);
  const segs = [{ halfW: 4.0, x0: -20, x1: 20, yOff: 0.25, z0: 0, z1: 0 }];
  // One crossing near (0, 2) and one far away at (0, 30)
  const res = buildZebraCrossings(
    [
      [0, 2],
      [0, 30],
    ],
    segs,
    dem
  );
  // Exactly 1 crossing snapped -> 5 stripes * 2 tris * 3 verts * 3 floats = 90 floats
  assert.equal(res.pos.length, 90, `expected 90 position floats (5 stripes), got ${res.pos.length}`);
  for (let i = 0; i < res.nrm.length; i += 3) {
    assert.ok(res.nrm[i + 1] > 0.99, "expected upward normals on zebra stripes");
  }
  // All stripes stay near x=0 (along road tangent) and span across z around 0
  let maxAbsZ = 0;
  for (let i = 0; i < res.pos.length; i += 3) {
    assert.ok(Math.abs(res.pos[i]) < 3.0, `stripe leaked along X: ${res.pos[i]}`);
    maxAbsZ = Math.max(maxAbsZ, Math.abs(res.pos[i + 2]));
  }
  assert.ok(maxAbsZ > 1.5 && maxAbsZ < 3.0, `expected stripes spanning across road width, got maxAbsZ=${maxAbsZ}`);
});

test("buildRoadNetworkGeometry clips footway crossing connectors out of vehicular carriageways", () => {
  const dem = makeDem(() => 1.0);
  const res = buildRoadNetworkGeometry(
    [
      {
        id: "street",
        kind: "residential",
        pts: [
          [-25, 0],
          [25, 0],
        ],
        w: 7,
      },
      {
        id: "fw-cross",
        kind: "footway",
        pts: [
          [0, -10],
          [0, 10],
        ],
        w: 2.2,
      },
    ],
    dem,
    () => false,
    [[0, 0]]
  );
  assert.ok(res.crossings.pos.length > 0, "expected zebra stripes at crossing");
  assert.ok(res.cobble.pos.length > 0, "expected sidewalk/park footway segments outside roadway to remain");
  for (let i = 0; i < res.cobble.pos.length; i += 3) {
    const x = res.cobble.pos[i];
    const z = res.cobble.pos[i + 2];
    assert.equal(
      Math.abs(x) < 2 && Math.abs(z) < 3.6,
      false,
      `footway connector leaked over vehicular crosswalk at (${x.toFixed(2)}, ${z.toFixed(2)})`
    );
  }
});
