import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EWA_RECORD_BYTES,
  EWA_STRIDE_FLOATS,
  packDotSplatToEwa52B,
  parseStreetShotsBin,
} from "./tour-splats-core.ts";

test("packDotSplatToEwa52B rotates anisotropic scale by 90deg Z quaternion", () => {
  const buf = new ArrayBuffer(32);
  const dv = new DataView(buf);
  dv.setFloat32(0, 10, true);
  dv.setFloat32(4, 20, true);
  dv.setFloat32(8, -5, true);
  dv.setFloat32(12, 4.0, true); // sx
  dv.setFloat32(16, 1.0, true); // sy
  dv.setFloat32(20, 0.5, true); // sz
  dv.setUint8(24, 255); // r
  dv.setUint8(25, 128); // g
  dv.setUint8(26, 64); // b
  dv.setUint8(27, 230); // a
  // 90 deg around Z: qw = cos(45) = 0.7071, qz = sin(45) = 0.7071
  const qByte = Math.round(Math.SQRT1_2 * 128 + 128);
  dv.setUint8(28, qByte);
  dv.setUint8(29, 128);
  dv.setUint8(30, 128);
  dv.setUint8(31, qByte);

  const out = packDotSplatToEwa52B(buf);
  assert.equal(out.source, "splat32");
  assert.equal(out.count, 1);
  assert.equal(out.data.length, EWA_STRIDE_FLOATS);
  assert.equal(out.data.byteLength, EWA_RECORD_BYTES);

  const cxx = out.data[4];
  const cyy = out.data[7];
  const czz = out.data[9];
  assert.ok(cxx >= 0 && cyy >= 0 && czz >= 0, "diagonal variances must be non-negative");
  // After 90 deg Z rotation, old X variance (16) moves into Y (cyy) and old Y (1) moves into X (cxx)
  assert.ok(cyy > cxx, `expected cyy (${cyy}) > cxx (${cxx}) after 90deg Z rotation`);
  assert.ok(Math.abs(cyy - 16) < 0.25, `expected cyy near 16, got ${cyy}`);
  assert.ok(Math.abs(cxx - 1) < 0.25, `expected cxx near 1, got ${cxx}`);
  assert.ok(Math.abs(czz - 0.25) < 0.05, `expected czz near 0.25, got ${czz}`);
});

test("parseStreetShotsBin validates 52 B records, ignores tail bytes, drops NaN/Inf/negative diagonal", () => {
  // 3 records + 17 trailing bytes
  const buf = new ArrayBuffer(EWA_RECORD_BYTES * 3 + 17);
  const dv = new DataView(buf);

  // Record 0: valid (alpha clamped to 1.0)
  const valid = [1, 2, 3, 1.5, 4, 0.2, 0, 2, 0, 1, 0.8, 0.4, 0.2];
  valid.forEach((v, i) => dv.setFloat32(i * 4, v, true));

  // Record 1: NaN position (must be dropped)
  dv.setFloat32(EWA_RECORD_BYTES + 0, Number.NaN, true);

  // Record 2: negative cxx (must be dropped)
  const neg = [0, 0, 0, 0.5, -1, 0, 0, 1, 0, 1, 0.5, 0.5, 0.5];
  neg.forEach((v, i) => dv.setFloat32(EWA_RECORD_BYTES * 2 + i * 4, v, true));

  const out = parseStreetShotsBin(buf);
  assert.equal(out.source, "bin52");
  assert.equal(out.count, 1);
  assert.equal(out.data[0], 1);
  assert.equal(out.data[3], 1.0); // clamped alpha
  assert.equal(out.data[4], 4);
  assert.equal(out.data[10], Math.fround(0.8));
});
