import * as THREE from "three";
import { computeWallEdgeBayUvs } from "./tour-buildings";
import type { TourOrigin } from "./tour-types";

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  return [c, ctx];
}

function hash01(seed: number): number {
  let x = (seed ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function configureTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
  colorSpace: THREE.ColorSpace = THREE.SRGBColorSpace
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a tileable tangent-space normal map from a heightfield Float32Array via 3x3 Sobel filter.
 */
function buildNormalFromHeight(
  height: Float32Array,
  w: number,
  h: number,
  strength: number,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const at = (x: number, y: number) => height[((y + h) % h) * w + ((x + w) % w)];

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = at(x - 1, y - 1);
      const t = at(x, y - 1);
      const tr = at(x + 1, y - 1);
      const l = at(x - 1, y);
      const r = at(x + 1, y);
      const bl = at(x - 1, y + 1);
      const b = at(x, y + 1);
      const br = at(x + 1, y + 1);

      const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -gx * strength;
      let ny = gy * strength;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      const idx = (y * w + x) * 4;
      d[idx + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      d[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      d[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return configureTexture(c, repeatX, repeatY, THREE.NoColorSpace);
}

function fillRectField(field: Float32Array, w: number, h: number, x0: number, y0: number, rw: number, rh: number, val: number) {
  const sx = Math.max(0, Math.floor(x0));
  const ex = Math.min(w, Math.ceil(x0 + rw));
  const sy = Math.max(0, Math.floor(y0));
  const ey = Math.min(h, Math.ceil(y0 + rh));
  for (let y = sy; y < ey; y++) {
    const row = y * w;
    for (let x = sx; x < ex; x++) field[row + x] = val;
  }
}

function fillHeightFromGrayscale(ctx: CanvasRenderingContext2D, w: number, h: number): Float32Array {
  const px = ctx.getImageData(0, 0, w, h).data;
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    out[i] = (px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) / 255;
  }
  return out;
}

type FacadeOpts = {
  wall: string;
  trim: string;
  shutter?: string;
  awning?: string;
  glass: string;
  glassHi: string;
  cols: number;
  rows: number;
  windowW: number;
  windowH: number;
  arches?: boolean;
  storefront?: boolean;
  curtain?: boolean;
  balconies?: boolean;
  pilasters?: boolean;
  brick?: boolean;
  litChance?: number;
};

type PairedTextures = {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap?: THREE.CanvasTexture;
};

function buildFacadeTexture(opts: FacadeOpts): PairedTextures {
  const W = 512;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);
  const [ec, ectx] = makeCanvas(W, H);
  const height = new Float32Array(W * H);
  const rough = new Float32Array(W * H);

  // Strictly non-glossy masonry/plaster everywhere except explicit glass panes (<= 0.18)
  const wallRough = opts.brick ? 0.91 : opts.curtain ? 0.62 : 0.86;
  height.fill(0.56);
  rough.fill(wallRough);

  ctx.fillStyle = opts.wall;
  ctx.fillRect(0, 0, W, H);
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, W, H);

  const cellW = W / opts.cols;
  const cellH = H / opts.rows;
  const sF = cellW / 128; // 2.0 for 2x2 high-density bays inside 512x512

  // High-detail brick coursing or horizontal plaster/mortar micro-pores
  if (opts.brick) {
    ctx.strokeStyle = "rgba(62,32,18,0.28)";
    ctx.lineWidth = Math.max(2, Math.round(2 * sF * 0.75));
    const bh = 18;
    const bw = 42;
    for (let y = 0; y < H; y += bh) {
      const off = (Math.floor(y / bh) % 2) === 0 ? 0 : Math.floor(bw * 0.5);
      for (let x = -bw; x < W + bw; x += bw) {
        const tone = (hash01(x * 13 + y * 31) - 0.5) * 18;
        ctx.fillStyle = tone >= 0 ? `rgba(210,130,90,${tone / 140})` : `rgba(48,22,12,${-tone / 110})`;
        ctx.fillRect(x + off + 2, y + 2, bw - 4, bh - 4);
      }
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
      fillRectField(height, W, H, 0, y, W, 3, 0.36);
      fillRectField(rough, W, H, 0, y, W, 3, 0.94);
      for (let x = off; x < W; x += bw) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + bh);
        ctx.stroke();
        fillRectField(height, W, H, x, y, 3, bh, 0.36);
        fillRectField(rough, W, H, x, y, 3, bh, 0.94);
      }
    }
  } else {
    // Horizontal trowel marks & stucco micro-pores
    for (let y = 0; y < H; y += 6) {
      const a = 0.012 + hash01(y * 19 + 7) * 0.016;
      ctx.fillStyle = y % 12 === 0 ? `rgba(255,252,244,${a})` : `rgba(48,38,28,${a})`;
      ctx.fillRect(0, y, W, 2);
      fillRectField(height, W, H, 0, y, W, 2, y % 12 === 0 ? 0.58 : 0.54);
    }
    for (let i = 0; i < 3400; i++) {
      const x = Math.floor(hash01(i * 3 + 11) * W);
      const y = Math.floor(hash01(i * 3 + 29) * H);
      const a = 0.018 + hash01(i * 3 + 47) * 0.026;
      ctx.fillStyle = i % 2 === 0 ? `rgba(255,252,244,${a})` : `rgba(45,35,25,${a})`;
      ctx.fillRect(x, y, 3, 2);
      fillRectField(height, W, H, x, y, 3, 2, i % 2 === 0 ? 0.61 : 0.51);
    }
  }

  // Vertical pilasters / structural columns (keep top-left 18x18 safe plaster border)
  if (opts.pilasters) {
    for (let col = 0; col <= opts.cols; col++) {
      const px = col * cellW;
      const pw = Math.round(9 * sF);
      ctx.fillStyle = opts.trim;
      ctx.globalAlpha = 0.62;
      ctx.fillRect(px - pw * 0.5, 0, pw, H);
      ctx.fillStyle = "rgba(0,0,0,0.1)";
      ctx.fillRect(px + pw * 0.5, 0, 4, H);
      fillRectField(height, W, H, px - pw * 0.5, 0, pw, H, 0.74);
      fillRectField(rough, W, H, px - pw * 0.5, 0, pw, H, 0.76);
    }
    ctx.globalAlpha = 1;
  }

  // Horizontal cornices / slab bands + subtle rain-drip streaks beneath cornices
  for (let r = 0; r < opts.rows; r++) {
    const y = r * cellH;
    const bandH = opts.curtain ? 8 : Math.round(9 * sF);
    ctx.fillStyle = opts.trim;
    ctx.globalAlpha = opts.curtain ? 0.85 : 0.9;
    ctx.fillRect(0, y, W, bandH);
    ctx.fillStyle = "rgba(0,0,0,0.2)";
    ctx.fillRect(0, y + bandH, W, 5);
    ctx.globalAlpha = 1;
    fillRectField(height, W, H, 0, y, W, bandH, 0.8);
    fillRectField(rough, W, H, 0, y, W, bandH, opts.curtain ? 0.56 : 0.76);

    if (!opts.curtain) {
      const drip = ctx.createLinearGradient(0, y + bandH, 0, y + bandH + 28);
      drip.addColorStop(0, "rgba(32,26,18,0.16)");
      drip.addColorStop(1, "rgba(32,26,18,0)");
      ctx.fillStyle = drip;
      ctx.fillRect(0, y + bandH, W, 28);
    }
  }

  if (opts.storefront) {
    const plinthY = H - cellH;
    ctx.fillStyle = "rgba(0,0,0,0.08)";
    ctx.fillRect(0, plinthY, W, cellH);
  }

  // Windows, recessed reveals, shutters, multi-pane mullions, storefronts & balconies
  for (let r = 0; r < opts.rows; r++) {
    const isGround = r === opts.rows - 1;
    for (let col = 0; col < opts.cols; col++) {
      const cx = col * cellW + cellW * 0.5;
      const cy = r * cellH + cellH * 0.5;
      const ww = cellW * (isGround && opts.storefront ? Math.min(0.82, opts.windowW + 0.16) : opts.windowW);
      const wh = cellH * (isGround && opts.storefront ? 0.74 : opts.windowH);
      const wx = cx - ww * 0.5;
      const wy = isGround && opts.storefront ? (r + 1) * cellH - wh - 6 : cy - wh * 0.5 + 4;

      // Subtle vertical rain-drip streaks beneath window sills
      if (!opts.curtain) {
        const sDrip = ctx.createLinearGradient(0, wy + wh + 10, 0, wy + wh + 46);
        sDrip.addColorStop(0, "rgba(35,28,20,0.14)");
        sDrip.addColorStop(1, "rgba(35,28,20,0)");
        ctx.fillStyle = sDrip;
        ctx.fillRect(wx - 4, wy + wh + 10, 12, 36);
        ctx.fillRect(wx + ww - 8, wy + wh + 10, 12, 36);
      }

      // Deep recessed reveal shadow + molded surround & lintel
      ctx.fillStyle = "rgba(0,0,0,0.34)";
      ctx.fillRect(wx - 8, wy - 8, ww + 16, wh + 16);
      ctx.fillStyle = opts.trim;
      ctx.fillRect(wx - 12, wy - 16, ww + 24, 12);
      ctx.fillStyle = "rgba(0,0,0,0.22)";
      ctx.fillRect(wx - 10, wy - 4, ww + 20, 4);
      fillRectField(height, W, H, wx - 12, wy - 16, ww + 24, 12, 0.86);
      fillRectField(rough, W, H, wx - 12, wy - 16, ww + 24, 12, 0.74);

      if (opts.shutter && !(isGround && opts.storefront)) {
        const sw = ww * 0.27;
        ctx.fillStyle = opts.shutter;
        ctx.fillRect(wx - sw - 6, wy, sw, wh);
        ctx.fillRect(wx + ww + 6, wy, sw, wh);
        fillRectField(height, W, H, wx - sw - 6, wy, sw, wh, 0.68);
        fillRectField(height, W, H, wx + ww + 6, wy, sw, wh, 0.68);
        fillRectField(rough, W, H, wx - sw - 6, wy, sw, wh, 0.74);
        fillRectField(rough, W, H, wx + ww + 6, wy, sw, wh, 0.74);
        // Slatted louver normal detail
        ctx.strokeStyle = "rgba(0,0,0,0.32)";
        ctx.lineWidth = 2;
        for (let ly = wy + 8; ly < wy + wh - 6; ly += 9) {
          ctx.beginPath();
          ctx.moveTo(wx - sw - 4, ly);
          ctx.lineTo(wx - 8, ly);
          ctx.moveTo(wx + ww + 8, ly);
          ctx.lineTo(wx + ww + sw + 4, ly);
          ctx.stroke();
          fillRectField(height, W, H, wx - sw - 6, ly, sw, 3, 0.56);
          fillRectField(height, W, H, wx + ww + 6, ly, sw, 3, 0.56);
        }
      }

      const seed = ((r * 31 + col * 17 + Math.round(opts.cols * 7)) * 13) % 100;
      const isLit = !opts.curtain && seed < (opts.litChance ?? 22);
      const isCurtainLit = opts.curtain && seed < 38;
      const grad = ctx.createLinearGradient(wx, wy, wx + ww * 0.35, wy + wh);
      if (isLit) {
        grad.addColorStop(0, "#d8c39b");
        grad.addColorStop(0.5, "#8b7355");
        grad.addColorStop(1, "#3d3328");
      } else {
        grad.addColorStop(0, opts.glassHi);
        grad.addColorStop(0.45, opts.glass);
        grad.addColorStop(1, opts.curtain ? "#1b3348" : "#1c2a38");
      }

      ctx.fillStyle = grad;
      if (opts.arches && !(isGround && opts.storefront)) {
        ctx.beginPath();
        ctx.moveTo(wx, wy + wh);
        ctx.lineTo(wx, wy + ww * 0.44);
        ctx.arc(cx, wy + ww * 0.44, ww * 0.5, Math.PI, 0, false);
        ctx.lineTo(wx + ww, wy + wh);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(wx, wy, ww, wh);
      }

      // Recessed glass in height + strictly glossy roughness <= 0.18 ONLY on panes
      fillRectField(height, W, H, wx, wy, ww, wh, opts.curtain ? 0.42 : 0.2);
      fillRectField(rough, W, H, wx, wy, ww, wh, opts.curtain ? 0.08 : 0.15);

      // Deep inner reveal ambient occlusion inside frame top & sides
      const aoTop = ctx.createLinearGradient(0, wy, 0, wy + 16);
      aoTop.addColorStop(0, "rgba(0,0,0,0.45)");
      aoTop.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = aoTop;
      ctx.fillRect(wx, wy, ww, 16);
      const aoLeft = ctx.createLinearGradient(wx, 0, wx + 12, 0);
      aoLeft.addColorStop(0, "rgba(0,0,0,0.34)");
      aoLeft.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = aoLeft;
      ctx.fillRect(wx, wy, 12, wh);

      // Fallback night emissive map (strictly kept off top-left plaster border & mullions)
      if (isLit || isCurtainLit) {
        const eGrad = ectx.createLinearGradient(wx, wy, wx, wy + wh);
        if (opts.curtain) {
          eGrad.addColorStop(0, "#9ec5e6");
          eGrad.addColorStop(1, "#5c7e9e");
        } else {
          eGrad.addColorStop(0, "#ffd899");
          eGrad.addColorStop(1, "#d99242");
        }
        ectx.fillStyle = eGrad;
        const ey = Math.max(20, wy + 3);
        const eBot = Math.min(H - 12, wy + wh - 3);
        if (eBot > ey + 6) {
          ectx.fillRect(Math.max(20, wx + 3), ey, ww - 6, eBot - ey);
        }
      }

      // Multi-pane thin mullions & storefront transoms (strictly matte roughness >= 0.56!)
      ctx.fillStyle = opts.curtain ? "#6b7c8c" : opts.trim;
      ctx.globalAlpha = 0.94;
      const mThick = Math.max(3, Math.round(3.5 * (opts.curtain ? 0.8 : 1.0)));
      // Outer window sash frame
      ctx.fillRect(wx, wy, mThick, wh);
      ctx.fillRect(wx + ww - mThick, wy, mThick, wh);
      ctx.fillRect(wx, wy, ww, mThick);
      ctx.fillRect(wx, wy + wh - mThick, ww, mThick);
      fillRectField(rough, W, H, wx, wy, mThick, wh, 0.64);
      fillRectField(rough, W, H, wx + ww - mThick, wy, mThick, wh, 0.64);
      fillRectField(rough, W, H, wx, wy, ww, mThick, 0.64);
      fillRectField(rough, W, H, wx, wy + wh - mThick, ww, mThick, 0.64);

      // Center vertical mullion
      ctx.fillRect(cx - 2.5, wy, 5, wh);
      ectx.fillStyle = "#000000";
      ectx.fillRect(cx - 2.5, wy, 5, wh);
      fillRectField(height, W, H, cx - 2.5, wy, 5, wh, 0.6);
      fillRectField(rough, W, H, cx - 2.5, wy, 5, wh, 0.64);

      if (isGround && opts.storefront) {
        // Storefront transom bar & twin side mullions
        const ty = wy + wh * 0.24;
        ctx.fillRect(wx, ty, ww, 5);
        ectx.fillRect(wx, ty, ww, 5);
        fillRectField(rough, W, H, wx, ty, ww, 5, 0.64);
        fillRectField(height, W, H, wx, ty, ww, 5, 0.62);
      } else if (!opts.curtain) {
        // Two horizontal muntins for classic multi-pane sashes
        for (const frac of [0.35, 0.68]) {
          const my = wy + wh * frac;
          ctx.fillRect(wx, my, ww, 4);
          ectx.fillRect(wx, my, ww, 4);
          fillRectField(rough, W, H, wx, my, ww, 4, 0.66);
          fillRectField(height, W, H, wx, my, ww, 4, 0.58);
        }
      } else {
        const my = wy + wh * 0.5;
        ctx.fillRect(wx, my, ww, 4);
        ectx.fillRect(wx, my, ww, 4);
        fillRectField(rough, W, H, wx, my, ww, 4, 0.58);
      }
      ctx.globalAlpha = 1;

      // Thick molded sill
      ctx.fillStyle = opts.trim;
      ctx.fillRect(wx - 12, wy + wh, ww + 24, 12);
      ctx.fillStyle = "rgba(0,0,0,0.18)";
      ctx.fillRect(wx - 12, wy + wh + 10, ww + 24, 3);
      fillRectField(height, W, H, wx - 12, wy + wh, ww + 24, 12, 0.86);
      fillRectField(rough, W, H, wx - 12, wy + wh, ww + 24, 12, 0.74);

      if (opts.balconies && !isGround) {
        const by = wy + wh + 6;
        const bw = ww + 36;
        const bx = cx - bw * 0.5;
        ctx.fillStyle = "rgba(0,0,0,0.24)";
        ctx.fillRect(bx + 3, by + 10, bw, 14);
        ctx.fillStyle = opts.trim;
        ctx.fillRect(bx, by, bw, 12);
        fillRectField(height, W, H, bx, by, bw, 12, 0.9);
        fillRectField(rough, W, H, bx, by, bw, 12, 0.76);
        ctx.strokeStyle = "#232930";
        ctx.lineWidth = 3;
        ctx.strokeRect(bx + 3, by - 28, bw - 6, 28);
        for (let rx = bx + 14; rx < bx + bw - 8; rx += 14) {
          ctx.beginPath();
          ctx.moveTo(rx, by - 28);
          ctx.lineTo(rx, by);
          ctx.stroke();
          fillRectField(rough, W, H, rx - 1, by - 28, 3, 28, 0.58);
        }
      }
    }
  }

  // Enforce clean solid matte plaster at top-left border UV (0.01, 0.99) -> px (0..18, 0..18)
  ctx.fillStyle = opts.trim;
  ctx.fillRect(0, 0, 18, 18);
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, 18, 18);
  fillRectField(rough, W, H, 0, 0, 18, 18, 0.84);
  fillRectField(height, W, H, 0, 0, 18, 18, 0.6);

  // Roughness canvas (linear grayscale)
  const [rc, rctx] = makeCanvas(W, H);
  const rImg = rctx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    const v = Math.round(Math.max(0, Math.min(1, rough[i])) * 255);
    rImg.data[i * 4 + 0] = v;
    rImg.data[i * 4 + 1] = v;
    rImg.data[i * 4 + 2] = v;
    rImg.data[i * 4 + 3] = 255;
  }
  rctx.putImageData(rImg, 0, 0);

  return {
    emissiveMap: configureTexture(ec, 1, 1, THREE.SRGBColorSpace),
    map: configureTexture(c, 1, 1, THREE.SRGBColorSpace),
    normalMap: buildNormalFromHeight(height, W, H, 1.8, 1, 1),
    roughnessMap: configureTexture(rc, 1, 1, THREE.NoColorSpace),
  };
}

