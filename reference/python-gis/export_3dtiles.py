#!/usr/bin/env python3
"""Exporta cualquier nube.bin (16 B/pt) o fixture --falso a un bundle Cesium 3D Tiles 1.1 (sin Ion)."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import struct
import sys

# WGS84 ellipsoid constants
WGS84_A = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)


def fail(msg: str, code: int = 1) -> None:
    print(f"FALLO: {msg}", file=sys.stderr)
    raise SystemExit(code)


def wgs84_to_ecef(lat_deg: float, lon_deg: float, alt_m: float) -> tuple[float, float, float]:
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    sin_lat = math.sin(lat)
    cos_lat = math.cos(lat)
    n = WGS84_A / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    x = (n + alt_m) * cos_lat * math.cos(lon)
    y = (n + alt_m) * cos_lat * math.sin(lon)
    z = (n * (1.0 - WGS84_E2) + alt_m) * sin_lat
    return (x, y, z)


def enu_transform(lat_deg: float, lon_deg: float, alt_m: float, yaw_deg: float = 0.0, scale: float = 1.0) -> list[float]:
    """Column-major 4x4 matrix from local ENU (x east, y north, z up) rotated by yaw_deg to WGS84 ECEF."""
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    sin_lat, cos_lat = math.sin(lat), math.cos(lat)
    sin_lon, cos_lon = math.sin(lon), math.cos(lon)

    # ENU basis vectors in ECEF
    east = (-sin_lon, cos_lon, 0.0)
    north = (-sin_lat * cos_lon, -sin_lat * sin_lon, cos_lat)
    up = (cos_lat * cos_lon, cos_lat * sin_lon, sin_lat)

    yaw = math.radians(yaw_deg)
    cy, sy = math.cos(yaw), math.sin(yaw)

    # Apply yaw around local +Z (up) and uniform scale
    rx = tuple(scale * (east[i] * cy - north[i] * sy) for i in range(3))
    ry = tuple(scale * (east[i] * sy + north[i] * cy) for i in range(3))
    rz = tuple(scale * up[i] for i in range(3))
    tx, ty, tz = wgs84_to_ecef(lat_deg, lon_deg, alt_m)

    # Column-major 4x4
    return [
        rx[0], rx[1], rx[2], 0.0,
        ry[0], ry[1], ry[2], 0.0,
        rz[0], rz[1], rz[2], 0.0,
        tx, ty, tz, 1.0,
    ]


def read_nube_bin(path: Path, max_points: int = 250_000) -> list[tuple[float, float, float, int, int, int]]:
    data = path.read_bytes()
    total = len(data) // 16
    if total == 0:
        fail(f"El archivo {path.name} no contiene puntos válidos (16 B/pt).")
    step = max(1, total // max_points)
    pts: list[tuple[float, float, float, int, int, int]] = []
    for i in range(0, total, step):
        x, y, z, r, g, b, _c = struct.unpack_from("<fffBBBB", data, i * 16)
        if math.isfinite(x) and math.isfinite(y) and math.isfinite(z):
            pts.append((x, y, z, r, g, b))
    if not pts:
        fail(f"Todos los puntos de {path.name} son inválidos (NaN/Inf).")
    return pts


def synthetic_points(count: int = 2400) -> list[tuple[float, float, float, int, int, int]]:
    pts: list[tuple[float, float, float, int, int, int]] = []
    side = max(10, int(math.sqrt(count)))
    for i in range(side):
        for j in range(side):
            x = (i / side - 0.5) * 20.0
            y = (j / side - 0.5) * 16.0
            z = 0.0 if (i % 5 and j % 5) else 3.2 * ((i + j) % 3) / 2.0
            r = int(120 + 80 * (i / side))
            g = int(130 + 70 * (j / side))
            b = int(140 + 40 * (1.0 - i / side))
            pts.append((x, y, z, r, g, b))
    return pts


def pad8(raw: bytes, fill: bytes = b" ") -> bytes:
    rem = len(raw) % 8
    return raw if rem == 0 else raw + fill * (8 - rem)


def write_pnts(pts: list[tuple[float, float, float, int, int, int]], out_path: Path) -> dict:
    n = len(pts)
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    zs = [p[2] for p in pts]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    min_z, max_z = min(zs), max(zs)

    pos_buf = bytearray(n * 12)
    rgb_buf = bytearray(n * 3)
    for i, (x, y, z, r, g, b) in enumerate(pts):
        struct.pack_into("<fff", pos_buf, i * 12, x, y, z)
        rgb_buf[i * 3] = r
        rgb_buf[i * 3 + 1] = g
        rgb_buf[i * 3 + 2] = b

    # 8-byte alignment for binary body
    pos_offset = 0
    pos_padded = pad8(bytes(pos_buf), b"\x00")
    rgb_offset = len(pos_padded)
    ft_bin = pad8(pos_padded + bytes(rgb_buf), b"\x00")

    ft_json_obj = {
        "POINTS_LENGTH": n,
        "POSITION": {"byteOffset": pos_offset},
        "RGB": {"byteOffset": rgb_offset},
    }
    ft_json = pad8(json.dumps(ft_json_obj, separators=(",", ":")).encode("utf-8"), b" ")

    header_len = 28
    byte_len = header_len + len(ft_json) + len(ft_bin)
    header = struct.pack(
        "<4sIIIIII",
        b"pnts",
        1,
        byte_len,
        len(ft_json),
        len(ft_bin),
        0,  # batchTableJSONByteLength
        0,  # batchTableBinaryByteLength
    )
    out_path.write_bytes(header + ft_json + ft_bin)
    return {
        "min": [min_x, min_y, min_z],
        "max": [max_x, max_y, max_z],
        "points": n,
        "bytes": byte_len,
    }


def export_bundle(
    pts: list[tuple[float, float, float, int, int, int]],
    out_dir: Path,
    lat: float,
    lon: float,
    alt_m: float = 0.0,
    yaw_deg: float = 0.0,
    scale: float = 1.0,
    tileset_name: str = "tileset.json",
    pnts_name: str = "points.pnts",
) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    pnts_path = out_dir / pnts_name
    stats = write_pnts(pts, pnts_path)

    min_x, min_y, min_z = stats["min"]
    max_x, max_y, max_z = stats["max"]
    cx = (min_x + max_x) / 2.0
    cy = (min_y + max_y) / 2.0
    cz = (min_z + max_z) / 2.0
    hx = max(0.5, (max_x - min_x) / 2.0)
    hy = max(0.5, (max_y - min_y) / 2.0)
    hz = max(0.5, (max_z - min_z) / 2.0)
    diag = math.hypot(hx * 2, hy * 2, hz * 2)

    tileset = {
        "asset": {"version": "1.1", "generator": "ctrl-agent/export_3dtiles.py"},
        "geometricError": round(max(1.0, diag * 0.5), 3),
        "root": {
            "transform": enu_transform(lat, lon, alt_m, yaw_deg=yaw_deg, scale=scale),
            "boundingVolume": {
                "box": [
                    cx, cy, cz,
                    hx, 0.0, 0.0,
                    0.0, hy, 0.0,
                    0.0, 0.0, hz,
                ]
            },
            "geometricError": 0.0,
            "refine": "REPLACE",
            "content": {"uri": pnts_name},
        },
    }
    tileset_path = out_dir / tileset_name
    tileset_path.write_text(json.dumps(tileset, indent=2), encoding="utf-8")

    return {
        "ok": True,
        "tileset": str(tileset_path),
        "pnts": str(pnts_path),
        "tilesetName": tileset_name,
        "pntsName": pnts_name,
        "points": stats["points"],
        "bytes": stats["bytes"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Convertir nube.bin a Cesium 3D Tiles 1.1")
    parser.add_argument("--entrada", default="", help="Ruta a nube.bin")
    parser.add_argument("--salida", required=True, help="Carpeta de salida")
    parser.add_argument("--lat", type=float, default=-25.27311)
    parser.add_argument("--lon", type=float, default=-57.6172)
    parser.add_argument("--alt", type=float, default=0.0)
    parser.add_argument("--yaw", type=float, default=0.0)
    parser.add_argument("--scale", type=float, default=1.0)
    parser.add_argument("--tileset-name", default="tileset.json")
    parser.add_argument("--pnts-name", default="points.pnts")
    parser.add_argument("--max-points", type=int, default=250_000)
    parser.add_argument("--falso", action="store_true", help="Generar nube sintética para pruebas")
    args = parser.parse_args()

    if not (args.scale > 0 and math.isfinite(args.scale)):
        fail("La escala debe ser mayor a cero.")

    if args.falso:
        pts = synthetic_points()
    else:
        if not args.entrada:
            fail("Indicá --entrada nube.bin o usá --falso.")
        in_path = Path(args.entrada).resolve()
        if not in_path.exists():
            fail(f"No existe el archivo de entrada: {in_path}")
        if in_path.suffix.lower() != ".bin":
            fail("Por ahora solo se convierte directamente formato .bin (16 B/pt).")
        pts = read_nube_bin(in_path, max_points=args.max_points)

    summary = export_bundle(
        pts,
        Path(args.salida).resolve(),
        lat=args.lat,
        lon=args.lon,
        alt_m=args.alt,
        yaw_deg=args.yaw,
        scale=args.scale,
        tileset_name=args.tileset_name,
        pnts_name=args.pnts_name,
    )
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
