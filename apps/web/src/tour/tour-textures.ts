import * as THREE from "three";
import type { TourOrigin } from "./tour-types";

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  return [c, ctx];
}

function configureTexture(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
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

function buildFacadeTexture(opts: FacadeOpts): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);

  ctx.fillStyle = opts.wall;
  ctx.fillRect(0, 0, W, H);

  // Subtle brick or stucco grain
  if (opts.brick) {
    ctx.strokeStyle = "rgba(70,35,20,0.22)";
    ctx.lineWidth = 2;
    for (let y = 0; y < H; y += 16) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
      const off = (y / 16) % 2 === 0 ? 0 : 18;
      for (let x = off; x < W; x += 36) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + 16);
        ctx.stroke();
      }
    }
  } else {
    for (let i = 0; i < 1100; i++) {
      const x = (i * 113) % W;
      const y = (i * 197) % H;
      const a = 0.015 + (i % 4) * 0.01;
      ctx.fillStyle = i % 2 === 0 ? `rgba(255,252,244,${a})` : `rgba(45,35,25,${a})`;
      ctx.fillRect(x, y, 3, 3);
    }
  }

  const cellW = W / opts.cols;
  const cellH = H / opts.rows;

  // Vertical pilasters / structural columns
  if (opts.pilasters) {
    for (let col = 0; col <= opts.cols; col++) {
      const px = col * cellW;
      ctx.fillStyle = opts.trim;
      ctx.globalAlpha = 0.55;
      ctx.fillRect(px - 6, 0, 12, H);
      ctx.fillStyle = "rgba(0,0,0,0.08)";
      ctx.fillRect(px + 6, 0, 4, H);
    }
    ctx.globalAlpha = 1;
  }

  // Horizontal cornices / slab bands
  for (let r = 0; r < opts.rows; r++) {
    const y = r * cellH;
    ctx.fillStyle = opts.trim;
    ctx.globalAlpha = opts.curtain ? 0.55 : 0.85;
    ctx.fillRect(0, y, W, opts.curtain ? 5 : 9);
    ctx.fillStyle = "rgba(0,0,0,0.14)";
    ctx.fillRect(0, y + (opts.curtain ? 5 : 9), W, 4);
    ctx.globalAlpha = 1;
  }

  // Subtle vertical weathering beneath top cornice
  const topShadow = ctx.createLinearGradient(0, 0, 0, 32);
  topShadow.addColorStop(0, "rgba(0,0,0,0.16)");
  topShadow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = topShadow;
  ctx.fillRect(0, 0, W, 32);

  // Subtle base plinth & grime
  if (opts.storefront) {
    const plinthY = H - cellH;
    ctx.fillStyle = "rgba(0,0,0,0.1)";
    ctx.fillRect(0, plinthY, W, cellH);
  }
  const baseGrad = ctx.createLinearGradient(0, H - 44, 0, H);
  baseGrad.addColorStop(0, "rgba(0,0,0,0)");
  baseGrad.addColorStop(1, "rgba(35,30,22,0.22)");
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, H - 44, W, 44);

  // Windows, shutters, balconies, storefronts & awnings
  for (let r = 0; r < opts.rows; r++) {
    const isGround = r === opts.rows - 1;
    for (let col = 0; col < opts.cols; col++) {
      const cx = col * cellW + cellW / 2;
      const cy = r * cellH + cellH / 2;
      const ww = cellW * (isGround && opts.storefront ? Math.min(0.84, opts.windowW + 0.16) : opts.windowW);
      const wh = cellH * (isGround && opts.storefront ? 0.72 : opts.windowH);
      const wx = cx - ww / 2;
      const wy = isGround && opts.storefront ? (r + 1) * cellH - wh - 2 : cy - wh / 2 + 2;

      // Exterior recess & lintel shadow
      ctx.fillStyle = "rgba(0,0,0,0.22)";
      ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
      ctx.fillStyle = opts.trim;
      ctx.fillRect(wx - 6, wy - 8, ww + 12, 6);

      // Decorative colonial shutters
      if (opts.shutter && !(isGround && opts.storefront)) {
        const sw = ww * 0.28;
        ctx.fillStyle = opts.shutter;
        ctx.fillRect(wx - sw - 2, wy, sw, wh);
        ctx.fillRect(wx + ww + 2, wy, sw, wh);
        ctx.strokeStyle = "rgba(0,0,0,0.25)";
        ctx.lineWidth = 1.5;
        for (let ly = wy + 6; ly < wy + wh - 4; ly += 8) {
          ctx.beginPath();
          ctx.moveTo(wx - sw, ly);
          ctx.lineTo(wx - 4, ly);
          ctx.moveTo(wx + ww + 4, ly);
          ctx.lineTo(wx + ww + sw, ly);
          ctx.stroke();
        }
      }

      // Glass fill with sky reflection or subtle warm interior tint
      const seed = ((r * 31 + col * 17 + Math.round(opts.cols * 7)) * 13) % 100;
      const isLit = !opts.curtain && seed < (opts.litChance ?? 18);
      const grad = ctx.createLinearGradient(wx, wy, wx + ww * 0.35, wy + wh);
      if (isLit) {
        grad.addColorStop(0, "#d8c39b");
        grad.addColorStop(0.5, "#8b7355");
        grad.addColorStop(1, "#3d3328");
      } else {
        grad.addColorStop(0, opts.glassHi);
        grad.addColorStop(0.45, opts.glass);
        grad.addColorStop(1, opts.curtain ? "#1f374d" : "#22313f");
      }

      ctx.fillStyle = grad;
      if (opts.arches && !(isGround && opts.storefront)) {
        ctx.beginPath();
        ctx.moveTo(wx, wy + wh);
        ctx.lineTo(wx, wy + ww * 0.42);
        ctx.arc(cx, wy + ww * 0.42, ww / 2, Math.PI, 0, false);
        ctx.lineTo(wx + ww, wy + wh);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(wx, wy, ww, wh);
      }

      // Diagonal glass specular gleam
      ctx.fillStyle = "rgba(255,255,255,0.14)";
      ctx.beginPath();
      ctx.moveTo(wx + ww * 0.12, wy + 2);
      ctx.lineTo(wx + ww * 0.42, wy + 2);
      ctx.lineTo(wx + ww * 0.18, wy + wh * 0.78);
      ctx.lineTo(wx + 2, wy + wh * 0.78);
      ctx.closePath();
      ctx.fill();

      // Mullions
      ctx.fillStyle = opts.trim;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(cx - 2, wy, 4, wh);
      if (!opts.curtain) {
        ctx.fillRect(wx, wy + wh * 0.46, ww, 3);
      }
      ctx.globalAlpha = 1;

      // Sill
      ctx.fillStyle = opts.trim;
      ctx.fillRect(wx - 6, wy + wh, ww + 12, 6);

      // Balconies with iron railing
      if (opts.balconies && !isGround) {
        const by = wy + wh + 2;
        const bw = ww + 20;
        const bx = cx - bw / 2;
        ctx.fillStyle = "rgba(0,0,0,0.22)";
        ctx.fillRect(bx + 2, by + 6, bw, 10);
        ctx.fillStyle = opts.trim;
        ctx.fillRect(bx, by, bw, 8);
        ctx.strokeStyle = "#262a30";
        ctx.lineWidth = 2;
        ctx.strokeRect(bx + 2, by - 18, bw - 4, 18);
        for (let rx = bx + 10; rx < bx + bw - 6; rx += 10) {
          ctx.beginPath();
          ctx.moveTo(rx, by - 18);
          ctx.lineTo(rx, by);
          ctx.stroke();
        }
      }

      // Ground-floor striped awning for commercial/colonial storefronts
      if (isGround && opts.storefront && opts.awning) {
        const ay = wy - 14;
        const aw = ww + 14;
        const ax = cx - aw / 2;
        const stripes = 6;
        for (let s = 0; s < stripes; s++) {
          ctx.fillStyle = s % 2 === 0 ? opts.awning : "#f4f1ea";
          ctx.fillRect(ax + (aw / stripes) * s, ay, aw / stripes, 16);
        }
        ctx.fillStyle = "rgba(0,0,0,0.28)";
        ctx.fillRect(ax, ay + 16, aw, 5);
      }
    }
  }

  return configureTexture(c, 1, 1);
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
  baysPerTile = 4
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
      // Roof cap: clean planar world-meter UVs
      uv.setXY(i, x / 10, z / 10);
    } else {
      // Side wall: pick dominant tangent axis
      const nx = Math.abs(nrm.getX(i));
      const horiz = nx > Math.abs(nrm.getZ(i)) ? z : x;
      uv.setXY(i, horiz / tileW, y / tileH);
    }
  }
  uv.needsUpdate = true;
}

function buildAsphaltTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#3f434a";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2000; i++) {
    const x = (i * 97) % 256;
    const y = (i * 53) % 256;
    const shade = 50 + (i % 34);
    ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
    ctx.fillRect(x, y, 2, 2);
  }
  // Subtle worn center dashed stripe
  ctx.fillStyle = "rgba(235, 225, 195, 0.34)";
  for (let y = 16; y < 256; y += 64) {
    ctx.fillRect(124, y, 8, 32);
  }
  return configureTexture(c, 1, 1);
}

function buildCobbleTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#bcb2a4";
  ctx.fillRect(0, 0, 256, 256);
  const bw = 32;
  const bh = 20;
  for (let r = 0; r * bh < 256; r++) {
    const off = r % 2 === 0 ? 0 : bw / 2;
    for (let x = -bw; x < 256 + bw; x += bw) {
      const tone = 172 + ((x * 7 + r * 13) % 30) - 15;
      ctx.fillStyle = `rgb(${tone + 8},${tone + 2},${tone - 8})`;
      ctx.fillRect(x + off + 1, r * bh + 1, bw - 2, bh - 2);
    }
  }
  return configureTexture(c, 1, 1);
}

function buildGroundTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = "#c9c3b6";
  ctx.fillRect(0, 0, 512, 512);
  ctx.strokeStyle = "rgba(110,104,94,0.16)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 512; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }
  for (let i = 0; i < 2200; i++) {
    const x = (i * 173) % 512;
    const y = (i * 251) % 512;
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,252,245,0.08)" : "rgba(80,75,65,0.06)";
    ctx.fillRect(x, y, 2, 2);
  }
  return configureTexture(c, 32, 32);
}

function buildGrassTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#5c8c4c";
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1800; i++) {
    const x = (i * 61) % 256;
    const y = (i * 113) % 256;
    const g = 118 + (i % 42);
    ctx.fillStyle = `rgb(${Math.round(g * 0.63)},${g},${Math.round(g * 0.5)})`;
    ctx.fillRect(x, y, 3, 3);
  }
  return configureTexture(c, 1, 1);
}

function buildRoofTileTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = "#a2553a";
  ctx.fillRect(0, 0, 256, 256);
  for (let r = 0; r < 24; r++) {
    const y = (r * 256) / 24;
    ctx.fillStyle = r % 2 === 0 ? "rgba(128, 56, 36, 0.38)" : "rgba(182, 102, 68, 0.32)";
    ctx.fillRect(0, y, 256, 8);
    ctx.fillStyle = "rgba(38, 16, 10, 0.2)";
    ctx.fillRect(0, y + 8, 256, 2);
  }
  for (let x = 0; x < 256; x += 16) {
    ctx.fillStyle = "rgba(50,22,12,0.1)";
    ctx.fillRect(x, 0, 2, 256);
  }
  return configureTexture(c, 1, 1);
}

function buildMetalRoofTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128, 128);
  ctx.fillStyle = "#8a949e";
  ctx.fillRect(0, 0, 128, 128);
  for (let x = 0; x < 128; x += 8) {
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(x, 0, 2, 128);
    ctx.fillStyle = "rgba(30,36,44,0.18)";
    ctx.fillRect(x + 4, 0, 2, 128);
  }
  return configureTexture(c, 1, 1);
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
  groundProcedural: THREE.MeshStandardMaterial;
  asphalt: THREE.MeshStandardMaterial;
  cobble: THREE.MeshStandardMaterial;
  grass: THREE.MeshStandardMaterial;
  water: THREE.MeshStandardMaterial;
  lotLine: THREE.LineBasicMaterial;
  trunk: THREE.MeshStandardMaterial;
  foliageGreen: THREE.MeshStandardMaterial;
  foliageLapacho: THREE.MeshStandardMaterial;
  foliageJacaranda: THREE.MeshStandardMaterial;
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

  const makeFacade = (key: string, opts: FacadeOpts, roughness = 0.82, metalness = 0.04) => {
    const tex = track(buildFacadeTexture(opts));
    return [
      key,
      trackMat(
        new THREE.MeshStandardMaterial({
          map: tex,
          metalness,
          roughness,
        })
      ),
    ] as const;
  };

  const facades = Object.fromEntries([
    makeFacade("colonial_cream", { cols: 4, glass: "#42586e", glassHi: "#84a4c0", litChance: 22, rows: 4, shutter: "#5d6b5e", storefront: true, trim: "#f2eadc", wall: "#e2d7c5", windowH: 0.56, windowW: 0.42 }, 0.86),
    makeFacade("colonial_ochre", { awning: "#8c3c2f", cols: 4, glass: "#455a70", glassHi: "#84a0b8", litChance: 24, rows: 4, shutter: "#4a5d6a", storefront: true, trim: "#f4ecdc", wall: "#d7b47c", windowH: 0.56, windowW: 0.42 }, 0.86),
    makeFacade("colonial_terracotta", { awning: "#34594c", cols: 4, glass: "#45586c", glassHi: "#7d98b2", litChance: 20, rows: 4, shutter: "#3f4b56", storefront: true, trim: "#f2e8dc", wall: "#cb8e74", windowH: 0.54, windowW: 0.4 }, 0.86),
    makeFacade("colonial_rose", { arches: true, cols: 4, glass: "#46596e", glassHi: "#8ca5bc", litChance: 18, rows: 4, shutter: "#6e4e55", storefront: true, trim: "#f5efe6", wall: "#d6b0ae", windowH: 0.58, windowW: 0.42 }, 0.85),
    makeFacade("colonial_sage", { cols: 4, glass: "#43596e", glassHi: "#88a4b8", litChance: 18, rows: 4, shutter: "#3f5348", storefront: true, trim: "#f1eee6", wall: "#b6c2b0", windowH: 0.56, windowW: 0.42 }, 0.85),
    makeFacade("colonial_blue", { awning: "#a46a34", cols: 4, glass: "#3e5266", glassHi: "#89a6bf", litChance: 22, rows: 4, shutter: "#31495e", storefront: true, trim: "#f4f2ec", wall: "#aec1cf", windowH: 0.56, windowW: 0.42 }, 0.84),
    makeFacade("heritage_neoclassic", { arches: true, balconies: true, cols: 4, glass: "#3c546e", glassHi: "#89aac6", litChance: 20, pilasters: true, rows: 4, storefront: true, trim: "#f7f1e6", wall: "#e7decb", windowH: 0.62, windowW: 0.44 }, 0.78),
    makeFacade("art_deco", { cols: 4, glass: "#3e566e", glassHi: "#89a8c4", litChance: 22, pilasters: true, rows: 4, storefront: true, trim: "#e7e1d6", wall: "#cfc8bc", windowH: 0.58, windowW: 0.5 }, 0.76),
    makeFacade("commercial_brick", { awning: "#2c4d6b", brick: true, cols: 4, glass: "#364f68", glassHi: "#84a4c0", litChance: 26, rows: 4, storefront: true, trim: "#e5d9c6", wall: "#a6644c", windowH: 0.56, windowW: 0.48 }, 0.86),
    makeFacade("commercial_modern", { awning: "#1f2937", cols: 4, glass: "#35536e", glassHi: "#86b0cf", litChance: 24, rows: 4, storefront: true, trim: "#dde3ea", wall: "#cfd5dc", windowH: 0.66, windowW: 0.64 }, 0.55, 0.18),
    makeFacade("apartments_balcony", { balconies: true, cols: 4, glass: "#3d556e", glassHi: "#83a6c3", litChance: 26, rows: 4, storefront: false, trim: "#eae6de", wall: "#d4cfc6", windowH: 0.54, windowW: 0.56 }, 0.78, 0.06),
    makeFacade("tower_glass", { cols: 4, curtain: true, glass: "#2b4f6e", glassHi: "#7db3da", litChance: 0, rows: 4, storefront: true, trim: "#9db4c8", wall: "#486a88", windowH: 0.78, windowW: 0.84 }, 0.28, 0.42),
    makeFacade("tower_concrete", { balconies: true, cols: 4, glass: "#354d64", glassHi: "#82a4bf", litChance: 22, rows: 4, storefront: true, trim: "#cbc6be", wall: "#b3aea6", windowH: 0.6, windowW: 0.6 }, 0.74, 0.08),
    makeFacade("church_stone", { arches: true, cols: 4, glass: "#4c5c6c", glassHi: "#9ab0c4", litChance: 10, pilasters: true, rows: 4, trim: "#f6f2e8", wall: "#ebe3d3", windowH: 0.66, windowW: 0.36 }, 0.84),
  ]);

  const flatRoof = trackMat(new THREE.MeshStandardMaterial({ color: 0xb6b1a8, roughness: 0.94 }));
  const pitchedRoof = trackMat(new THREE.MeshStandardMaterial({ map: track(buildRoofTileTexture()), roughness: 0.86 }));
  const metalRoof = trackMat(new THREE.MeshStandardMaterial({ map: track(buildMetalRoofTexture()), metalness: 0.38, roughness: 0.52 }));
  const domeRoof = trackMat(new THREE.MeshStandardMaterial({ color: 0xc2b8a3, metalness: 0.14, roughness: 0.52 }));
  const groundProcedural = trackMat(new THREE.MeshStandardMaterial({ map: track(buildGroundTexture()), roughness: 0.94 }));
  const asphalt = trackMat(new THREE.MeshStandardMaterial({ map: track(buildAsphaltTexture()), polygonOffset: true, polygonOffsetFactor: -1, roughness: 0.92 }));
  const cobble = trackMat(new THREE.MeshStandardMaterial({ map: track(buildCobbleTexture()), polygonOffset: true, polygonOffsetFactor: -2, roughness: 0.86 }));
  const grass = trackMat(new THREE.MeshStandardMaterial({ map: track(buildGrassTexture()), polygonOffset: true, polygonOffsetFactor: -1, roughness: 0.95 }));
  const water = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2f6d8c,
      metalness: 0.45,
      opacity: 0.92,
      roughness: 0.22,
      transparent: true,
    })
  );
  const lotLine = trackMat(new THREE.LineBasicMaterial({ color: 0xd97706, opacity: 0.62, transparent: true }));
  const trunk = trackMat(new THREE.MeshStandardMaterial({ color: 0x6a503a, roughness: 0.95 }));
  const foliageGreen = trackMat(new THREE.MeshStandardMaterial({ color: 0x457c3a, roughness: 0.88 }));
  const foliageLapacho = trackMat(new THREE.MeshStandardMaterial({ color: 0xd96b96, roughness: 0.86 }));
  const foliageJacaranda = trackMat(new THREE.MeshStandardMaterial({ color: 0x7c6fd6, roughness: 0.86 }));

  return {
    asphalt,
    cobble,
    dispose: () => {
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
    },
    domeRoof,
    facades,
    flatRoof,
    foliageGreen,
    foliageJacaranda,
    foliageLapacho,
    grass,
    groundProcedural,
    lotLine,
    metalRoof,
    pitchedRoof,
    trunk,
    water,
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
      jobs.push(
        new Promise<void>((resolve) => {
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.onload = () => {
            sctx.drawImage(img, (tx - tx0) * tilePx, (ty - ty0) * tilePx, tilePx, tilePx);
            resolve();
          };
          img.onerror = () => resolve();
          img.src = url;
        })
      );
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
