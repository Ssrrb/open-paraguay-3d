/**
 * Refreshes data/asuncion/tour/photostops.json with verified, high-resolution,
 * deduplicated Wikimedia Commons & Panoramax photos covering Asunción Centro,
 * Panteón, Palacio de los López, El Cabildo, Palacio Legislativo, Catedral,
 * Calle Palma, and Costanera.
 *
 * Preserves full attribution (CC BY-SA / Public Domain / Panoramax CC-BY-SA-4.0).
 * Computes real compass azimuth pointing toward the nearest landmark for Wikimedia stops.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const manifestPath = path.join(repoRoot, "data/asuncion/tour/manifest.json");
const stopsPath = path.join(repoRoot, "data/asuncion/tour/photostops.json");

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const origin = manifest.origin;

function llToEnu(lon, lat) {
  return [
    (lon - origin.lon) * origin.mPerDegLon,
    -(lat - origin.lat) * origin.mPerDegLat,
  ];
}

// Real landmark centroids in ENU for aiming Wikimedia photos toward their subject
const AIM_TARGETS = [
  { name: "Panteón", x: 170.7, z: 54.6 },
  { name: "Palacio de López", x: -53.2, z: -490.4 },
  { name: "El Cabildo", x: 322.7, z: -224.2 },
  { name: "Diputados", x: 91.8, z: -335.6 },
  { name: "Senadores", x: 171.1, z: -295.9 },
  { name: "Catedral", x: 429.7, z: -26.1 },
];

function aimAzimuth(x, z) {
  let best = AIM_TARGETS[0];
  let bestD = Infinity;
  for (const t of AIM_TARGETS) {
    const d = Math.hypot(t.x - x, t.z - z);
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  if (bestD < 12) return null;
  return Math.round((((Math.atan2(best.x - x, -(best.z - z)) * 180) / Math.PI) + 360) % 360);
}

const WM_ZONES = [
  { label: "Palacio de los López", lat: -25.2769, lon: -57.6373, r: 280 },
  { label: "El Cabildo & Plaza de Armas", lat: -25.2797, lon: -57.6335, r: 240 },
  { label: "Catedral Metropolitana", lat: -25.2813, lon: -57.6329, r: 220 },
  { label: "Panteón & Calle Palma", lat: -25.2818, lon: -57.6354, r: 240 },
  { label: "Costanera de Asunción", lat: -25.2762, lon: -57.6368, r: 420 },
  { label: "Teatro Municipal & Centro", lat: -25.2832, lon: -57.6350, r: 280 },
];

const BAD_TITLE_RE = /\b(logo|map|mapa|escudo|coat|flag|bandera|stamp|coin|moneda|portrait|retrato|plan|plano|diagram|svg|pdf)\b/i;

function cleanTitle(raw) {
  return raw
    .replace(/^File:/i, "")
    .replace(/\.(jpe?g|png|webp)$/i, "")
    .replace(/_/g, " ")
    .replace(/\s*-\s*panoramio.*$/i, "")
    .trim()
    .slice(0, 72);
}

async function fetchWikimedia() {
  const byId = new Map();
  for (const z of WM_ZONES) {
    const url =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch` +
      `&ggscoord=${z.lat}|${z.lon}&ggsradius=${z.r}&ggsnamespace=6&ggslimit=18` +
      `&prop=imageinfo|coordinates&iiprop=url|size|extmetadata&iiurlwidth=960&format=json`;
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "open-streetshots-asuncion/0.2 (photostops refresh)" },
      });
      if (!res.ok) continue;
      const data = await res.json();
      const pages = Object.values(data.query?.pages || {});
      for (const p of pages) {
        const info = p.imageinfo?.[0];
        const coord = p.coordinates?.[0];
        if (!info || !coord) continue;
        if (!/\.(jpe?g|png)$/i.test(p.title)) continue;
        if (BAD_TITLE_RE.test(p.title)) continue;
        if ((info.width || 0) < 900 || (info.height || 0) < 550) continue;
        const aspect = info.width / Math.max(1, info.height);
        if (aspect < 0.72 || aspect > 4.8) continue;

        const id = `wm-${p.pageid}`;
        if (byId.has(id)) continue;
        const [x, zEnu] = llToEnu(coord.lon, coord.lat);
        const lic =
          info.extmetadata?.LicenseShortName?.value ||
          info.extmetadata?.License?.value ||
          "CC BY-SA";
        const dateRaw = info.extmetadata?.DateTimeOriginal?.value || "";
        const dateMatch = String(dateRaw).match(/\b(19|20)\d{2}(-\d{2}-\d{2})?\b/);

        byId.set(id, {
          azimuth: aimAzimuth(x, zEnu),
          date: dateMatch ? dateMatch[0] : "",
          id,
          kind: "heritage",
          lat: Number(coord.lat.toFixed(6)),
          license: String(lic).replace(/<[^>]+>/g, "").trim(),
          lon: Number(coord.lon.toFixed(6)),
          pageUrl: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`,
          source: "Wikimedia Commons",
          thumb: info.thumburl || info.url,
          title: cleanTitle(p.title),
          url: info.url,
          x: Number(x.toFixed(2)),
          z: Number(zEnu.toFixed(2)),
        });
      }
    } catch (err) {
      console.warn(`[photostops] WM zone ${z.label} failed:`, err.message);
    }
  }
  return Array.from(byId.values());
}

async function fetchPanoramax() {
  const out = [];
  const seen = new Set();
  const url = "https://panoramax.openstreetmap.fr/api/search?bbox=-57.643,-25.286,-57.6305,-25.2755&limit=50";
  try {
    const res = await fetch(url);
    if (!res.ok) return out;
    const data = await res.json();
    for (const f of data.features || []) {
      const coords = f.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const [lon, lat] = coords;
      const key = `${lat.toFixed(4)}_${lon.toFixed(4)}`;
      if (seen.has(key)) continue;
      // Space out Panoramax stops (~60 m+) so sequences don't cluster on one corner
      const [x, z] = llToEnu(lon, lat);
      if (out.some((prev) => Math.hypot(prev.x - x, prev.z - z) < 60)) continue;
      const thumb = f.assets?.thumb?.href;
      const sd = f.assets?.sd?.href || f.assets?.hd?.href || thumb;
      if (!thumb) continue;
      seen.add(key);
      const azRaw = f.properties?.["view:azimuth"];
      const dt = String(f.properties?.datetime || "").slice(0, 10);
      out.push({
        azimuth: Number.isFinite(Number(azRaw)) ? Math.round(Number(azRaw)) : aimAzimuth(x, z),
        date: dt,
        id: `px-${String(f.id || key).slice(0, 8)}`,
        kind: "street",
        lat: Number(lat.toFixed(6)),
        license: "CC BY-SA 4.0 (Panoramax)",
        lon: Number(lon.toFixed(6)),
        source: "Panoramax",
        thumb,
        title: `Vista de calle · Centro`,
        url: sd,
        x: Number(x.toFixed(2)),
        z: Number(z.toFixed(2)),
      });
      if (out.length >= 14) break;
    }
  } catch (err) {
    console.warn("[photostops] Panoramax failed:", err.message);
  }
  return out;
}

(async () => {
  const [wm, px] = await Promise.all([fetchWikimedia(), fetchPanoramax()]);
  // Keep up to 44 best Wikimedia heritage/landmark views + up to 14 spaced Panoramax street frames
  const curatedWm = wm
    .sort((a, b) => {
      const score = (s) =>
        (/cabildo|palacio|catedral|pante[oó]n|congreso|costanera|palma/i.test(s.title) ? 2 : 0) +
        (s.date ? 0.5 : 0);
      return score(b) - score(a);
    })
    .slice(0, 44);

  const stops = [...curatedWm, ...px];
  if (stops.length < 20) {
    console.error(`[photostops] Refusing to overwrite with too few stops (${stops.length})`);
    process.exit(1);
  }

  fs.writeFileSync(stopsPath, JSON.stringify({ stops }, null, 2));
  manifest.stats.photostops = stops.length;
  manifest.landmarks = manifest.landmarks;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  console.log(`[photostops] Saved ${stops.length} stops (${curatedWm.length} Wikimedia Commons + ${px.length} Panoramax).`);
})();
