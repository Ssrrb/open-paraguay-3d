// Clean-room Apache-2.0 StreetShots 52 B EWA Gaussian Splat binary packing & covariance math.
// Zero Three.js or relative imports so Node v24 native `--test` runs directly.

export type EwaSplatSource = "bin52" | "splat32" | "synthesized";

export const EWA_STRIDE_FLOATS = 13;
export const EWA_RECORD_BYTES = 52;

export type EwaSplatBuffer = {
  count: number;
  data: Float32Array;
  source: EwaSplatSource;
};

/**
 * Computes symmetric positive-semidefinite 3D covariance Sigma = R diag(sx^2, sy^2, sz^2) R^T
 * from quaternion (w, x, y, z) and axis scales (sx, sy, sz).
 * Returns [cxx, cxy, cxz, cyy, cyz, czz].
 */
export function quatToCov3(
  qw: number,
  qx: number,
  qy: number,
  qz: number,
  sx: number,
  sy: number,
  sz: number
): [number, number, number, number, number, number] {
  const norm = Math.hypot(qw, qx, qy, qz);
  const w = norm > 1e-6 ? qw / norm : 1;
  const x = norm > 1e-6 ? qx / norm : 0;
  const y = norm > 1e-6 ? qy / norm : 0;
  const z = norm > 1e-6 ? qz / norm : 0;

  // Rotation matrix columns r0, r1, r2
  const r00 = 1 - 2 * (y * y + z * z);
  const r10 = 2 * (x * y + w * z);
  const r20 = 2 * (x * z - w * y);

  const r01 = 2 * (x * y - w * z);
  const r11 = 1 - 2 * (x * x + z * z);
  const r21 = 2 * (y * z + w * x);

  const r02 = 2 * (x * z + w * y);
  const r12 = 2 * (y * z - w * x);
  const r22 = 1 - 2 * (x * x + y * y);

  const vx = sx * sx;
  const vy = sy * sy;
  const vz = sz * sz;

  const cxx = r00 * r00 * vx + r01 * r01 * vy + r02 * r02 * vz;
  const cxy = r00 * r10 * vx + r01 * r11 * vy + r02 * r12 * vz;
  const cxz = r00 * r20 * vx + r01 * r21 * vy + r02 * r22 * vz;
  const cyy = r10 * r10 * vx + r11 * r11 * vy + r12 * r12 * vz;
  const cyz = r10 * r20 * vx + r11 * r21 * vy + r12 * r22 * vz;
  const czz = r20 * r20 * vx + r21 * r21 * vy + r22 * r22 * vz;

  return [cxx, cxy, cxz, cyy, cyz, czz];
}

/**
 * Parses little-endian 52 B StreetShots EWA records:
 *   [px, py, pz, alpha, cxx, cxy, cxz, cyy, cyz, czz, r, g, b]
 */
export function parseStreetShotsBin(buf: ArrayBuffer, maxSplats = 120000): EwaSplatBuffer {
  const totalRecords = Math.min(maxSplats, Math.floor(buf.byteLength / EWA_RECORD_BYTES));
  const dv = new DataView(buf);
  const tmp = new Float32Array(totalRecords * EWA_STRIDE_FLOATS);
  let outCount = 0;

  for (let i = 0; i < totalRecords; i++) {
    const byteOff = i * EWA_RECORD_BYTES;
    const px = dv.getFloat32(byteOff + 0, true);
    const py = dv.getFloat32(byteOff + 4, true);
    const pz = dv.getFloat32(byteOff + 8, true);
    const alphaRaw = dv.getFloat32(byteOff + 12, true);
    const cxx = dv.getFloat32(byteOff + 16, true);
    const cxy = dv.getFloat32(byteOff + 20, true);
    const cxz = dv.getFloat32(byteOff + 24, true);
    const cyy = dv.getFloat32(byteOff + 28, true);
    const cyz = dv.getFloat32(byteOff + 32, true);
    const czz = dv.getFloat32(byteOff + 36, true);
    const r = dv.getFloat32(byteOff + 40, true);
    const g = dv.getFloat32(byteOff + 44, true);
    const b = dv.getFloat32(byteOff + 48, true);

    if (
      !Number.isFinite(px) ||
      !Number.isFinite(py) ||
      !Number.isFinite(pz) ||
      !Number.isFinite(alphaRaw) ||
      !Number.isFinite(cxx) ||
      !Number.isFinite(cxy) ||
      !Number.isFinite(cxz) ||
      !Number.isFinite(cyy) ||
      !Number.isFinite(cyz) ||
      !Number.isFinite(czz) ||
      !Number.isFinite(r) ||
      !Number.isFinite(g) ||
      !Number.isFinite(b)
    ) {
      continue;
    }
    if (cxx < 0 || cyy < 0 || czz < 0) continue;

    const dst = outCount * EWA_STRIDE_FLOATS;
    tmp[dst + 0] = px;
    tmp[dst + 1] = py;
    tmp[dst + 2] = pz;
    tmp[dst + 3] = Math.max(0, Math.min(1, alphaRaw));
    tmp[dst + 4] = cxx;
    tmp[dst + 5] = cxy;
    tmp[dst + 6] = cxz;
    tmp[dst + 7] = cyy;
    tmp[dst + 8] = cyz;
    tmp[dst + 9] = czz;
    tmp[dst + 10] = Math.max(0, Math.min(1, r));
    tmp[dst + 11] = Math.max(0, Math.min(1, g));
    tmp[dst + 12] = Math.max(0, Math.min(1, b));
    outCount++;
  }

  return {
    count: outCount,
    data: outCount === totalRecords ? tmp : tmp.slice(0, outCount * EWA_STRIDE_FLOATS),
    source: "bin52",
  };
}