/**
 * Re-projects ExtrudeGeometry side-wall UVs into world meters normalized per floor
 * so every building displays sharp, properly scaled windows aligned to ground level.
 */
export function applyBuildingFacadeUVs(
  geo: THREE.BufferGeometry,
  floorHeightM = 3.6,
  bayWidthM = 3.4,
  floorsPerTile = 4,
  baysPerTile = 4,
  yOrigin = 0
) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  if (!pos || !nrm || !uv) return;

  const tileW = bayWidthM * baysPerTile;
  const tileH = floorHeightM * floorsPerTile;

  for (let i = 0; i < pos.count; i++) {
    const ny = Math.abs(nrm.getY(i));
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (ny > 0.7) {
      uv.setXY(i, x / 10, z / 10);
    } else {
      const nx = Math.abs(nrm.getX(i));
      const horiz = nx > Math.abs(nrm.getZ(i)) ? z : x;
      uv.setXY(i, horiz / tileW, (y - yOrigin) / tileH);
    }
  }
  uv.needsUpdate = true;
}

/**
 * Corner-snapped edge-local UV projection for the 2x2 high-density facade atlases:
 * maps every vertical edge quad to [0, nBays / 2] horizontally so windows never slice at corners.
 */
export function applyFacadeBayUvs(
  geo: THREE.BufferGeometry,
  floorHeightM = 3.6,
  bayWidthM = 3.2,
  yOrigin = 0
) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  if (!pos || !nrm || !uv) return;

  const tileH = floorHeightM * 2;
  for (let i = 0; i < pos.count; i += 3) {
    if (i + 2 >= pos.count) break;
    const avgNy = (Math.abs(nrm.getY(i)) + Math.abs(nrm.getY(i + 1)) + Math.abs(nrm.getY(i + 2))) / 3;
    if (avgNy > 0.7) {
      for (let k = 0; k < 3; k++) {
        uv.setXY(i + k, pos.getX(i + k) / 10, pos.getZ(i + k) / 10);
      }
      continue;
    }

    const nx = nrm.getX(i);
    const nz = nrm.getZ(i);
    const nLen = Math.hypot(nx, nz);
    if (nLen < 1e-4) continue;
    const tx = -nz / nLen;
    const tz = nx / nLen;

    const s0 = pos.getX(i) * tx + pos.getZ(i) * tz;
    const s1 = pos.getX(i + 1) * tx + pos.getZ(i + 1) * tz;
    const s2 = pos.getX(i + 2) * tx + pos.getZ(i + 2) * tz;
    const sMin = Math.min(s0, s1, s2);
    const sMax = Math.max(s0, s1, s2);
    const segLen = sMax - sMin;
    if (segLen < 1e-4) continue;

    const { uMax } = computeWallEdgeBayUvs(segLen, bayWidthM, 2);
    const ss = [s0, s1, s2];
    for (let k = 0; k < 3; k++) {
      const u = ((ss[k] - sMin) / segLen) * uMax;
      const v = (pos.getY(i + k) - yOrigin) / tileH;
      uv.setXY(i + k, u, v);
    }
  }
  uv.needsUpdate = true;
}

