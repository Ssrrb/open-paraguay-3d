#!/usr/bin/env python3
"""Construye la base urbana $0 de Asunción (GeoJSON + opcional PMTiles) con trazabilidad append-only."""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

MAPA_BASE = "https://www.asuncion.gov.py/arcgis/rest/services/Mapas/Mapa_Base/MapServer"
MUNICIPAL_LAYERS = {
    "barrios": (32, "Municipalidad de Asunción · Mapa_Base (Barrios)"),
    "manzanas": (21, "Municipalidad de Asunción · Mapa_Base (Manzanas)"),
    "avenidas": (19, "Municipalidad de Asunción · Mapa_Base (Avenidas Principales)"),
    "arroyos": (20, "Municipalidad de Asunción · Mapa_Base (Cauces Hídricos)"),
    "limite": (33, "Municipalidad de Asunción · Mapa_Base (Límite Municipal)"),
}
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
DEFAULT_BBOX = (-57.67, -25.33, -57.54, -25.24)  # minLon, minLat, maxLon, maxLat
LIDAR_MSG = (
    "No hay LiDAR aéreo público disponible para Asunción hoy. "
    "Los DEM de 0,25 m se generan a partir de vuelos propios (.las/.laz) con lidar_pipeline.py."
)


def fail(msg: str, code: int = 1) -> None:
    print(f"FALLO: {msg}", file=sys.stderr)
    raise SystemExit(code)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_bbox(raw: str) -> tuple[float, float, float, float]:
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 4:
        fail("bbox inválido; usá minLon,minLat,maxLon,maxLat")
    try:
        min_lon, min_lat, max_lon, max_lat = (float(p) for p in parts)
    except ValueError:
        fail("bbox inválido; las coordenadas deben ser numéricas")
    if not (min_lon < max_lon and min_lat < max_lat):
        fail("bbox inválido; min debe ser menor que max")
    return (min_lon, min_lat, max_lon, max_lat)


def fetch_json(url: str, data: bytes | None = None, timeout: int = 45, headers: dict[str, str] | None = None) -> dict:
    req_headers = {"User-Agent": "CtrlAgent-AsuncionGIS/1.0 (+https://ctrlmas.com)"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=data, headers=req_headers)
    last_err: Exception | None = None
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            last_err = exc
            if attempt == 0:
                time.sleep(1.5)
    raise RuntimeError(f"Error consultando {url}: {last_err}")


def esri_geometry_to_geojson(geom: dict | None) -> dict | None:
    if not isinstance(geom, dict):
        return None
    if "rings" in geom and isinstance(geom["rings"], list) and geom["rings"]:
        rings = geom["rings"]
        if len(rings) == 1:
            return {"type": "Polygon", "coordinates": rings}
        return {"type": "MultiPolygon", "coordinates": [[r] for r in rings]}
    if "paths" in geom and isinstance(geom["paths"], list) and geom["paths"]:
        paths = geom["paths"]
        if len(paths) == 1:
            return {"type": "LineString", "coordinates": paths[0]}
        return {"type": "MultiLineString", "coordinates": paths}
    if "x" in geom and "y" in geom:
        return {"type": "Point", "coordinates": [geom["x"], geom["y"]]}
    return None


def fetch_municipal_layer(layer_id: int, page_size: int = 1000) -> dict:
    features: list[dict] = []
    # ArcGIS Server 10.x on asuncion.gov.py supports f=json (EsriJSON), not f=geojson.
    params = urllib.parse.urlencode(
        {
            "where": "1=1",
            "returnGeometry": "true",
            "outFields": "*",
            "outSR": "4326",
            "f": "json",
            "resultRecordCount": str(page_size),
        }
    )
    url = f"{MAPA_BASE}/{layer_id}/query?{params}"
    payload = fetch_json(url, timeout=60)
    batch = payload.get("features")
    if not isinstance(batch, list):
        return {"type": "FeatureCollection", "features": []}
    for feat in batch:
        if not isinstance(feat, dict):
            continue
        geom = feat.get("geometry")
        gj_geom = geom if (isinstance(geom, dict) and "type" in geom and "coordinates" in geom) else esri_geometry_to_geojson(geom)
        if gj_geom is None:
            continue
        props = feat.get("properties") if isinstance(feat.get("properties"), dict) else (feat.get("attributes") or {})
        features.append({"type": "Feature", "geometry": gj_geom, "properties": props})
    return {"type": "FeatureCollection", "features": features}


