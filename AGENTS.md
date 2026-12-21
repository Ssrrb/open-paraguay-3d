# AGENTS.md — `open-streetshots-asuncion`

Remake 3D estilo StreetShots para **Asunción (Centro / Catedral / Costanera)** con datos reales ($0, open-source).

## Reglas duras del repo

1. **Separación de licencias:**
   - Core del repo: `Apache-2.0`.
   - `wrong-nebula/sculta` es **GPL-3.0**: invocar **solo como CLI/MCP externo en build-time** (`npx -y sculta-3d ...` → `assets/*.glb`). **Nunca** linkear crates GPL-3.0 ni copiar fuente de `sculta` dentro de `crates/`.
   - Datos bajo `data/asuncion/`: preservar atribución (`OSM ODbL`, `Municipalidad de Asunción MAPA-EN-CAPAS 2026`, `Panoramax CC-BY-SA-4.0`, `Wikimedia Commons`).
2. **Boundary de Rattle (`verified/`):**
   - `anthropics/rattle` es *research preview* **solo para `x86-64 Linux` (sin `glibc`)** — sin soporte macOS ARM64 ni WASM.
   - Todo experimento Rattle vive aislado en `verified/` y se compila/prueba en el host remoto **`ssh desktop` (Omarchy Linux x86-64)**, nunca mezclando Bazel/Rattle con el build web principal.
   - No inventar contratos ni reportar verificaciones de Rattle sin ejecutarlos en `desktop`.
3. **Frontend moderno (`apps/web/`):**
   - Seguir guías de `GoogleChrome/modern-web-guidance` (`<dialog>`, Popover API, `@container`, `oklch`, `prefers-reduced-motion`, `scheduler.yield()`).
   - No depender de Next.js, Clerk ni SQLite en `apps/web/`.
   - Idioma de UI y docs: español (voseo paraguayo donde corresponda); código/commits en inglés.
4. **Honestidad de datos:**
   - `lidarPublico: false` mientras no exista LiDAR aéreo público de Asunción; no fingir DEMs de 0,25 m ni splats fotogramétricos cuando son síntesis desde OSM.
   - Mantener la auditoría espacial de árboles en tiles (`on_roads == 0` y `in_buildings == 0`).
