export type TourOrigin = {
  lat: number;
  lon: number;
  mPerDegLat: number;
  mPerDegLon: number;
};

export type TourLandmark = {
  id: string;
  name: string;
  desc: string;
  lat: number;
  lon: number;
  azimuth: number;
  pitch: number;
  x: number;
  z: number;
  y: number;
};

export type TourTileEntry = {
  key: string;
  tx: number;
  tz: number;
  file: string;
  buildings: number;
  roads: number;
  trees: number;
};

export type TourManifest = {
  version: number;
  name: string;
  city: string;
  generatedAt: string;
  origin: TourOrigin;
  bbox: [number, number, number, number];
  boundsEnu: { xMin: number; xMax: number; zMin: number; zMax: number };
  tileSize: number;
  tiles: TourTileEntry[];
  terrain: { file: string; baseElevM: number; maxRelM: number; n: number };
  photostopsFile: string;
  landmarks: TourLandmark[];
  stats: {
    buildings: number;
    heightMeasured: number;
    heightLevels: number;
    heightEstimated: number;
    roads: number;
    parks: number;
    water: number;
    trees: number;
    signals: number;
    crossings: number;
    lamps: number;
    lots: number;
    pois: number;
    photostops: number;
    tiles: number;
  };
  sources: Array<{ id: string; name: string; license: string }>;
};

export type TourTerrain = {
  n: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  baseElevM: number;
  maxRelM: number;
  source: string;
  heights: number[];
};

export type TourBuilding = {
  id: string;
  pts: Array<[number, number]>;
  h: number;
  minH: number;
  y: number;
  src: "measured" | "levels" | "estimated";
  style: string;
  roof: "flat" | "pitched" | "dome";
  cx: number;
  cz: number;
  name?: string;
  color?: string;
};

export type TourRoad = {
  id: string;
  pts: Array<[number, number]>;
  kind: string;
  w: number;
  surf: string;
  lanes: number;
  cx: number;
  cz: number;
  name?: string;
};

export type TourPoly = {
  id: string;
  pts: Array<[number, number]>;
  kind?: string;
  cx: number;
  cz: number;
  name?: string;
};

export type TourPoi = {
  id: string;
  name: string;
  kind: string;
  x: number;
  z: number;
};

export type TourTile = {
  tx: number;
  tz: number;
  buildings: TourBuilding[];
  roads: TourRoad[];
  parks: TourPoly[];
  water: TourPoly[];
  trees: Array<[number, number, number]>;
  signals: Array<[number, number]>;
  crossings: Array<[number, number]>;
  lamps: Array<[number, number]>;
  benches: Array<[number, number]>;
  lots: Array<Array<[number, number]>>;
  pois: TourPoi[];
};

export type TourPhotostop = {
  id: string;
  source: string;
  title: string;
  date: string;
  license: string;
  lat: number;
  lon: number;
  x: number;
  z: number;
  azimuth: number | null;
  thumb: string;
  url: string;
  pageUrl?: string;
  kind: "street" | "heritage";
};

export type TerrainOverlayMode = "procedural" | "satellite" | "map";
export type TourRenderMode = "mesh" | "hybrid" | "splats";
export type TourTimeOfDay = "morning" | "noon" | "golden" | "night";
export type TourQuality = "eco" | "high";

export type TourMonumentSlot = {
  id: string;
  file: string;
  realH: number;
  rotOffsetY: number;
  scale?: number;
};

export type TourMinimapVectorData = {
  water: Array<Array<[number, number]>>;
  parks: Array<{ pts: Array<[number, number]>; isPlaza: boolean }>;
  roads: Array<{ pts: Array<[number, number]>; width: number; isPed: boolean }>;
  buildings: Array<Array<[number, number]>>;
  bayMinimapPoly?: Array<[number, number]>;
};

export type TourCameraPose = {
  x: number;
  y: number;
  z: number;
  lat: number;
  lon: number;
  azimuthDeg: number;
  pitchDeg: number;
  overlook: boolean;
  altitudeM: number;
};

export function llToEnu(origin: TourOrigin, lon: number, lat: number): [number, number] {
  const x = (lon - origin.lon) * origin.mPerDegLon;
  const z = -(lat - origin.lat) * origin.mPerDegLat;
  return [x, z];
}

export function enuToLl(origin: TourOrigin, x: number, z: number): [number, number] {
  const lon = origin.lon + x / origin.mPerDegLon;
  const lat = origin.lat - z / origin.mPerDegLat;
  return [lon, lat];
}

export function sampleDem(dem: TourTerrain | null, x: number, z: number): number {
  if (!dem) return 0;
  const { n, xMin, xMax, zMin, zMax, heights } = dem;
  const tx = (x - xMin) / (xMax - xMin);
  const tz = (z - zMin) / (zMax - zMin);
  const fx = Math.min(n - 1, Math.max(0, tx * (n - 1)));
  const fz = Math.min(n - 1, Math.max(0, tz * (n - 1)));
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const ix1 = Math.min(n - 1, ix + 1);
  const iz1 = Math.min(n - 1, iz + 1);
  const dx = fx - ix;
  const dz = fz - iz;
  return (
    heights[iz * n + ix] * (1 - dx) * (1 - dz) +
    heights[iz * n + ix1] * dx * (1 - dz) +
    heights[iz1 * n + ix] * (1 - dx) * dz +
    heights[iz1 * n + ix1] * dx * dz
  );
}

export function pointInPolygonXZ(x: number, z: number, pts: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