def parse_height(tags: dict) -> tuple[float, str]:
    raw_h = tags.get("height")
    if isinstance(raw_h, str):
        clean = raw_h.lower().replace("m", "").replace(",", ".").strip()
        try:
            val = float(clean)
            if val > 0 and math.isfinite(val):
                return (round(val, 2), "measured")
        except ValueError:
            pass
    raw_lv = tags.get("building:levels")
    if isinstance(raw_lv, str):
        try:
            levels = float(raw_lv.replace(",", ".").strip())
            if levels > 0 and math.isfinite(levels):
                return (round(max(4.0, levels * 3.2), 2), "levels")
        except ValueError:
            pass
    return (6.4, "estimated")


def fetch_osm_buildings(bbox: tuple[float, float, float, float]) -> dict:
    min_lon, min_lat, max_lon, max_lat = bbox
    query = (
        f"[out:json][timeout:60];"
        f'(way["building"]({min_lat},{min_lon},{max_lat},{max_lon}););'
        f"out body geom;"
    )
    payload = fetch_json(
        OVERPASS_URL,
        data=urllib.parse.urlencode({"data": query}).encode("utf-8"),
        timeout=90,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    features: list[dict] = []
    for el in payload.get("elements", []):
        geom = el.get("geometry")
        if not isinstance(geom, list) or len(geom) < 3:
            continue
        ring = [[round(pt["lon"], 7), round(pt["lat"], 7)] for pt in geom if "lon" in pt and "lat" in pt]
        if len(ring) < 3:
            continue
        if ring[0] != ring[-1]:
            ring.append(ring[0])
        if len(ring) < 4:
            continue
        tags = el.get("tags") or {}
        height, height_source = parse_height(tags)
        features.append(
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": [ring]},
                "properties": {
                    "osm_id": el.get("id"),
                    "name": tags.get("name") or "",
                    "building": tags.get("building") or "yes",
                    "levels": tags.get("building:levels") or None,
                    "height": height,
                    "height_source": height_source,
                },
            }
        )
    return {"type": "FeatureCollection", "features": features}


def fetch_overture_buildings(bbox: tuple[float, float, float, float], out_file: Path) -> dict | None:
    duck = shutil.which("duckdb")
    if not duck:
        return None
    min_lon, min_lat, max_lon, max_lat = bbox
    sql = f"""
    INSTALL spatial; LOAD spatial;
    INSTALL httpfs; LOAD httpfs;
    SET s3_region='us-west-2';
    COPY (
      SELECT
        id,
        COALESCE(names.primary, '') AS name,
        COALESCE(height, CASE WHEN num_floors IS NOT NULL THEN GREATEST(4.0, num_floors * 3.2) ELSE 6.4 END) AS height,
        CASE
          WHEN height IS NOT NULL THEN 'measured'
          WHEN num_floors IS NOT NULL THEN 'levels'
          ELSE 'estimated'
        END AS height_source,
        geometry
      FROM read_parquet('s3://overturemaps-us-west-2/release/*/theme=buildings/type=building/*', filename=true, hive_partitioning=1)
      WHERE bbox.xmin >= {min_lon} AND bbox.xmax <= {max_lon}
        AND bbox.ymin >= {min_lat} AND bbox.ymax <= {max_lat}
    ) TO '{out_file}' WITH (FORMAT GDAL, DRIVER 'GeoJSON');
    """
    proc = subprocess.run([duck, "-c", sql], capture_output=True, text=True, timeout=180)
    if proc.returncode != 0 or not out_file.exists():
        return None
    return json.loads(out_file.read_text(encoding="utf-8"))


def rect(lon0: float, lat0: float, w: float, h: float) -> list[list[list[float]]]:
    r = [
        [round(lon0, 7), round(lat0, 7)],
        [round(lon0 + w, 7), round(lat0, 7)],
        [round(lon0 + w, 7), round(lat0 + h, 7)],
        [round(lon0, 7), round(lat0 + h, 7)],
        [round(lon0, 7), round(lat0, 7)],
    ]
    return [r]


