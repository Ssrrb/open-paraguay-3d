import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const srcDir = path.join(repoRoot, "assets-src/monuments");
const outDir = path.join(repoRoot, "apps/web/public/monuments");

const MONUMENTS = ["catedral", "panteon", "palacio", "cabildo"];
const SCULTA_PKG = "sculta-3d@0.4.7";
const HULLYEAH_PKG = "hullyeah-3d@0.4.0";

fs.mkdirSync(outDir, { recursive: true });

function run(cmd, args) {
  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return res;
}

function glbHasBaseColors(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46546c67) return false;
    const jsonLen = buf.readUInt32LE(12);
    const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
    const mats = json.materials ?? [];
    if (mats.length === 0) return false;
    return mats.some((m) => {
      const pbr = m.pbrMetallicRoughness ?? {};
      return Array.isArray(pbr.baseColorFactor) || Boolean(pbr.baseColorTexture);
    });
  } catch {
    return false;
  }
}

for (const id of MONUMENTS) {
  const scriptPath = path.join(srcDir, `${id}.sculta`);
  const rawGlb = path.join(outDir, `${id}.raw.glb`);
  const finalGlb = path.join(outDir, `${id}.glb`);
  const previewPng = `/tmp/monument_${id}.png`;

  console.log(`\n[monuments] 1/2 Sculta strict eval: ${id}`);
  const scultaRes = run("npx", [
    "-y",
    SCULTA_PKG,
    "eval",
    "--strict",
    "--scene",
    "--out",
    rawGlb,
    "--render",
    previewPng,
    "--size",
    "768",
    scriptPath,
  ]);
  if (scultaRes.stdout) process.stdout.write(scultaRes.stdout);
  if (scultaRes.stderr) process.stderr.write(scultaRes.stderr);
  if (scultaRes.status !== 0) {
    console.error(`[monuments] FAILED sculta strict eval for ${id} (exit ${scultaRes.status})`);
    process.exit(scultaRes.status ?? 1);
  }

  console.log(`[monuments] 2/2 Hullyeah conditioning: ${id}`);
  const fullPipe = [
    `weld(preserve_parts=true)`,
    `  | fix_normals()`,
    `  | audit(gap_tol=0.01)`,
    `  | uv_pack(angle=45, margin=0.01)`,
    `  | bake_maps(res=1024, samples=16, ao="sdf")`,
  ].join("\n");
  const fullScript = `/tmp/hullyeah_${id}_full.hull`;
  fs.writeFileSync(fullScript, fullPipe);

  let usedMode = "hullyeah-full";
  let hullRes = run("npx", [
    "-y",
    HULLYEAH_PKG,
    "eval",
    "--strict",
    "--load",
    rawGlb,
    "--quantize",
    "--out",
    finalGlb,
    fullScript,
  ]);

  if (hullRes.status !== 0 || !fs.existsSync(finalGlb) || !glbHasBaseColors(finalGlb)) {
    console.warn(`[monuments] ${id}: Hullyeah full bake failed or dropped colors; trying fallback (--no-strict, weld+fix_normals+quantize)`);
    if (hullRes.stderr) process.stderr.write(hullRes.stderr);
    if (hullRes.stdout) process.stdout.write(hullRes.stdout);
    const liteScript = `/tmp/hullyeah_${id}_lite.hull`;
    fs.writeFileSync(liteScript, `weld(preserve_parts=true) | fix_normals()`);
    hullRes = run("npx", [
      "-y",
      HULLYEAH_PKG,
      "eval",
      "--no-strict",
      "--load",
      rawGlb,
      "--quantize",
      "--out",
      finalGlb,
      liteScript,
    ]);
    usedMode = "hullyeah-lite";
  }

  if (hullRes.status !== 0 || !fs.existsSync(finalGlb) || !glbHasBaseColors(finalGlb)) {
    console.warn(`[monuments] ${id}: Hullyeah lite failed or dropped colors; copying raw Sculta GLB (Fast-SDF-AO handles AO)`);
    fs.copyFileSync(rawGlb, finalGlb);
    usedMode = "sculta-raw";
  } else if (hullRes.stdout) {
    process.stdout.write(hullRes.stdout);
  }

  if (fs.existsSync(rawGlb)) fs.unlinkSync(rawGlb);

  const stat = fs.statSync(finalGlb);
  if (stat.size <= 10 * 1024) {
    console.error(`[monuments] ERROR: ${finalGlb} is too small (${stat.size} B)`);
    process.exit(1);
  }
  console.log(`[monuments] OK ${id}.glb (${(stat.size / 1024).toFixed(1)} KB, mode=${usedMode}, preview=${previewPng})`);
}
