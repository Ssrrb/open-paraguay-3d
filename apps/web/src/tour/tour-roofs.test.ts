import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPitchedRoofGeometry, type RoofGeometryArrays } from "./tour-roofs.ts";

function assertFiniteOutward(res: RoofGeometryArrays, label: string) {
  assert.ok(res.roofPos.length > 0, `${label}: expected non-empty roofPos`);
  assert.equal(res.roofPos.length, res.roofNrm.length, `${label}: roof pos/nrm length mismatch`);
  assert.equal((res.roofPos.length / 3) * 2, res.roofUv.length, `${label}: roof uv length mismatch`);
  assert.equal(res.gablePos.length, res.gableNrm.length, `${label}: gable pos/nrm length mismatch`);

  for (const arr of [res.roofPos, res.roofNrm, res.roofUv, res.gablePos, res.gableNrm, res.gableUv]) {
    for (let i = 0; i < arr.length; i++) {
      assert.ok(Number.isFinite(arr[i]), `${label}: non-finite value at ${i}: ${arr[i]}`);
    }
  }
  for (let i = 0; i < res.roofNrm.length; i += 3) {
    assert.ok(res.roofNrm[i + 1] > 0, `${label}: roof normal ${i / 3} must point upward, got ny=${res.roofNrm[i + 1]}`);
  }
}

test("buildPitchedRoofGeometry produces finite outward gable geometry for 4-corner quad", () => {
  const quad: Array<[number, number]> = [
    [0, 0],
    [16, 0],
    [16, 10],
    [0, 10],
  ];
  const res = buildPitchedRoofGeometry(quad, 8, 8, "quad-1");
  assert.equal(res.kind, "gable");
  assert.ok(res.gablePos.length > 0, "expected gable-end wall triangles");
  assertFiniteOutward(res, "quad");
});

test("buildPitchedRoofGeometry produces finite outward hipped geometry for 5-corner convex polygon", () => {
  const pent: Array<[number, number]> = [
    [0, -6],
    [6, -2],
    [4, 5],
    [-4, 5],
    [-6, -2],
  ];
  const res = buildPitchedRoofGeometry(pent, 6, 6, "pent-1");
  assert.equal(res.kind, "hipped");
  assertFiniteOutward(res, "pent");
});

test("buildPitchedRoofGeometry produces intersecting gable wings, eaves, and gutters for orthogonal L-shaped polygon", () => {
  const lShape: Array<[number, number]> = [
    [0, 0],
    [12, 0],
    [12, 4],
    [4, 4],
    [4, 12],
    [0, 12],
  ];
  const res = buildPitchedRoofGeometry(lShape, 7, 7, "lshape-1");
  assert.equal(res.kind, "gable");
  assert.ok(res.eavePos && res.eavePos.length > 0, "expected fascia/soffit eave arrays");
  assert.ok(res.gutterPos && res.gutterPos.length > 0, "expected rain gutter arrays");
  for (const arr of [res.eavePos, res.eaveNrm, res.eaveUv, res.gutterPos, res.gutterNrm, res.gutterUv]) {
    assert.ok(arr, "expected optional eave/gutter array");
    for (let i = 0; i < arr.length; i++) {
      assert.ok(Number.isFinite(arr[i]), `lshape eave/gutter non-finite at ${i}`);
    }
  }
  assertFiniteOutward(res, "lshape");
});

test("buildPitchedRoofGeometry produces hipped roof for convex 10-corner polygon", () => {
  const decagon: Array<[number, number]> = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    decagon.push([Math.cos(a) * 7, Math.sin(a) * 7]);
  }
  const res = buildPitchedRoofGeometry(decagon, 6, 6, "deca-1");
  assert.equal(res.kind, "hipped");
  assert.ok(res.eavePos && res.eavePos.length > 0, "expected hipped eaves fascia");
  assert.ok(res.gutterPos && res.gutterPos.length > 0, "expected hipped rain gutters");
  assertFiniteOutward(res, "decagon");
});
