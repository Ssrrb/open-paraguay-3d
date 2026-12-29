import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampPointToTrustPoly,
  clipPolylineToTrustPoly,
  computeTrustStats,
  isPointInTrustPoly,
  TRUSTED_ZONE_POLY,
} from "./tour-trust.ts";

test("TRUSTED_ZONE_POLY includes every iconic Asuncion landmark and excludes Chacarita/SW/empty edges", () => {
  const mustInclude: Array<[string, number, number]> = [
    ["Panteón de los Héroes", 170.7, 54.6],
    ["Palacio de López", -53.2, -490.4],
    ["Catedral Metropolitana", 429.7, -26.1],
    ["El Cabildo", 322.7, -224.2],
    ["Cámara de Diputados", 91.8, -335.6],
    ["Cámara de Senadores", 171.1, -295.9],
    ["Iglesia de la Encarnación", -199.9, 285.6],
    ["Teatro Municipal", 198.8, -83.2],
    ["Calle Palma", 70.5, -60.9],
    ["Costanera", 60.4, -553.9],
    ["Hotel Guaraní", 156.4, 256.5],
    ["Plaza de la Democracia (Hotel Guaraní view)", 202.0, 152.0],
    ["El Cabildo plaza view", 266.0, -212.0],
    ["Palacio Legislativo view", 136.0, -242.0],
    ["Plaza del Cabildo", 353.0, -201.0],
  ];
  for (const [name, x, z] of mustInclude) {
    assert.equal(isPointInTrustPoly(x, z), true, `expected ${name} (${x}, ${z}) inside trusted zone`);
  }

  const mustExclude: Array<[string, number, number]> = [
    ["Chacarita dense NE slope", 520, -200],
    ["Chacarita upper", 380, -340],
    ["SW low-confidence margin", -560, 560],
    ["Empty west stub tile", -800, 0],
    ["Empty east stub tile", 760, -250],
    ["Far south stub tile", 0, 820],
  ];
  for (const [name, x, z] of mustExclude) {
    assert.equal(isPointInTrustPoly(x, z), false, `expected ${name} (${x}, ${z}) outside trusted zone`);
  }
});

test("clipPolylineToTrustPoly trims crossing road runs flush at the polygon edge", () => {
  const poly: Array<[number, number]> = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  const runs = clipPolylineToTrustPoly([[-50, 50], [150, 50]], poly);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].length, 2);
  assert.ok(Math.abs(runs[0][0][0] - 0) < 1e-4);
  assert.ok(Math.abs(runs[0][1][0] - 100) < 1e-4);
});

test("clampPointToTrustPoly pulls exterior camera points back inside", () => {
  const [cx, cz] = clampPointToTrustPoly(550, -200, TRUSTED_ZONE_POLY, 4);
  assert.equal(isPointInTrustPoly(cx, cz), true);
  assert.deepEqual(clampPointToTrustPoly(170.7, 54.6), [170.7, 54.6]);
});

test("computeTrustStats counts verified vs excluded buildings accurately", () => {
  const stats = computeTrustStats([
    { cx: 170, cz: 54, src: "measured" },
    { cx: 10, cz: 10, src: "levels" },
    { cx: 20, cz: 20, src: "estimated" },
    { cx: 520, cz: -200, src: "estimated" },
    { cx: -550, cz: 550, src: "estimated" },
  ]);
  assert.equal(stats.totalInZone, 3);
  assert.equal(stats.measuredInZone, 1);
  assert.equal(stats.levelsInZone, 1);
  assert.equal(stats.estimatedInZone, 1);
  assert.equal(stats.realPct, 67);
  assert.equal(stats.excludedChacarita, 1);
  assert.equal(stats.excludedOther, 1);
});
