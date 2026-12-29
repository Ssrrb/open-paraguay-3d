import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

let initialized = false;

export function getMapLibre(): typeof maplibregl {
  if (!initialized && typeof window !== "undefined") {
    const base = import.meta.env.BASE_URL.replace(/\/+$/, "");
    maplibregl.setWorkerUrl(`${base}/maplibre-gl-worker.mjs`);
    initialized = true;
  }
  return maplibregl;
}
