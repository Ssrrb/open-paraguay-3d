# PLAN.md — `open-streetshots-asuncion`

Plan técnico para extraer el remake 3D estilo StreetShots de Asunción (Centro / Catedral / Costanera) a este repositorio independiente, integrando **Rattle** de forma experimental en **`ssh desktop` (Omarchy Linux x86-64)** y el stack open-source $0 de GIS/3D.

---

## 1. Decisiones y restricciones verificadas

### 1.1 `anthropics/rattle` (experimento en `ssh desktop` / Omarchy)
Verificado directamente en `github.com/anthropics/rattle`:
- **Research preview** (no mantenido, no auditado para producción).
- **Solo target `x86-64 Linux` sin `glibc`** → no corre en macOS `arm64`, Windows ni WASM/navegador.
- **Sin `crates.io`** (usa monorepo Bazel + AnTT).
- **Estrategia:** ejecutar el experimento Rattle en **`ssh desktop`** (host Omarchy Linux `x86-64`, Tailscale `100.124.76.17`) dentro de `verified/`, enfocado en **kernels puros verificables** (empaquetado binario EWA `.bin` de 52 B, matemáticas `EPSG:32721↔WGS84↔ENU`, cabeceras `.pnts`), mientras el serving (`Martin`), el CLI multiplataforma y el frontend WebGL2 corren en **Rust estándar + TypeScript**.

### 1.2 `wrong-nebula/sculta` (licencia GPL-3.0)
- Motor B-Rep/poliedral puro Rust (`~1,7 MB` nativo / `~0,8 MB` WASM, 20 formatos incl. `.glb`, `.step`, `.dxf`, `.svg`, servidor MCP).
- **Es GPL-3.0.** Regla dura: usarlo **únicamente como CLI/MCP externo en build-time** para exportar monumentos `.glb` watertight (`assets-src/monuments/`), nunca linkearlo como dependencia Rust dentro de `crates/`.

### 1.3 REA real de `streetshots-weiherfeld.loffenauer.chatgpt.site`
Hechos observados en el código servido (`app.js`, `splats.js`, `tiles.js`, `photos.js`, `mobile_mesh.js`) y HEAD HTTP:
- **Splats en producción:** `GET /splats/index.json` devuelve `[]`; `/splats/current.bin` y `/splats/kitti.bin` devuelven **HTTP `404`**. El botón `#splats` solo aparece dentro de 60 m del Fotostopp 301.
- **Formato real de `splats.js` (52 B/splat = `13 × float32`):**
  - Empaquetado en `DataTexture` `RGBA32F` de `1024 × rows` (4 texels/splat, 3 floats finales sin uso).
  - Texel 0: `(px, py, pz, alpha)` · Texel 1: `(cxx, cxy, cxz, cyy)` · Texel 2: `(cyz, czz, r, g)` · Texel 3: `(b, _, _, _)`.
  - Proyección **EWA 3D** con jacobiano de perspectiva + filtro `+0.3` + **factorización de Cholesky** `(l, m, 0, n)` → quad a `±3σ`, fragment `exp(-0.5 * dot(uvSigma, uvSigma))`.
  - **Counting sort CPU** en `65536` bins (reordena solo cuando cambia dirección: `last.dot(axis) < 0.999995`), `depthWrite: false`.
  - Modo híbrido: `depthTest: true`, bias `z + 0.3 m`, atenuación `0.46 * (1 - smoothstep(0.002, 0.008, size/screen.y))`.
  - Clipping: `d < 0.6 || d > 110 || abs(center.x) > d * 1.6`.
- **Diferencia con nuestro `tour-splats.ts` actual:** hoy lee `.splat` antimatter15 (32 B, **descartando el cuaternión**), usa billboards sin Cholesky, sin sort de profundidad y con `depthWrite: true`.
- **Base urbana de Weiherfeld:** 34 tiles `250×250 m` (`mobile_mesh.js` gzip+delta) con CityJSON LoD2 oficial de Karlsruhe, DGM1 (1 m), DOP20 (20 cm/px), Baumkataster municipal y 301 pares KITTI+Panoramax.

