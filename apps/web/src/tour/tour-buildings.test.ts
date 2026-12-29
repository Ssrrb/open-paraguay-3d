import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildBuildingKitDetails,
  buildBuildingTint,
  buildRoofTint,
  computeWallEdgeBayUvs,
  createBuildingKitBuckets,
} from "./tour-buildings.ts";

test("computeWallEdgeBayUvs snaps corners to exact integer bay multiples", () => {
  for (const [segLen, bayW] of [
    [1.2, 3.2],
    [3.2, 3.2],
    [9.9, 3.2],
    [14.4, 3.6],
    [22.1, 3.2],
  ]) {
    const { nBays, uMax } = computeWallEdgeBayUvs(segLen, bayW, 2);
    const expected = Math.max(1, Math.round(segLen / bayW));
    assert.equal(nBays, expected);
    assert.equal(uMax * 2, expected);
    assert.ok(Number.isFinite(uMax) && uMax > 0);
  }
});

test("buildBuildingTint and buildRoofTint are deterministic and bounded", () => {
  const a1 = buildBuildingTint("way-123", "colonial_cream");
  const a2 = buildBuildingTint("way-123", "colonial_cream");
  assert.deepEqual(a1, a2);
  for (const c of a1) {
    assert.ok(c >= 0.7 && c <= 1.1, `building tint out of sane bounds: ${c}`);
  }

  for (const kind of ["flat", "pitched", "metal"] as const) {
    const r = buildRoofTint("way-456", kind);
    assert.deepEqual(r, buildRoofTint("way-456", kind));
    for (const c of r) {
      assert.ok(c >= 0.65 && c <= 1.1, `roof tint (${kind}) out of sane bounds: ${c}`);
    }
  }
});

test("buildBuildingKitDetails emits street-facing commercial kits and skips them on non-street edges", () => {
  const rect: Array<[number, number]> = [
    [0, 0],
    [12, 0],
    [12, 8],
    [0, 8],
  ];

  // Street facing only on edges pointing south (+Z)
  const streetOut = createBuildingKitBuckets();
  buildBuildingKitDetails(
    {
      bayWidthM: 3.6,
      facadeH: 10.8,
      floorHeightM: 3.6,
      id: "comm-1",
      plinthTopY: 0.2,
      pts: rect,
      roofKind: "flat",
      roofY: 11.0,
      style: "commercial",
      wallMatKey: "commercial_brick",
    },
    (_mx, _mz, _nx, nz) => nz > 0.8,
    streetOut
  );

  assert.ok(streetOut.trimStone.pos.length > 0, "expected stone cornice/belt/portal/trim");
  assert.ok(streetOut.wroughtIron.pos.length > 0, "expected wrought-iron balconies/arms");
  assert.ok(streetOut.timberDoor.pos.length > 0, "expected timber door");
  assert.ok(
    streetOut.awningRed.pos.length + streetOut.awningGreen.pos.length > 0,
    "expected striped shopfront awning"
  );

  // No street-facing edges -> zero balconies, awnings, or doors (cornice/belt still allowed)
  const rearOut = createBuildingKitBuckets();
  buildBuildingKitDetails(
    {
      bayWidthM: 3.6,
      facadeH: 10.8,
      floorHeightM: 3.6,
      id: "comm-1",
      plinthTopY: 0.2,
      pts: rect,
      roofKind: "flat",
      roofY: 11.0,
      style: "commercial",
      wallMatKey: "commercial_brick",
    },
    () => false,
    rearOut
  );

  assert.equal(rearOut.wroughtIron.pos.length, 0, "non-street edges must emit zero balconies/arms");
  assert.equal(rearOut.timberDoor.pos.length, 0, "non-street edges must emit zero portals");
  assert.equal(rearOut.awningRed.pos.length, 0, "non-street edges must emit zero red awnings");
  assert.equal(rearOut.awningGreen.pos.length, 0, "non-street edges must emit zero green awnings");
});
