import assert from "node:assert/strict";
import test from "node:test";
import {
  computeAdaptivePixelScale,
  dampExp,
  shortestAngleDeltaDeg,
  stepWalkVelocity,
  zoomFromWheelDelta,
} from "./tour-atmosphere.ts";

test("dampExp approaches target exponentially and clamps negative dt", () => {
  assert.equal(dampExp(10, 20, 9, 0), 10);
  const mid = dampExp(10, 20, 9, 0.1);
  assert.ok(mid > 15 && mid < 20, `expected smooth midpoint, got ${mid}`);
  const end = dampExp(10, 20, 9, 5);
  assert.ok(Math.abs(end - 20) < 1e-6);
});

test("stepWalkVelocity ramps smoothly and settles cleanly to zero", () => {
  const v1 = stepWalkVelocity({ x: 0, z: 0 }, 7, 0, 0.05, 9);
  assert.ok(v1.x > 0 && v1.x < 7);
  const vStop = stepWalkVelocity({ x: 0.005, z: 0.003 }, 0, 0, 0.05, 9);
  assert.deepEqual(vStop, { x: 0, z: 0 });
});

test("shortestAngleDeltaDeg wraps cleanly across 0/360 seam", () => {
  assert.equal(shortestAngleDeltaDeg(350, 10), 20);
  assert.equal(shortestAngleDeltaDeg(10, 350), -20);
  assert.equal(shortestAngleDeltaDeg(90, 90), 0);
});

test("zoomFromWheelDelta clamps inside [0.8, 2.2] and snaps near 1.0", () => {
  assert.ok(zoomFromWheelDelta(1.0, -5000) <= 2.2);
  assert.ok(zoomFromWheelDelta(1.0, 5000) >= 0.8);
  assert.equal(zoomFromWheelDelta(1.01, 5), 1.0);
  assert.ok(zoomFromWheelDelta(1.0, -100) > 1.0);
});

test("computeAdaptivePixelScale lowers scale on slow frames and restores on fast frames", () => {
  const down = computeAdaptivePixelScale(1.5, 34, 1.5, 22);
  assert.ok(down < 1.5 && down >= 0.65);
  const up = computeAdaptivePixelScale(0.9, 10, 1.5, 22);
  assert.ok(up > 0.9 && up <= 1.5);
  assert.equal(computeAdaptivePixelScale(1.5, 10, 1.5, 22), 1.5);
});
