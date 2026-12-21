"use client";

import type { TourCameraPose, TourLandmark, TourManifest, TourPhotostop } from "./tour-types";

type Props = {
  manifest: TourManifest;
  pose: TourCameraPose;
  photostops: TourPhotostop[];
  selectedStopId: string | null;
  onTeleport: (x: number, z: number) => void;
};

export function TourMinimap({ manifest, pose, photostops, selectedStopId, onTeleport }: Props) {
  const { xMin, xMax, zMin, zMax } = manifest.boundsEnu;
  const w = xMax - xMin;
  const h = zMax - zMin;
  const size = 168;

  const toSvg = (x: number, z: number): [number, number] => [
    ((x - xMin) / w) * size,
    ((z - zMin) / h) * size,
  ];

  const [px, pz] = toSvg(pose.x, pose.z);
  const headingRad = (pose.azimuthDeg * Math.PI) / 180;
  // Azimuth 0° = North (-Z), 90° = East (+X)
  const fx = Math.sin(headingRad);
  const fz = -Math.cos(headingRad);
  const coneLen = 28;
  const spread = 0.52;
  const c1x = px + (fx * Math.cos(spread) - fz * Math.sin(spread)) * coneLen;
  const c1z = pz + (fx * Math.sin(spread) + fz * Math.cos(spread)) * coneLen;
  const c2x = px + (fx * Math.cos(-spread) - fz * Math.sin(-spread)) * coneLen;
  const c2z = pz + (fx * Math.sin(-spread) + fz * Math.cos(-spread)) * coneLen;

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / rect.width;
    const rz = (e.clientY - rect.top) / rect.height;
    onTeleport(xMin + rx * w, zMin + rz * h);
  };

  return (
    <div
      style={{
        background: "rgba(18, 22, 28, 0.78)",
        backdropFilter: "blur(10px)",
        border: "1px solid rgba(255,255,255,0.16)",
        borderRadius: 12,
        bottom: 16,
        boxShadow: "0 10px 28px rgba(0,0,0,0.34)",
        left: 16,
        overflow: "hidden",
        padding: 6,
        position: "absolute",
        zIndex: 18,
      }}
    >
      <svg
        aria-label="Minimapa interactivo — clic para teletransportarse"
        height={size}
        onClick={handleClick}
        style={{ borderRadius: 8, cursor: "crosshair", display: "block", background: "linear-gradient(180deg, #1d4a66 0%, #1d4a66 22%, #252b33 26%, #252b33 100%)" }}
        viewBox={`0 0 ${size} ${size}`}
        width={size}
      >
        {/* Grid lines */}
        {[0.25, 0.5, 0.75].map((t) => (
          <g key={t} opacity={0.14}>
            <line stroke="#ffffff" x1={t * size} x2={t * size} y1={0} y2={size} />
            <line stroke="#ffffff" x1={0} x2={size} y1={t * size} y2={t * size} />
          </g>
        ))}

        {/* Photostops */}
        {photostops.map((st) => {
          const [sx, sz] = toSvg(st.x, st.z);
          const sel = st.id === selectedStopId;
          return (
            <circle
              cx={sx}
              cy={sz}
              fill={st.kind === "street" ? "#38bdf8" : "#f59e0b"}
              key={st.id}
              opacity={sel ? 1 : 0.78}
              r={sel ? 4.2 : 2.3}
              stroke={sel ? "#ffffff" : "none"}
              strokeWidth={1.2}
            />
          );
        })}

        {/* Landmarks */}
        {manifest.landmarks.map((lm: TourLandmark) => {
          const [lx, lz] = toSvg(lm.x, lm.z);
          return (
            <g key={lm.id}>
              <rect fill="#ffffff" height={4} opacity={0.85} width={4} x={lx - 2} y={lz - 2} />
            </g>
          );
        })}

        {/* Player FOV cone */}
        <polygon
          fill="rgba(255, 255, 255, 0.28)"
          points={`${px},${pz} ${c1x},${c1z} ${c2x},${c2z}`}
        />
        <circle cx={px} cy={pz} fill="#22c55e" r={4} stroke="#ffffff" strokeWidth={1.5} />

        {/* N compass */}
        <text fill="rgba(255,255,255,0.75)" fontSize={9} fontWeight={700} x={size - 13} y={13}>
          N
        </text>
      </svg>
      <div
        style={{
          color: "rgba(255,255,255,0.72)",
          display: "flex",
          fontSize: 10,
          justifyContent: "space-between",
          marginTop: 4,
          paddingInline: 2,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        <span>{pose.overlook ? `Aérea · ${Math.round(pose.altitudeM)} m` : "Calle · 1,64 m"}</span>
        <span>{Math.round(((pose.azimuthDeg % 360) + 360) % 360)}°</span>
      </div>
    </div>
  );
}
