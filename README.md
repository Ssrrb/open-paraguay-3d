# open-streetshots-asuncion

Remake 3D estilo [StreetShots](https://www.streetshots.io/) para el **Centro Histórico, Catedral Metropolitana, Panteón, Palacio de López y Costanera de Asunción**, construido con datos reales abiertos ($0).

- **Plan técnico y roadmap completo:** [`PLAN.md`](PLAN.md)
- **Experimento Rattle en Omarchy (`ssh desktop`):** [`verified/rattle-experiment.md`](verified/rattle-experiment.md)
- **Reglas y boundaries de licencia:** [`AGENTS.md`](AGENTS.md)

## Datos reales incluidos (`data/asuncion/`, 4,8 MB)

BBox Centro / Costanera: `[-57.6435, -25.288, -57.6305, -25.2755]` · Origen ENU: `(-25.2818, -57.6368)` · CRS base catastral: `EPSG:32721`.

| Capa / Archivo | Contenido verificado |
| --- | --- |
| `tour/tiles/*.json` | **48 tiles** `250×250 m` ENU Y-up (**3.298** edificios: 1.876 altura medida, 214 por pisos, 1.218 estimada) |
| `tour/manifest.json` | 6 landmarks (`panteon`, `palacio`, `catedral`, `palma`, `congreso`, `costanera`), **516** vías, **135** parques, **17** cuerpos de agua, **382** árboles limpios, **22** semáforos, **167** cruces, **6** luminarias, **80** POIs |
| `tour/photostops.json` | **26** fotostopps reales (24 Wikimedia Commons + 2 Panoramax) |
| `tour/terrain_dem.json` | DEM AWS Terrarium muestreado sobre el bbox |
| `buildings.geojson` | 3.298 huellas OSM con `height_source` |
| `lotes.geojson` | 2.294 lotes catastrales 2026 (`MAPA-EN-CAPAS.zip`) |
| `manzanas.geojson` | 265 manzanas catastrales 2026 |
| `barrios.geojson` | 68 barrios |
| `avenidas.geojson` / `arroyos.geojson` | 65 avenidas / 33 cauces hídricos |
| `zonas.geojson` / `limite.geojson` | 6 zonas catastrales / 1 límite municipal |

> Nota: `manifest.json` (`runs[-1].counts.trees`) conserva el conteo crudo previo de extracción (626); `tour/tiles/*.json` y `tour/manifest.json` ya tienen **purgados los 244 árboles** sobre calles o dentro de edificios (**382** válidos). `lidarPublico: false`.

## Estructura actual

```text
open-streetshots-asuncion/
├── apps/web/src/tour/       # Visor Three.js/WebGL2 migrado desde ctrl-mas (156 KB)
├── data/asuncion/           # Dataset real Centro/Catedral/Costanera (4,8 MB)
├── reference/python-gis/    # Scripts Python originales de referencia (100 KB)
├── assets-src/monuments/    # Specs externas Sculta (GPL-3 CLI, no linkeado)
├── crates/                  # Futuro workspace Rust (asu-geo, asu-splat, asu-pipeline, asu-lidar)
└── verified/                # Experimento Rattle + AnTT en ssh desktop (Omarchy x86-64)
```

## Estado de entorno (al crear este repo)

- **macOS (`arm64`):** contiene este repo y el visor/datos listos; no tiene `rustc`/`cargo` instalados todavía.
- **`ssh desktop` (Omarchy Linux `x86-64`, Tailscale `100.124.76.17`):** actualmente **offline** (última vez visto hace ~1 día). Cuando vuelva online:

```bash
rsync -avz --exclude node_modules --exclude target \
  ./ desktop:~/code/open-streetshots-asuncion/
ssh desktop
```

## Origen de la migración

Copiado (sin borrar de `ctrl-mas`) desde `ctrl-mas/ctrl-agent/harness/` (rama `feat/visual-harness-asuncion`) porque `artifacts/nube/panel.tsx` y `app/asuncion-3d/page.tsx` en `ctrl-mas` siguen importando `./tour/StreetTourView`.
