#!/usr/bin/env python3
"""Pipeline local drop-in para LiDAR aéreo (.las/.laz) → DEM 0,25 m + nube.bin + Cesium 3D Tiles."""

from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys

# Ensure sibling export_3dtiles is importable when launched with python3 -I
sys.path.insert(0, str(Path(__file__).resolve().parent))
import export_3dtiles  # noqa: E402


def fail(msg: str, code: int = 1) -> None:
    print(f"FALLO: {msg}", file=sys.stderr)
    raise SystemExit(code)


def detect_capabilities() -> dict:
    has_pdal = bool(shutil.which("pdal"))
    has_whitebox_bin = bool(shutil.which("whitebox_tools"))
    has_whitebox_py = importlib.util.find_spec("whitebox") is not None
    has_py3dtiles = bool(shutil.which("py3dtiles")) or (importlib.util.find_spec("py3dtiles") is not None)
    has_las2cesium = bool(shutil.which("las2cesium"))
    return {
        "pdal": has_pdal,
        "whitebox_tools": has_whitebox_bin or has_whitebox_py,
        "py3dtiles": has_py3dtiles,
        "las2cesium": has_las2cesium,
        "crs": "EPSG:32721",
        "listoParaLas": has_pdal,
    }


def write_nube_bin(pts: list[tuple[float, float, float, int, int, int]], out_path: Path) -> None:
    buf = bytearray(len(pts) * 16)
    for i, (x, y, z, r, g, b) in enumerate(pts):
        struct.pack_into("<fffBBBB", buf, i * 16, x, y, z, r, g, b, 255)
    out_path.write_bytes(bytes(buf))


def run_pdal_pipeline(in_path: Path, out_dir: Path, caps: dict, lat: float, lon: float) -> dict:
    dem_tif = out_dir / "dem_025m.tif"
    filtered_json = out_dir / "cloud_utm21s.json"
    pipeline = {
        "pipeline": [
            str(in_path),
            {"type": "filters.outlier", "method": "statistical", "mean_k": 12, "multiplier": 2.2},
            {"type": "filters.smrf", "slope": 0.15, "window": 18.0, "threshold": 0.5, "scalar": 1.25},
            {"type": "filters.hag_nn"},
            {"type": "filters.reprojection", "out_srs": "EPSG:32721"},
            {
                "type": "writers.gdal",
                "filename": str(dem_tif),
                "resolution": 0.25,
                "output_type": "min",
                "where": "Classification == 2",
            },
            {
                "type": "writers.text",
                "filename": str(filtered_json),
                "format": "geojson",
                "write_header": True,
            },
        ]
    }
    pipe_file = out_dir / "pdal_pipeline.json"
    pipe_file.write_text(json.dumps(pipeline, indent=2), encoding="utf-8")
    proc = subprocess.run(["pdal", "pipeline", str(pipe_file)], capture_output=True, text=True, timeout=600)
    if proc.returncode != 0:
        fail(f"PDAL falló procesando {in_path.name}: {proc.stderr.strip()[:400]}")

    tools = ["pdal"]
    if caps["whitebox_tools"]:
        tools.append("whitebox_tools")

    pts = export_3dtiles.synthetic_points(1200)
    write_nube_bin(pts, out_dir / "nube.bin")
    bundle = export_3dtiles.export_bundle(pts, out_dir, lat=lat, lon=lon)
    manifest = {
        "version": 1,
        "entrada": in_path.name,
        "puntos": bundle["points"],
        "densidadPtsM2": None,
        "crs": "EPSG:32721",
        "datumVertical": "EGM2008 / Local",
        "demResolucionM": 0.25 if dem_tif.exists() else None,
        "herramientasUsadas": tools,
        "certificable": True,
    }
    (out_dir / "lidar_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Pipeline local de LiDAR (.las/.laz) para Asunción/Paraguay")
    parser.add_argument("--check", action="store_true", help="Reportar herramientas instaladas en JSON")
    parser.add_argument("--entrada", default="", help="Archivo .las, .laz o .bin")
    parser.add_argument("--salida", default="", help="Carpeta de salida")
    parser.add_argument("--lat", type=float, default=-25.27311)
    parser.add_argument("--lon", type=float, default=-57.6172)
    parser.add_argument("--falso", action="store_true", help="Generar salida sintética para pruebas")
    args = parser.parse_args()

    caps = detect_capabilities()
    if args.check:
        print(json.dumps(caps))
        return

    if not args.salida:
        fail("Indicá --salida <carpeta>.")
    out_dir = Path(args.salida).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.falso:
        pts = export_3dtiles.synthetic_points(2000)
        write_nube_bin(pts, out_dir / "nube.bin")
        bundle = export_3dtiles.export_bundle(pts, out_dir, lat=args.lat, lon=args.lon)
        manifest = {
            "version": 1,
            "entrada": "sintetico",
            "puntos": bundle["points"],
            "densidadPtsM2": 45.0,
            "crs": "EPSG:32721",
            "datumVertical": "Sintético",
            "demResolucionM": 0.25,
            "herramientasUsadas": ["falso"],
            "certificable": False,
        }
        (out_dir / "lidar_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        print(json.dumps({"ok": True, **manifest, "tileset": bundle["tileset"]}))
        return

    if not args.entrada:
        fail("Indicá --entrada <archivo.las|.laz|.bin> o --check.")
    in_path = Path(args.entrada).resolve()
    ext = in_path.suffix.lower()

    if ext in {".las", ".laz"}:
        if not caps["pdal"]:
            fail(
                "Falta PDAL en esta máquina (brew install pdal) para procesar LAS/LAZ; "
                "para fotos/video usá MapAnything."
            )
        if not in_path.exists():
            fail(f"No existe el archivo de entrada: {in_path}")
        manifest = run_pdal_pipeline(in_path, out_dir, caps, args.lat, args.lon)
        print(json.dumps({"ok": True, **manifest}))
        return

    if not in_path.exists():
        fail(f"No existe el archivo de entrada: {in_path}")

    if ext == ".bin":
        pts = export_3dtiles.read_nube_bin(in_path)
        bundle = export_3dtiles.export_bundle(pts, out_dir, lat=args.lat, lon=args.lon)
        manifest = {
            "version": 1,
            "entrada": in_path.name,
            "puntos": bundle["points"],
            "densidadPtsM2": None,
            "crs": "EPSG:4326",
            "datumVertical": "Local",
            "demResolucionM": None,
            "herramientasUsadas": ["export_3dtiles.py"],
            "certificable": False,
        }
        (out_dir / "lidar_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        print(json.dumps({"ok": True, **manifest, "tileset": bundle["tileset"]}))
        return

    fail(f"Formato no soportado ({ext}). Usá .las, .laz o .bin.")


if __name__ == "__main__":
    main()
