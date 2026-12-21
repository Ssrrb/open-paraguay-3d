#!/usr/bin/env python3
"""Pipeline de datos reales para el recorrido 3D tipo StreetShots de Centro / Catedral + Costanera (Asunción).

Fuentes 100% online/$0 (sin claves):
  1. Municipalidad de Asunción (MAPA-EN-CAPAS.zip, EPSG:32721): barrios, manzanas, lotes, calles, zonas.
  2. OpenStreetMap v0.6 API (tileado 2x2 para evitar límite de 50k nodos): edificios con height/levels,
     calles/peatonales/surface/lanes, árboles, plazas/parques, agua/Bahía, cruces, semáforos, luminarias, POIs.
  3. AWS Open Data Terrarium DEM (zoom 15): relieve real desde la loma del Centro hasta la Costanera.
  4. Panoramax (api.panoramax.xyz) + Wikimedia Commons Geosearch: fotostopps callejeros y patrimoniales.

Salidas en data/gis/asuncion/:
  - GeoJSON reales actualizados (barrios, manzanas, avenidas, arroyos, buildings, lotes, zonas) + manifest.json (runs[] append-only)
  - tour/manifest.json, tour/terrain_dem.json, tour/photostops.json, tour/tiles/<tx>_<tz>.json (250×250 m ENU Y-up)
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import math
from pathlib import Path
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
from PIL import Image

# Rectángulo Centro / Catedral + Costanera (~1.31 km E-O × 1.38 km N-S)
DEFAULT_BBOX = (-57.6435, -25.2880, -57.6305, -25.2755)  # minLon, minLat, maxLon, maxLat
ORIGIN_LAT = -25.2818
ORIGIN_LON = -57.6368
TILE_SIZE = 250.0  # metros, igual que StreetShots Weiherfeld

MUNI_ZIP_URL = "https://www.asuncion.gov.py/wp-content/uploads/2026/02/MAPA-EN-CAPAS.zip"
OSM_MAP_API = "https://api.openstreetmap.org/api/0.6/map"
TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
PANORAMAX_SEARCH = "https://api.panoramax.xyz/api/search"
WIKIMEDIA_API = "https://commons.wikimedia.org/w/api.php"

UA = "CtrlAgent-Asuncion3DTour/1.0 (+https://ctrlmas.com)"

# Puntos emblemáticos reales (para teletransporte y silueta/colores patrimoniales)
LANDMARKS = [
    {
        "id": "panteon",
        "name": "Panteón de los Héroes",
        "desc": "Palma y Chile · Eje histórico",
        "lat": -25.28197,
        "lon": -57.63514,
        "azimuth": 174,
        "pitch": 6,
    },
    {
        "id": "palacio",
        "name": "Palacio de López",
        "desc": "Sede de Gobierno · Vista a la Bahía",
        "lat": -25.27684,
        "lon": -57.63733,
        "azimuth": 180,
        "pitch": 5,
    },
    {
        "id": "catedral",
        "name": "Catedral Metropolitana",
        "desc": "Independencia Nacional y Coronel Bogado",
        "lat": -25.28128,
        "lon": -57.63307,
        "azimuth": 112,
        "pitch": 5,
    },
    {
        "id": "palma",
        "name": "Calle Palma",
        "desc": "Paseo peatonal y fachadas neoclásicas",
        "lat": -25.28125,
        "lon": -57.63610,
        "azimuth": 122,
        "pitch": -3,
    },
    {
        "id": "congreso",
        "name": "Congreso / Cabildo",
        "desc": "Plaza de Armas y Av. República",
        "lat": -25.27975,
        "lon": -57.63305,
        "azimuth": 300,
        "pitch": -1,
    },
    {
        "id": "costanera",
        "name": "Costanera de Asunción",
        "desc": "Bahía de Asunción · Horizonte del río",
        "lat": -25.27680,
        "lon": -57.63620,
        "azimuth": 155,
        "pitch": -2,
    },
]

# ---------- Geodesia: WGS84 <-> ENU local y UTM 21S -> WGS84 ----------

M_PER_DEG_LAT = 110777.0  # exacto cerca de -25.28°
M_PER_DEG_LON = 111319.49 * math.cos(math.radians(ORIGIN_LAT))


def ll_to_enu(lon: float, lat: float) -> tuple[float, float]:
    """Convierte (lon, lat) a (x=Este, z=Sur) en metros respecto al origen (convención Three.js Y-up)."""
    x = (lon - ORIGIN_LON) * M_PER_DEG_LON
    z = -(lat - ORIGIN_LAT) * M_PER_DEG_LAT
    return (x, z)


def utm21s_to_ll(easting: float, northing: float) -> tuple[float, float]:
    """Conversión exacta WGS84 / UTM Zone 21S (EPSG:32721) -> (lon, lat) sin pyproj."""
    a = 6378137.0
    f = 1.0 / 298.257223563
    e2 = f * (2.0 - f)
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))
    ep2 = e2 / (1.0 - e2)
    k0 = 0.9996
    lon0 = math.radians(-57.0)  # meridiano central zona 21

    x = easting - 500000.0
    y = northing - 10000000.0  # hemisferio sur

    m = y / k0
    mu = m / (a * (1.0 - e2 / 4.0 - 3.0 * e2 * e2 / 64.0 - 5.0 * e2 ** 3 / 256.0))

    phi1 = (
        mu
        + (3.0 * e1 / 2.0 - 27.0 * e1 ** 3 / 32.0) * math.sin(2.0 * mu)
        + (21.0 * e1 ** 2 / 16.0 - 55.0 * e1 ** 4 / 32.0) * math.sin(4.0 * mu)
        + (151.0 * e1 ** 3 / 96.0) * math.sin(6.0 * mu)
        + (1097.0 * e1 ** 4 / 512.0) * math.sin(8.0 * mu)
    )
    sin_p = math.sin(phi1)
    cos_p = math.cos(phi1)
    tan_p = math.tan(phi1)

    n1 = a / math.sqrt(1.0 - e2 * sin_p * sin_p)
    t1 = tan_p * tan_p
    c1 = ep2 * cos_p * cos_p
    r1 = a * (1.0 - e2) / ((1.0 - e2 * sin_p * sin_p) ** 1.5)
    d = x / (n1 * k0)

    lat = phi1 - (n1 * tan_p / r1) * (
        d * d / 2.0
        - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * ep2) * d ** 4 / 24.0
        + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * ep2 - 3.0 * c1 * c1) * d ** 6 / 720.0
    )
    lon = lon0 + (
        d
        - (1.0 + 2.0 * t1 + c1) * d ** 3 / 6.0
        + (5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1 * c1 + 8.0 * ep2 + 24.0 * t1 * t1) * d ** 5 / 120.0
    ) / cos_p
    return (math.degrees(lon), math.degrees(lat))


def ring_area_signed(ring: list[tuple[float, float]]) -> float:
    s = 0.0
    n = len(ring)
    for i in range(n - 1):
        s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
    return 0.5 * s


def bbox_intersects(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> bool:
    return not (a[2] < b[0] or a[0] > b[2] or a[3] < b[1] or a[1] > b[3])


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch_bytes(url: str, timeout: int = 45) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    last_err: Exception | None = None
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except (urllib.error.URLError, TimeoutError) as exc:
            last_err = exc
            if attempt == 0:
                time.sleep(1.5)
    raise RuntimeError(f"Error descargando {url}: {last_err}")


# ---------- Lector puro Python de Shapefile (.shp + .dbf) ----------

def read_dbf_records(data: bytes) -> list[dict]:
    nrec, hlen, rlen = struct.unpack_from("<IHH", data, 4)
    fields: list[tuple[str, str, int]] = []
    pos = 32
    while pos < hlen - 1 and data[pos] != 0x0D:
        name = data[pos : pos + 11].split(b"\x00", 1)[0].decode("latin1").strip()
        ftype = chr(data[pos + 11])
        flen = data[pos + 16]
        fields.append((name, ftype, flen))
        pos += 32

    records: list[dict] = []
    offset = hlen
    for _ in range(nrec):
        if offset + rlen > len(data):
            break
        deleted = data[offset] == 0x2A
        rec_bytes = data[offset + 1 : offset + rlen]
        offset += rlen
        if deleted:
            records.append({"__deleted": True})
            continue
        p = 0
        row: dict = {}
        for name, ftype, flen in fields:
            raw = rec_bytes[p : p + flen]
            p += flen
            txt = raw.decode("cp1252", errors="replace").strip()
            if ftype in ("N", "F") and txt:
                try:
                    row[name] = float(txt) if "." in txt else int(txt)
                except ValueError:
                    row[name] = txt
            else:
                row[name] = txt
        records.append(row)
    return records


def read_shp_layer(
    zf: zipfile.ZipFile,
    shp_name: str,
    clip_bbox: tuple[float, float, float, float] | None = None,
    max_features: int | None = None,
) -> list[dict]:
    shp = zf.read(shp_name)
    dbf_name = shp_name[:-4] + ".dbf"
    dbf_records = read_dbf_records(zf.read(dbf_name)) if dbf_name in zf.namelist() else []

    features: list[dict] = []
    pos = 100
    rec_idx = 0
    total_len = len(shp)
    while pos + 8 <= total_len:
        _rec_num, content_words = struct.unpack_from(">II", shp, pos)
        content_len = content_words * 2
        pos += 8
        end = pos + content_len
        if end > total_len:
            break
        props = dbf_records[rec_idx] if rec_idx < len(dbf_records) else {}
        rec_idx += 1
        if props.get("__deleted"):
            pos = end
            continue
        shape_type = struct.unpack_from("<I", shp, pos)[0]
        if shape_type == 0:
            pos = end
            continue

        # PolyLine / Polygon (tipos 3, 5, 13, 15, 23, 25)
        if shape_type in (3, 5, 13, 15, 23, 25):
            xmin, ymin, xmax, ymax = struct.unpack_from("<4d", shp, pos + 4)
            # Pre-filtro rápido en UTM antes de convertir todos los vértices
            ll_min = utm21s_to_ll(xmin, ymin)
            ll_max = utm21s_to_ll(xmax, ymax)
            fbox = (min(ll_min[0], ll_max[0]), min(ll_min[1], ll_max[1]), max(ll_min[0], ll_max[0]), max(ll_min[1], ll_max[1]))
            if clip_bbox and not bbox_intersects(fbox, clip_bbox):
                pos = end
                continue
            num_parts, num_points = struct.unpack_from("<II", shp, pos + 36)
            parts = list(struct.unpack_from(f"<{num_parts}I", shp, pos + 44))
            pts_off = pos + 44 + 4 * num_parts
            raw_pts = struct.unpack_from(f"<{num_points * 2}d", shp, pts_off)
            part_rings: list[list[list[float]]] = []
            for pi in range(num_parts):
                s = parts[pi]
                e = parts[pi + 1] if pi + 1 < num_parts else num_points
                ring: list[list[float]] = []
                for idx in range(s, e):
                    lon, lat = utm21s_to_ll(raw_pts[idx * 2], raw_pts[idx * 2 + 1])
                    ring.append([round(lon, 7), round(lat, 7)])
                if len(ring) >= 2:
                    part_rings.append(ring)
            if not part_rings:
                pos = end
                continue
            if shape_type in (3, 13, 23):
                geom = (
                    {"type": "LineString", "coordinates": part_rings[0]}
                    if len(part_rings) == 1
                    else {"type": "MultiLineString", "coordinates": part_rings}
                )
            else:
                # Mantener anillos válidos (>= 4 puntos cerrados)
                valid_rings = []
                for r in part_rings:
                    if r[0] != r[-1]:
                        r.append(r[0])
                    if len(r) >= 4:
                        valid_rings.append(r)
                if not valid_rings:
                    pos = end
                    continue
                geom = {"type": "Polygon", "coordinates": valid_rings}
            features.append({"type": "Feature", "geometry": geom, "properties": props})
            if max_features and len(features) >= max_features:
                break
        pos = end
    return features


def load_municipal_layers(zip_path: Path, bbox: tuple[float, float, float, float]) -> dict[str, list[dict]]:
    if not zip_path.exists():
        print(f"Descargando MAPA-EN-CAPAS.zip desde {MUNI_ZIP_URL}…", flush=True)
        zip_path.parent.mkdir(parents=True, exist_ok=True)
        zip_path.write_bytes(fetch_bytes(MUNI_ZIP_URL, timeout=120))
    # Pequeño margen para manzanas/calles que tocan el borde
    pad = 0.0025
    wide = (bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad)
    out: dict[str, list[dict]] = {}
    with zipfile.ZipFile(zip_path) as zf:
        names = zf.namelist()
        mapping = {
            "barrios": ("BARRIOS_ASU", None),
            "manzanas": ("MANZANAS_VERS", wide),
            "calles": ("CALLES_VERS", wide),
            "lotes": ("LOTES_VERS", bbox),
            "zonas": ("ZONAS_CATASTRALES", None),
        }
        for key, (prefix, cb) in mapping.items():
            match = next((n for n in names if prefix in n and n.endswith(".shp")), None)
            if not match:
                out[key] = []
                continue
            feats = read_shp_layer(zf, match, clip_bbox=cb)
            out[key] = feats
            print(f"  [MUNI] {key}: {len(feats)} features ({match})", flush=True)
    return out


# ---------- OpenStreetMap v0.6 API (tileado 2x2) ----------

def parse_height(val: str | None) -> float | None:
    if not val:
        return None
    txt = val.strip().lower().replace(",", ".")
    for suf in ("meters", "meter", "metros", "m"):
        if txt.endswith(suf):
            txt = txt[: -len(suf)].strip()
    try:
        v = float(txt)
        return v if 1.5 <= v <= 260.0 else None
    except ValueError:
        return None


def parse_levels(val: str | None) -> float | None:
    if not val:
        return None
    txt = val.strip().replace(",", ".")
    try:
        v = float(txt)
        return v if 0.5 <= v <= 80.0 else None
    except ValueError:
        return None


def fetch_osm_bbox(bbox: tuple[float, float, float, float]) -> tuple[dict[int, tuple[float, float]], dict[int, dict], dict[int, dict]]:
    min_lon, min_lat, max_lon, max_lat = bbox
    mid_lon = (min_lon + max_lon) / 2.0
    mid_lat = (min_lat + max_lat) / 2.0
    subboxes = [
        (min_lon, min_lat, mid_lon, mid_lat),
        (mid_lon, min_lat, max_lon, mid_lat),
        (min_lon, mid_lat, mid_lon, max_lat),
        (mid_lon, mid_lat, max_lon, max_lat),
    ]
    nodes: dict[int, tuple[float, float]] = {}
    node_tags: dict[int, dict[str, str]] = {}
    ways: dict[int, dict] = {}
    relations: dict[int, dict] = {}

    for idx, sb in enumerate(subboxes, 1):
        url = f"{OSM_MAP_API}?bbox={sb[0]:.6f},{sb[1]:.6f},{sb[2]:.6f},{sb[3]:.6f}"
        print(f"  [OSM] Cuadrante {idx}/4 ({sb[0]:.4f},{sb[1]:.4f}..{sb[2]:.4f},{sb[3]:.4f})…", flush=True)
        raw = fetch_bytes(url, timeout=90)
        root = ET.fromstring(raw)
        for el in root:
            tag = el.tag
            if tag == "node":
                nid = int(el.attrib["id"])
                nodes[nid] = (float(el.attrib["lon"]), float(el.attrib["lat"]))
                tags = {c.attrib["k"]: c.attrib["v"] for c in el if c.tag == "tag"}
                if tags:
                    node_tags[nid] = tags
            elif tag == "way":
                wid = int(el.attrib["id"])
                if wid not in ways:
                    nds = [int(c.attrib["ref"]) for c in el if c.tag == "nd"]
                    tags = {c.attrib["k"]: c.attrib["v"] for c in el if c.tag == "tag"}
                    ways[wid] = {"nds": nds, "tags": tags}
            elif tag == "relation":
                rid = int(el.attrib["id"])
                if rid not in relations:
                    members = [
                        (c.attrib.get("type", ""), int(c.attrib.get("ref", "0")), c.attrib.get("role", ""))
                        for c in el
                        if c.tag == "member"
                    ]
                    tags = {c.attrib["k"]: c.attrib["v"] for c in el if c.tag == "tag"}
                    relations[rid] = {"members": members, "tags": tags}
        time.sleep(0.35)

    # Adjuntar tags a una estructura unificada para nodos
    print(f"  [OSM] Total único: {len(nodes)} nodos, {len(ways)} ways, {len(relations)} relations", flush=True)
    return nodes, {"ways": ways, "node_tags": node_tags}, relations


def stitch_rings(way_ids: list[int], ways: dict[int, dict], nodes: dict[int, tuple[float, float]]) -> list[list[tuple[float, float]]]:
    segments: list[list[int]] = []
    for wid in way_ids:
        w = ways.get(wid)
        if w and len(w["nds"]) >= 2:
            segments.append(list(w["nds"]))
    rings: list[list[tuple[float, float]]] = []
    while segments:
        cur = segments.pop(0)
        changed = True
        while cur[0] != cur[-1] and changed:
            changed = False
            for i, seg in enumerate(segments):
                if seg[0] == cur[-1]:
                    cur.extend(seg[1:])
                    segments.pop(i)
                    changed = True
                    break
                if seg[-1] == cur[-1]:
                    cur.extend(reversed(seg[:-1]))
                    segments.pop(i)
                    changed = True
                    break
                if seg[-1] == cur[0]:
                    cur = seg[:-1] + cur
                    segments.pop(i)
                    changed = True
                    break
                if seg[0] == cur[0]:
                    cur = list(reversed(seg[1:])) + cur
                    segments.pop(i)
                    changed = True
                    break
        if len(cur) >= 4 and cur[0] == cur[-1]:
            coords = [nodes[n] for n in cur if n in nodes]
            if len(coords) >= 4:
                rings.append(coords)
    return rings


def classify_building_style(tags: dict[str, str], height: float) -> str:
    historic = tags.get("historic", "")
    amenity = tags.get("amenity", "")
    btype = tags.get("building", "")
    name = (tags.get("name") or "").lower()
    if "panteón" in name or "panteon" in name:
        return "landmark_panteon"
    if "palacio de lópez" in name or "palacio de lopez" in name:
        return "landmark_palacio"
    if "catedral" in name:
        return "landmark_catedral"
    if "congreso" in name or "cabildo" in name:
        return "landmark_congreso"
    if amenity == "place_of_worship" or btype in ("church", "cathedral", "chapel"):
        return "church"
    if historic or amenity in ("theatre", "townhall", "museum", "courthouse", "library"):
        return "heritage"
    if height >= 26.0:
        return "tower"
    if height >= 15.0 or btype in ("commercial", "office", "hotel", "retail"):
        return "commercial"
    if btype in ("apartments",):
        return "apartments"
    return "colonial"


def infer_roof(tags: dict[str, str], height: float, style: str) -> str:
    shape = (tags.get("roof:shape") or "").lower()
    if shape in ("dome", "onion"):
        return "dome"
    if shape in ("gabled", "hipped", "half-hipped", "pyramidal", "mansard"):
        return "pitched"
    if shape == "flat":
        return "flat"
    if style == "landmark_panteon":
        return "dome"
    if style in ("church", "landmark_catedral"):
        return "pitched"
    if style == "heritage" and height <= 16.0:
        return "pitched"
    if style == "colonial" and height <= 9.5:
        return "pitched"
    return "flat"


# ---------- AWS Terrarium DEM ----------

def lonlat_to_tile_xy(lon: float, lat: float, z: int) -> tuple[float, float]:
    n = 2.0 ** z
    x = (lon + 180.0) / 360.0 * n
    lat_rad = math.radians(lat)
    y = (1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * n
    return (x, y)


def build_terrarium_dem(bbox: tuple[float, float, float, float], cache_dir: Path, grid_n: int = 96) -> dict:
    z = 15
    cache_dir.mkdir(parents=True, exist_ok=True)
    pad = 0.002
    min_lon, min_lat, max_lon, max_lat = bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad
    tx0, ty0 = lonlat_to_tile_xy(min_lon, max_lat, z)
    tx1, ty1 = lonlat_to_tile_xy(max_lon, min_lat, z)
    ix0, ix1 = int(math.floor(tx0)), int(math.floor(tx1))
    iy0, iy1 = int(math.floor(ty0)), int(math.floor(ty1))

    tiles: dict[tuple[int, int], np.ndarray] = {}
    for ty in range(iy0, iy1 + 1):
        for tx in range(ix0, ix1 + 1):
            p = cache_dir / f"{z}_{tx}_{ty}.png"
            if not p.exists():
                url = TERRARIUM_URL.format(z=z, x=tx, y=ty)
                p.write_bytes(fetch_bytes(url, timeout=30))
            im = Image.open(p).convert("RGB")
            arr = np.asarray(im, dtype=np.float32)
            elev = (arr[:, :, 0] * 256.0 + arr[:, :, 1] + arr[:, :, 2] / 256.0) - 32768.0
            tiles[(tx, ty)] = elev
    print(f"  [DEM] {len(tiles)} tiles AWS Terrarium z={z} descargados/cacheados", flush=True)

    x_min, z_min = ll_to_enu(min_lon, max_lat)  # z_min es norte (negativo)
    x_max, z_max = ll_to_enu(max_lon, min_lat)  # z_max es sur (positivo)
    heights: list[float] = []

    def sample_ll(lon: float, lat: float) -> float:
        fx, fy = lonlat_to_tile_xy(lon, lat, z)
        tx, ty = int(math.floor(fx)), int(math.floor(fy))
        arr = tiles.get((tx, ty))
        if arr is None:
            return 64.0
        px = min(255.0, max(0.0, (fx - tx) * 255.0))
        py = min(255.0, max(0.0, (fy - ty) * 255.0))
        x0, y0 = int(px), int(py)
        x1, y1 = min(255, x0 + 1), min(255, y0 + 1)
        dx, dy = px - x0, py - y0
        v = (
            arr[y0, x0] * (1 - dx) * (1 - dy)
            + arr[y0, x1] * dx * (1 - dy)
            + arr[y1, x0] * (1 - dx) * dy
            + arr[y1, x1] * dx * dy
        )
        return float(v)

    grid = np.zeros((grid_n, grid_n), dtype=np.float32)
    for row in range(grid_n):
        t_z = row / (grid_n - 1)
        lat = max_lat + (min_lat - max_lat) * t_z
        for col in range(grid_n):
            t_x = col / (grid_n - 1)
            lon = min_lon + (max_lon - min_lon) * t_x
            grid[row, col] = sample_ll(lon, lat)

    # Nivel base = agua de la Bahía de Asunción (percentil 3) para que Río Paraguay quede cerca de y = 0
    base_elev = float(np.percentile(grid, 3))
    # Suavizado leve 3x3 gaussiano para evitar escalones en veredas/calles
    kernel = np.array([[1, 2, 1], [2, 4, 2], [1, 2, 1]], dtype=np.float32) / 16.0
    padded = np.pad(grid, 1, mode="edge")
    smooth = np.zeros_like(grid)
    for dr in range(3):
        for dc in range(3):
            smooth += padded[dr : dr + grid_n, dc : dc + grid_n] * kernel[dr, dc]
    # Clamping de río para no generar hundimientos falsos de SRTM
    rel = np.maximum(0.0, smooth - base_elev)
    heights = [round(float(v), 2) for v in rel.ravel()]

    print(
        f"  [DEM] Rango absoluto: {float(grid.min()):.1f}..{float(grid.max()):.1f} m · base río={base_elev:.1f} m · relieve relativo max={float(rel.max()):.1f} m",
        flush=True,
    )
    return {
        "n": grid_n,
        "xMin": round(x_min, 2),
        "xMax": round(x_max, 2),
        "zMin": round(z_min, 2),
        "zMax": round(z_max, 2),
        "baseElevM": round(base_elev, 2),
        "maxRelM": round(float(rel.max()), 2),
        "source": "AWS Open Data Terrarium DEM (zoom 15)",
        "heights": heights,
    }


def sample_dem_rel(dem: dict, x: float, z: float) -> float:
    n = dem["n"]
    tx = (x - dem["xMin"]) / (dem["xMax"] - dem["xMin"])
    tz = (z - dem["zMin"]) / (dem["zMax"] - dem["zMin"])
    fx = min(n - 1.0, max(0.0, tx * (n - 1)))
    fz = min(n - 1.0, max(0.0, tz * (n - 1)))
    ix, iz = int(fx), int(fz)
    ix1, iz1 = min(n - 1, ix + 1), min(n - 1, iz + 1)
    dx, dz = fx - ix, fz - iz
    h = dem["heights"]
    return (
        h[iz * n + ix] * (1 - dx) * (1 - dz)
        + h[iz * n + ix1] * dx * (1 - dz)
        + h[iz1 * n + ix] * (1 - dx) * dz
        + h[iz1 * n + ix1] * dx * dz
    )


# ---------- Fotostopps reales: Panoramax + Wikimedia Commons ----------

def fetch_panoramax_stops(bbox: tuple[float, float, float, float], max_stops: int = 24) -> list[dict]:
    url = f"{PANORAMAX_SEARCH}?bbox={bbox[0]},{bbox[1]},{bbox[2]},{bbox[3]}&limit=100"
    try:
        data = json.loads(fetch_bytes(url, timeout=25).decode("utf-8"))
    except Exception as exc:
        print(f"  [PANORAMAX] omitido: {exc}", flush=True)
        return []

    feats = data.get("features") or []
    selected: list[dict] = []
    min_dist_m = 55.0  # espaciado para no apilar 50 pins en una cuadra
    for f in feats:
        coords = (f.get("geometry") or {}).get("coordinates")
        if not coords or len(coords) < 2:
            continue
        lon, lat = float(coords[0]), float(coords[1])
        x, z = ll_to_enu(lon, lat)
        if any(math.hypot(x - s["x"], z - s["z"]) < min_dist_m for s in selected):
            continue
        props = f.get("properties") or {}
        assets = f.get("assets") or {}
        thumb = (assets.get("thumb") or {}).get("href") or (assets.get("sd") or {}).get("href")
        full = (assets.get("sd") or {}).get("href") or (assets.get("hd") or {}).get("href")
        if not thumb or not full:
            continue
        az = props.get("view:azimuth")
        selected.append(
            {
                "id": f"px-{str(f.get('id', ''))[:8]}",
                "source": "Panoramax",
                "title": "Vista de calle · Centro",
                "date": str(props.get("datetime") or "")[:10],
                "license": "CC BY-SA 4.0 (Panoramax)",
                "lat": round(lat, 6),
                "lon": round(lon, 6),
                "x": round(x, 2),
                "z": round(z, 2),
                "azimuth": round(float(az), 1) if isinstance(az, (int, float)) else None,
                "thumb": thumb,
                "url": full,
                "kind": "street",
            }
        )
        if len(selected) >= max_stops:
            break
    print(f"  [PANORAMAX] {len(selected)} fotostopps callejeros espaciados (de {len(feats)} devueltos)", flush=True)
    return selected


def fetch_wikimedia_stops(bbox: tuple[float, float, float, float], max_stops: int = 28) -> list[dict]:
    stops: list[dict] = []
    seen_titles: set[str] = set()
    centers = [
        (-25.2820, -57.6350),  # Panteón / Palma
        (-25.2783, -57.6373),  # Palacio / Costanera
        (-25.2814, -57.6322),  # Catedral / Congreso
        (-25.2855, -57.6355),  # Centro sur / Plaza de la Democracia
    ]
    for clat, clon in centers:
        params = urllib.parse.urlencode(
            {
                "action": "query",
                "format": "json",
                "generator": "geosearch",
                "ggscoord": f"{clat}|{clon}",
                "ggsradius": "420",
                "ggslimit": "25",
                "ggsnamespace": "6",
                "prop": "coordinates|imageinfo",
                "iiprop": "url|size|extmetadata",
                "iiurlwidth": "960",
            }
        )
        try:
            d = json.loads(fetch_bytes(f"{WIKIMEDIA_API}?{params}", timeout=25).decode("utf-8"))
        except Exception as exc:
            print(f"  [WIKIMEDIA] error en {clat},{clon}: {exc}", flush=True)
            continue
        pages = list((d.get("query") or {}).get("pages", {}).values())
        for pg in pages:
            title = str(pg.get("title") or "")
            if not title or title in seen_titles:
                continue
            low = title.lower()
            if not low.endswith((".jpg", ".jpeg", ".png", ".webp")):
                continue
            if any(bad in low for bad in ("logo", "map", "plan", "stamp", "cuadro", "1869", "1900", "191", "192", "193", "escudo")):
                continue
            coords = pg.get("coordinates")
            ii = (pg.get("imageinfo") or [{}])[0]
            if not coords or not ii.get("thumburl"):
                continue
            lat = float(coords[0]["lat"])
            lon = float(coords[0]["lon"])
            if not (bbox[0] <= lon <= bbox[2] and bbox[1] <= lat <= bbox[3]):
                continue
            # Preferir fotos horizontales/normales
            w, h = ii.get("width", 0), ii.get("height", 0)
            if w < 600 or h < 400:
                continue
            x, z = ll_to_enu(lon, lat)
            if any(math.hypot(x - s["x"], z - s["z"]) < 40.0 for s in stops):
                continue
            seen_titles.add(title)
            ext = ii.get("extmetadata") or {}
            lic = (ext.get("LicenseShortName") or {}).get("value") or "Wikimedia Commons"
            dt_val = str((ext.get("DateTimeOriginal") or {}).get("value") or "")[:10]
            clean_title = title.removeprefix("File:")
            for ext_s in (".jpg", ".jpeg", ".png", ".webp", ".JPG", ".JPEG"):
                if clean_title.endswith(ext_s):
                    clean_title = clean_title[: -len(ext_s)]
            stops.append(
                {
                    "id": f"wm-{pg.get('pageid')}",
                    "source": "Wikimedia Commons",
                    "title": clean_title.replace("_", " ")[:72],
                    "date": dt_val if dt_val[:4].isdigit() else "",
                    "license": lic,
                    "lat": round(lat, 6),
                    "lon": round(lon, 6),
                    "x": round(x, 2),
                    "z": round(z, 2),
                    "azimuth": None,
                    "thumb": ii["thumburl"],
                    "url": ii.get("url") or ii["thumburl"],
                    "pageUrl": ii.get("descriptionurl") or "",
                    "kind": "heritage",
                }
            )
            if len(stops) >= max_stops:
                break
        if len(stops) >= max_stops:
            break
    print(f"  [WIKIMEDIA] {len(stops)} fotostopps patrimoniales curados", flush=True)
    return stops


# ---------- Construcción de tiles 250x250 m + GeoJSONs ----------

def tile_key(x: float, z: float) -> tuple[int, int]:
    return (int(math.floor(x / TILE_SIZE)), int(math.floor(z / TILE_SIZE)))


def main() -> None:
    parser = argparse.ArgumentParser(description="Genera el gemelo 3D real de Centro / Catedral + Costanera (Asunción)")
    parser.add_argument("--zip", default="/tmp/mapa_en_capas.zip", help="Ruta local a MAPA-EN-CAPAS.zip")
    parser.add_argument("--salida", default="data/gis/asuncion", help="Directorio de salida")
    parser.add_argument("--cache-dem", default="/tmp/terrarium_cache", help="Caché de tiles AWS Terrarium")
    parser.add_argument("--sin-fotos", action="store_true", help="Omitir Panoramax/Wikimedia")
    args = parser.parse_args()

    out_dir = Path(args.salida)
    tour_dir = out_dir / "tour"
    tiles_dir = tour_dir / "tiles"
    out_dir.mkdir(parents=True, exist_ok=True)
    tiles_dir.mkdir(parents=True, exist_ok=True)

    # Limpiar tiles previos
    for old in tiles_dir.glob("*.json"):
        old.unlink()

    bbox = DEFAULT_BBOX
    print(f"=== Centro / Catedral + Costanera (Asunción) bbox={bbox} ===", flush=True)

    # 1) Catastro oficial Muni Asunción (Feb 2026)
    muni = load_municipal_layers(Path(args.zip), bbox)

    # 2) OSM v0.6 real (tileado 2x2)
    nodes, osm_extra, relations = fetch_osm_bbox(bbox)
    ways = osm_extra["ways"]
    node_tags = osm_extra["node_tags"]

    # 3) AWS Terrarium DEM real
    dem = build_terrarium_dem(bbox, Path(args.cache_dem), grid_n=96)
    (tour_dir / "terrain_dem.json").write_text(json.dumps(dem, separators=(",", ":")), encoding="utf-8")

    # 4) Extraer edificios (ways + multipolygon relations)
    buildings_geo: list[dict] = []
    buildings_enu: list[dict] = []
    height_stats = {"measured": 0, "levels": 0, "estimated": 0}
    seen_b_keys: set[str] = set()

    def add_building(key: str, outer_ll: list[tuple[float, float]], tags: dict[str, str]) -> None:
        if key in seen_b_keys or len(outer_ll) < 4:
            return
        seen_b_keys.add(key)
        # Centroide para filtrar por bbox
        cx_ll = sum(p[0] for p in outer_ll[:-1]) / (len(outer_ll) - 1)
        cz_ll = sum(p[1] for p in outer_ll[:-1]) / (len(outer_ll) - 1)
        if not (bbox[0] <= cx_ll <= bbox[2] and bbox[1] <= cz_ll <= bbox[3]):
            return
        raw_h = parse_height(tags.get("height"))
        raw_min_h = parse_height(tags.get("min_height")) or 0.0
        raw_lvl = parse_levels(tags.get("building:levels"))
        if raw_h is not None:
            height = raw_h
            h_src = "measured"
        elif raw_lvl is not None:
            btype = tags.get("building", "")
            floor_h = 3.6 if btype in ("commercial", "office", "retail", "public", "civic") else 3.2
            height = max(3.6, round(raw_lvl * floor_h, 2))
            h_src = "levels"
        else:
            btype = tags.get("building", "")
            height = 10.0 if btype in ("commercial", "office", "apartments") else 6.8
            h_src = "estimated"
        height_stats[h_src] += 1
        style = classify_building_style(tags, height)
        roof = infer_roof(tags, height, style)

        ring_ll = [[round(lon, 7), round(lat, 7)] for lon, lat in outer_ll]
        ring_enu = [[round(x, 2), round(z, 2)] for lon, lat in outer_ll[:-1] for x, z in [ll_to_enu(lon, lat)]]
        if len(ring_enu) < 3:
            return
        # Orientación consistente CCW en XZ
        area = ring_area_signed([(p[0], p[1]) for p in ring_enu + [ring_enu[0]]])
        if abs(area) < 4.0:
            return
        if area < 0:
            ring_enu.reverse()
        cx = sum(p[0] for p in ring_enu) / len(ring_enu)
        cz = sum(p[1] for p in ring_enu) / len(ring_enu)
        base_y = round(sample_dem_rel(dem, cx, cz), 2)

        color = tags.get("building:colour") or tags.get("roof:colour") or None
        name = tags.get("name") or None
        buildings_geo.append(
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": [ring_ll]},
                "properties": {
                    "id": key,
                    "name": name,
                    "height": round(height, 2),
                    "min_height": round(raw_min_h, 2),
                    "levels": raw_lvl,
                    "height_source": h_src,
                    "building": tags.get("building", "yes"),
                    "style": style,
                    "roof": roof,
                    **({"color": color} if color else {}),
                },
            }
        )
        buildings_enu.append(
            {
                "id": key,
                "pts": ring_enu,
                "h": round(height, 2),
                "minH": round(raw_min_h, 2),
                "y": base_y,
                "src": h_src,
                "style": style,
                "roof": roof,
                "cx": round(cx, 2),
                "cz": round(cz, 2),
                **({"name": name} if name else {}),
                **({"color": color} if color else {}),
            }
        )

    for wid, w in ways.items():
        tags = w["tags"]
        if "building" in tags or "building:part" in tags:
            nds = w["nds"]
            if len(nds) >= 4 and nds[0] == nds[-1]:
                coords = [nodes[n] for n in nds if n in nodes]
                if len(coords) >= 4:
                    add_building(f"w{wid}", coords, tags)

    for rid, rel in relations.items():
        tags = rel["tags"]
        if ("building" in tags or "building:part" in tags) and tags.get("type") == "multipolygon":
            outer_ids = [ref for mtype, ref, role in rel["members"] if mtype == "way" and role in ("outer", "")]
            for r_i, ring in enumerate(stitch_rings(outer_ids, ways, nodes)):
                add_building(f"r{rid}_{r_i}", ring, tags)

    print(
        f"  [BUILDINGS] {len(buildings_enu)} edificios (measured={height_stats['measured']}, levels={height_stats['levels']}, estimated={height_stats['estimated']})",
        flush=True,
    )

    # 5) Calles, veredas/peatonales, parques, agua, árboles, mobiliario urbano
    roads_enu: list[dict] = []
    avenidas_geo: list[dict] = []
    parks_enu: list[dict] = []
    water_enu: list[dict] = []
    arroyos_geo: list[dict] = []
    trees_enu: list[list[float]] = []
    signals_enu: list[list[float]] = []
    crossings_enu: list[list[float]] = []
    lamps_enu: list[list[float]] = []
    benches_enu: list[list[float]] = []
    pois_enu: list[dict] = []

    ROAD_WIDTH = {
        "motorway": 12.0,
        "trunk": 11.5,
        "primary": 11.0,
        "secondary": 9.5,
        "tertiary": 8.0,
        "residential": 7.0,
        "unclassified": 6.5,
        "living_street": 6.0,
        "service": 4.2,
        "pedestrian": 6.5,
        "footway": 2.4,
        "path": 2.0,
        "steps": 2.6,
        "cycleway": 2.4,
    }

    for wid, w in ways.items():
        tags = w["tags"]
        nds = w["nds"]
        coords_ll = [nodes[n] for n in nds if n in nodes]
        if len(coords_ll) < 2:
            continue
        is_closed = len(nds) >= 4 and nds[0] == nds[-1]

        hw = tags.get("highway")
        if hw and hw in ROAD_WIDTH and not is_closed:
            pts = [[round(x, 2), round(z, 2)] for lon, lat in coords_ll for x, z in [ll_to_enu(lon, lat)]]
            cx = sum(p[0] for p in pts) / len(pts)
            cz = sum(p[1] for p in pts) / len(pts)
            raw_lanes = parse_levels(tags.get("lanes"))
            width = float(ROAD_WIDTH[hw])
            if raw_lanes and hw not in ("footway", "path", "steps", "cycleway", "pedestrian"):
                width = max(width, min(18.0, raw_lanes * 3.3 + 1.0))
            surface = tags.get("surface") or ("paving_stones" if hw == "pedestrian" else "asphalt")
            roads_enu.append(
                {
                    "id": f"hw{wid}",
                    "pts": pts,
                    "kind": hw,
                    "w": round(width, 2),
                    "surf": surface,
                    "lanes": int(raw_lanes) if raw_lanes else 0,
                    "cx": round(cx, 2),
                    "cz": round(cz, 2),
                    **({"name": tags["name"]} if tags.get("name") else {}),
                }
            )
            if hw in ("trunk", "primary", "secondary", "tertiary", "pedestrian"):
                avenidas_geo.append(
                    {
                        "type": "Feature",
                        "geometry": {"type": "LineString", "coordinates": [[round(c[0], 7), round(c[1], 7)] for c in coords_ll]},
                        "properties": {"id": f"hw{wid}", "name": tags.get("name", ""), "highway": hw, "surface": surface},
                    }
                )
            continue

        # Árboles en fila
        if tags.get("natural") == "tree_row":
            for lon, lat in coords_ll:
                x, z = ll_to_enu(lon, lat)
                trees_enu.append([round(x, 2), round(z, 2), 6.5])
            continue

        # Parques / plazas / áreas verdes
        if is_closed and (
            tags.get("leisure") in ("park", "garden", "pitch", "playground", "common")
            or tags.get("landuse") in ("grass", "recreation_ground", "village_green", "forest")
            or tags.get("natural") in ("wood", "scrub", "grassland")
        ):
            pts = [[round(x, 2), round(z, 2)] for lon, lat in coords_ll[:-1] for x, z in [ll_to_enu(lon, lat)]]
            if len(pts) >= 3:
                cx = sum(p[0] for p in pts) / len(pts)
                cz = sum(p[1] for p in pts) / len(pts)
                parks_enu.append(
                    {
                        "id": f"pk{wid}",
                        "pts": pts,
                        "kind": tags.get("leisure") or tags.get("landuse") or tags.get("natural") or "park",
                        "cx": round(cx, 2),
                        "cz": round(cz, 2),
                        **({"name": tags["name"]} if tags.get("name") else {}),
                    }
                )
            continue

        # Agua / Bahía / Arroyos
        if tags.get("natural") == "water" or tags.get("waterway"):
            if is_closed:
                pts = [[round(x, 2), round(z, 2)] for lon, lat in coords_ll[:-1] for x, z in [ll_to_enu(lon, lat)]]
                if len(pts) >= 3:
                    cx = sum(p[0] for p in pts) / len(pts)
                    cz = sum(p[1] for p in pts) / len(pts)
                    water_enu.append({"id": f"wt{wid}", "pts": pts, "cx": round(cx, 2), "cz": round(cz, 2), **({"name": tags["name"]} if tags.get("name") else {})})
                arroyos_geo.append(
                    {
                        "type": "Feature",
                        "geometry": {"type": "Polygon", "coordinates": [[[round(c[0], 7), round(c[1], 7)] for c in coords_ll]]},
                        "properties": {"id": f"wt{wid}", "name": tags.get("name", "Agua")},
                    }
                )
            else:
                arroyos_geo.append(
                    {
                        "type": "Feature",
                        "geometry": {"type": "LineString", "coordinates": [[round(c[0], 7), round(c[1], 7)] for c in coords_ll]},
                        "properties": {"id": f"wt{wid}", "name": tags.get("name", tags.get("waterway", "Cauce"))},
                    }
                )

    # También multipolígonos de parques y agua (p. ej. Plaza Uruguaya / Bahía de Asunción)
    for rid, rel in relations.items():
        tags = rel["tags"]
        if tags.get("type") != "multipolygon":
            continue
        is_park = tags.get("leisure") in ("park", "garden", "common") or tags.get("landuse") in ("grass", "recreation_ground", "forest")
        is_water = tags.get("natural") == "water" or tags.get("waterway") == "riverbank"
        if not (is_park or is_water):
            continue
        outer_ids = [ref for mtype, ref, role in rel["members"] if mtype == "way" and role in ("outer", "")]
        for r_i, ring in enumerate(stitch_rings(outer_ids, ways, nodes)):
            pts = [[round(x, 2), round(z, 2)] for lon, lat in ring[:-1] for x, z in [ll_to_enu(lon, lat)]]
            if len(pts) < 3:
                continue
            cx = sum(p[0] for p in pts) / len(pts)
            cz = sum(p[1] for p in pts) / len(pts)
            if is_park:
                parks_enu.append({"id": f"prk{rid}_{r_i}", "pts": pts, "kind": "park", "cx": round(cx, 2), "cz": round(cz, 2), **({"name": tags["name"]} if tags.get("name") else {})})
            elif is_water:
                water_enu.append({"id": f"wtr{rid}_{r_i}", "pts": pts, "cx": round(cx, 2), "cz": round(cz, 2), **({"name": tags["name"]} if tags.get("name") else {})})

    # Nodos: árboles, semáforos, cruces, luminarias, bancos, POIs
    for nid, tags in node_tags.items():
        lon, lat = nodes[nid]
        if not (bbox[0] <= lon <= bbox[2] and bbox[1] <= lat <= bbox[3]):
            continue
        x, z = ll_to_enu(lon, lat)
        if tags.get("natural") == "tree":
            th = parse_height(tags.get("height")) or 6.5
            trees_enu.append([round(x, 2), round(z, 2), round(th, 1)])
        elif tags.get("highway") == "traffic_signals":
            signals_enu.append([round(x, 2), round(z, 2)])
        elif tags.get("highway") == "crossing":
            crossings_enu.append([round(x, 2), round(z, 2)])
        elif tags.get("highway") == "street_lamp":
            lamps_enu.append([round(x, 2), round(z, 2)])
        elif tags.get("amenity") == "bench":
            benches_enu.append([round(x, 2), round(z, 2)])
        if tags.get("name") and (tags.get("historic") or tags.get("tourism") or tags.get("amenity") in ("theatre", "townhall", "museum", "place_of_worship", "cafe", "restaurant", "bank")):
            pois_enu.append(
                {
                    "id": f"n{nid}",
                    "name": tags["name"],
                    "kind": tags.get("historic") or tags.get("tourism") or tags.get("amenity"),
                    "x": round(x, 2),
                    "z": round(z, 2),
                }
            )

    print(
        f"  [CONTEXT] roads={len(roads_enu)} parks={len(parks_enu)} water={len(water_enu)} trees={len(trees_enu)} signals={len(signals_enu)} crossings={len(crossings_enu)} lamps={len(lamps_enu)} pois={len(pois_enu)}",
        flush=True,
    )

    # 6) Fotostopps reales (Panoramax + Wikimedia Commons)
    photostops: list[dict] = []
    if not args.sin_fotos:
        photostops.extend(fetch_wikimedia_stops(bbox, max_stops=24))
        photostops.extend(fetch_panoramax_stops(bbox, max_stops=22))
    (tour_dir / "photostops.json").write_text(json.dumps({"stops": photostops}, ensure_ascii=False), encoding="utf-8")

    # 7) Lotes catastrales municipales en ENU (para líneas de propiedad en veredas/manzanas)
    lots_enu: list[dict] = []
    for i, feat in enumerate(muni.get("lotes", [])):
        geom = feat.get("geometry") or {}
        if geom.get("type") != "Polygon":
            continue
        outer = geom["coordinates"][0]
        pts = [[round(x, 2), round(z, 2)] for lon, lat in outer[:-1] for x, z in [ll_to_enu(lon, lat)]]
        if len(pts) < 3:
            continue
        cx = sum(p[0] for p in pts) / len(pts)
        cz = sum(p[1] for p in pts) / len(pts)
        lots_enu.append({"pts": pts, "cx": round(cx, 2), "cz": round(cz, 2)})

    # 8) Particionar en tiles de 250×250 m
    tile_buckets: dict[tuple[int, int], dict] = {}

    def bucket(tx: int, tz: int) -> dict:
        key = (tx, tz)
        if key not in tile_buckets:
            tile_buckets[key] = {
                "tx": tx,
                "tz": tz,
                "buildings": [],
                "roads": [],
                "parks": [],
                "water": [],
                "trees": [],
                "signals": [],
                "crossings": [],
                "lamps": [],
                "benches": [],
                "lots": [],
                "pois": [],
            }
        return tile_buckets[key]

    for b in buildings_enu:
        tx, tz = tile_key(b["cx"], b["cz"])
        bucket(tx, tz)["buildings"].append(b)
    for r in roads_enu:
        tx, tz = tile_key(r["cx"], r["cz"])
        bucket(tx, tz)["roads"].append(r)
    for pk in parks_enu:
        tx, tz = tile_key(pk["cx"], pk["cz"])
        bucket(tx, tz)["parks"].append(pk)
    for wt in water_enu:
        tx, tz = tile_key(wt["cx"], wt["cz"])
        bucket(tx, tz)["water"].append(wt)
    for tr in trees_enu:
        tx, tz = tile_key(tr[0], tr[1])
        bucket(tx, tz)["trees"].append(tr)
    for sg in signals_enu:
        tx, tz = tile_key(sg[0], sg[1])
        bucket(tx, tz)["signals"].append(sg)
    for cr in crossings_enu:
        tx, tz = tile_key(cr[0], cr[1])
        bucket(tx, tz)["crossings"].append(cr)
    for lm in lamps_enu:
        tx, tz = tile_key(lm[0], lm[1])
        bucket(tx, tz)["lamps"].append(lm)
    for bn in benches_enu:
        tx, tz = tile_key(bn[0], bn[1])
        bucket(tx, tz)["benches"].append(bn)
    for lt in lots_enu:
        tx, tz = tile_key(lt["cx"], lt["cz"])
        bucket(tx, tz)["lots"].append(lt["pts"])
    for poi in pois_enu:
        tx, tz = tile_key(poi["x"], poi["z"])
        bucket(tx, tz)["pois"].append(poi)

    tile_entries: list[dict] = []
    for (tx, tz), data in sorted(tile_buckets.items()):
        tname = f"{tx}_{tz}.json"
        (tiles_dir / tname).write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tile_entries.append(
            {
                "key": f"{tx}_{tz}",
                "tx": tx,
                "tz": tz,
                "file": f"tour/tiles/{tname}",
                "buildings": len(data["buildings"]),
                "roads": len(data["roads"]),
                "trees": len(data["trees"]),
            }
        )

    # Preparar landmarks con ENU
    landmarks_out = []
    for lm in LANDMARKS:
        lx, lz = ll_to_enu(lm["lon"], lm["lat"])
        ly = sample_dem_rel(dem, lx, lz)
        landmarks_out.append({**lm, "x": round(lx, 2), "z": round(lz, 2), "y": round(ly, 2)})

    # Bounds del mundo en ENU
    bx0, bz0 = ll_to_enu(bbox[0], bbox[3])
    bx1, bz1 = ll_to_enu(bbox[2], bbox[1])

    tour_manifest = {
        "version": 1,
        "name": "Centro / Catedral + Costanera",
        "city": "Asunción, Paraguay",
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "origin": {"lat": ORIGIN_LAT, "lon": ORIGIN_LON, "mPerDegLat": M_PER_DEG_LAT, "mPerDegLon": round(M_PER_DEG_LON, 4)},
        "bbox": list(bbox),
        "boundsEnu": {"xMin": round(bx0, 1), "xMax": round(bx1, 1), "zMin": round(bz0, 1), "zMax": round(bz1, 1)},
        "tileSize": TILE_SIZE,
        "tiles": tile_entries,
        "terrain": {"file": "tour/terrain_dem.json", "baseElevM": dem["baseElevM"], "maxRelM": dem["maxRelM"], "n": dem["n"]},
        "photostopsFile": "tour/photostops.json",
        "landmarks": landmarks_out,
        "stats": {
            "buildings": len(buildings_enu),
            "heightMeasured": height_stats["measured"],
            "heightLevels": height_stats["levels"],
            "heightEstimated": height_stats["estimated"],
            "roads": len(roads_enu),
            "parks": len(parks_enu),
            "water": len(water_enu),
            "trees": len(trees_enu),
            "signals": len(signals_enu),
            "crossings": len(crossings_enu),
            "lamps": len(lamps_enu),
            "lots": len(lots_enu),
            "pois": len(pois_enu),
            "photostops": len(photostops),
            "tiles": len(tile_entries),
        },
        "sources": [
            {"id": "osm", "name": "OpenStreetMap v0.6 API", "license": "ODbL"},
            {"id": "muni", "name": "Municipalidad de Asunción · MAPA-EN-CAPAS (Feb 2026, EPSG:32721)", "license": "Datos Abiertos Municipales"},
            {"id": "dem", "name": "AWS Open Data Terrarium DEM (zoom 15)", "license": "Open Data"},
            {"id": "panoramax", "name": "Panoramax (panoramax.openstreetmap.fr)", "license": "CC BY-SA 4.0"},
            {"id": "wikimedia", "name": "Wikimedia Commons Geosearch", "license": "CC BY-SA / Public Domain"},
        ],
    }
    (tour_dir / "manifest.json").write_text(json.dumps(tour_manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # 9) Guardar GeoJSONs reales en data/gis/asuncion/ y actualizar manifest.json (append-only runs[])
    def write_fc(fname: str, feats: list[dict]) -> str:
        p = out_dir / fname
        p.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False), encoding="utf-8")
        return sha256_file(p)

    checksums = {
        "barrios.geojson": write_fc("barrios.geojson", muni.get("barrios", [])),
        "manzanas.geojson": write_fc("manzanas.geojson", muni.get("manzanas", [])),
        "avenidas.geojson": write_fc("avenidas.geojson", avenidas_geo),
        "arroyos.geojson": write_fc("arroyos.geojson", arroyos_geo),
        "buildings.geojson": write_fc("buildings.geojson", buildings_geo),
        "lotes.geojson": write_fc("lotes.geojson", muni.get("lotes", [])),
        "zonas.geojson": write_fc("zonas.geojson", muni.get("zonas", [])),
    }

    manifest_path = out_dir / "manifest.json"
    runs: list[dict] = []
    if manifest_path.exists():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(old.get("runs"), list):
                runs = old["runs"]
        except json.JSONDecodeError:
            runs = []

    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    runs.append(
        {
            "timestamp": now_iso,
            "modo": "real_centro_costanera",
            "bbox": list(bbox),
            "sources": [s["name"] for s in tour_manifest["sources"]],
            "counts": {
                "barrios": len(muni.get("barrios", [])),
                "manzanas": len(muni.get("manzanas", [])),
                "avenidas": len(avenidas_geo),
                "arroyos": len(arroyos_geo),
                "buildings": len(buildings_geo),
                "lotes": len(muni.get("lotes", [])),
                "trees": len(trees_enu),
                "photostops": len(photostops),
            },
            "checksums": checksums,
        }
    )

    gis_manifest = {
        "version": 1,
        "updatedAt": now_iso,
        "bbox": list(bbox),
        "lidarPublico": False,
        "lidarMensaje": (
            "No hay LiDAR aéreo público para Asunción hoy. "
            "Este paquete usa OSM v0.6 + Catastro Municipal 2026 (EPSG:32721) + AWS Terrarium DEM."
        ),
        "pmtiles": None,
        "layers": [
            {"id": "barrios", "file": "barrios.geojson", "format": "geojson", "source": "Municipalidad de Asunción 2026", "license": "Datos Abiertos"},
            {"id": "manzanas", "file": "manzanas.geojson", "format": "geojson", "source": "Municipalidad de Asunción 2026", "license": "Datos Abiertos"},
            {"id": "lotes", "file": "lotes.geojson", "format": "geojson", "source": "Municipalidad de Asunción 2026", "license": "Datos Abiertos"},
            {"id": "avenidas", "file": "avenidas.geojson", "format": "geojson", "source": "OpenStreetMap", "license": "ODbL"},
            {"id": "arroyos", "file": "arroyos.geojson", "format": "geojson", "source": "OpenStreetMap", "license": "ODbL"},
            {"id": "buildings", "file": "buildings.geojson", "format": "geojson", "source": "OpenStreetMap", "license": "ODbL"},
        ],
        "runs": runs,
    }
    manifest_path.write_text(json.dumps(gis_manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"=== LISTO: {len(tile_entries)} tiles en {tour_dir} ===", flush=True)


if __name__ == "__main__":
    main()