def build_synthetic_fixtures(bbox: tuple[float, float, float, float]) -> dict[str, dict]:
    barrios = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": rect(-57.588, -25.302, 0.018, 0.018)},
                "properties": {"BARRIO": "Villa Morra", "NOMBRE": "Villa Morra", "DISTRITO": "Asunción"},
            },
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": rect(-57.646, -25.292, 0.022, 0.016)},
                "properties": {"BARRIO": "La Encarnación", "NOMBRE": "Centro / La Encarnación", "DISTRITO": "Asunción"},
            },
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": rect(-57.618, -25.296, 0.022, 0.018)},
                "properties": {"BARRIO": "Mburicaó", "NOMBRE": "Mburicaó", "DISTRITO": "Asunción"},
            },
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": rect(-57.570, -25.296, 0.020, 0.018)},
                "properties": {"BARRIO": "Recoleta", "NOMBRE": "Recoleta", "DISTRITO": "Asunción"},
            },
        ],
    }

    manzanas_features = []
    idx = 1
    for gx in range(5):
        for gy in range(4):
            lon0 = -57.586 + gx * 0.0028
            lat0 = -25.298 + gy * 0.0024
            manzanas_features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "Polygon", "coordinates": rect(lon0, lat0, 0.0021, 0.0017)},
                    "properties": {
                        "id": f"mz-vm-{idx:03d}",
                        "MANZANA": f"VM-{idx:03d}",
                        "BARRIO": "Villa Morra",
                        "CATASTRO": f"14-{100 + idx}-01",
                    },
                }
            )
            idx += 1
    # Centro manzanas
    for gx in range(4):
        for gy in range(3):
            lon0 = -57.640 + gx * 0.0026
            lat0 = -25.286 + gy * 0.0022
            manzanas_features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "Polygon", "coordinates": rect(lon0, lat0, 0.0020, 0.0016)},
                    "properties": {
                        "id": f"mz-ce-{idx:03d}",
                        "MANZANA": f"CE-{idx:03d}",
                        "BARRIO": "Centro / La Encarnación",
                        "CATASTRO": f"11-{200 + idx}-01",
                    },
                }
            )
            idx += 1
    manzanas = {"type": "FeatureCollection", "features": manzanas_features}

    buildings_features = []
    b_idx = 1
    for mf in manzanas_features[:20]:
        ring = mf["geometry"]["coordinates"][0]
        lon0, lat0 = ring[0]
        w = ring[2][0] - lon0
        h = ring[2][1] - lat0
        for sx, sy, height, src in [
            (0.12, 0.14, 18.0 if b_idx % 5 == 0 else 9.6, "levels" if b_idx % 2 == 0 else "measured"),
            (0.55, 0.18, 6.4, "estimated"),
            (0.20, 0.56, 12.8 if b_idx % 3 == 0 else 7.2, "levels"),
            (0.60, 0.58, 28.0 if b_idx % 7 == 0 else 10.5, "measured"),
        ]:
            buildings_features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "Polygon", "coordinates": rect(lon0 + w * sx, lat0 + h * sy, w * 0.28, h * 0.26)},
                    "properties": {
                        "id": f"bldg-{b_idx:04d}",
                        "name": f"Edificio {b_idx}" if height >= 16 else "",
                        "building": "commercial" if height >= 16 else "residential",
                        "height": height,
                        "height_source": src,
                    },
                }
            )
            b_idx += 1
    buildings = {"type": "FeatureCollection", "features": buildings_features}

    avenidas = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-57.646, -25.284], [-57.620, -25.287], [-57.590, -25.291], [-57.560, -25.293]],
                },
                "properties": {"NOMBRE": "Av. Mariscal López"},
            },
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-57.638, -25.276], [-57.610, -25.281], [-57.584, -25.286], [-57.555, -25.289]],
                },
                "properties": {"NOMBRE": "Av. España"},
            },
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-57.580, -25.274], [-57.580, -25.308]],
                },
                "properties": {"NOMBRE": "Av. San Martín"},
            },
        ],
    }

    arroyos = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [
                        [-57.592, -25.318],
                        [-57.596, -25.305],
                        [-57.601, -25.294],
                        [-57.605, -25.283],
                        [-57.612, -25.271],
                    ],
                },
                "properties": {"NOMBRE": "Arroyo Mburicaó", "TIPO": "cauce"},
            },
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-57.644, -25.312], [-57.639, -25.296], [-57.632, -25.282]],
                },
                "properties": {"NOMBRE": "Arroyo Jaén", "TIPO": "cauce"},
            },
        ],
    }

    min_lon, min_lat, max_lon, max_lat = bbox
    limite = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": rect(min_lon, min_lat, max_lon - min_lon, max_lat - min_lat)},
                "properties": {"NOMBRE": "Asunción (seed sintético)"},
            }
        ],
    }

    return {
        "barrios": barrios,
        "manzanas": manzanas,
        "avenidas": avenidas,
        "arroyos": arroyos,
        "limite": limite,
        "buildings": buildings,
    }


