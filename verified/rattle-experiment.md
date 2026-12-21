# Experimento Rattle en `ssh desktop` (Omarchy Linux x86-64)

`anthropics/rattle` es un *research preview* (`Apache-2.0`, no auditado, sin soporte macOS ARM64 ni WASM). Por eso vive aislado en `verified/` y se prueba **exclusivamente en `desktop` (Omarchy Linux x86-64)**.

## Estado de conectividad observado (2026-12-21)

- `~/.ssh/config` define `Host desktop` (`User sebastian`, también alias `Host obra`).
- `ssh -o ConnectTimeout=5 desktop` dio timeout.
- `tailscale status` reportó: `100.124.76.17 desktop linux active; relay "sao"; offline, last seen 1d ago`.

Cuando `desktop` vuelva online en Tailscale:

## 1. Verificar entorno Omarchy y sincronizar el repo

```bash
ssh desktop 'uname -a; lscpu | head -n 5; free -h; df -h /home; which git cargo rustc bazel python3'
rsync -avz --exclude node_modules --exclude target --exclude verified/rattle-src \
  /Users/sebastian/Desktop/ctrl-mas/open-streetshots-asuncion/ \
  desktop:~/code/open-streetshots-asuncion/
```

## 2. Clonar y compilar Rattle (siguiendo el README oficial)

```bash
ssh desktop '
  mkdir -p ~/code/open-streetshots-asuncion/verified
  cd ~/code/open-streetshots-asuncion/verified
  git clone --depth 1 https://github.com/anthropics/rattle.git rattle-src
  ls -la rattle-src rattle-src/rattle/
'
```

Leer `verified/rattle-src/rattle/README.md` (`#building-from-source`) y `verified/rattle-src/skills/` antes de escribir el primer kernel: **no asumir sintaxis ni flags de Bazel** sin consultar la versión clonada.

## 3. Tres kernels candidatos (puros, sin I/O ni FFI)

| Orden | Kernel | Contrato a demostrar en AnTT | Por qué vale la pena |
| --- | --- | --- | --- |
| **1** | `splat_pack_52b` | Dado `(pos[3], scale[3], quat[4], rgb[3], alpha)`, emite **exactamente 13 `f32` (52 bytes)** con covarianza simétrica `Σ = R S Sᵀ Rᵀ` semidefinida positiva (`cxx, cyy, czz >= 0`) y `alpha ∈ [0, 1]` | Empata bit-a-bit con `splats.js` de StreetShots |
| **2** | `pnts_header` | Dado `count > 0`, el header binario `.pnts` mide 28 bytes, magic == `PNTS`, `version == 1`, `byteLength == 28 + ft_json + ft_bin` y alineación a 8 bytes | Elimina corrupción silenciosa en CesiumJS 3D Tiles 1.1 |
| **3** | `tree_road_guard` | Filtro geométrico `dist(tree, road_seg) >= half_w + 1.8` garantizando invariante post-condición | Impide regresiones de árboles sobre calzada |

## 4. Criterio de éxito / salida

- **Éxito:** al menos el kernel #1 compila y verifica en `desktop` (x86-64 Linux), y produce un `.bin` idéntico al packer de referencia en Rust estándar (`crates/asu-splat`).
- **Si Rattle falla por entorno/Bazel/RAM/tiempo:** documentar el error exacto aquí y seguir con `crates/asu-splat` en Rust estándar sin bloquear el visor web.
