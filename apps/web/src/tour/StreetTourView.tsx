"use client";

import {
  ArrowLeft,
  Camera,
  Check,
  Compass,
  ExternalLink,
  Layers,
  Link2,
  MapPin,
  Navigation,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AsuncionTourEngine } from "./tour-engine";
import { TourMinimap } from "./TourMinimap";
import type {
  TerrainOverlayMode,
  TourBuilding,
  TourCameraPose,
  TourLandmark,
  TourManifest,
  TourPhotostop,
  TourRenderMode,
  TourTerrain,
} from "./tour-types";

type Props = {
  onBack?: () => void;
  initialLat?: number;
  initialLon?: number;
  initialAzimuth?: number;
  initialPitch?: number;
};

const HEIGHT_SOURCE_LABEL: Record<TourBuilding["src"], string> = {
  estimated: "estimada",
  levels: "por pisos OSM",
  measured: "medida OSM",
};

export function StreetTourView({
  onBack,
  initialLat,
  initialLon,
  initialAzimuth,
  initialPitch,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AsuncionTourEngine | null>(null);

  const [manifest, setManifest] = useState<TourManifest | null>(null);
  const [photostops, setPhotostops] = useState<TourPhotostop[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tileProgress, setTileProgress] = useState({ loaded: 0, total: 0 });
  const [started, setStarted] = useState(Boolean(initialLat && initialLon));
  const [overlayMode, setOverlayMode] = useState<TerrainOverlayMode>("procedural");
  const [renderMode, setRenderMode] = useState<TourRenderMode>("mesh");
  const [splatInfo, setSplatInfo] = useState<{ count: number; source: "photogrammetric" | "synthesized" } | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [lotsVisible, setLotsVisible] = useState(false);
  const [stopsVisible, setStopsVisible] = useState(true);
  const [selectedStop, setSelectedStop] = useState<TourPhotostop | null>(null);
  const [stopListOpen, setStopListOpen] = useState(false);
  const [selectedBuilding, setSelectedBuilding] = useState<TourBuilding | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ b: TourBuilding; x: number; y: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const urlTimerRef = useRef<number | undefined>(undefined);
  const [pose, setPose] = useState<TourCameraPose>({
    altitudeM: 1.64,
    azimuthDeg: initialAzimuth ?? 15,
    lat: initialLat ?? -25.28208,
    lon: initialLon ?? -57.63497,
    overlook: false,
    pitchDeg: initialPitch ?? -2,
    x: 184.2,
    y: 40,
    z: 31.0,
  });

  const baseUrl = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/gis/asuncion`;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let alive = true;
    let engine: AsuncionTourEngine | null = null;

    (async () => {
      try {
        const mRes = await fetch(`${baseUrl}/tour/manifest.json`);
        if (!mRes.ok) {
          throw new Error("Todavía no se generó el paquete de Centro / Catedral + Costanera. Corré pnpm gis:centro.");
        }
        const mf = (await mRes.json()) as TourManifest;
        const [demRes, psRes] = await Promise.all([
          fetch(`${baseUrl}/${mf.terrain.file}`),
          fetch(`${baseUrl}/${mf.photostopsFile}`),
        ]);
        if (!demRes.ok) throw new Error("No se pudo cargar el relieve DEM real.");
        const dem = (await demRes.json()) as TourTerrain;
        const psJson = psRes.ok ? ((await psRes.json()) as { stops?: TourPhotostop[] }) : { stops: [] };
        const stops = psJson.stops ?? [];

        if (!alive || !containerRef.current) return;
        setManifest(mf);
        setPhotostops(stops);
        setTileProgress({ loaded: 0, total: mf.tiles.length });

        engine = new AsuncionTourEngine(containerRef.current, mf, dem, {
          onBuildingHover: (b, x, y) => {
            setHoverInfo(b ? { b, x, y } : null);
          },
          onBuildingSelect: (b) => {
            setSelectedBuilding(b);
            if (b) setSelectedStop(null);
          },
          onPhotostopSelect: (st) => {
            setSelectedStop(st);
            setSelectedBuilding(null);
          },
          onContextLost: (lost) => setContextLost(lost),
          onPoseChange: (nextPose) => {
            setPose(nextPose);
            // Debounce History API writes (750 ms) so Chromium never throws SecurityError when walking!
            if (typeof window !== "undefined") {
              window.clearTimeout(urlTimerRef.current);
              urlTimerRef.current = window.setTimeout(() => {
                try {
                  const url = new URL(window.location.href);
                  url.searchParams.set("location", `${nextPose.lat.toFixed(6)},${nextPose.lon.toFixed(6)}`);
                  url.searchParams.set("azimuth", nextPose.azimuthDeg.toFixed(1));
                  url.searchParams.set("pitch", nextPose.pitchDeg.toFixed(1));
                  window.history.replaceState(null, "", url.toString());
                } catch {
                  // Ignore throttled replaceState inside embedded browsers
                }
              }, 750);
            }
          },
          onSplatInfo: (info) => setSplatInfo(info),
          onTileProgress: (loaded, total) => setTileProgress({ loaded, total }),
        });
        engineRef.current = engine;

        // Read URL params if present (StreetShots-compatible shareable links!)
        const sp = new URLSearchParams(window.location.search);
        const locRaw = sp.get("location");
        let spawnLat = initialLat ?? mf.landmarks[0]?.lat ?? mf.origin.lat;
        let spawnLon = initialLon ?? mf.landmarks[0]?.lon ?? mf.origin.lon;
        let spawnAz = initialAzimuth ?? mf.landmarks[0]?.azimuth ?? 15;
        let spawnPitch = initialPitch ?? mf.landmarks[0]?.pitch ?? -2;
        if (locRaw) {
          const [lt, ln] = locRaw.split(",").map(Number);
          if (Number.isFinite(lt) && Number.isFinite(ln)) {
            spawnLat = lt;
            spawnLon = ln;
            setStarted(true);
            engine.setStarted(true);
          }
        }
        const azP = Number(sp.get("azimuth"));
        if (Number.isFinite(azP) && sp.has("azimuth")) spawnAz = azP;
        const ptP = Number(sp.get("pitch"));
        if (Number.isFinite(ptP) && sp.has("pitch")) spawnPitch = ptP;

        if (initialLat && initialLon) engine.setStarted(true);
        engine.teleportToLatLon(spawnLat, spawnLon, spawnAz, spawnPitch, false);

        void engine.loadAllTiles(baseUrl, stops);
      } catch (err) {
        if (alive) setLoadError(err instanceof Error ? err.message : "Error cargando el recorrido 3D.");
      }
    })();

    return () => {
      alive = false;
      window.clearTimeout(urlTimerRef.current);
      engine?.dispose();
      engineRef.current = null;
    };
  }, [baseUrl, initialAzimuth, initialLat, initialLon, initialPitch]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === "v") {
        engineRef.current?.toggleOverlook();
      } else if (k === "l") {
        setOverlayMode((prev) => {
          const next: TerrainOverlayMode =
            prev === "procedural" ? "satellite" : prev === "satellite" ? "map" : "procedural";
          void engineRef.current?.setTerrainOverlay(next);
          return next;
        });
      } else if (k === "g") {
        setLotsVisible((prev) => {
          engineRef.current?.setLotsVisible(!prev);
          return !prev;
        });
      } else if (k === "k") {
        setRenderMode((prev) => {
          const next: TourRenderMode = prev === "mesh" ? "hybrid" : prev === "hybrid" ? "splats" : "mesh";
          engineRef.current?.setRenderMode(next);
          return next;
        });
      } else if (k === "p") {
        setStopListOpen((prev) => !prev);
      } else if (k === "escape") {
        setSelectedStop(null);
        setSelectedBuilding(null);
        setStopListOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleStart = useCallback((lm?: TourLandmark) => {
    setStarted(true);
    engineRef.current?.setStarted(true);
    if (lm) {
      engineRef.current?.teleportToLatLon(lm.lat, lm.lon, lm.azimuth, lm.pitch, false);
    }
  }, []);

  const handleCopyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  }, []);

  const cycleOverlay = useCallback(() => {
    setOverlayMode((prev) => {
      const next: TerrainOverlayMode =
        prev === "procedural" ? "satellite" : prev === "satellite" ? "map" : "procedural";
      void engineRef.current?.setTerrainOverlay(next);
      return next;
    });
  }, []);

  const toggleLots = useCallback(() => {
    setLotsVisible((prev) => {
      engineRef.current?.setLotsVisible(!prev);
      return !prev;
    });
  }, []);

  const toggleStops = useCallback(() => {
    setStopsVisible((prev) => {
      engineRef.current?.setPhotostopsVisible(!prev);
      return !prev;
    });
  }, []);

  const cycleRenderMode = useCallback(() => {
    setRenderMode((prev) => {
      const next: TourRenderMode = prev === "mesh" ? "hybrid" : prev === "hybrid" ? "splats" : "mesh";
      engineRef.current?.setRenderMode(next);
      return next;
    });
  }, []);

  const overlayLabel =
    overlayMode === "procedural" ? "Suelo 3D" : overlayMode === "satellite" ? "Satélite" : "Mapa";
  const renderModeLabel =
    renderMode === "mesh" ? "Malla" : renderMode === "hybrid" ? "Híbrido" : "Splats";

  const glass: React.CSSProperties = {
    backdropFilter: "blur(12px)",
    background: "rgba(18, 22, 28, 0.78)",
    border: "1px solid rgba(255,255,255,0.16)",
    boxShadow: "0 10px 28px rgba(0,0,0,0.32)",
    color: "#f4f6f9",
  };

  return (
    <div style={{ height: "100%", overflow: "hidden", position: "relative", width: "100%", background: "#9ec5e6" }}>
      <div ref={containerRef} style={{ height: "100%", width: "100%" }} />

      {/* Error state */}
      {(loadError || contextLost) && (
        <div style={{ ...glass, borderRadius: 14, left: "50%", maxWidth: 460, padding: 20, position: "absolute", top: "50%", transform: "translate(-50%, -50%)", zIndex: 40 }}>
          <strong style={{ display: "block", fontSize: 15, marginBottom: 6 }}>
            {contextLost ? "Contexto WebGL perdido" : "No se pudo iniciar el recorrido 3D"}
          </strong>
          <p style={{ color: "rgba(255,255,255,0.78)", fontSize: 13, margin: 0 }}>
            {contextLost
              ? "El navegador liberó temporalmente la GPU. Esperá un segundo o recargá la pestaña."
              : loadError}
          </p>
        </div>
      )}

      {/* Top HUD bar */}
      <div
        style={{
          alignItems: "center",
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          justifyContent: "space-between",
          left: 14,
          pointerEvents: "none",
          position: "absolute",
          right: 14,
          top: 14,
          zIndex: 20,
        }}
      >
        <div style={{ alignItems: "center", display: "flex", gap: 6, pointerEvents: "auto" }}>
          {onBack && (
            <button
              onClick={onBack}
              style={{ ...glass, alignItems: "center", borderRadius: 10, cursor: "pointer", display: "flex", fontSize: 12, gap: 6, padding: "7px 11px" }}
              type="button"
            >
              <ArrowLeft size={14} /> Volver al gemelo
            </button>
          )}
          <div style={{ ...glass, alignItems: "center", borderRadius: 10, display: "flex", fontSize: 12, gap: 7, padding: "7px 12px" }}>
            <Compass size={14} color="#38bdf8" />
            <strong>Asunción 3D · Centro & Costanera</strong>
            {tileProgress.total > 0 && tileProgress.loaded < tileProgress.total && (
              <span style={{ color: "rgba(255,255,255,0.68)", fontVariantNumeric: "tabular-nums" }}>
                {tileProgress.loaded}/{tileProgress.total} tiles
              </span>
            )}
          </div>
        </div>

        {/* Action controls */}
        <div style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: 6, pointerEvents: "auto" }}>
          <button
            aria-label="Alternar vista aérea"
            onClick={() => engineRef.current?.toggleOverlook()}
            style={{
              ...glass,
              background: pose.overlook ? "rgba(56, 189, 248, 0.9)" : glass.background,
              borderRadius: 10,
              color: pose.overlook ? "#0b1420" : "#f4f6f9",
              cursor: "pointer",
              display: "flex",
              fontSize: 12,
              fontWeight: 600,
              gap: 5,
              padding: "7px 11px",
            }}
            type="button"
          >
            <Navigation size={13} /> {pose.overlook ? "Calle [V]" : "Aérea [V]"}
          </button>
          <button
            onClick={cycleRenderMode}
            style={{
              ...glass,
              background: renderMode !== "mesh" ? "rgba(139, 92, 246, 0.9)" : glass.background,
              borderRadius: 10,
              cursor: "pointer",
              display: "flex",
              fontSize: 12,
              fontWeight: 600,
              gap: 5,
              padding: "7px 11px",
            }}
            title={
              splatInfo?.source === "photogrammetric"
                ? `Gaussian Splatting fotogramétrico (${splatInfo.count.toLocaleString("es-PY")} splats)`
                : "Gaussian Splatting WebGL2 (síntesis desde geometría real; listo para .splat fotogramétrico)"
            }
            type="button"
          >
            <Sparkles size={13} /> {renderModeLabel} [K]
          </button>
          <button
            onClick={cycleOverlay}
            style={{ ...glass, alignItems: "center", borderRadius: 10, cursor: "pointer", display: "flex", fontSize: 12, gap: 5, padding: "7px 11px" }}
            type="button"
          >
            <Layers size={13} /> {overlayLabel} [L]
          </button>
          <button
            onClick={toggleLots}
            style={{
              ...glass,
              background: lotsVisible ? "rgba(217, 119, 6, 0.9)" : glass.background,
              borderRadius: 10,
              cursor: "pointer",
              display: "flex",
              fontSize: 12,
              gap: 5,
              padding: "7px 11px",
            }}
            type="button"
          >
            <MapPin size={13} /> Lotes [G]
          </button>
          <button
            onClick={() => {
              if (!stopsVisible) toggleStops();
              setStopListOpen((o) => !o);
            }}
            style={{
              ...glass,
              background: stopListOpen ? "rgba(245, 158, 11, 0.92)" : glass.background,
              borderRadius: 10,
              color: stopListOpen ? "#17120a" : "#f4f6f9",
              cursor: "pointer",
              display: "flex",
              fontSize: 12,
              fontWeight: 600,
              gap: 5,
              padding: "7px 11px",
            }}
            type="button"
          >
            <Camera size={13} /> Fotos ({photostops.length})
          </button>
          <button
            onClick={handleCopyLink}
            style={{ ...glass, alignItems: "center", borderRadius: 10, cursor: "pointer", display: "flex", fontSize: 12, gap: 5, padding: "7px 11px" }}
            type="button"
          >
            {copied ? <Check size={13} color="#22c55e" /> : <Link2 size={13} />}
            {copied ? "Copiado" : "Enlace"}
          </button>
        </div>
      </div>

      {/* Landmark chips rail */}
      {started && manifest && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 6,
            left: 14,
            position: "absolute",
            top: 58,
            zIndex: 19,
          }}
        >
          {manifest.landmarks.map((lm) => (
            <button
              key={lm.id}
              onClick={() => handleStart(lm)}
              style={{
                ...glass,
                borderRadius: 999,
                cursor: "pointer",
                fontSize: 11,
                padding: "4px 10px",
              }}
              type="button"
            >
              {lm.name}
            </button>
          ))}
        </div>
      )}

      {/* Hover tooltip */}
      {started && hoverInfo && !selectedBuilding && !stopListOpen && !selectedStop && (
        <div
          style={{
            ...glass,
            borderRadius: 8,
            fontSize: 11,
            left: hoverInfo.x + 14,
            maxWidth: 240,
            padding: "6px 9px",
            pointerEvents: "none",
            position: "absolute",
            top: hoverInfo.y + 14,
            zIndex: 24,
          }}
        >
          <strong style={{ display: "block" }}>{hoverInfo.b.name || "Edificación"}</strong>
          <span style={{ color: "rgba(255,255,255,0.78)" }}>
            Altura: {hoverInfo.b.h.toFixed(1)} m ({HEIGHT_SOURCE_LABEL[hoverInfo.b.src]})
          </span>
        </div>
      )}

      {/* Selected building card */}
      {selectedBuilding && (
        <div
          style={{
            ...glass,
            borderRadius: 12,
            maxWidth: 280,
            padding: 14,
            position: "absolute",
            right: 16,
            top: 64,
            zIndex: 26,
          }}
        >
          <div style={{ alignItems: "flex-start", display: "flex", justifyContent: "space-between", gap: 8 }}>
            <strong style={{ fontSize: 14 }}>{selectedBuilding.name || "Edificación sin nombre"}</strong>
            <button onClick={() => setSelectedBuilding(null)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", padding: 0 }} type="button">
              <X size={15} />
            </button>
          </div>
          <div style={{ color: "rgba(255,255,255,0.8)", display: "grid", fontSize: 12, gap: 4, marginTop: 8 }}>
            <div>Altura: <strong>{selectedBuilding.h.toFixed(1)} m</strong> ({HEIGHT_SOURCE_LABEL[selectedBuilding.src]})</div>
            <div>Estilo: {selectedBuilding.style.replace("landmark_", "")} · Techo: {selectedBuilding.roof}</div>
            <div>Cota base DEM: {selectedBuilding.y.toFixed(1)} m (relativo al río)</div>
          </div>
        </div>
      )}

      {/* Photostops list drawer */}
      {stopListOpen && (
        <div
          style={{
            ...glass,
            borderRadius: 14,
            bottom: 58,
            display: "flex",
            flexDirection: "column",
            maxWidth: 320,
            overflow: "hidden",
            position: "absolute",
            right: 16,
            top: 62,
            width: 300,
            zIndex: 28,
          }}
        >
          <div style={{ alignItems: "center", borderBottom: "1px solid rgba(255,255,255,0.12)", display: "flex", justifyContent: "space-between", padding: "10px 12px" }}>
            <strong style={{ fontSize: 13 }}>Fotostopps reales ({photostops.length})</strong>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={toggleStops} style={{ background: "none", border: "none", color: "#38bdf8", cursor: "pointer", fontSize: 11 }} type="button">
                {stopsVisible ? "Ocultar pines" : "Mostrar pines"}
              </button>
              <button onClick={() => setStopListOpen(false)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", padding: 0 }} type="button">
                <X size={15} />
              </button>
            </div>
          </div>
          <div style={{ display: "grid", gap: 8, overflowY: "auto", padding: 10 }}>
            {photostops.map((st) => (
              <button
                key={st.id}
                onClick={() => {
                  setSelectedStop(st);
                  setStarted(true);
                  engineRef.current?.setStarted(true);
                  engineRef.current?.teleportToLatLon(st.lat, st.lon, st.azimuth ?? undefined, 0, false);
                }}
                style={{
                  alignItems: "center",
                  background: selectedStop?.id === st.id ? "rgba(245,158,11,0.22)" : "rgba(255,255,255,0.06)",
                  border: "1px solid rgba(255,255,255,0.1)",
                  borderRadius: 10,
                  color: "#fff",
                  cursor: "pointer",
                  display: "grid",
                  gap: 9,
                  gridTemplateColumns: "62px 1fr",
                  padding: 6,
                  textAlign: "left",
                }}
                type="button"
              >
                <img
                  alt={st.title}
                  decoding="async"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  src={st.thumb}
                  style={{ background: "rgba(255,255,255,0.08)", borderRadius: 6, display: "block", height: 46, objectFit: "cover", width: 62 }}
                />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {st.title}
                  </div>
                  <div style={{ color: st.kind === "street" ? "#38bdf8" : "#fbbf24", fontSize: 10 }}>
                    {st.source}{st.date ? ` · ${st.date}` : ""}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Active Photostopp detail card */}
      {selectedStop && !stopListOpen && (
        <div
          style={{
            ...glass,
            borderRadius: 14,
            bottom: 62,
            maxWidth: 340,
            overflow: "hidden",
            position: "absolute",
            right: 16,
            width: 320,
            zIndex: 27,
          }}
        >
          <img
            alt={selectedStop.title}
            decoding="async"
            referrerPolicy="no-referrer"
            src={selectedStop.thumb}
            style={{ background: "rgba(255,255,255,0.08)", display: "block", height: 190, objectFit: "cover", width: "100%" }}
          />
          <div style={{ padding: 12 }}>
            <div style={{ alignItems: "flex-start", display: "flex", justifyContent: "space-between", gap: 8 }}>
              <strong style={{ fontSize: 13 }}>{selectedStop.title}</strong>
              <button onClick={() => setSelectedStop(null)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", padding: 0 }} type="button">
                <X size={15} />
              </button>
            </div>
            <div style={{ color: "rgba(255,255,255,0.72)", fontSize: 11, marginTop: 4 }}>
              {selectedStop.source} · {selectedStop.license}{selectedStop.date ? ` · ${selectedStop.date}` : ""}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button
                onClick={() => {
                  setStarted(true);
                  engineRef.current?.setStarted(true);
                  engineRef.current?.teleportToLatLon(selectedStop.lat, selectedStop.lon, selectedStop.azimuth ?? undefined, 0, false);
                }}
                style={{ background: "#38bdf8", border: "none", borderRadius: 8, color: "#0b1420", cursor: "pointer", fontSize: 12, fontWeight: 600, padding: "6px 10px" }}
                type="button"
              >
                Ir a este punto
              </button>
              <a
                href={selectedStop.pageUrl || selectedStop.url}
                rel="noreferrer"
                style={{ alignItems: "center", border: "1px solid rgba(255,255,255,0.22)", borderRadius: 8, color: "#fff", display: "inline-flex", fontSize: 11, gap: 4, padding: "6px 10px", textDecoration: "none" }}
                target="_blank"
              >
                Original <ExternalLink size={12} />
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Welcome overlay (skipped when ?location= is passed) */}
      {!started && manifest && !loadError && (
        <div
          style={{
            ...glass,
            borderRadius: 18,
            left: "50%",
            maxWidth: 490,
            padding: 24,
            position: "absolute",
            textAlign: "center",
            top: "50%",
            transform: "translate(-50%, -50%)",
            width: "calc(100% - 32px)",
            zIndex: 35,
          }}
        >
          <div style={{ color: "#38bdf8", fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" }}>
            Datos reales en línea · Asunción
          </div>
          <h2 style={{ fontSize: 24, fontWeight: 700, margin: "6px 0 8px" }}>
            Centro / Catedral + Costanera
          </h2>
          <p style={{ color: "rgba(255,255,255,0.8)", fontSize: 13, lineHeight: 1.45, margin: "0 0 14px" }}>
            Recorrido 3D caminable construido con catastro municipal 2026, OpenStreetMap v0.6,
            relieve AWS Terrarium DEM y fotostopps de Panoramax y Wikimedia Commons.
          </p>
          <div
            style={{
              display: "grid",
              fontSize: 11,
              gap: 6,
              gridTemplateColumns: "repeat(4, 1fr)",
              marginBottom: 16,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <div style={{ background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "8px 4px" }}>
              <strong style={{ display: "block", fontSize: 15 }}>{manifest.stats.buildings.toLocaleString("es-PY")}</strong>
              <span style={{ color: "rgba(255,255,255,0.72)" }}>edificios</span>
            </div>
            <div style={{ background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "8px 4px" }}>
              <strong style={{ display: "block", fontSize: 15 }}>
                {Math.round(((manifest.stats.heightMeasured + manifest.stats.heightLevels) / Math.max(1, manifest.stats.buildings)) * 100)}%
              </strong>
              <span style={{ color: "rgba(255,255,255,0.72)" }}>alturas reales</span>
            </div>
            <div style={{ background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "8px 4px" }}>
              <strong style={{ display: "block", fontSize: 15 }}>{manifest.stats.lots.toLocaleString("es-PY")}</strong>
              <span style={{ color: "rgba(255,255,255,0.72)" }}>lotes 2026</span>
            </div>
            <div style={{ background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "8px 4px" }}>
              <strong style={{ display: "block", fontSize: 15 }}>{manifest.stats.trees.toLocaleString("es-PY")}</strong>
              <span style={{ color: "rgba(255,255,255,0.72)" }}>árboles</span>
            </div>
          </div>
          <button
            onClick={() => handleStart(manifest.landmarks[0])}
            style={{
              background: "#38bdf8",
              border: "none",
              borderRadius: 12,
              color: "#0b1420",
              cursor: "pointer",
              fontSize: 14,
              fontWeight: 700,
              padding: "11px 22px",
              width: "100%",
            }}
            type="button"
          >
            Iniciar recorrido en Panteón Nacional
          </button>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "center", marginTop: 12 }}>
            {manifest.landmarks.slice(1).map((lm) => (
              <button
                key={lm.id}
                onClick={() => handleStart(lm)}
                style={{
                  background: "rgba(255,255,255,0.09)",
                  border: "1px solid rgba(255,255,255,0.16)",
                  borderRadius: 999,
                  color: "#f4f6f9",
                  cursor: "pointer",
                  fontSize: 11,
                  padding: "5px 10px",
                }}
                type="button"
              >
                {lm.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Interactive Minimap */}
      {started && manifest && (
        <TourMinimap
          manifest={manifest}
          onTeleport={(x, z) => engineRef.current?.teleportToEnu(x, z)}
          photostops={photostops}
          pose={pose}
          selectedStopId={selectedStop?.id ?? null}
        />
      )}

      {/* Controls hint pill */}
      {started && (
        <div
          style={{
            ...glass,
            borderRadius: 999,
            bottom: 16,
            display: "flex",
            flexWrap: "wrap",
            fontSize: 11,
            gap: 10,
            left: "50%",
            padding: "6px 14px",
            position: "absolute",
            transform: "translateX(-50%)",
            whiteSpace: "nowrap",
            zIndex: 18,
          }}
        >
          <span><strong>WASD</strong> caminar</span>
          <span><strong>Shift</strong> correr</span>
          <span><strong>Arrastrar</strong> mirar</span>
          <span><strong>V</strong> aérea</span>
          <span><strong>K</strong> splats</span>
          <span><strong>L</strong> satélite/mapa</span>
          <span><strong>G</strong> lotes</span>
        </div>
      )}
    </div>
  );
}
