import { X } from "lucide-react";
import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import { getMapLibre } from "./maplibre-setup";
import type { TourCameraPose, TourLandmark, TourManifest, TourPhotostop } from "./tour-types";

type Props = {
  open: boolean;
  manifest: TourManifest;
  pose: TourCameraPose;
  photostops: TourPhotostop[];
  onClose: () => void;
  onJumpLatLon: (lat: number, lon: number, azimuth?: number, pitch?: number) => void;
};

const OPENFREEMAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";

export function TourOsmMapModal({
  open,
  manifest,
  pose,
  photostops,
  onClose,
  onJumpLatLon,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const onJumpRef = useRef(onJumpLatLon);
  const onCloseRef = useRef(onClose);
  onJumpRef.current = onJumpLatLon;
  onCloseRef.current = onClose;

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open || !hostRef.current) return;

    const ml = getMapLibre();
    const map = new ml.Map({
      bearing: pose.azimuthDeg,
      center: [pose.lon, pose.lat],
      container: hostRef.current,
      pitch: 42,
      style: OPENFREEMAP_STYLE,
      zoom: 16.0,
    });
    map.addControl(new ml.NavigationControl({ showCompass: true }), "top-right");

    // Live camera position marker
    const el = document.createElement("div");
    el.className = "tour-osm-player-dot";
    const marker = new ml.Marker({ element: el }).setLngLat([pose.lon, pose.lat]).addTo(map);
    markerRef.current = marker;

    // Landmark pins
    for (const lm of manifest.landmarks) {
      const btn = document.createElement("button");
      btn.className = "tour-osm-lm-pin";
      btn.textContent = lm.name;
      btn.type = "button";
      btn.onclick = (e) => {
        e.stopPropagation();
        onJumpRef.current(lm.lat, lm.lon, lm.azimuth, lm.pitch);
        onCloseRef.current();
      };
      new ml.Marker({ anchor: "bottom", element: btn })
        .setLngLat([lm.lon, lm.lat])
        .addTo(map);
    }

    map.on("load", () => {
      // Photostop pins
      map.addSource("modal-stops", {
        data: {
          features: photostops.map((st) => ({
            geometry: { coordinates: [st.lon, st.lat], type: "Point" as const },
            properties: { kind: st.kind, title: st.title },
            type: "Feature" as const,
          })),
          type: "FeatureCollection",
        },
        type: "geojson",
      });
      map.addLayer({
        id: "modal-stops-circle",
        paint: {
          "circle-color": [
            "case",
            ["==", ["get", "kind"], "street"],
            "#38bdf8",
            "#f59e0b",
          ],
          "circle-radius": 5.5,
          "circle-stroke-color": "#0f172a",
          "circle-stroke-width": 1.5,
        },
        source: "modal-stops",
        type: "circle",
      });
    });

    // Click any real OSM street to jump straight into Three.js walkable street view
    map.on("click", (ev: maplibregl.MapMouseEvent) => {
      onJumpRef.current(ev.lngLat.lat, ev.lngLat.lng);
      onCloseRef.current();
    });

    mapRef.current = map;
    return () => {
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [open]);

  const jumpLandmark = (lm: TourLandmark) => {
    onJumpLatLon(lm.lat, lm.lon, lm.azimuth, lm.pitch);
    onClose();
  };

  return (
    <dialog
      aria-label="Mapa interactivo OpenStreetMap (MapLibre GL)"
      className="tour-osm-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      ref={dialogRef}
    >
      <div className="tour-osm-inner">
        <div className="tour-dialog-head">
          <div>
            <strong>Mapa real OpenStreetMap · MapLibre GL</strong>
            <div className="tour-osm-sub">
              Hacé clic en cualquier calle o monumento para caminar ahí en 3D · Datos: OpenFreeMap &amp; OSM ODbL
            </div>
          </div>
          <button
            aria-label="Cerrar mapa OSM"
            autoFocus
            className="tour-icon-btn"
            onClick={onClose}
            type="button"
          >
            <X size={16} />
          </button>
        </div>
        <div className="tour-osm-chips">
          {manifest.landmarks.map((lm) => (
            <button
              className="tour-chip tour-glass"
              key={lm.id}
              onClick={() => jumpLandmark(lm)}
              type="button"
            >
              {lm.name}
            </button>
          ))}
        </div>
        <div className="tour-osm-canvas" ref={hostRef} />
      </div>
    </dialog>
  );
}