def maybe_compile_pmtiles(out_dir: Path, geojson_files: list[Path]) -> str | None:
    tippecanoe = shutil.which("tippecanoe")
    if not tippecanoe or not geojson_files:
        return None
    target = out_dir / "asuncion.pmtiles"
    cmd = [tippecanoe, "-o", str(target), "--force", "-zg", "--drop-densest-as-needed"]
    for gf in geojson_files:
        cmd.extend(["-L", f"{gf.stem}:{gf}"])
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if proc.returncode == 0 and target.exists():
        return target.name
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description="Construir base GIS $0 de Asunción")
    parser.add_argument("--salida", default="data/gis/asuncion", help="Carpeta de salida")
    parser.add_argument("--bbox", default=",".join(str(v) for v in DEFAULT_BBOX), help="minLon,minLat,maxLon,maxLat")
    parser.add_argument("--overture", action="store_true", help="Intentar descargar edificios desde Overture Maps (DuckDB)")
    parser.add_argument("--input-zip", default="", help="Zip local con capas GeoJSON (fallback offline)")
    parser.add_argument("--falso", action="store_true", help="Generar fixture sintético determinista (sin red)")
    args = parser.parse_args()

    bbox = parse_bbox(args.bbox)
    out_dir = Path(args.salida).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    datasets: dict[str, dict] = {}
    sources: list[str] = []
    modo = "online"

    if args.falso:
        modo = "falso"
        datasets = build_synthetic_fixtures(bbox)
        sources = ["fixture://asuncion-sintetico-v1"]
    elif args.input_zip:
        modo = "zip"
        zpath = Path(args.input_zip).resolve()
        if not zpath.exists():
            fail(f"No existe --input-zip: {zpath}")
        with zipfile.ZipFile(zpath, "r") as zf:
            for member in zf.namelist():
                if not member.lower().endswith(".geojson"):
                    continue
                stem = Path(member).stem.lower()
                if stem in {"barrios", "manzanas", "avenidas", "arroyos", "limite", "buildings"}:
                    datasets[stem] = json.loads(zf.read(member).decode("utf-8"))
        sources = [f"file://{zpath.name}"]
    else:
        for name, (layer_id, label) in MUNICIPAL_LAYERS.items():
            try:
                datasets[name] = fetch_municipal_layer(layer_id)
                sources.append(f"{MAPA_BASE}/{layer_id} ({label})")
            except Exception as exc:
                print(f"AVISO: no se pudo bajar {name}: {exc}", file=sys.stderr)
        if args.overture:
            tmp_bldg = out_dir / "buildings.overture.geojson"
            ov = fetch_overture_buildings(bbox, tmp_bldg)
            if ov:
                datasets["buildings"] = ov
                sources.append("s3://overturemaps-us-west-2 (Overture Buildings · CDLA-Permissive-2.0)")
                tmp_bldg.unlink(missing_ok=True)
        if "buildings" not in datasets:
            try:
                datasets["buildings"] = fetch_osm_buildings(bbox)
                sources.append(f"{OVERPASS_URL} (OpenStreetMap Contributors · ODbL)")
            except Exception as exc:
                print(f"AVISO: no se pudo bajar buildings OSM: {exc}", file=sys.stderr)
        if not datasets:
            fail("No se pudo descargar ninguna capa. Probá --falso o --input-zip.")

    written: list[Path] = []
    counts: dict[str, int] = {}
    checksums: dict[str, str] = {}
    layers_meta: list[dict] = []

    for name, fc in sorted(datasets.items()):
        dest = out_dir / f"{name}.geojson"
        dest.write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
        written.append(dest)
        counts[name] = len(fc.get("features", []))
        checksums[dest.name] = sha256_file(dest)
        license_str = "Sintético (solo pruebas)" if args.falso else (
            "ODbL / CDLA-Permissive-2.0" if name == "buildings" else "Datos públicos municipales"
        )
        source_str = "fixture" if args.falso else (
            "OSM Overpass / Overture" if name == "buildings" else "Municipalidad de Asunción Mapa_Base"
        )
        layers_meta.append(
            {
                "id": name,
                "file": dest.name,
                "format": "geojson",
                "source": source_str,
                "license": license_str,
            }
        )

    pmtiles_name = None if args.falso else maybe_compile_pmtiles(
        out_dir,
        [out_dir / f"{k}.geojson" for k in ("buildings", "manzanas", "barrios", "arroyos") if (out_dir / f"{k}.geojson").exists()],
    )
    if pmtiles_name:
        checksums[pmtiles_name] = sha256_file(out_dir / pmtiles_name)

    manifest_path = out_dir / "manifest.json"
    existing_runs: list[dict] = []
    if manifest_path.exists():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(old.get("runs"), list):
                existing_runs = old["runs"]
        except Exception:
            existing_runs = []

    now = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    existing_runs.append(
        {
            "timestamp": now,
            "modo": modo,
            "bbox": list(bbox),
            "sources": sources,
            "counts": counts,
            "checksums": checksums,
        }
    )

    manifest = {
        "version": 1,
        "updatedAt": now,
        "bbox": list(bbox),
        "lidarPublico": False,
        "lidarMensaje": LIDAR_MSG,
        "pmtiles": pmtiles_name,
        "layers": layers_meta,
        "runs": existing_runs,
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({"ok": True, "salida": str(out_dir), "modo": modo, "counts": counts, "pmtiles": pmtiles_name, "runs": len(existing_runs)}))


if __name__ == "__main__":
    main()
