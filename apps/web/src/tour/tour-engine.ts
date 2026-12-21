import * as THREE from "three";
import { buildBespokeLandmark, isBespokeLandmark, shouldSkipDuplicateLandmark } from "./tour-landmarks";
import {
  GaussianSplatLayer,
  parseDotSplat,
  synthesizeCitySplats,
  synthesizeFoliageSplats,
} from "./tour-splats";
import {
  applyBuildingFacadeUVs,
  buildDrapedBasemapTexture,
  createMaterialBank,
  type TourMaterialBank,
} from "./tour-textures";
import {
  enuToLl,
  llToEnu,
  pointInPolygonXZ,
  sampleDem,
  type TerrainOverlayMode,
  type TourBuilding,
  type TourCameraPose,
  type TourManifest,
  type TourPhotostop,
  type TourRenderMode,
  type TourTerrain,
  type TourTile,
} from "./tour-types";

const EYE_HEIGHT = 1.64;
const WALK_FOV = 72;
const WALK_SPEED = 7.2; // m/s
const SPRINT_MULT = 2.4;
const PLAYER_RADIUS = 0.52;
const OVERLOOK_DEFAULT_ALT = 64;
const OVERLOOK_MIN_ALT = 22;
const OVERLOOK_MAX_ALT = 190;
const OVERLOOK_DURATION = 0.85;

type StopPin = {
  stop: TourPhotostop;
  mesh: THREE.Mesh;
  ring: THREE.Mesh;
  baseY: number;
};

type CollisionPoly = {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  pts: Array<[number, number]>;
  building?: TourBuilding;
};

type RoadSeg = {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  halfW: number;
};

/**
 * Lightweight zero-dependency BufferGeometry merger for static batched meshes.
 * Keeps position, normal, and uv attributes consistent and drops draw calls ~100x.
 */
function mergeStaticGeometries(list: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (list.length === 0) return null;
  let totalVerts = 0;
  const nonIndexed: THREE.BufferGeometry[] = [];
  for (const raw of list) {
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.position || !g.attributes.uv) {
      if (g !== raw) g.dispose();
      continue;
    }
    totalVerts += g.attributes.position.count;
    nonIndexed.push(g);
  }
  if (nonIndexed.length === 0 || totalVerts === 0) return null;

  const posOut = new Float32Array(totalVerts * 3);
  const nrmOut = new Float32Array(totalVerts * 3);
  const uvOut = new Float32Array(totalVerts * 2);
  let off3 = 0;
  let off2 = 0;
  for (const g of nonIndexed) {
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    const u = g.attributes.uv as THREE.BufferAttribute;
    posOut.set(p.array as Float32Array, off3);
    nrmOut.set(n.array as Float32Array, off3);
    uvOut.set(u.array as Float32Array, off2);
    off3 += p.count * 3;
    off2 += u.count * 2;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(posOut, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(nrmOut, 3));
  merged.setAttribute("uv", new THREE.BufferAttribute(uvOut, 2));
  merged.computeBoundingSphere();
  return merged;
}

function hashId(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function pickBuildingFacadeKey(b: TourBuilding): string {
  const h = hashId(b.id);
  if (b.style === "tower") return h % 3 === 0 ? "tower_concrete" : "tower_glass";
  if (b.style === "apartments") return h % 4 === 0 ? "art_deco" : "apartments_balcony";
  if (b.style === "church") return "church_stone";
  if (b.style === "heritage") return h % 2 === 0 ? "heritage_neoclassic" : "colonial_ochre";
  if (b.style === "commercial") {
    const opts = ["commercial_modern", "commercial_brick", "art_deco", "colonial_cream", "commercial_modern"];
    return opts[h % opts.length];
  }
  // Diverse historic Paraguayan pastel colonial palette instead of one flat clone
  const colonialOpts = [
    "colonial_cream",
    "colonial_ochre",
    "colonial_terracotta",
    "colonial_rose",
    "colonial_sage",
    "colonial_blue",
    "heritage_neoclassic",
    "art_deco",
  ];
  return colonialOpts[h % colonialOpts.length];
}

function pointToSegDist(px: number, pz: number, s: RoadSeg): number {
  const dx = s.x1 - s.x0;
  const dz = s.z1 - s.z0;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-6) return Math.hypot(px - s.x0, pz - s.z0);
  const t = Math.max(0, Math.min(1, ((px - s.x0) * dx + (pz - s.z0) * dz) / l2));
  return Math.hypot(px - (s.x0 + t * dx), pz - (s.z0 + t * dz));
}

export type TourEngineCallbacks = {
  onPoseChange?: (pose: TourCameraPose) => void;
  onBuildingHover?: (building: TourBuilding | null, screenX: number, screenY: number) => void;
  onBuildingSelect?: (building: TourBuilding | null) => void;
  onPhotostopSelect?: (stop: TourPhotostop) => void;
  onTileProgress?: (loaded: number, total: number) => void;
  onContextLost?: (lost: boolean) => void;
  onSplatInfo?: (info: { count: number; source: "photogrammetric" | "synthesized" }) => void;
};