/**
 * Chains interior-mapping window parallax, Fresnel sky reflection, non-repeating
 * per-bay night lights, world-space plaster grain, and contact/eave AO before Fast-SDF-AO.
 */
function patchFacadeShader(mat: THREE.MeshStandardMaterial, uNightFactor: { value: number }) {
  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);
    shader.uniforms.uNightFactor = uNightFactor;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec3 aWallBand;
varying vec3 vFacadeWorldPos;
varying vec3 vFacadeWorldNormal;
varying vec3 vFacadeWallBand;
varying vec2 vFacadeUv;`
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
vec4 _fWp = modelMatrix * vec4( transformed, 1.0 );
vFacadeWorldPos = _fWp.xyz;
vFacadeWorldNormal = normalize( mat3( modelMatrix ) * objectNormal );
vFacadeWallBand = aWallBand;
vFacadeUv = uv;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vFacadeWorldPos;
varying vec3 vFacadeWorldNormal;
varying vec3 vFacadeWallBand;
varying vec2 vFacadeUv;
uniform float uNightFactor;

float _facHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.17);
  return fract(p.x * p.y);
}

float _facNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(_facHash21(i), _facHash21(i + vec2(1.0, 0.0)), u.x),
    mix(_facHash21(i + vec2(0.0, 1.0)), _facHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}`
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
float _fGlassMask = 0.0;
vec3 _fNightEmit = vec3(0.0);
#ifdef USE_ROUGHNESSMAP
{
  float _fR = texture2D(roughnessMap, vRoughnessMapUv).g;
  _fGlassMask = 1.0 - smoothstep(0.22, 0.34, _fR);
  vec3 _fN = normalize(vFacadeWorldNormal);
  vec3 _fTRaw = cross(vec3(0.0, 1.0, 0.0), _fN);
  bool _fVertical = length(_fTRaw) > 1e-4;

  if (_fGlassMask > 0.01 && _fVertical) {
    vec3 _fT = normalize(_fTRaw);
    vec3 _fB = vec3(0.0, 1.0, 0.0);
    vec2 _bayGrid = vFacadeUv * 2.0;
    vec2 _bayIdx = floor(_bayGrid);
    vec2 _bayCell = fract(_bayGrid);
    float _roomSeed = _facHash21(_bayIdx + vec2(vFacadeWallBand.z * 31.7, vFacadeWallBand.z * 17.3));
    float _roomSeed2 = _facHash21(_bayIdx * 1.7 + vec2(vFacadeWallBand.z * 11.3, 4.9));

    vec3 _V = normalize(vFacadeWorldPos - cameraPosition);
    vec3 _vLocal = vec3(dot(_V, _fT), dot(_V, _fB), dot(_V, _fN));
    vec3 _p = vec3((_bayCell.x - 0.5) * 1.35, (_bayCell.y - 0.5) * 1.35, 0.0);
    vec3 _inv = 1.0 / (abs(_vLocal) + vec3(1e-4));
    float _tX = max(0.0, (_vLocal.x > 0.0 ? (0.5 - _p.x) : (-0.5 - _p.x)) * _inv.x);
    float _tY = max(0.0, (_vLocal.y > 0.0 ? (0.5 - _p.y) : (-0.5 - _p.y)) * _inv.y);
    float _tZ = max(0.0, 0.85 * _inv.z);
    float _tHit = min(min(_tX, _tY), _tZ);
    vec3 _hit = _p + _vLocal * _tHit;

    vec3 _backTone = mix(vec3(0.18, 0.16, 0.15), vec3(0.28, 0.24, 0.19), _roomSeed);
    vec3 _roomCol = _backTone;
    if (_tHit == _tY) {
      _roomCol = _vLocal.y > 0.0 ? vec3(0.24, 0.22, 0.19) : vec3(0.15, 0.11, 0.07);
    } else if (_tHit == _tX) {
      _roomCol *= 0.82;
    } else {
      float _furn = smoothstep(0.12, -0.22, _hit.y) * smoothstep(-0.32, 0.02, sin(_hit.x * 12.0 + _roomSeed * 6.28));
      _roomCol *= (1.0 - 0.28 * _furn);
    }

    float _curtain = smoothstep(0.36, 0.46, abs(_bayCell.x - 0.5)) * (0.35 + 0.65 * _roomSeed2);
    vec3 _curtainCol = mix(vec3(0.36, 0.32, 0.26), vec3(0.22, 0.26, 0.28), _roomSeed);
    _roomCol = mix(_roomCol, _curtainCol, _curtain * 0.65);

    float _NoV = clamp(dot(_fN, -_V), 0.0, 1.0);
    float _fres = 0.08 + 0.92 * pow(1.0 - _NoV, 3.6);
    vec3 _skyRefl = mix(vec3(0.42, 0.56, 0.70), vec3(0.20, 0.36, 0.58), clamp(reflect(_V, _fN).y * 0.8 + 0.2, 0.0, 1.0));
    float _dayFactor = clamp(1.0 - uNightFactor * 0.82, 0.14, 1.0);
    vec3 _glassDay = mix(_roomCol, _skyRefl, _fres * 0.72 * _dayFactor);
    diffuseColor.rgb = mix(diffuseColor.rgb, _glassDay, _fGlassMask * 0.86);

    float _isLit = step(0.56, _roomSeed);
    vec3 _litHue = mix(vec3(1.0, 0.74, 0.40), vec3(0.76, 0.87, 1.0), step(0.78, _roomSeed2));
    float _roomGlow = (0.55 + 0.45 * smoothstep(0.55, -0.35, _hit.y)) * (1.0 - _curtain * 0.45);
    _fNightEmit = _litHue * _isLit * _roomGlow * (0.45 + 0.55 * _roomSeed2) * uNightFactor;
  } else {
    float _grain = _facNoise(vFacadeWorldPos.xz * 0.9 + vFacadeWorldPos.y * 1.15);
    float _grainFine = _facNoise(vFacadeWorldPos.xz * 3.1 + vec2(vFacadeWorldPos.y * 2.7, 0.0));
    float _texMod = 0.93 + 0.08 * _grain + 0.04 * _grainFine;
    float _dampAo = mix(0.72, 1.0, smoothstep(0.0, 1.1, vFacadeWallBand.x));
    float _eaveAo = mix(0.78, 1.0, smoothstep(0.0, 0.9, vFacadeWallBand.y));
    diffuseColor.rgb *= _texMod * _dampAo * _eaveAo;
  }
}
#endif`
      )
      .replace(
        "#include <emissivemap_fragment>",
        `totalEmissiveRadiance = _fNightEmit * _fGlassMask;`
      );
  };

  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey ? `${prevKey()}|` : ""}schuiten-facade-v1`;
}

function buildRoughnessFromHeight(
  height: Float32Array,
  w: number,
  h: number,
  minR: number,
  maxR: number,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const [rc, rctx] = makeCanvas(w, h);
  const img = rctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const r = minR + (1 - height[i]) * (maxR - minR);
    const v = Math.round(Math.max(0, Math.min(1, r)) * 255);
    img.data[i * 4 + 0] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  rctx.putImageData(img, 0, 0);
  return configureTexture(rc, repeatX, repeatY, THREE.NoColorSpace);
}

function buildAsphaltTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#3b3f46";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3600; i++) {
    const x = Math.floor(hash01(i * 5 + 101) * 256);
    const y = Math.floor(hash01(i * 5 + 211) * 256);
    const shade = 48 + Math.floor(hash01(i * 5 + 307) * 32);
    ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
    ctx.fillRect(x, y, 2, 2);
  }
  // Subtle crisp two-way trunk/primary avenue markings (thin white edges + light center dash)
  ctx.fillStyle = "rgba(238, 238, 232, 0.45)";
  ctx.fillRect(5, 0, 4, 256);
  ctx.fillRect(247, 0, 4, 256);
  ctx.fillStyle = "rgba(242, 238, 224, 0.52)";
  for (let y = 18; y < 256; y += 64) {
    ctx.fillRect(126, y, 4, 28);
  }
  const h = fillHeightFromGrayscale(ctx, 256, 256);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.4),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.78, 0.96),
  };
}

function buildEarthRoadTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  // Warm Paraguayan tierra colorada / packed gravel for unpaved ways
  ctx.fillStyle = "#9d6646";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3800; i++) {
    const x = Math.floor(hash01(i * 7 + 809) * 256);
    const y = Math.floor(hash01(i * 7 + 919) * 256);
    const v = hash01(i * 7 + 1013);
    ctx.fillStyle = v < 0.5 ? "rgba(130, 74, 48, 0.35)" : "rgba(196, 146, 108, 0.25)";
    ctx.fillRect(x, y, 3, 2);
  }
  const h = fillHeightFromGrayscale(ctx, 256, 256);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.5),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.88, 0.99),
  };
}

function buildCobbleTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#7a7064";
  ctx.fillRect(0, 0, 256, 256);
  const h = new Float32Array(256 * 256);
  h.fill(0.2);
  const bw = 32;
  const bh = 20;
  for (let r = 0; r * bh < 256; r++) {
    const off = r % 2 === 0 ? 0 : bw / 2;
    for (let x = -bw; x < 256 + bw; x += bw) {
      const tone = 168 + ((x * 7 + r * 13) % 30) - 15;
      ctx.fillStyle = `rgb(${tone + 10},${tone + 3},${tone - 8})`;
      ctx.fillRect(x + off + 1, r * bh + 1, bw - 2, bh - 2);
      fillRectField(h, 256, 256, x + off + 1, r * bh + 1, bw - 2, bh - 2, 0.72 + ((x + r) % 3) * 0.06);
    }
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 2.2),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.76, 0.94),
  };
}

function buildSidewalkTexture(): PairedTextures {
  // 512x512 Asunción baldosa calcárea & terrazzo PBR set (4x4 slabs = 0.45 m each at 1.8 m period)
  const W = 512;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);
  const h = new Float32Array(W * H);
  h.fill(0.24);
  ctx.fillStyle = "#6c665d";
  ctx.fillRect(0, 0, W, H);
  const slab = 128;
  for (let ry = 0; ry < 4; ry++) {
    for (let rx = 0; rx < 4; rx++) {
      const x0 = rx * slab;
      const y0 = ry * slab;
      const vShift = Math.round((hash01(rx * 17 + ry * 31 + 401) - 0.5) * 18);
      const warm = (rx + ry) % 2 === 0 ? 5 : -3;
      const baseR = 192 + vShift + warm;
      const baseG = 185 + vShift + Math.round(warm * 0.6);
      const baseB = 172 + vShift - warm;
      ctx.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
      ctx.fillRect(x0 + 3, y0 + 3, slab - 6, slab - 6);
      // Chamfered stone rim highlight & mortar recess
      ctx.fillStyle = "rgba(255,252,244,0.16)";
      ctx.fillRect(x0 + 3, y0 + 3, slab - 6, 4);
      ctx.fillRect(x0 + 3, y0 + 3, 4, slab - 6);
      ctx.fillStyle = "rgba(42,38,32,0.18)";
      ctx.fillRect(x0 + 3, y0 + slab - 7, slab - 6, 4);
      ctx.fillRect(x0 + slab - 7, y0 + 3, 4, slab - 6);
      fillRectField(h, W, H, x0 + 6, y0 + 6, slab - 12, slab - 12, 0.8 + hash01(rx * 7 + ry * 13) * 0.08);
      fillRectField(h, W, H, x0 + 3, y0 + 3, slab - 6, 3, 0.58);
      fillRectField(h, W, H, x0 + 3, y0 + 3, 3, slab - 6, 0.58);
      fillRectField(h, W, H, x0 + 3, y0 + slab - 6, slab - 6, 3, 0.52);
      fillRectField(h, W, H, x0 + slab - 6, y0 + 3, 3, slab - 6, 0.52);
    }
  }
  // Fine speckled terrazzo aggregate micro-noise
  for (let i = 0; i < 6500; i++) {
    const x = Math.floor(hash01(i * 7 + 409) * W);
    const y = Math.floor(hash01(i * 7 + 503) * H);
    const pick = hash01(i * 11 + 617);
    ctx.fillStyle =
      pick < 0.35
        ? "rgba(250,245,235,0.16)"
        : pick < 0.72
          ? "rgba(95,88,78,0.14)"
          : "rgba(138,118,96,0.12)";
    ctx.fillRect(x, y, pick > 0.8 ? 3 : 2, 2);
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, W, H, 2.0),
    roughnessMap: buildRoughnessFromHeight(h, W, H, 0.72, 0.94),
  };
}

function buildTactilePavingTexture(): PairedTextures {
  const W = 256;
  const H = 256;
  const [c, ctx] = makeCanvas(W, H);
  const h = new Float32Array(W * H);
  h.fill(0.45);
  ctx.fillStyle = "#d4a228";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(110,78,12,0.45)";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, W - 4, H - 4);
  // 5x5 raised blister dots (piso podotáctil)
  for (let ry = 0; ry < 5; ry++) {
    for (let rx = 0; rx < 5; rx++) {
      const cx = (rx + 0.5) * (W / 5);
      const cy = (ry + 0.5) * (H / 5);
      const rad = 14;
      const g = ctx.createRadialGradient(cx - 3, cy - 3, 2, cx, cy, rad);
      g.addColorStop(0, "#f0c854");
      g.addColorStop(0.7, "#c9961f");
      g.addColorStop(1, "#8e650d");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
      for (let py = Math.floor(cy - rad); py <= Math.ceil(cy + rad); py++) {
        for (let px = Math.floor(cx - rad); px <= Math.ceil(cx + rad); px++) {
          const d = Math.hypot(px - cx, py - cy) / rad;
          if (d <= 1 && px >= 0 && px < W && py >= 0 && py < H) {
            h[py * W + px] = Math.max(h[py * W + px], 0.45 + (1 - d * d) * 0.48);
          }
        }
      }
    }
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, W, H, 2.8),
    roughnessMap: buildRoughnessFromHeight(h, W, H, 0.68, 0.88),
  };
}

function buildPlazaFlagstoneTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#b8a082";
  ctx.fillRect(0, 0, 256, 256);
  const h = new Float32Array(256 * 256);
  h.fill(0.28);
  const step = 42;
  for (let r = 0; r < 7; r++) {
    const off = r % 2 === 0 ? 0 : step / 2;
    for (let x = -step; x < 256 + step; x += step) {
      const shift = ((x * 5 + r * 11) % 22) - 11;
      ctx.fillStyle = `rgb(${202 + shift},${176 + shift},${142 + shift})`;
      ctx.fillRect(x + off + 2, r * step + 2, step - 4, step - 4);
      fillRectField(h, 256, 256, x + off + 2, r * step + 2, step - 4, step - 4, 0.78 + ((x + r) % 4) * 0.04);
    }
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.8),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.74, 0.92),
  };
}

function buildGroundTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = "#c4baaa";
  ctx.fillRect(0, 0, 512, 512);
  // Warm subtropical concrete/earth isotropic hashed noise — zero grid or lattice dots
  for (let i = 0; i < 72; i++) {
    const x = hash01(i * 11 + 601) * 512;
    const y = hash01(i * 11 + 709) * 512;
    const rad = 24 + hash01(i * 11 + 811) * 56;
    const g = ctx.createRadialGradient(x, y, 2, x, y, rad);
    g.addColorStop(0, i % 2 === 0 ? "rgba(166,152,130,0.11)" : "rgba(216,208,194,0.12)");
    g.addColorStop(1, "rgba(196,186,170,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < 4200; i++) {
    const x = Math.floor(hash01(i * 3 + 911) * 512);
    const y = Math.floor(hash01(i * 3 + 997) * 512);
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,250,240,0.06)" : "rgba(92,82,66,0.05)";
    ctx.fillRect(x, y, 2, 2);
  }
  const h = fillHeightFromGrayscale(ctx, 512, 512);
  return {
    map: configureTexture(c, 32, 32),
    normalMap: buildNormalFromHeight(h, 512, 512, 1.1, 32, 32),
    roughnessMap: buildRoughnessFromHeight(h, 512, 512, 0.86, 0.98, 32, 32),
  };
}

function buildGrassTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#568545";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3600; i++) {
    const x = Math.floor(hash01(i * 5 + 1201) * 256);
    const y = Math.floor(hash01(i * 5 + 1307) * 256);
    const g = 116 + Math.floor(hash01(i * 5 + 1409) * 38);
    ctx.fillStyle = `rgb(${Math.round(g * 0.62)},${g},${Math.round(g * 0.48)})`;
    ctx.fillRect(x, y, 2, 2);
  }
  const h = fillHeightFromGrayscale(ctx, 256, 256);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.2),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.86, 0.98),
  };
}

function buildRoofTileTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  const h = new Float32Array(256 * 256);
  ctx.fillStyle = "#a2553a";
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const rowWave = ((y % 16) / 16);
    for (let x = 0; x < 256; x++) {
      const colWave = Math.abs(Math.sin((x / 16) * Math.PI));
      h[y * 256 + x] = 0.25 + colWave * 0.55 + (1 - rowWave) * 0.2;
    }
  }
  for (let r = 0; r < 16; r++) {
    const y = r * 16;
    const shadeShift = (r % 3 - 1) * 10;
    ctx.fillStyle = `rgba(${158 + shadeShift}, ${76 + shadeShift / 2}, 48, 0.42)`;
    ctx.fillRect(0, y, 256, 13);
    ctx.fillStyle = "rgba(42, 18, 10, 0.34)";
    ctx.fillRect(0, y + 13, 256, 3);
  }
  for (let x = 0; x < 256; x += 16) {
    ctx.fillStyle = "rgba(210,126,84,0.22)";
    ctx.fillRect(x + 5, 0, 6, 256);
    ctx.fillStyle = "rgba(50,22,12,0.2)";
    ctx.fillRect(x, 0, 2, 256);
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 2.3),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.72, 0.9),
  };
}

function buildMetalRoofTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(128, 128);
  const h = new Float32Array(128 * 128);
  h.fill(0.45);
  ctx.fillStyle = "#8a949e";
  ctx.fillRect(0, 0, 128, 128);
  for (let x = 0; x < 128; x += 12) {
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.fillRect(x, 0, 2, 128);
    ctx.fillStyle = "rgba(26,32,40,0.22)";
    ctx.fillRect(x + 2, 0, 2, 128);
    fillRectField(h, 128, 128, x, 0, 2, 128, 0.92);
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 128, 128, 1.8),
    roughnessMap: buildRoughnessFromHeight(h, 128, 128, 0.28, 0.56),
  };
}

function buildAsphaltPlainTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#3c4048";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3600; i++) {
    const x = Math.floor(hash01(i * 5 + 1601) * 256);
    const y = Math.floor(hash01(i * 5 + 1709) * 256);
    const shade = 46 + Math.floor(hash01(i * 5 + 1801) * 32);
    ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
    ctx.fillRect(x, y, 2, 2);
  }
  const h = fillHeightFromGrayscale(ctx, 256, 256);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.4),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.78, 0.96),
  };
}

function buildCyclewayTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  // Oxide-terracotta urban bike lane with crisp thin white side edge borders
  ctx.fillStyle = "#8a4a3a";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2400; i++) {
    const x = Math.floor(hash01(i * 7 + 1901) * 256);
    const y = Math.floor(hash01(i * 7 + 2003) * 256);
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,220,200,0.06)" : "rgba(50,20,12,0.08)";
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.fillStyle = "rgba(244,242,235,0.88)";
  ctx.fillRect(6, 0, 8, 256);
  ctx.fillRect(242, 0, 8, 256);
  const h = fillHeightFromGrayscale(ctx, 256, 256);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.15),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.72, 0.9),
  };
}

function buildCurbStoneTexture(): PairedTextures {
  // 512x256 granite cordón ashlar blocks with chiselled bevel edges and base staining
  const W = 512;
  const H = 256;
  const [c, ctx] = makeCanvas(W, H);
  const h = new Float32Array(W * H);
  h.fill(0.18);
  ctx.fillStyle = "#524e48";
  ctx.fillRect(0, 0, W, H);
  const bh = 64;
  const bw = 128;
  for (let r = 0; r < 4; r++) {
    const off = r % 2 === 0 ? 0 : 64;
    for (let x = -bw; x < W + bw; x += bw) {
      const shade = 132 + Math.floor(hash01(r * 31 + x * 7 + 2111) * 32) - 16;
      ctx.fillStyle = `rgb(${shade + 5},${shade + 2},${shade - 3})`;
      ctx.fillRect(x + off + 3, r * bh + 3, bw - 6, bh - 6);
      ctx.fillStyle = "rgba(255,250,242,0.16)";
      ctx.fillRect(x + off + 3, r * bh + 3, bw - 6, 4);
      ctx.fillStyle = "rgba(32,28,22,0.24)";
      ctx.fillRect(x + off + 3, r * bh + bh - 7, bw - 6, 4);
      fillRectField(h, W, H, x + off + 5, r * bh + 5, bw - 10, bh - 10, 0.72 + hash01(r * 13 + x) * 0.18);
    }
  }
  for (let i = 0; i < 4200; i++) {
    const x = Math.floor(hash01(i * 3 + 2203) * W);
    const y = Math.floor(hash01(i * 3 + 2309) * H);
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,250,240,0.09)" : "rgba(30,26,22,0.11)";
    ctx.fillRect(x, y, 2, 2);
  }
  const baseStain = ctx.createLinearGradient(0, H - 56, 0, H);
  baseStain.addColorStop(0, "rgba(26,22,18,0)");
  baseStain.addColorStop(1, "rgba(26,22,18,0.28)");
  ctx.fillStyle = baseStain;
  ctx.fillRect(0, H - 56, W, 56);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, W, H, 2.5),
    roughnessMap: buildRoughnessFromHeight(h, W, H, 0.68, 0.95),
  };
}

function buildTrimStoneTexture(): PairedTextures {
  // Carved pale limestone ashlar inspired by Schuiten Plate 01 #01
  const W = 256;
  const H = 256;
  const [c, ctx] = makeCanvas(W, H);
  const h = new Float32Array(W * H);
  h.fill(0.45);
  ctx.fillStyle = "#dfd7c8";
  ctx.fillRect(0, 0, W, H);
  for (let r = 0; r < 4; r++) {
    const y = r * 64;
    ctx.fillStyle = "rgba(88,78,64,0.22)";
    ctx.fillRect(0, y, W, 2);
    fillRectField(h, W, H, 0, y, W, 3, 0.34);
    const off = r % 2 === 0 ? 0 : 64;
    for (let x = off; x < W; x += 128) {
      ctx.fillRect(x, y, 2, 64);
      fillRectField(h, W, H, x, y, 3, 64, 0.34);
    }
  }
  for (let i = 0; i < 2400; i++) {
    const x = Math.floor(hash01(i * 5 + 4111) * W);
    const y = Math.floor(hash01(i * 5 + 4217) * H);
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,253,248,0.14)" : "rgba(110,96,78,0.09)";
    ctx.fillRect(x, y, 2, 2);
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, W, H, 1.4),
    roughnessMap: buildRoughnessFromHeight(h, W, H, 0.68, 0.88),
  };
}

function buildTimberDoorTexture(): PairedTextures {
  // Procedural vertical oak plank grain
  const W = 256;
  const H = 256;
  const [c, ctx] = makeCanvas(W, H);
  const h = new Float32Array(W * H);
  h.fill(0.55);
  ctx.fillStyle = "#5c3d28";
  ctx.fillRect(0, 0, W, H);
  const plankW = 32;
  for (let p = 0; p < 8; p++) {
    const x0 = p * plankW;
    const tone = Math.round((hash01(p * 29 + 5003) - 0.5) * 18);
    ctx.fillStyle = `rgb(${96 + tone},${63 + Math.round(tone * 0.7)},${40 + Math.round(tone * 0.5)})`;
    ctx.fillRect(x0 + 1, 0, plankW - 2, H);
    fillRectField(h, W, H, x0, 0, 2, H, 0.25);
    for (let g = 0; g < 16; g++) {
      const gx = x0 + 2 + hash01(p * 53 + g * 11) * (plankW - 5);
      ctx.fillStyle = g % 2 === 0 ? "rgba(38,22,12,0.18)" : "rgba(148,104,68,0.12)";
      ctx.fillRect(gx, 0, 2, H);
      fillRectField(h, W, H, gx, 0, 2, H, g % 2 === 0 ? 0.48 : 0.64);
    }
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, W, H, 1.8),
    roughnessMap: buildRoughnessFromHeight(h, W, H, 0.72, 0.9),
  };
}

function buildAwningCanvasTexture(stripeHex: string): PairedTextures {
  const W = 256;
  const H = 256;
  const [c, ctx] = makeCanvas(W, H);
  const h = new Float32Array(W * H);
  for (let x = 0; x < W; x += 32) {
    ctx.fillStyle = (x / 32) % 2 === 0 ? stripeHex : "#f1eadf";
    ctx.fillRect(x, 0, 32, H);
  }
  for (let y = 0; y < H; y += 4) {
    for (let x = 0; x < W; x += 4) {
      const weave = ((x / 4 + y / 4) % 2 === 0 ? 0.08 : -0.06);
      h[y * W + x] = 0.55 + weave;
      ctx.fillStyle = weave > 0 ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.05)";
      ctx.fillRect(x, y, 2, 2);
    }
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, W, H, 1.1),
    roughnessMap: buildRoughnessFromHeight(h, W, H, 0.84, 0.96),
  };
}

function buildPlinthStoneTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  const h = new Float32Array(256 * 256);
  h.fill(0.18);
  ctx.fillStyle = "#564e44";
  ctx.fillRect(0, 0, 256, 256);
  const bh = 42;
  const bw = 64;
  for (let r = 0; r < 7; r++) {
    const off = r % 2 === 0 ? 0 : 32;
    for (let x = -bw; x < 256 + bw; x += bw) {
      const s = 114 + Math.floor(hash01(r * 41 + x * 11 + 2411) * 34) - 17;
      ctx.fillStyle = `rgb(${s + 9},${s + 3},${s - 6})`;
      ctx.fillRect(x + off + 3, r * bh + 3, bw - 6, bh - 6);
      // Chiseled rusticated highlight rim
      ctx.fillStyle = "rgba(255,248,232,0.12)";
      ctx.fillRect(x + off + 3, r * bh + 3, bw - 6, 4);
      ctx.fillStyle = "rgba(28,22,16,0.22)";
      ctx.fillRect(x + off + 3, r * bh + bh - 7, bw - 6, 4);
      fillRectField(h, 256, 256, x + off + 4, r * bh + 4, bw - 8, bh - 8, 0.78 + hash01(r * 17 + x) * 0.14);
    }
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 2.7),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.82, 0.96),
  };
}

function buildSandTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#c9b38b";
  ctx.fillRect(0, 0, 256, 256);
  const h = new Float32Array(256 * 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const ripple = Math.sin((y / 256) * Math.PI * 14 + Math.sin((x / 256) * Math.PI * 4) * 1.1) * 0.5 + 0.5;
      h[y * 256 + x] = 0.4 + ripple * 0.25 + (hash01(y * 257 + x * 13) - 0.5) * 0.15;
    }
  }
  for (let i = 0; i < 4200; i++) {
    const x = Math.floor(hash01(i * 5 + 2503) * 256);
    const y = Math.floor(hash01(i * 5 + 2609) * 256);
    const bright = hash01(i * 5 + 2711) > 0.5;
    ctx.fillStyle = bright ? "rgba(244,228,192,0.22)" : "rgba(156,132,92,0.2)";
    ctx.fillRect(x, y, 2, 2);
  }
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.0),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.86, 0.98),
  };
}

function buildForestGroundTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#52633b";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3800; i++) {
    const x = Math.floor(hash01(i * 7 + 2801) * 256);
    const y = Math.floor(hash01(i * 7 + 2903) * 256);
    const pick = hash01(i * 7 + 3001);
    ctx.fillStyle =
      pick < 0.35
        ? "rgba(86,68,42,0.34)"
        : pick < 0.72
          ? "rgba(62,88,42,0.36)"
          : "rgba(116,102,58,0.25)";
    ctx.fillRect(x, y, 3, 2);
  }
  const h = fillHeightFromGrayscale(ctx, 256, 256);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.6),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.88, 0.99),
  };
}

function buildGardenGrassTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#3f8040";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4200; i++) {
    const x = Math.floor(hash01(i * 5 + 3109) * 256);
    const y = Math.floor(hash01(i * 5 + 3203) * 256);
    const g = 118 + Math.floor(hash01(i * 5 + 3307) * 44);
    ctx.fillStyle = `rgb(${Math.round(g * 0.48)},${g},${Math.round(g * 0.42)})`;
    ctx.fillRect(x, y, 2, 2);
  }
  const h = fillHeightFromGrayscale(ctx, 256, 256);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 1.15),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.84, 0.96),
  };
}

function buildSportsTurfTexture(): PairedTextures {
  const [c, ctx] = makeCanvas(256, 256);
  for (let y = 0; y < 256; y += 32) {
    ctx.fillStyle = (y / 32) % 2 === 0 ? "#2e7e46" : "#378f50";
    ctx.fillRect(0, y, 256, 32);
  }
  ctx.strokeStyle = "rgba(244,244,238,0.65)";
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, 240, 240);
  ctx.beginPath();
  ctx.moveTo(8, 128);
  ctx.lineTo(248, 128);
  ctx.stroke();
  for (let i = 0; i < 2000; i++) {
    const x = Math.floor(hash01(i * 5 + 3407) * 256);
    const y = Math.floor(hash01(i * 5 + 3511) * 256);
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.05)" : "rgba(20,50,24,0.06)";
    ctx.fillRect(x, y, 2, 2);
  }
  const h = fillHeightFromGrayscale(ctx, 256, 256);
  return {
    map: configureTexture(c, 1, 1),
    normalMap: buildNormalFromHeight(h, 256, 256, 0.9),
    roughnessMap: buildRoughnessFromHeight(h, 256, 256, 0.82, 0.94),
  };
}

export const BUILDING_STYLE_KEYS = [
  "colonial_cream",
  "colonial_ochre",
  "colonial_terracotta",
  "colonial_rose",
  "colonial_sage",
  "colonial_blue",
  "heritage_neoclassic",
  "art_deco",
  "commercial_brick",
  "commercial_modern",
  "apartments_balcony",
  "tower_glass",
  "tower_concrete",
  "church_stone",
] as const;

export type TourMaterialBank = {
  facades: Record<string, THREE.MeshStandardMaterial>;
  flatRoof: THREE.MeshStandardMaterial;
  pitchedRoof: THREE.MeshStandardMaterial;
  metalRoof: THREE.MeshStandardMaterial;
  domeRoof: THREE.MeshStandardMaterial;
  trimStone: THREE.MeshStandardMaterial;
  wroughtIron: THREE.MeshStandardMaterial;
  timberDoor: THREE.MeshStandardMaterial;
  awningRed: THREE.MeshStandardMaterial;
  awningGreen: THREE.MeshStandardMaterial;
  gutterMetal: THREE.MeshStandardMaterial;
  groundProcedural: THREE.MeshStandardMaterial;
  asphalt: THREE.MeshStandardMaterial;
  asphaltPlain: THREE.MeshStandardMaterial;
  cobble: THREE.MeshStandardMaterial;
  cycleway: THREE.MeshStandardMaterial;
  earthRoad: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial;
  curbStone: THREE.MeshStandardMaterial;
  tactile: THREE.MeshStandardMaterial;
  ironDrain: THREE.MeshStandardMaterial;
  plinthStone: THREE.MeshStandardMaterial;
  plazaFlagstone: THREE.MeshStandardMaterial;
  grass: THREE.MeshStandardMaterial;
  sand: THREE.MeshStandardMaterial;
  forestGround: THREE.MeshStandardMaterial;
  gardenGrass: THREE.MeshStandardMaterial;
  sportsTurf: THREE.MeshStandardMaterial;
  lotLine: THREE.LineBasicMaterial;
  trunk: THREE.MeshStandardMaterial;
  palmTrunk: THREE.MeshStandardMaterial;
  palmFoliage: THREE.MeshStandardMaterial;
  foliageGreen: THREE.MeshStandardMaterial;
  foliageLapacho: THREE.MeshStandardMaterial;
  foliageJacaranda: THREE.MeshStandardMaterial;
  setFacadeEmissiveIntensity: (intensity: number) => void;
  getSdfPatchableMaterials: () => THREE.MeshStandardMaterial[];
  dispose: () => void;
};

export function createMaterialBank(): TourMaterialBank {
  const textures: THREE.Texture[] = [];
  const materials: THREE.Material[] = [];

  const track = <T extends THREE.Texture>(t: T): T => {
    textures.push(t);
    return t;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };
  const trackPaired = (p: PairedTextures) => {
    track(p.map);
    track(p.normalMap);
    track(p.roughnessMap);
    if (p.emissiveMap) track(p.emissiveMap);
    return p;
  };

  const facadeNightUniform = { value: 0 };

  const makeFacade = (key: string, opts: FacadeOpts, roughness = 1.0, metalness = 0.04) => {
    const p = trackPaired(buildFacadeTexture(opts));
    const mat = trackMat(
      new THREE.MeshStandardMaterial({
        emissive: new THREE.Color(opts.curtain ? 0xcfe8ff : 0xffcf87),
        emissiveIntensity: 0,
        emissiveMap: p.emissiveMap,
        map: p.map,
        metalness,
        normalMap: p.normalMap,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughness,
        roughnessMap: p.roughnessMap,
        vertexColors: true,
      })
    );
    patchFacadeShader(mat, facadeNightUniform);
    return [key, mat] as const;
  };

  // High-density 2x2 bay atlases (256x256 px per bay = 4x texel density inside 512x512)
  const facades = Object.fromEntries([
    makeFacade("colonial_cream", { cols: 2, glass: "#42586e", glassHi: "#84a4c0", litChance: 22, rows: 2, shutter: "#5d6b5e", storefront: true, trim: "#d8d1c4", wall: "#cbc0ae", windowH: 0.56, windowW: 0.42 }),
    makeFacade("colonial_ochre", { awning: "#8c3c2f", cols: 2, glass: "#455a70", glassHi: "#84a0b8", litChance: 24, rows: 2, shutter: "#4a5d6a", storefront: true, trim: "#dad2c2", wall: "#c4a36e", windowH: 0.56, windowW: 0.42 }),
    makeFacade("colonial_terracotta", { awning: "#34594c", cols: 2, glass: "#45586c", glassHi: "#7d98b2", litChance: 20, rows: 2, shutter: "#3f4b56", storefront: true, trim: "#d8cfc3", wall: "#b88068", windowH: 0.54, windowW: 0.4 }),
    makeFacade("colonial_rose", { arches: true, cols: 2, glass: "#46596e", glassHi: "#8ca5bc", litChance: 18, rows: 2, shutter: "#6e4e55", storefront: true, trim: "#dcd6cd", wall: "#c39e9c", windowH: 0.58, windowW: 0.42 }),
    makeFacade("colonial_sage", { cols: 2, glass: "#43596e", glassHi: "#88a4b8", litChance: 18, rows: 2, shutter: "#3f5348", storefront: true, trim: "#d8d5cd", wall: "#a3af9e", windowH: 0.56, windowW: 0.42 }),
    makeFacade("colonial_blue", { awning: "#a46a34", cols: 2, glass: "#3e5266", glassHi: "#89a6bf", litChance: 22, rows: 2, shutter: "#31495e", storefront: true, trim: "#dad8d2", wall: "#9badba", windowH: 0.56, windowW: 0.42 }),
    makeFacade("heritage_neoclassic", { arches: true, balconies: true, cols: 2, glass: "#3c546e", glassHi: "#89aac6", litChance: 20, pilasters: true, rows: 2, storefront: true, trim: "#ddd7cb", wall: "#cfc6b4", windowH: 0.62, windowW: 0.44 }),
    makeFacade("art_deco", { cols: 2, glass: "#3e566e", glassHi: "#89a8c4", litChance: 22, pilasters: true, rows: 2, storefront: true, trim: "#d1cbc1", wall: "#bbb4a9", windowH: 0.58, windowW: 0.5 }),
    makeFacade("commercial_brick", { awning: "#2c4d6b", brick: true, cols: 2, glass: "#364f68", glassHi: "#84a4c0", litChance: 26, rows: 2, storefront: true, trim: "#d2c7b5", wall: "#965943", windowH: 0.56, windowW: 0.48 }),
    makeFacade("commercial_modern", { awning: "#222c38", cols: 2, glass: "#35536e", glassHi: "#86b0cf", litChance: 24, rows: 2, storefront: true, trim: "#c7cdd4", wall: "#bac0c7", windowH: 0.66, windowW: 0.64 }, 1.0, 0.22),
    makeFacade("apartments_balcony", { balconies: true, cols: 2, glass: "#3d556e", glassHi: "#83a6c3", litChance: 26, rows: 2, storefront: false, trim: "#d3cfc7", wall: "#bfbab2", windowH: 0.54, windowW: 0.56 }, 1.0, 0.06),
    makeFacade("tower_glass", { cols: 2, curtain: true, glass: "#2b4f6e", glassHi: "#7db3da", litChance: 0, rows: 2, storefront: true, trim: "#91a6b9", wall: "#43637f", windowH: 0.78, windowW: 0.84 }, 1.0, 0.58),
    makeFacade("tower_concrete", { balconies: true, cols: 2, glass: "#354d64", glassHi: "#82a4bf", litChance: 22, rows: 2, storefront: true, trim: "#bab5ad", wall: "#a39e96", windowH: 0.6, windowW: 0.6 }, 1.0, 0.08),
    makeFacade("church_stone", { arches: true, cols: 2, glass: "#4c5c6c", glassHi: "#9ab0c4", litChance: 10, pilasters: true, rows: 2, trim: "#dcd8ce", wall: "#d4ccb9", windowH: 0.66, windowW: 0.36 }),
  ]);

  const roofTileP = trackPaired(buildRoofTileTexture());
  const metalRoofP = trackPaired(buildMetalRoofTexture());
  const trimStoneP = trackPaired(buildTrimStoneTexture());
  const timberDoorP = trackPaired(buildTimberDoorTexture());
  const awningRedP = trackPaired(buildAwningCanvasTexture("#8c382e"));
  const awningGreenP = trackPaired(buildAwningCanvasTexture("#34594c"));
  const groundP = trackPaired(buildGroundTexture());
  const asphaltP = trackPaired(buildAsphaltTexture());
  const asphaltPlainP = trackPaired(buildAsphaltPlainTexture());
  const cobbleP = trackPaired(buildCobbleTexture());
  const cyclewayP = trackPaired(buildCyclewayTexture());
  const earthRoadP = trackPaired(buildEarthRoadTexture());
  const sidewalkP = trackPaired(buildSidewalkTexture());
  const curbStoneP = trackPaired(buildCurbStoneTexture());
  const tactileP = trackPaired(buildTactilePavingTexture());
  const plinthStoneP = trackPaired(buildPlinthStoneTexture());
  const plazaP = trackPaired(buildPlazaFlagstoneTexture());
  const grassP = trackPaired(buildGrassTexture());
  const sandP = trackPaired(buildSandTexture());
  const forestGroundP = trackPaired(buildForestGroundTexture());
  const gardenGrassP = trackPaired(buildGardenGrassTexture());
  const sportsTurfP = trackPaired(buildSportsTurfTexture());

  const flatRoof = trackMat(new THREE.MeshStandardMaterial({ color: 0xb6b1a8, roughness: 0.94, vertexColors: true }));
  const pitchedRoof = trackMat(
    new THREE.MeshStandardMaterial({
      map: roofTileP.map,
      normalMap: roofTileP.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughness: 1.0,
      roughnessMap: roofTileP.roughnessMap,
      vertexColors: true,
    })
  );
  const metalRoof = trackMat(
    new THREE.MeshStandardMaterial({
      map: metalRoofP.map,
      metalness: 0.48,
      normalMap: metalRoofP.normalMap,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughness: 1.0,
      roughnessMap: metalRoofP.roughnessMap,
      vertexColors: true,
    })
  );
  const trimStone = trackMat(
    new THREE.MeshStandardMaterial({
      map: trimStoneP.map,
      normalMap: trimStoneP.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughness: 1.0,
      roughnessMap: trimStoneP.roughnessMap,
      vertexColors: true,
    })
  );
  const wroughtIron = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x232930,
      metalness: 0.72,
      roughness: 0.44,
      vertexColors: true,
    })
  );
  const timberDoor = trackMat(
    new THREE.MeshStandardMaterial({
      map: timberDoorP.map,
      normalMap: timberDoorP.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughness: 0.78,
      roughnessMap: timberDoorP.roughnessMap,
      vertexColors: true,
    })
  );
  const awningRed = trackMat(
    new THREE.MeshStandardMaterial({
      map: awningRedP.map,
      normalMap: awningRedP.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughness: 0.88,
      roughnessMap: awningRedP.roughnessMap,
      side: THREE.DoubleSide,
      vertexColors: true,
    })
  );
  const awningGreen = trackMat(
    new THREE.MeshStandardMaterial({
      map: awningGreenP.map,
      normalMap: awningGreenP.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughness: 0.88,
      roughnessMap: awningGreenP.roughnessMap,
      side: THREE.DoubleSide,
      vertexColors: true,
    })
  );
  const gutterMetal = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x6b7780,
      metalness: 0.65,
      roughness: 0.36,
      vertexColors: true,
    })
  );
  const domeRoof = trackMat(new THREE.MeshStandardMaterial({ color: 0xc2b8a3, metalness: 0.16, roughness: 0.5 }));
  const groundProcedural = trackMat(
    new THREE.MeshStandardMaterial({
      map: groundP.map,
      normalMap: groundP.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
      roughness: 1.0,
      roughnessMap: groundP.roughnessMap,
    })
  );
  const asphalt = trackMat(
    new THREE.MeshStandardMaterial({
      map: asphaltP.map,
      normalMap: asphaltP.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      polygonOffset: true,
      polygonOffsetFactor: -2.5,
      polygonOffsetUnits: -2,
      roughness: 1.0,
      roughnessMap: asphaltP.roughnessMap,
    })
  );
  const asphaltPlain = trackMat(
    new THREE.MeshStandardMaterial({
      map: asphaltPlainP.map,
      normalMap: asphaltPlainP.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -1,
      roughness: 1.0,
      roughnessMap: asphaltPlainP.roughnessMap,
    })
  );
  const earthRoad = trackMat(
    new THREE.MeshStandardMaterial({
      map: earthRoadP.map,
      normalMap: earthRoadP.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      roughness: 1.0,
      roughnessMap: earthRoadP.roughnessMap,
    })
  );
  const cobble = trackMat(
    new THREE.MeshStandardMaterial({
      map: cobbleP.map,
      normalMap: cobbleP.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      polygonOffset: true,
      polygonOffsetFactor: -3.5,
      polygonOffsetUnits: -3,
      roughness: 1.0,
      roughnessMap: cobbleP.roughnessMap,
    })
  );
  const cycleway = trackMat(
    new THREE.MeshStandardMaterial({
      map: cyclewayP.map,
      normalMap: cyclewayP.normalMap,
      normalScale: new THREE.Vector2(0.7, 0.7),
      polygonOffset: true,
      polygonOffsetFactor: -4.5,
      polygonOffsetUnits: -4,
      roughness: 1.0,
      roughnessMap: cyclewayP.roughnessMap,
    })
  );
  const sidewalk = trackMat(
    new THREE.MeshStandardMaterial({
      map: sidewalkP.map,
      normalMap: sidewalkP.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      polygonOffset: true,
      polygonOffsetFactor: -1,
      roughness: 1.0,
      roughnessMap: sidewalkP.roughnessMap,
    })
  );
  const curbStone = trackMat(
    new THREE.MeshStandardMaterial({
      map: curbStoneP.map,
      normalMap: curbStoneP.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughness: 1.0,
      roughnessMap: curbStoneP.roughnessMap,
    })
  );
  const tactile = trackMat(
    new THREE.MeshStandardMaterial({
      map: tactileP.map,
      normalMap: tactileP.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      polygonOffset: true,
      polygonOffsetFactor: -2,
      roughness: 1.0,
      roughnessMap: tactileP.roughnessMap,
    })
  );
  const ironDrain = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262b30,
      metalness: 0.68,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      roughness: 0.56,
    })
  );
  const plinthStone = trackMat(
    new THREE.MeshStandardMaterial({
      map: plinthStoneP.map,
      normalMap: plinthStoneP.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughness: 1.0,
      roughnessMap: plinthStoneP.roughnessMap,
      vertexColors: true,
    })
  );
  const plazaFlagstone = trackMat(
    new THREE.MeshStandardMaterial({
      map: plazaP.map,
      normalMap: plazaP.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      polygonOffset: true,
      polygonOffsetFactor: -1,
      roughness: 1.0,
      roughnessMap: plazaP.roughnessMap,
    })
  );
  const grass = trackMat(
    new THREE.MeshStandardMaterial({
      map: grassP.map,
      normalMap: grassP.normalMap,
      normalScale: new THREE.Vector2(0.6, 0.6),
      polygonOffset: true,
      polygonOffsetFactor: -1,
      roughness: 1.0,
      roughnessMap: grassP.roughnessMap,
    })
  );
  const sand = trackMat(
    new THREE.MeshStandardMaterial({
      map: sandP.map,
      normalMap: sandP.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughness: 1.0,
      roughnessMap: sandP.roughnessMap,
    })
  );
  const forestGround = trackMat(
    new THREE.MeshStandardMaterial({
      map: forestGroundP.map,
      normalMap: forestGroundP.normalMap,
      normalScale: new THREE.Vector2(0.8, 0.8),
      polygonOffset: true,
      polygonOffsetFactor: -1,
      roughness: 1.0,
      roughnessMap: forestGroundP.roughnessMap,
    })
  );
  const gardenGrass = trackMat(
    new THREE.MeshStandardMaterial({
      map: gardenGrassP.map,
      normalMap: gardenGrassP.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      polygonOffset: true,
      polygonOffsetFactor: -1,
      roughness: 1.0,
      roughnessMap: gardenGrassP.roughnessMap,
    })
  );
  const sportsTurf = trackMat(
    new THREE.MeshStandardMaterial({
      map: sportsTurfP.map,
      normalMap: sportsTurfP.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      polygonOffset: true,
      polygonOffsetFactor: -1,
      roughness: 1.0,
      roughnessMap: sportsTurfP.roughnessMap,
    })
  );
  const lotLine = trackMat(new THREE.LineBasicMaterial({ color: 0xd97706, opacity: 0.62, transparent: true }));
  const trunk = trackMat(new THREE.MeshStandardMaterial({ color: 0x5c4430, roughness: 0.96 }));
  const palmTrunk = trackMat(new THREE.MeshStandardMaterial({ color: 0x725e46, roughness: 0.94 }));
  const palmFoliage = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x457539, roughness: 0.72, side: THREE.DoubleSide })
  );
  const foliageGreen = trackMat(new THREE.MeshStandardMaterial({ color: 0x45773a, roughness: 0.76 }));
  const foliageLapacho = trackMat(new THREE.MeshStandardMaterial({ color: 0xcf658e, roughness: 0.74 }));
  const foliageJacaranda = trackMat(new THREE.MeshStandardMaterial({ color: 0x7267c9, roughness: 0.74 }));

  const facadeList = Object.values(facades);

  return {
    asphalt,
    asphaltPlain,
    awningGreen,
    awningRed,
    cobble,
    curbStone,
    cycleway,
    dispose: () => {
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
    },
    domeRoof,
    earthRoad,
    facades,
    flatRoof,
    foliageGreen,
    foliageJacaranda,
    foliageLapacho,
    forestGround,
    gardenGrass,
    getSdfPatchableMaterials: () => [
      ...facadeList,
      flatRoof,
      pitchedRoof,
      metalRoof,
      domeRoof,
      trimStone,
      wroughtIron,
      timberDoor,
      awningRed,
      awningGreen,
      gutterMetal,
      groundProcedural,
      asphalt,
      asphaltPlain,
      cobble,
      cycleway,
      earthRoad,
      sidewalk,
      curbStone,
      tactile,
      ironDrain,
      plinthStone,
      plazaFlagstone,
      grass,
      sand,
      forestGround,
      gardenGrass,
      sportsTurf,
    ],
    grass,
    groundProcedural,
    gutterMetal,
    ironDrain,
    lotLine,
    metalRoof,
    palmFoliage,
    palmTrunk,
    pitchedRoof,
    plazaFlagstone,
    plinthStone,
    sand,
    setFacadeEmissiveIntensity: (intensity: number) => {
      facadeNightUniform.value = Math.min(1.2, Math.max(0, intensity));
      for (const m of facadeList) m.emissiveIntensity = intensity;
    },
    sidewalk,
    sportsTurf,
    tactile,
    timberDoor,
    trimStone,
    trunk,
    wroughtIron,
  };
}

function lonLatToTile(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return [x, y];
}

export async function buildDrapedBasemapTexture(opts: {
  mode: "satellite" | "map";
  origin: TourOrigin;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
}): Promise<THREE.CanvasTexture | null> {
  const z = 16;
  const lonMin = opts.origin.lon + opts.xMin / opts.origin.mPerDegLon;
  const lonMax = opts.origin.lon + opts.xMax / opts.origin.mPerDegLon;
  const latMax = opts.origin.lat - opts.zMin / opts.origin.mPerDegLat;
  const latMin = opts.origin.lat - opts.zMax / opts.origin.mPerDegLat;

  const [tx0f, ty0f] = lonLatToTile(lonMin, latMax, z);
  const [tx1f, ty1f] = lonLatToTile(lonMax, latMin, z);
  const tx0 = Math.floor(tx0f);
  const tx1 = Math.floor(tx1f);
  const ty0 = Math.floor(ty0f);
  const ty1 = Math.floor(ty1f);

  const wTiles = Math.max(1, tx1 - tx0 + 1);
  const hTiles = Math.max(1, ty1 - ty0 + 1);
  const tilePx = 256;

  const [stitch, sctx] = makeCanvas(wTiles * tilePx, hTiles * tilePx);
  sctx.fillStyle = "#c9c4b8";
  sctx.fillRect(0, 0, stitch.width, stitch.height);

  const jobs: Array<Promise<void>> = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const url =
        opts.mode === "satellite"
          ? `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/GoogleMapsCompatible/${z}/${ty}/${tx}.jpg`
          : `https://tile.openstreetmap.org/${z}/${tx}/${ty}.png`;
      const { promise, resolve } = Promise.withResolvers<void>();
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        sctx.drawImage(img, (tx - tx0) * tilePx, (ty - ty0) * tilePx, tilePx, tilePx);
        resolve();
      };
      img.onerror = () => resolve();
      img.src = url;
      jobs.push(promise);
    }
  }
  await Promise.all(jobs);

  const sx = (tx0f - tx0) * tilePx;
  const sy = (ty0f - ty0) * tilePx;
  const sw = Math.max(1, (tx1f - tx0f) * tilePx);
  const sh = Math.max(1, (ty1f - ty0f) * tilePx);

  const [out, octx] = makeCanvas(1024, 1024);
  octx.drawImage(stitch, sx, sy, sw, sh, 0, 0, 1024, 1024);
  const tex = new THREE.CanvasTexture(out);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}