### 1.4 Datos reales de Asunción disponibles hoy ($0)
- **Centro/Costanera migrados a `data/asuncion/` (4,8 MB):** 3.298 edificios, 2.294 lotes 2026, 265 manzanas, 68 barrios, 65 avenidas, 33 arroyos, 516 vías, 135 parques, 17 aguas, 382 árboles limpios (244 removidos por caer en calle/edificios), 26 fotostopps (24 Wikimedia + 2 Panoramax).
- **Secuencia Panoramax real junto a la Catedral Metropolitana:** colección `be5bbc6d-555b-4878-9e36-224750a4fc72` (`CC-BY-SA-4.0`, `Xiaomi Mi A3`, `3840×2160 JPEG HD`, `FocalLength 4.71 mm`, `2025-08-06`):
  - **447 frames** en el bbox Centro/Costanera.
  - **187 frames a `< 100 m` de la Catedral** (`127` mirando dentro de `±45°`, azimut `26–51°`, subiendo por Independencia Nacional a ~1 Hz).
  - Sirve para una **prueba real parcial** (fachada frontal/calle); para 360° + techos se requiere captura propia (video 4K caminando las 4 caras o dron).
  - 0 frames en el bbox consultado a `< 80 m` del Panteón ni `< 120 m` del Palacio (existen 2 secuencias cercanas al sur/este: `96aba985…` y `316d2a37…`).
- **LiDAR público:** `lidarPublico: false` (no existe LiDAR aéreo público para Asunción).

---

## 2. Stack y rol exacto de cada herramienta

| Herramienta | Licencia | Rol real | Fase |
| --- | --- | --- | --- |
| **Rust estándar (`cargo`)** | MIT/Apache-2.0 | `asu-geo`, `asu-splat`, `asu-pipeline`, `asu-lidar` | Fase 1 |
| **Rattle (`anthropics/rattle`)** | Apache-2.0 | Experimento de verificación formal en `ssh desktop` (Omarchy `x86-64`) dentro de `verified/` | Fase 1–2 |
| **Martin (`maplibre/martin`)** | Apache-2.0/MIT | Tile server puro Rust para `PMTiles` (con HTTP `Range`) | Fase 1 |
| **Three.js + WebGL2** | MIT | Visor callejero 1ra persona + monumentos `.glb` + **EWA splats 52 B** | Fase 0–2 |
| **MapLibre GL JS + deck.gl** | BSD-3 / MIT | Mapa 3D global, capas vectoriales y `PointCloudLayer` | Fase 1 |
| **CesiumJS** | Apache-2.0 | Vista lazy de globo + **3D Tiles 1.1** (sin Ion token) | Fase 2 |
| **Sculta (`wrong-nebula/sculta`)** | **GPL-3.0** | **CLI externo build-time** para monumentos `.glb` watertight | Fase 2 |
| **modern-web-guidance-src** | Apache-2.0 | Estándares web + `legacy-scan` en CI | Fase 0 & 3 |
| **RustGIS (`opengeos/RustGIS`)** | Apache-2.0 | CLI/MCP opcional de geoprocesamiento (clip/buffer/overlay) | Opcional |
| **GeoMaster skill** | MIT | Skill de análisis remoto (NDVI, Sentinel-2, GDAL/Rasterio/Xarray) | Opcional |
| **PDAL + WhiteboxTools** | BSD / MIT | Pipeline *drop-in* para `.las`/`.laz` propios → DEM 0,25 m | Fase 3 |
| **Potree + CloudCompare** | BSD / GPL | Inspección de nubes masivas propias (no en build web) | Fase 3 |
| **QGIS / BlenderGIS / Blosm** | GPL | Inspección/edición manual opcional | Manual |

---

## 3. Roadmap ejecutable

### Fase 0 — Bootstrap del repo y web standalone (en curso)
- [x] Crear `open-streetshots-asuncion` con git (`main`), `AGENTS.md`, `LICENSE`, `README.md`, `PLAN.md`.
- [x] Copiar `tour/` (156 KB), `reference/python-gis/` (100 KB) y `data/asuncion/` (4,8 MB, 48 tiles Centro/Costanera).
- [ ] Levantar `apps/web/` con **Vite + React + TS + Three.js** (cero dependencia de Next.js/Clerk/SQLite) y servir `data/asuncion/` local.
- [ ] Instalar skill `modern-web-guidance` y correr `npx modern-web-guidance@latest legacy-scan apps/web`.

