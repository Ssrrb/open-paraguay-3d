# Monumentos `.sculta` (CLI externo GPL-3.0)

`wrong-nebula/sculta` tiene licencia **GPL-3.0**. Los archivos `.sculta` y los `.glb` exportados se generan **invocando el CLI externo en build-time**; nunca se linkea `sculta` dentro de `crates/`.

## Monumentos prioritarios del Centro de Asunción

| Archivo futuro | ID / Coords en `data/asuncion/tour/manifest.json` | Referencia real |
| --- | --- | --- |
| `catedral.sculta` | `catedral` (`374.5, 30.8, -58.0`) | Pórtico de 6 columnas, frontón triangular, torres gemelas con relojes/campanarios/cruces, nave + cúpula (~29 m) |
| `panteon.sculta` | `panteon` (`166.9, 39.2, 18.8`) | Planta cruciforme, pórticos, tambor octogonal con pilastras y ventanas, cúpula, linterna y cruz (~29 m) |
| `palacio.sculta` | `palacio` (`-53.2, 15.8, -550.0`) | Planta en U, galerías/arcadas, techos cerámicos, torre central de 4 pisos + mástil (~24 m) |
| `cabildo.sculta` | `congreso` (`377.46, 15.08, -227.09`, sector colonial) | Arquitectura neoclásica blanca 1844 con arcadas en planta baja y galería alta |

## Comando de exportación (build-time, modo estricto)

```bash
npx -y sculta-3d eval --strict \
  --out ../apps/web/public/monuments/catedral.glb \
  --render /tmp/catedral_quad.png \
  catedral.sculta
```

Verificar que `--strict` salga con código `0` (sin `SCULTA_BOOLEAN_APPROXIMATE`).