/**
 * Packs standard antimatter15 32 B `.splat` records into 52 B EWA format,
 * preserving bytes 28..31 quaternion (w, x, y, z) as full 3D covariance Sigma = R S^2 R^T.
 */
export function packDotSplatToEwa52B(buf: ArrayBuffer, maxSplats = 120000): EwaSplatBuffer {
  const stride32 = 32;
  const totalRecords = Math.min(maxSplats, Math.floor(buf.byteLength / stride32));
  const dv = new DataView(buf);
  const tmp = new Float32Array(totalRecords * EWA_STRIDE_FLOATS);
  let outCount = 0;

  for (let i = 0; i < totalRecords; i++) {
    const o = i * stride32;
    const px = dv.getFloat32(o + 0, true);
    const py = dv.getFloat32(o + 4, true);
    const pz = dv.getFloat32(o + 8, true);
    const sx = dv.getFloat32(o + 12, true);
    const sy = dv.getFloat32(o + 16, true);
    const sz = dv.getFloat32(o + 20, true);

    if (
      !Number.isFinite(px) ||
      !Number.isFinite(py) ||
      !Number.isFinite(pz) ||
      !Number.isFinite(sx) ||
      !Number.isFinite(sy) ||
      !Number.isFinite(sz)
    ) {
      continue;
    }

    const r = dv.getUint8(o + 24) / 255;
    const g = dv.getUint8(o + 25) / 255;
    const b = dv.getUint8(o + 26) / 255;
    const a = dv.getUint8(o + 27) / 255;

    const qw = (dv.getUint8(o + 28) - 128) / 128;
    const qx = (dv.getUint8(o + 29) - 128) / 128;
    const qy = (dv.getUint8(o + 30) - 128) / 128;
    const qz = (dv.getUint8(o + 31) - 128) / 128;

    const [cxx, cxy, cxz, cyy, cyz, czz] = quatToCov3(
      qw,
      qx,
      qy,
      qz,
      Math.max(0.02, Math.abs(sx)),
      Math.max(0.02, Math.abs(sy)),
      Math.max(0.02, Math.abs(sz))
    );

    const dst = outCount * EWA_STRIDE_FLOATS;
    tmp[dst + 0] = px;
    tmp[dst + 1] = py;
    tmp[dst + 2] = pz;
    tmp[dst + 3] = a;
    tmp[dst + 4] = cxx;
    tmp[dst + 5] = cxy;
    tmp[dst + 6] = cxz;
    tmp[dst + 7] = cyy;
    tmp[dst + 8] = cyz;
    tmp[dst + 9] = czz;
    tmp[dst + 10] = r;
    tmp[dst + 11] = g;
    tmp[dst + 12] = b;
    outCount++;
  }

  return {
    count: outCount,
    data: outCount === totalRecords ? tmp : tmp.slice(0, outCount * EWA_STRIDE_FLOATS),
    source: "splat32",
  };
}