export class AsuncionTourEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private sunLight: THREE.DirectionalLight;
  private mats: TourMaterialBank;
  private manifest: TourManifest;
  private dem: TourTerrain;
  private callbacks: TourEngineCallbacks;

  private terrainMesh: THREE.Mesh | null = null;
  private terrainOverlayMat: THREE.MeshStandardMaterial | null = null;
  private waterMeshes: Array<{ mesh: THREE.Mesh; baseY: number }> = [];
  private lotGroup = new THREE.Group();
  private meshCityGroup = new THREE.Group();
  private landmarkGroup = new THREE.Group();
  private treesGroup = new THREE.Group();
  private pinsGroup = new THREE.Group();
  private foliageSplatGroup = new THREE.Group();
  private citySplatGroup = new THREE.Group();
  private foliageSplatLayer: GaussianSplatLayer | null = null;
  private citySplatLayer: GaussianSplatLayer | null = null;
  private splatSource: "photogrammetric" | "synthesized" = "synthesized";

  private landmarkPickMeshes: THREE.Mesh[] = [];
  private stopPins: StopPin[] = [];
  private collisionGrid = new Map<string, CollisionPoly[]>();
  private roadGrid = new Map<string, RoadSeg[]>();
  private overlayCache = new Map<"satellite" | "map", THREE.CanvasTexture>();
  private activeOverlay: TerrainOverlayMode = "procedural";
  private renderMode: TourRenderMode = "mesh";

  private rafId: number | null = null;
  private disposed = false;
  private lastTime = performance.now();
  private elapsed = 0;
  private lastPoseEmit = 0;
  private lastHoverCheck = 0;
  private prefersReducedMotion = false;

  // Player state
  private px = 166.9;
  private pz = 18.8;
  private yawDeg = 174; // 0 = North (-Z), 90 = East (+X)
  private pitchDeg = 3;
  private overlook = false;
  private overlookTarget = 0;
  private overlookBlend = 0;
  private overlookAlt = OVERLOOK_DEFAULT_ALT;
  private keys = new Set<string>();
  private dragging = false;
  private dragMoved = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private started = false;
  private autoOrbitAngle = 0;
  private lastShadowSnapX = Infinity;
  private lastShadowSnapZ = Infinity;

  private resizeObserver: ResizeObserver;
  private abortCtrl = new AbortController();

  constructor(
    container: HTMLElement,
    manifest: TourManifest,
    dem: TourTerrain,
    callbacks: TourEngineCallbacks
  ) {
    this.container = container;
    this.manifest = manifest;
    this.dem = dem;
    this.callbacks = callbacks;
    this.prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    // Cap pixel ratio to 1.5 so large HiDPI/PiP buffers never OOM Chromium
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9ec5e6);
    this.scene.fog = new THREE.FogExp2(0xc9ddee, 0.00068);

    this.camera = new THREE.PerspectiveCamera(WALK_FOV, w / h, 0.3, 2800);
    this.camera.rotation.order = "YXZ";

    this.mats = createMaterialBank();

    // Sunlit subtropical sky & lighting
    this.scene.add(this.buildSkyDome());
    const hemi = new THREE.HemisphereLight(0xdcedff, 0x8f826a, 0.96);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.0);
    this.sunLight.position.set(140, 240, 110);
    this.sunLight.castShadow = true;
    // Balanced 1024 shadow map with tight frustum stays super crisp & GPU-safe
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 25;
    this.sunLight.shadow.camera.far = 560;
    const d = 135;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0007;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    const fill = new THREE.DirectionalLight(0xa2c5e8, 0.44);
    fill.position.set(-140, 90, -180);
    this.scene.add(fill);

    this.lotGroup.visible = false;
    this.foliageSplatGroup.visible = false;
    this.citySplatGroup.visible = false;
    this.scene.add(this.buildTerrain());
    this.scene.add(this.meshCityGroup);
    this.scene.add(this.landmarkGroup);
    this.scene.add(this.treesGroup);
    this.scene.add(this.lotGroup);
    this.scene.add(this.foliageSplatGroup);
    this.scene.add(this.citySplatGroup);
    this.scene.add(this.pinsGroup);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.bindEvents();
    this.lastTime = performance.now();
    this.loop();
  }

  private buildSkyDome(): THREE.Mesh {
    const geo = new THREE.SphereGeometry(2200, 24, 16);
    const mat = new THREE.ShaderMaterial({
      depthWrite: false,
      side: THREE.BackSide,
      uniforms: {
        bottomColor: { value: new THREE.Color(0xe6dccd) },
        horizonColor: { value: new THREE.Color(0xcce2f2) },
        topColor: { value: new THREE.Color(0x3a7dc2) },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        uniform vec3 bottomColor;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          vec3 col = h >= 0.0
            ? mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.56))
            : mix(horizonColor, bottomColor, clamp(-h * 4.0, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    return new THREE.Mesh(geo, mat);
  }

  private buildTerrain(): THREE.Mesh {
    const { n, xMin, xMax, zMin, zMax, heights } = this.dem;
    const width = xMax - xMin;
    const depth = zMax - zMin;
    const geo = new THREE.PlaneGeometry(width, depth, n - 1, n - 1);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const ix = i % n;
      const iz = Math.floor(i / n);
      pos.setY(i, heights[iz * n + ix]);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.mats.groundProcedural);
    mesh.position.set((xMin + xMax) / 2, 0, (zMin + zMax) / 2);
    mesh.receiveShadow = true;
    this.terrainMesh = mesh;
    return mesh;
  }

  private addCollisionPoly(pts: Array<[number, number]>, building?: TourBuilding, pad = PLAYER_RADIUS) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const poly: CollisionPoly = {
      building,
      maxX: maxX + pad,
      maxZ: maxZ + pad,
      minX: minX - pad,
      minZ: minZ - pad,
      pts,
    };
    const cell = 25;
    for (let gx = Math.floor(poly.minX / cell); gx <= Math.floor(poly.maxX / cell); gx++) {
      for (let gz = Math.floor(poly.minZ / cell); gz <= Math.floor(poly.maxZ / cell); gz++) {
        const key = `${gx}_${gz}`;
        const list = this.collisionGrid.get(key);
        if (list) list.push(poly);
        else this.collisionGrid.set(key, [poly]);
      }
    }
  }

  private addRoadSeg(x0: number, z0: number, x1: number, z1: number, halfW: number) {
    const seg: RoadSeg = {
      halfW,
      maxX: Math.max(x0, x1) + halfW,
      maxZ: Math.max(z0, z1) + halfW,
      minX: Math.min(x0, x1) - halfW,
      minZ: Math.min(z0, z1) - halfW,
      x0,
      x1,
      z0,
      z1,
    };
    const cell = 25;
    for (let gx = Math.floor(seg.minX / cell); gx <= Math.floor(seg.maxX / cell); gx++) {
      for (let gz = Math.floor(seg.minZ / cell); gz <= Math.floor(seg.maxZ / cell); gz++) {
        const key = `${gx}_${gz}`;
        const list = this.roadGrid.get(key);
        if (list) list.push(seg);
        else this.roadGrid.set(key, [seg]);
      }
    }
  }

  private isOnVehicularRoad(x: number, z: number, extraMargin = 1.6): boolean {
    const cell = 25;
    const list = this.roadGrid.get(`${Math.floor(x / cell)}_${Math.floor(z / cell)}`);
    if (!list) return false;
    for (const seg of list) {
      if (x < seg.minX - extraMargin || x > seg.maxX + extraMargin || z < seg.minZ - extraMargin || z > seg.maxZ + extraMargin) {
        continue;
      }
      if (pointToSegDist(x, z, seg) < seg.halfW + extraMargin) return true;
    }
    return false;
  }

  private collides(x: number, z: number): boolean {
    const cell = 25;
    const list = this.collisionGrid.get(`${Math.floor(x / cell)}_${Math.floor(z / cell)}`);
    if (!list) return false;
    for (const poly of list) {
      if (x < poly.minX || x > poly.maxX || z < poly.minZ || z > poly.maxZ) continue;
      if (pointInPolygonXZ(x, z, poly.pts)) return true;
    }
    return false;
  }

  private hasBuildingClearance(x: number, z: number, r = 1.6): boolean {
    if (this.collides(x, z)) return false;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      if (this.collides(x + Math.cos(a) * r, z + Math.sin(a) * r)) return false;
    }
    return true;
  }

  private findNearestOpenStreet(x: number, z: number, clearance = 2.6): [number, number] {
    if (this.hasBuildingClearance(x, z, clearance)) return [x, z];
    for (let rad = 3; rad <= 75; rad += 3) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const nx = x + Math.cos(ang) * rad;
        const nz = z + Math.sin(ang) * rad;
        if (this.hasBuildingClearance(nx, nz, clearance)) return [nx, nz];
      }
    }
    return [x, z];
  }

  async loadAllTiles(baseUrl: string, photostops: TourPhotostop[]) {
    const total = this.manifest.tiles.length;
    let loaded = 0;
    const allTiles: TourTile[] = [];

    // Pass 1: Fetch every tile in parallel (fast: 1.2 MB total across 48 tiles)
    const queue = [...this.manifest.tiles];
    const concurrency = 8;
    const workers = Array.from({ length: concurrency }, async () => {
      while (queue.length > 0 && !this.disposed) {
        const entry = queue.shift();
        if (!entry) break;
        try {
          const res = await fetch(`${baseUrl}/${entry.file}`, { signal: this.abortCtrl.signal });
          if (res.ok) {
            const tile = (await res.json()) as TourTile;
            allTiles.push(tile);
          }
        } catch {
          // Aborted or transient fetch failure
        } finally {
          loaded += 1;
          this.callbacks.onTileProgress?.(loaded, total);
        }
      }
    });

    await Promise.all(workers);
    if (this.disposed) return;

    // Pass 2: Build complete cross-tile collision & road-corridor indices BEFORE placing trees or batching geometry!
    this.buildSpatialIndicesAndCity(allTiles);

    // Pass 3: Place strictly off-road, off-building trees across the whole city
    const validTrees = this.buildAllValidTrees(allTiles);

    // Pass 4: Build photostop pins
    this.buildPhotostopPins(photostops);

    // Pass 5: Prepare real WebGL2 Gaussian Splatting layer (real .splat if available, else synthesized from real geometry)
    void this.initGaussianSplats(baseUrl, allTiles, validTrees);

    // Ensure spawn sits cleanly on an open street with zero wall clipping
    if (!this.overlook && !this.hasBuildingClearance(this.px, this.pz, 2.5)) {
      const [nx, nz] = this.findNearestOpenStreet(this.px, this.pz, 2.5);
      this.px = nx;
      this.pz = nz;
      this.emitPose(true);
    }
  }

  private buildSpatialIndicesAndCity(tiles: TourTile[]) {
    // Accumulators for merged static geometry per material key (massive draw-call reduction: 3500 -> ~35!)
    const facadeBuckets = new Map<string, THREE.BufferGeometry[]>();
    const roofBuckets: Record<"flat" | "pitched" | "metal", THREE.BufferGeometry[]> = {
      flat: [],
      metal: [],
      pitched: [],
    };
    const asphaltGeos: THREE.BufferGeometry[] = [];
    const cobbleGeos: THREE.BufferGeometry[] = [];
    const parkGeos: THREE.BufferGeometry[] = [];
    const crossingVerts: THREE.BufferGeometry[] = [];
    const lotLineVerts: number[] = [];

    const signalPositions: Array<[number, number]> = [];
    const lampPositions: Array<[number, number]> = [];

    for (const tile of tiles) {
      // Index all roads FIRST so tree exclusion sees EVERY vehicular corridor across tile boundaries
      for (const r of tile.roads) {
        const isPed = r.kind === "pedestrian" || r.kind === "footway" || r.kind === "path" || r.kind === "steps";
        const halfW = r.w * 0.5;
        if (!isPed) {
          for (let i = 0; i < r.pts.length - 1; i++) {
            this.addRoadSeg(r.pts[i][0], r.pts[i][1], r.pts[i + 1][0], r.pts[i + 1][1], halfW);
          }
        }

        // Subdivided road ribbon hugging the DEM
        const yOff = isPed ? 0.28 : 0.23;
        const positions: number[] = [];
        const uvs: number[] = [];
        const indices: number[] = [];
        let vIdx = 0;
        let distAcc = 0;
        for (let i = 0; i < r.pts.length - 1; i++) {
          const [x0, z0] = r.pts[i];
          const [x1, z1] = r.pts[i + 1];
          const segLen = Math.hypot(x1 - x0, z1 - z0);
          if (segLen < 0.2) continue;
          const steps = Math.max(1, Math.ceil(segLen / 12));
          const dx = (x1 - x0) / segLen;
          const dz = (z1 - z0) / segLen;
          const nx = -dz * halfW;
          const nz = dx * halfW;
          for (let s = 0; s < steps; s++) {
            const t0 = s / steps;
            const t1 = (s + 1) / steps;
            const ax = x0 + (x1 - x0) * t0;
            const az = z0 + (z1 - z0) * t0;
            const bx = x0 + (x1 - x0) * t1;
            const bz = z0 + (z1 - z0) * t1;
            const yA = sampleDem(this.dem, ax, az) + yOff;
            const yB = sampleDem(this.dem, bx, bz) + yOff;
            const v0 = distAcc * 0.14;
            const v1 = (distAcc + segLen / steps) * 0.14;
            positions.push(
              ax + nx, yA, az + nz,
              ax - nx, yA, az - nz,
              bx + nx, yB, bz + nz,
              bx - nx, yB, bz - nz
            );
            uvs.push(0, v0, 1, v0, 0, v1, 1, v1);
            indices.push(vIdx, vIdx + 2, vIdx + 1, vIdx + 1, vIdx + 2, vIdx + 3);
            vIdx += 4;
            distAcc += segLen / steps;
          }
        }
        if (positions.length > 0) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
          geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
          geo.setIndex(indices);
          geo.computeVertexNormals();
          if (isPed || r.surf === "cobblestone" || r.surf === "paving_stones") cobbleGeos.push(geo);
          else asphaltGeos.push(geo);
        }
      }

      // Buildings: bespoke architectural landmarks vs diverse batched city blocks
      for (const b of tile.buildings) {
        if (b.pts.length < 3 || shouldSkipDuplicateLandmark(b)) continue;

        if (isBespokeLandmark(b)) {
          const built = buildBespokeLandmark(b, this.dem);
          this.landmarkGroup.add(built.group);
          this.landmarkPickMeshes.push(built.pickMesh);
          this.addCollisionPoly(b.pts, built.building);
          continue;
        }

        const shape = new THREE.Shape();
        shape.moveTo(b.pts[0][0], -b.pts[0][1]);
        for (let i = 1; i < b.pts.length; i++) shape.lineTo(b.pts[i][0], -b.pts[i][1]);
        shape.closePath();

        let minCornerY = b.y;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const [x, z] of b.pts) {
          const hy = sampleDem(this.dem, x, z);
          if (hy < minCornerY) minCornerY = hy;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }

        const skirt = Math.max(2.2, b.y - minCornerY + 2.4);
        const extrudeH = Math.max(3.0, b.h + skirt - b.minH);
        const baseY = b.y - skirt + b.minH;

        const fullGeo = new THREE.ExtrudeGeometry(shape, {
          bevelEnabled: false,
          depth: extrudeH,
          steps: 1,
        });
        fullGeo.rotateX(-Math.PI / 2);
        fullGeo.translate(0, baseY, 0);
        fullGeo.computeVertexNormals();
        applyBuildingFacadeUVs(fullGeo, b.style === "tower" ? 3.4 : 3.6, b.style === "commercial" ? 3.6 : 3.2, 4, 4);

        const wallMatKey = pickBuildingFacadeKey(b);
        const h = hashId(b.id);
        const roofKind: "flat" | "pitched" | "metal" =
          b.style === "tower" || b.style === "apartments"
            ? "flat"
            : b.roof === "pitched"
              ? h % 5 === 0
                ? "metal"
                : "pitched"
              : "flat";

        // Separate roof cap & wall side triangles cleanly so each batches under its own material
        const nonIdx = fullGeo.index ? fullGeo.toNonIndexed() : fullGeo;
        const pos = nonIdx.attributes.position as THREE.BufferAttribute;
        const nrm = nonIdx.attributes.normal as THREE.BufferAttribute;
        const uv = nonIdx.attributes.uv as THREE.BufferAttribute;

        const wallP: number[] = [];
        const wallN: number[] = [];
        const wallU: number[] = [];
        const roofP: number[] = [];
        const roofN: number[] = [];
        const roofU: number[] = [];

        for (let i = 0; i < pos.count; i += 3) {
          const avgNy = (nrm.getY(i) + nrm.getY(i + 1) + nrm.getY(i + 2)) / 3;
          const isTop = avgNy > 0.7;
          const isBot = avgNy < -0.7;
          if (isBot) continue; // Never render underside
          const dstP = isTop ? roofP : wallP;
          const dstN = isTop ? roofN : wallN;
          const dstU = isTop ? roofU : wallU;
          for (let k = 0; k < 3; k++) {
            const vi = i + k;
            dstP.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
            dstN.push(nrm.getX(vi), nrm.getY(vi), nrm.getZ(vi));
            dstU.push(uv.getX(vi), uv.getY(vi));
          }
        }
        fullGeo.dispose();
        if (nonIdx !== fullGeo) nonIdx.dispose();

        if (wallP.length > 0) {
          const wg = new THREE.BufferGeometry();
          wg.setAttribute("position", new THREE.Float32BufferAttribute(wallP, 3));
          wg.setAttribute("normal", new THREE.Float32BufferAttribute(wallN, 3));
          wg.setAttribute("uv", new THREE.Float32BufferAttribute(wallU, 2));
          const list = facadeBuckets.get(wallMatKey);
          if (list) list.push(wg);
          else facadeBuckets.set(wallMatKey, [wg]);
        }
        if (roofP.length > 0) {
          const rg = new THREE.BufferGeometry();
          rg.setAttribute("position", new THREE.Float32BufferAttribute(roofP, 3));
          rg.setAttribute("normal", new THREE.Float32BufferAttribute(roofN, 3));
          rg.setAttribute("uv", new THREE.Float32BufferAttribute(roofU, 2));
          roofBuckets[roofKind].push(rg);
        }

        // Subtle rooftop penthouse / mechanical box on taller buildings for richer skyline
        if (b.h >= 14 && maxX - minX > 10 && maxZ - minZ > 10) {
          const pw = Math.min(8, (maxX - minX) * 0.34);
          const pd = Math.min(8, (maxZ - minZ) * 0.34);
          const ph = 2.4 + (h % 3) * 0.6;
          const pg = new THREE.BoxGeometry(pw, ph, pd);
          pg.translate(b.cx, b.y + b.h + ph / 2, b.cz);
          roofBuckets.flat.push(pg);
        }

        if (b.minH <= 1.0) this.addCollisionPoly(b.pts, b);
      }

      // Parks & Plazas draped onto DEM
      for (const pk of tile.parks) {
        if (pk.pts.length < 3) continue;
        const shape = new THREE.Shape();
        shape.moveTo(pk.pts[0][0], -pk.pts[0][1]);
        for (let i = 1; i < pk.pts.length; i++) shape.lineTo(pk.pts[i][0], -pk.pts[i][1]);
        shape.closePath();
        const geo = new THREE.ShapeGeometry(shape);
        geo.rotateX(-Math.PI / 2);
        const pos = geo.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < pos.count; i++) {
          pos.setY(i, sampleDem(this.dem, pos.getX(i), pos.getZ(i)) + 0.14);
        }
        geo.computeVertexNormals();
        parkGeos.push(geo);
      }

      // Water / Bahía de Asunción
      for (const wt of tile.water) {
        if (wt.pts.length < 3) continue;
        const shape = new THREE.Shape();
        shape.moveTo(wt.pts[0][0], -wt.pts[0][1]);
        for (let i = 1; i < wt.pts.length; i++) shape.lineTo(wt.pts[i][0], -wt.pts[i][1]);
        shape.closePath();
        const geo = new THREE.ShapeGeometry(shape);
        geo.rotateX(-Math.PI / 2);
        const baseY = Math.max(0.8, Math.min(2.6, sampleDem(this.dem, wt.cx, wt.cz) + 0.35));
        const m = new THREE.Mesh(geo, this.mats.water);
        m.position.y = baseY;
        this.meshCityGroup.add(m);
        this.waterMeshes.push({ baseY, mesh: m });
      }

      for (const [x, z] of tile.crossings) {
        const cg = new THREE.CircleGeometry(1.1, 12);
        cg.rotateX(-Math.PI / 2);
        cg.translate(x, sampleDem(this.dem, x, z) + 0.3, z);
        crossingVerts.push(cg);
      }

      for (const ring of tile.lots) {
        for (let i = 0; i < ring.length; i++) {
          const [x0, z0] = ring[i];
          const [x1, z1] = ring[(i + 1) % ring.length];
          lotLineVerts.push(x0, sampleDem(this.dem, x0, z0) + 0.34, z0, x1, sampleDem(this.dem, x1, z1) + 0.34, z1);
        }
      }

      signalPositions.push(...tile.signals);
      lampPositions.push(...tile.lamps);
    }

    // Emit merged building facade meshes (only 14 draw calls for 3,290 buildings!)
    for (const [key, geos] of facadeBuckets.entries()) {
      const merged = mergeStaticGeometries(geos);
      if (!merged) continue;
      const m = new THREE.Mesh(merged, this.mats.facades[key] ?? this.mats.facades.colonial_cream);
      m.castShadow = true;
      m.receiveShadow = true;
      this.meshCityGroup.add(m);
    }

    // Emit merged roof meshes (only 3 draw calls!)
    const roofDefs: Array<[keyof typeof roofBuckets, THREE.Material]> = [
      ["flat", this.mats.flatRoof],
      ["pitched", this.mats.pitchedRoof],
      ["metal", this.mats.metalRoof],
    ];
    for (const [rk, mat] of roofDefs) {
      const merged = mergeStaticGeometries(roofBuckets[rk]);
      if (!merged) continue;
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = false;
      m.receiveShadow = true;
      this.meshCityGroup.add(m);
    }

    // Merged roads, pedestrian paving, parks, and crossings (4 draw calls total!)
    const mergedAsphalt = mergeStaticGeometries(asphaltGeos);
    if (mergedAsphalt) {
      const m = new THREE.Mesh(mergedAsphalt, this.mats.asphalt);
      m.receiveShadow = true;
      this.meshCityGroup.add(m);
    }
    const mergedCobble = mergeStaticGeometries(cobbleGeos);
    if (mergedCobble) {
      const m = new THREE.Mesh(mergedCobble, this.mats.cobble);
      m.receiveShadow = true;
      this.meshCityGroup.add(m);
    }
    const mergedParks = mergeStaticGeometries(parkGeos);
    if (mergedParks) {
      const m = new THREE.Mesh(mergedParks, this.mats.grass);
      m.receiveShadow = true;
      this.meshCityGroup.add(m);
    }
    const mergedCrossings = mergeStaticGeometries(crossingVerts);
    if (mergedCrossings) {
      const cMat = new THREE.MeshBasicMaterial({ color: 0xf4f4f0, opacity: 0.5, transparent: true });
      this.meshCityGroup.add(new THREE.Mesh(mergedCrossings, cMat));
    }

    // Merged cadastral lot lines (1 draw call!)
    if (lotLineVerts.length > 0) {
      const lGeo = new THREE.BufferGeometry();
      lGeo.setAttribute("position", new THREE.Float32BufferAttribute(lotLineVerts, 3));
      this.lotGroup.add(new THREE.LineSegments(lGeo, this.mats.lotLine));
    }

    // Instanced traffic signals & lamps (4 draw calls total!)
    const dummy = new THREE.Object3D();
    if (signalPositions.length > 0) {
      const poleGeo = new THREE.CylinderGeometry(0.08, 0.1, 4.6, 6);
      const headGeo = new THREE.BoxGeometry(0.32, 0.85, 0.28);
      const poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshStandardMaterial({ color: 0x333942, roughness: 0.65 }), signalPositions.length);
      const heads = new THREE.InstancedMesh(headGeo, new THREE.MeshStandardMaterial({ color: 0x1e2229, emissive: 0x22c55e, emissiveIntensity: 0.4 }), signalPositions.length);
      signalPositions.forEach(([x, z], i) => {
        const y = sampleDem(this.dem, x, z);
        dummy.position.set(x, y + 2.3, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poles.setMatrixAt(i, dummy.matrix);
        dummy.position.set(x, y + 4.3, z);
        dummy.updateMatrix();
        heads.setMatrixAt(i, dummy.matrix);
      });
      this.meshCityGroup.add(poles, heads);
    }
    if (lampPositions.length > 0) {
      const poleGeo = new THREE.CylinderGeometry(0.06, 0.08, 5.2, 6);
      const bulbGeo = new THREE.SphereGeometry(0.22, 6, 6);
      const poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshStandardMaterial({ color: 0x3f4752 }), lampPositions.length);
      const bulbs = new THREE.InstancedMesh(bulbGeo, new THREE.MeshBasicMaterial({ color: 0xffebb8 }), lampPositions.length);
      lampPositions.forEach(([x, z], i) => {
        const y = sampleDem(this.dem, x, z);
        dummy.position.set(x, y + 2.6, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poles.setMatrixAt(i, dummy.matrix);
        dummy.position.set(x, y + 5.25, z);
        dummy.updateMatrix();
        bulbs.setMatrixAt(i, dummy.matrix);
      });
      this.meshCityGroup.add(poles, bulbs);
    }
  }

  /**
   * Filters ALL trees across ALL tiles AFTER road & building indices are complete.
   * Guarantees ZERO trees on vehicular streets and ZERO trees inside buildings!
   */
  private buildAllValidTrees(tiles: TourTile[]): Array<[number, number, number]> {
    const valid: Array<[number, number, number]> = [];
    for (const tile of tiles) {
      for (const tree of tile.trees) {
        const [x, z] = tree;
        if (!this.hasBuildingClearance(x, z, 1.4)) continue;
        if (this.isOnVehicularRoad(x, z, 1.8)) continue;
        valid.push(tree);
      }
    }
    if (valid.length === 0) return valid;

    const trunkGeo = new THREE.CylinderGeometry(0.15, 0.24, 1, 6);
    const crownGeo = new THREE.IcosahedronGeometry(1, 2);
    const trunks = new THREE.InstancedMesh(trunkGeo, this.mats.trunk, valid.length);
    trunks.castShadow = true;

    const greenIdx: number[] = [];
    const lapIdx: number[] = [];
    const jacIdx: number[] = [];
    const dummy = new THREE.Object3D();

    valid.forEach(([x, z, th], i) => {
      const baseY = sampleDem(this.dem, x, z);
      const h = Math.max(4.4, Math.min(12.0, th));
      dummy.position.set(x, baseY + h * 0.34, z);
      dummy.scale.set(1, h * 0.68, 1);
      dummy.rotation.set(0, (i * 1.7) % 6.28, 0);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);

      const mod = Math.abs(Math.round(x * 3 + z * 5)) % 14;
      if (mod === 0) lapIdx.push(i);
      else if (mod === 5) jacIdx.push(i);
      else greenIdx.push(i);
    });
    trunks.instanceMatrix.needsUpdate = true;
    this.treesGroup.add(trunks);

    const addCrowns = (indices: number[], mat: THREE.MeshStandardMaterial) => {
      if (indices.length === 0) return;
      const crowns = new THREE.InstancedMesh(crownGeo, mat, indices.length);
      crowns.castShadow = true;
      crowns.receiveShadow = true;
      indices.forEach((ti, k) => {
        const [x, z, th] = valid[ti];
        const baseY = sampleDem(this.dem, x, z);
        const h = Math.max(4.4, Math.min(12.0, th));
        const rad = h * 0.4;
        dummy.position.set(x, baseY + h * 0.74, z);
        dummy.scale.set(rad, rad * 0.76, rad);
        dummy.rotation.set(0, (ti * 2.1) % 6.28, 0);
        dummy.updateMatrix();
        crowns.setMatrixAt(k, dummy.matrix);
      });
      crowns.instanceMatrix.needsUpdate = true;
      this.treesGroup.add(crowns);
    };
    addCrowns(greenIdx, this.mats.foliageGreen);
    addCrowns(lapIdx, this.mats.foliageLapacho);
    addCrowns(jacIdx, this.mats.foliageJacaranda);
    return valid;
  }

  private async initGaussianSplats(
    baseUrl: string,
    tiles: TourTile[],
    validTrees: Array<[number, number, number]>
  ) {
    // Build compact organic Gaussian splat foliage canopies for crisp Hybrid mode
    const folPts = synthesizeFoliageSplats(this.dem, validTrees);
    if (folPts.length > 0 && !this.disposed) {
      this.foliageSplatLayer = new GaussianSplatLayer(folPts, false);
      this.foliageSplatGroup.add(this.foliageSplatLayer.mesh);
    }

    // Try loading a real photogrammetric `.splat` file first if dropped in tour/splats/scene.splat
    try {
      const res = await fetch(`${baseUrl}/tour/splats/scene.splat`, { signal: this.abortCtrl.signal });
      if (res.ok && !this.disposed) {
        const buf = await res.arrayBuffer();
        const pts = parseDotSplat(buf, 60000);
        if (pts.length > 0) {
          this.citySplatLayer = new GaussianSplatLayer(pts, true);
          this.splatSource = "photogrammetric";
          this.citySplatGroup.add(this.citySplatLayer.mesh);
          this.callbacks.onSplatInfo?.({ count: pts.length, source: "photogrammetric" });
          this.applyRenderMode();
          return;
        }
      }
    } catch {
      // No external photogrammetric .splat file — fall back to dense real-geometry synthesis
    }
    if (this.disposed) return;

    const pts = synthesizeCitySplats(tiles, this.dem, validTrees, 52000);
    this.citySplatLayer = new GaussianSplatLayer(pts, false);
    this.splatSource = "synthesized";
    this.citySplatGroup.add(this.citySplatLayer.mesh);
    this.callbacks.onSplatInfo?.({ count: pts.length, source: "synthesized" });
    this.applyRenderMode();
  }

  private buildPhotostopPins(stops: TourPhotostop[]) {
    this.stopPins = [];
    while (this.pinsGroup.children.length > 0) {
      this.pinsGroup.remove(this.pinsGroup.children[0]);
    }
    const markerGeo = new THREE.OctahedronGeometry(1.15, 0);
    const ringGeo = new THREE.RingGeometry(1.5, 2.1, 18);
    ringGeo.rotateX(-Math.PI / 2);

    for (const st of stops) {
      const baseY = sampleDem(this.dem, st.x, st.z);
      const color = st.kind === "street" ? 0x38bdf8 : 0xf59e0b;
      const mat = new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.45,
        roughness: 0.25,
      });
      const mesh = new THREE.Mesh(markerGeo, mat);
      mesh.position.set(st.x, baseY + 4.4, st.z);
      mesh.userData = { photostop: st };
      this.pinsGroup.add(mesh);

      const ringMat = new THREE.MeshBasicMaterial({
        color,
        opacity: 0.6,
        side: THREE.DoubleSide,
        transparent: true,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.set(st.x, baseY + 0.42, st.z);
      this.pinsGroup.add(ring);

      this.stopPins.push({ baseY, mesh, ring, stop: st });
    }
  }

  private applyRenderMode() {
    if (this.renderMode === "mesh") {
      this.meshCityGroup.visible = true;
      this.landmarkGroup.visible = true;
      this.treesGroup.visible = true;
      this.foliageSplatGroup.visible = false;
      this.citySplatGroup.visible = false;
    } else if (this.renderMode === "hybrid") {
      this.meshCityGroup.visible = true;
      this.landmarkGroup.visible = true;
      this.treesGroup.visible = false; // Crisp Gaussian splat canopies replace icosahedra — zero facade haze!
      this.foliageSplatGroup.visible = true;
      this.citySplatGroup.visible = this.splatSource === "photogrammetric";
      this.foliageSplatLayer?.setOpacity(0.96, 1.0);
    } else {
      this.meshCityGroup.visible = false;
      this.landmarkGroup.visible = false;
      this.treesGroup.visible = false;
      this.foliageSplatGroup.visible = false;
      this.citySplatGroup.visible = true;
      this.citySplatLayer?.setOpacity(0.98, 1.05);
    }
  }

  setRenderMode(mode: TourRenderMode) {
    this.renderMode = mode;
    this.applyRenderMode();
  }

  setStarted(val: boolean) {
    this.started = val;
  }

  setLotsVisible(visible: boolean) {
    this.lotGroup.visible = visible;
  }

  setPhotostopsVisible(visible: boolean) {
    this.pinsGroup.visible = visible;
  }

  async setTerrainOverlay(mode: TerrainOverlayMode) {
    this.activeOverlay = mode;
    if (!this.terrainMesh) return;
    if (mode === "procedural") {
      this.terrainMesh.material = this.mats.groundProcedural;
      return;
    }
    let tex = this.overlayCache.get(mode);
    if (!tex) {
      const loaded = await buildDrapedBasemapTexture({
        mode,
        origin: this.manifest.origin,
        xMax: this.dem.xMax,
        xMin: this.dem.xMin,
        zMax: this.dem.zMax,
        zMin: this.dem.zMin,
      });
      if (!loaded || this.disposed) return;
      tex = loaded;
      this.overlayCache.set(mode, tex);
    }
    if (this.activeOverlay === mode) {
      if (this.terrainOverlayMat) {
        this.terrainOverlayMat.map = tex;
        this.terrainOverlayMat.needsUpdate = true;
      } else {
        this.terrainOverlayMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.96 });
      }
      this.terrainMesh.material = this.terrainOverlayMat;
    }
  }

  teleportToLatLon(lat: number, lon: number, azimuthDeg?: number, pitchDeg?: number, overlook?: boolean) {
    const [x, z] = llToEnu(this.manifest.origin, lon, lat);
    this.teleportToEnu(x, z, azimuthDeg, pitchDeg, overlook);
  }

  teleportToEnu(x: number, z: number, azimuthDeg?: number, pitchDeg?: number, overlook?: boolean) {
    const { xMin, xMax, zMin, zMax } = this.manifest.boundsEnu;
    let tx = Math.min(xMax - 12, Math.max(xMin + 12, x));
    let tz = Math.min(zMax - 12, Math.max(zMin + 12, z));

    if (!overlook) {
      [tx, tz] = this.findNearestOpenStreet(tx, tz, 2.5);
    }
    this.px = tx;
    this.pz = tz;
    if (typeof azimuthDeg === "number" && Number.isFinite(azimuthDeg)) this.yawDeg = azimuthDeg;
    if (typeof pitchDeg === "number" && Number.isFinite(pitchDeg)) this.pitchDeg = Math.max(-75, Math.min(65, pitchDeg));
    if (typeof overlook === "boolean") {
      this.overlook = overlook;
      this.overlookTarget = overlook ? 1 : 0;
      if (this.prefersReducedMotion) this.overlookBlend = this.overlookTarget;
    }
    this.emitPose(true);
  }

  toggleOverlook() {
    this.overlook = !this.overlook;
    this.overlookTarget = this.overlook ? 1 : 0;
    if (this.prefersReducedMotion) this.overlookBlend = this.overlookTarget;
    this.emitPose(true);
  }

  isOverlook(): boolean {
    return this.overlook;
  }

  private emitPose(force = false) {
    const now = performance.now();
    if (!force && now - this.lastPoseEmit < 250) return;
    this.lastPoseEmit = now;
    const [lon, lat] = enuToLl(this.manifest.origin, this.px, this.pz);
    this.callbacks.onPoseChange?.({
      altitudeM: this.camera.position.y - sampleDem(this.dem, this.px, this.pz),
      azimuthDeg: this.yawDeg,
      lat,
      lon,
      overlook: this.overlook,
      pitchDeg: this.pitchDeg,
      x: this.px,
      y: this.camera.position.y,
      z: this.pz,
    });
  }

  /**
   * Fast spatial ray-pick against collision polygons + bespoke landmark pick boxes.
   * ZERO 3,298-mesh triangle raycast! Runs in < 0.1 ms.
   */
  private pickBuildingFast(clientX: number, clientY: number): TourBuilding | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // Check bespoke landmarks first (only 8 meshes!)
    const lmHits = this.raycaster.intersectObjects(this.landmarkPickMeshes, false);
    if (lmHits.length > 0 && lmHits[0].distance < 320) {
      return (lmHits[0].object.userData.building as TourBuilding) ?? null;
    }

    // Ray-step march along ground/mid height to hit building grid cell in O(1)
    const origin = this.raycaster.ray.origin;
    const dir = this.raycaster.ray.direction;
    for (let t = 4; t <= 160; t += 4) {
      const rx = origin.x + dir.x * t;
      const ry = origin.y + dir.y * t;
      const rz = origin.z + dir.z * t;
      const cell = 25;
      const list = this.collisionGrid.get(`${Math.floor(rx / cell)}_${Math.floor(rz / cell)}`);
      if (!list) continue;
      for (const poly of list) {
        if (!poly.building) continue;
        if (rx < poly.minX || rx > poly.maxX || rz < poly.minZ || rz > poly.maxZ) continue;
        if (ry >= poly.building.y && ry <= poly.building.y + poly.building.h + 1) {
          if (pointInPolygonXZ(rx, rz, poly.pts)) return poly.building;
        }
      }
    }
    return null;
  }

  private handleResize() {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private bindEvents() {
    const dom = this.renderer.domElement;
    const sig = { signal: this.abortCtrl.signal };

    dom.addEventListener(
      "webglcontextlost",
      (e) => {
        e.preventDefault();
        this.callbacks.onContextLost?.(true);
      },
      sig
    );
    dom.addEventListener(
      "webglcontextrestored",
      () => {
        this.callbacks.onContextLost?.(false);
      },
      sig
    );

    dom.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button !== 0) return;
        this.dragging = true;
        this.dragMoved = false;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        dom.setPointerCapture(e.pointerId);
      },
      sig
    );

    dom.addEventListener(
      "pointermove",
      (e) => {
        if (this.dragging) {
          const dx = e.clientX - this.lastPointerX;
          const dy = e.clientY - this.lastPointerY;
          if (Math.abs(dx) + Math.abs(dy) > 2) this.dragMoved = true;
          this.lastPointerX = e.clientX;
          this.lastPointerY = e.clientY;
          const sens = this.overlook ? 0.16 : 0.22;
          this.yawDeg -= dx * sens;
          this.pitchDeg = Math.max(-75, Math.min(60, this.pitchDeg - dy * sens));
          return;
        }
        // Throttled O(1) spatial hover check (max ~8/sec instead of 100s of 3,298-mesh raycasts!)
        const now = performance.now();
        if (now - this.lastHoverCheck < 120) return;
        this.lastHoverCheck = now;
        const rect = dom.getBoundingClientRect();
        const b = this.pickBuildingFast(e.clientX, e.clientY);
        this.callbacks.onBuildingHover?.(b, e.clientX - rect.left, e.clientY - rect.top);
      },
      sig
    );

    dom.addEventListener(
      "pointerup",
      (e) => {
        if (this.dragging && !this.dragMoved) {
          const rect = dom.getBoundingClientRect();
          this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
          this.raycaster.setFromCamera(this.pointerNdc, this.camera);

          const pinHits = this.raycaster.intersectObjects(this.stopPins.map((p) => p.mesh), false);
          if (pinHits.length > 0) {
            const st = pinHits[0].object.userData.photostop as TourPhotostop | undefined;
            if (st) {
              this.callbacks.onPhotostopSelect?.(st);
              this.dragging = false;
              return;
            }
          }
          const b = this.pickBuildingFast(e.clientX, e.clientY);
          this.callbacks.onBuildingSelect?.(b);
        }
        this.dragging = false;
      },
      sig
    );

    dom.addEventListener(
      "wheel",
      (e) => {
        if (!this.overlook) return;
        e.preventDefault();
        this.overlookAlt = Math.max(OVERLOOK_MIN_ALT, Math.min(OVERLOOK_MAX_ALT, this.overlookAlt + e.deltaY * 0.08));
      },
      { passive: false, signal: this.abortCtrl.signal }
    );

    window.addEventListener(
      "keydown",
      (e) => {
        const el = e.target as HTMLElement | null;
        if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
        this.keys.add(e.key.toLowerCase());
      },
      sig
    );
    window.addEventListener(
      "keyup",
      (e) => {
        this.keys.delete(e.key.toLowerCase());
      },
      sig
    );
    dom.addEventListener("pointerleave", () => this.callbacks.onBuildingHover?.(null, 0, 0), sig);
    window.addEventListener("blur", () => this.keys.clear(), sig);
  }

  private loop = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.elapsed += dt;

    // Gentle intro orbit around Catedral Metropolitana / Panteón before start
    if (!this.started && !this.dragging) {
      this.autoOrbitAngle += dt * 0.085;
      const center = this.manifest.landmarks[0];
      const radius = 138;
      const cx = center.x + Math.sin(this.autoOrbitAngle) * radius;
      const cz = center.z + Math.cos(this.autoOrbitAngle) * radius;
      const cy = sampleDem(this.dem, center.x, center.z) + 52;
      this.camera.position.set(cx, cy, cz);
      this.camera.lookAt(center.x, sampleDem(this.dem, center.x, center.z) + 12, center.z);
      this.renderer.render(this.scene, this.camera);
      return;
    }

    const step = dt / OVERLOOK_DURATION;
    if (this.overlookBlend < this.overlookTarget) {
      this.overlookBlend = Math.min(this.overlookTarget, this.overlookBlend + step);
    } else if (this.overlookBlend > this.overlookTarget) {
      this.overlookBlend = Math.max(this.overlookTarget, this.overlookBlend - step);
    }
    const lift = this.overlookBlend * this.overlookBlend * (3 - 2 * this.overlookBlend);

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = -Math.cos(yawRad);
    const rightX = Math.cos(yawRad);
    const rightZ = Math.sin(yawRad);

    let mx = 0;
    let mz = 0;
    if (this.keys.has("w") || this.keys.has("arrowup")) {
      mx += fwdX;
      mz += fwdZ;
    }
    if (this.keys.has("s") || this.keys.has("arrowdown")) {
      mx -= fwdX;
      mz -= fwdZ;
    }
    if (this.keys.has("d") || this.keys.has("arrowright")) {
      mx += rightX;
      mz += rightZ;
    }
    if (this.keys.has("a") || this.keys.has("arrowleft")) {
      mx -= rightX;
      mz -= rightZ;
    }

    if (mx !== 0 || mz !== 0) {
      const len = Math.hypot(mx, mz);
      mx /= len;
      mz /= len;
      const sprint = this.keys.has("shift") ? SPRINT_MULT : 1;
      const speed = WALK_SPEED * sprint * (1 + lift * 2.2) * dt;
      const nx = this.px + mx * speed;
      const nz = this.pz + mz * speed;
      const { xMin, xMax, zMin, zMax } = this.manifest.boundsEnu;
      const clampedX = Math.min(xMax - 8, Math.max(xMin + 8, nx));
      const clampedZ = Math.min(zMax - 8, Math.max(zMin + 8, nz));

      if (lift > 0.35) {
        this.px = clampedX;
        this.pz = clampedZ;
      } else {
        if (!this.collides(clampedX, this.pz)) this.px = clampedX;
        if (!this.collides(this.px, clampedZ)) this.pz = clampedZ;
      }
    }

    const groundY = sampleDem(this.dem, this.px, this.pz);
    const camY = groundY + EYE_HEIGHT + (this.overlookAlt - EYE_HEIGHT) * lift;
    this.camera.position.set(this.px, camY, this.pz);

    const effectivePitchDeg = this.pitchDeg * (1 - lift) + -42 * lift;
    const effectiveFov = WALK_FOV * (1 - lift) + 56 * lift;
    if (Math.abs(this.camera.fov - effectiveFov) > 0.1) {
      this.camera.fov = effectiveFov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.rotation.y = -yawRad;
    this.camera.rotation.x = (effectivePitchDeg * Math.PI) / 180;

    // Snap directional shadow camera only every 6 m moved to prevent shimmering & GPU thrash
    if (Math.hypot(this.px - this.lastShadowSnapX, this.pz - this.lastShadowSnapZ) > 6) {
      this.lastShadowSnapX = this.px;
      this.lastShadowSnapZ = this.pz;
      this.sunLight.position.set(this.px + 120, groundY + 210, this.pz + 95);
      this.sunLight.target.position.set(this.px, groundY, this.pz);
    }

    // Subtle animated bob on photostop pins & drift-free water shimmer
    for (let i = 0; i < this.stopPins.length; i++) {
      const p = this.stopPins[i];
      p.mesh.position.y = p.baseY + 4.4 + Math.sin(this.elapsed * 2.2 + i) * 0.35;
      p.mesh.rotation.y = this.elapsed * 1.1 + i;
      const sc = 0.92 + Math.sin(this.elapsed * 3.0 + i) * 0.12;
      p.ring.scale.set(sc, sc, sc);
    }
    for (const wm of this.waterMeshes) {
      wm.mesh.position.y = wm.baseY + Math.sin(this.elapsed * 1.2) * 0.05;
    }

    this.renderer.render(this.scene, this.camera);
    this.emitPose(false);
  };

  dispose() {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.abortCtrl.abort();
    this.resizeObserver.disconnect();
    this.foliageSplatLayer?.dispose();
    this.citySplatLayer?.dispose();
    this.terrainOverlayMat?.dispose();

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments || obj instanceof THREE.InstancedMesh) {
        if (obj.geometry && !disposedGeos.has(obj.geometry)) {
          disposedGeos.add(obj.geometry);
          obj.geometry.dispose();
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose();
          }
        }
      }
    });
    for (const tex of this.overlayCache.values()) tex.dispose();
    this.mats.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