### Fase 1 — Pipeline Rust + Martin + experimento Rattle en Omarchy
- [ ] Instalar `rustup` (macOS + `desktop` Omarchy).
- [ ] En **`ssh desktop`** (cuando vuelva online en Tailscale): seguir [`verified/rattle-experiment.md`](verified/rattle-experiment.md) para compilar Rattle y probar un kernel aislado (`splat_pack_52b` o `epsg32721_to_enu`) con contratos `requires`/`ensures`.
- [ ] Crear workspace Rust en `crates/`:
  - `asu-geo`: `EPSG:32721 ↔ WGS84 ↔ ENU`, DEM bilineal, test de invariante `on_roads == 0 && in_buildings == 0`.
  - `asu-pipeline`: reemplazo rápido de `reference/python-gis/centro_tour_pipeline.py` + `asuncion_base.py` → `tour/` + `asuncion.pmtiles`.
  - `asu-splat`: lector `.ply`/`.splat` → `.bin` **52 B EWA** (StreetShots) + export **3D Tiles 1.1** (`tileset.json` + `.pnts` con `root.transform` ECEF).
- [ ] Configurar **Martin** para servir `data/asuncion/*.pmtiles` con `HTTP 206 Partial Content`.

### Fase 2 — Fidelidad visual: monumentos Sculta + Splats EWA reales
- [ ] Escribir scripts `.sculta` en `assets-src/monuments/` (ver [`assets-src/monuments/README.md`](assets-src/monuments/README.md)) para **Catedral Metropolitana**, **Panteón de los Héroes**, **Palacio de López** y **El Cabildo**; exportar `.glb` en `--strict` con CLI externo.
- [ ] Reescribir `apps/web/src/tour/tour-splats.ts` al renderer **EWA + Cholesky + counting sort 65.536 bins** (`depthWrite: false`, modo híbrido `z + 0.3 m`) compatible con `.bin` (52 B) y `.splat` (32 B con conversión `quat → Σ`).
- [ ] Correr prueba real Panoramax → COLMAP/GLOMAP → Brush (Metal en Mac) o Colab (`gsplat`) → `asu-splat` → `data/splats/catedral.bin`, acotado a un radio de ~80 m alrededor de la Catedral.
- [ ] Integrar toggle **MapLibre + deck.gl** (`PMTiles` vía Martin) y **CesiumJS** lazy (`3D Tiles 1.1`).

### Fase 3 — Modern Web + Drop-in LiDAR propio
- [ ] Migrar UI del tour a estándares modernos (`<dialog>` nativo para Fotostopps, Popover para tooltips, `@container`, `oklch`, `prefers-reduced-motion`, `scheduler.yield()` al parsear tiles).
- [ ] Añadir `crates/asu-lidar` (feature flag `lidar`): wrapper sobre `pdal` + `whitebox_tools` que falla explícito si faltan los binarios y genera DEM 0,25 m + `3D Tiles 1.1` para vuelos propios `.las`/`.laz`.

### Fase 4 — Cutover en `ctrl-mas`
- [ ] Una vez verificado el build standalone en navegador y CI verde, decidir si `ctrl-mas/ctrl-agent/harness/` elimina su copia de `tour/`/`app/asuncion-3d/` y embebe o enlaza el build publicado de `open-streetshots-asuncion`.

---

## 4. Criterios de verificación por fase

- **Fase 0:** `pnpm --dir apps/web build` verde + recorrido `WASD` + `V`/`K`/`L`/`G` + `Fotos (26)` en navegador real con `0` errores de consola.
- **Fase 1:** `cargo test --workspace` verde (round-trip `EPSG:32721↔WGS84`, `on_roads == 0`, `in_buildings == 0`, header `PNTS` válido) + Martin devuelve `206` en `Range: bytes=0-15`. Experimento Rattle reporta salida real compilada en `ssh desktop` Omarchy (o documenta bloqueo exacto).
- **Fase 2:** `.glb` de monumentos generados por `sculta --strict` (sin `SCULTA_BOOLEAN_APPROXIMATE`); `catedral.bin` renderiza EWA 52 B con sort estable al girar 360° y `0` errores WebGL2.
- **Fase 3:** `legacy-scan` sin hallazgos críticos + `asu-lidar --check` reporta herramientas disponibles/faltantes con exit 0.
