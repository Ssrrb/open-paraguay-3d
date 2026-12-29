// Adapted from wrong-nebula/Fast-SDF-AO (MIT License)
// Source: https://raw.githubusercontent.com/wrong-nebula/Fast-SDF-AO/main/src/index.js
//
// MIT License
// Copyright (c) 2026 wrong-nebula
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.

import * as THREE from "three";

export type SdfMetadata = {
  dims: [number, number, number];
  min: [number, number, number];
  span: [number, number, number];
  format: "f16" | "f32";
  radius: number;
  bias: number;
  intensity: number;
};

export type SdfAOUniforms = {
  uSdfField: { value: THREE.Data3DTexture };
  uSdfMin: { value: Float32Array };
  uSdfInvSpan: { value: Float32Array };
  uSdfRadius: { value: number };
  uSdfBias: { value: number };
  uSdfAoIntensity: { value: number };
  uSdfAoMultiBounce: { value: number };
  uSdfBounceSky: { value: THREE.Color };
  uSdfBounceWarm: { value: THREE.Color };
};

/**
 * Scene-agnostic 4-tap SDF AO GLSL + Jimenez 2016 multi-bounce colored AO
 * + Lagarde/Jimenez GTSO specular occlusion. Extended with uSdfBias and wider
 * macro taps so ~7 m city voxels never self-shadow flat sunlit roofs/walls.
 */
export const GENERIC_SDF_AO_GLSL = /* glsl */ `
precision highp sampler3D;
uniform sampler3D uSdfField;
uniform vec3 uSdfMin;
uniform vec3 uSdfInvSpan;
uniform float uSdfRadius;
uniform float uSdfBias;

float sdfSampleStatic(vec3 pos) {
  vec3 uv = (pos - uSdfMin) * uSdfInvSpan;
  if (any(lessThan(uv, vec3(0.0))) || any(greaterThan(uv, vec3(1.0)))) return 1e4;
  return texture(uSdfField, uv).r;
}

float sdfAOFourTap(vec3 pos, vec3 normal) {
  vec4 r = vec4(0.28, 0.52, 0.76, 1.0) * uSdfRadius;
  vec4 d = vec4(
    sdfSampleStatic(pos + normal * r.x),
    sdfSampleStatic(pos + normal * r.y),
    sdfSampleStatic(pos + normal * r.z),
    sdfSampleStatic(pos + normal * r.w)
  );
  vec4 w = vec4(1.0, 0.816667, 0.633333, 0.45);
  vec4 occ = clamp((r - d - uSdfBias) / r, 0.0, 1.0);
  return clamp(1.0 - 0.92 * dot(w, occ) / 2.9, 0.0, 1.0);
}

vec3 multiBounceAO(float ao, vec3 albedo) {
  vec3 a = 2.0404 * albedo - 0.3324;
  vec3 b = -4.7951 * albedo + 0.6417;
  vec3 c = 2.7552 * albedo + 0.6903;
  return max(vec3(ao), ((ao * a + b) * ao + c) * ao);
}

float specularOcclusion(float NoV, float ao, float roughness) {
  return clamp(pow(NoV + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0);
}
`;

async function decompressGzip(bytes: Uint8Array): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream is unavailable in this environment");
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export async function loadSDF(
  urlOrBuffer: string | ArrayBuffer | Uint8Array,
  opts: { dims: [number, number, number]; format?: "f16" | "f32"; gzip?: boolean }
): Promise<THREE.Data3DTexture> {
  const { dims, format = "f16" } = opts;
  let rawBuffer: ArrayBuffer;
  let isGzip = opts.gzip;

  if (typeof urlOrBuffer === "string") {
    const resp = await fetch(urlOrBuffer);
    if (!resp.ok) throw new Error(`Failed to fetch SDF "${urlOrBuffer}" (${resp.status})`);
    rawBuffer = await resp.arrayBuffer();
  } else if (urlOrBuffer instanceof ArrayBuffer) {
    rawBuffer = urlOrBuffer;
  } else {
    rawBuffer = urlOrBuffer.buffer.slice(
      urlOrBuffer.byteOffset,
      urlOrBuffer.byteOffset + urlOrBuffer.byteLength
    ) as ArrayBuffer;
  }

  const bytes = new Uint8Array(rawBuffer);
  if (isGzip === undefined) {
    isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  } else if (isGzip && !(bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)) {
    // Server already transparent-decoded Content-Encoding: gzip
    isGzip = false;
  }
  const buffer = isGzip ? await decompressGzip(bytes) : rawBuffer;

  const [nx, ny, nz] = dims;
  const expectedVoxels = nx * ny * nz;
  const data = format === "f16" ? new Uint16Array(buffer) : new Float32Array(buffer);
  if (data.length !== expectedVoxels) {
    throw new Error(
      `SDF voxel count mismatch: got ${data.length}, expected ${expectedVoxels} (${nx}x${ny}x${nz})`
    );
  }

  const tex = new THREE.Data3DTexture(data, nx, ny, nz);
  tex.format = THREE.RedFormat;
  tex.type = format === "f16" ? THREE.HalfFloatType : THREE.FloatType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export function patchMaterialWithSDFAO(
  material: THREE.MeshStandardMaterial,
  opts: {
    field: THREE.Data3DTexture;
    min: [number, number, number];
    span: [number, number, number];
    radius?: number;
    bias?: number;
    intensity?: number;
    multiBounce?: boolean;
  }
): SdfAOUniforms {
  const existing = material.userData.sdfAO as SdfAOUniforms | undefined;
  if (existing) {
    existing.uSdfField.value = opts.field;
    existing.uSdfMin.value.set(opts.min);
    existing.uSdfInvSpan.value.set([1 / opts.span[0], 1 / opts.span[1], 1 / opts.span[2]]);
    existing.uSdfRadius.value = opts.radius ?? existing.uSdfRadius.value;
    existing.uSdfBias.value = opts.bias ?? existing.uSdfBias.value;
    existing.uSdfAoIntensity.value = opts.intensity ?? existing.uSdfAoIntensity.value;
    existing.uSdfAoMultiBounce.value = (opts.multiBounce ?? true) ? 1.0 : 0.0;
    return existing;
  }

  const sdfUniforms: SdfAOUniforms = {
    uSdfAoIntensity: { value: opts.intensity ?? 0.68 },
    uSdfAoMultiBounce: { value: (opts.multiBounce ?? true) ? 1.0 : 0.0 },
    uSdfBias: { value: opts.bias ?? 0.85 },
    uSdfBounceSky: { value: new THREE.Color(0x9ec4e8) },
    uSdfBounceWarm: { value: new THREE.Color(0xe6be8a) },
    uSdfField: { value: opts.field },
    uSdfInvSpan: { value: new Float32Array([1 / opts.span[0], 1 / opts.span[1], 1 / opts.span[2]]) },
    uSdfMin: { value: new Float32Array(opts.min) },
    uSdfRadius: { value: opts.radius ?? 14.0 },
  };

  const prevCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(material, shader, renderer);
    Object.assign(shader.uniforms, sdfUniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vSdfWorldPos;
varying vec3 vSdfWorldNormal;`
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
vec4 _sdfWp = vec4( transformed, 1.0 );
vec3 _sdfWn = objectNormal;
#ifdef USE_INSTANCING
  _sdfWp = instanceMatrix * _sdfWp;
  _sdfWn = mat3( instanceMatrix ) * _sdfWn;
#endif
_sdfWp = modelMatrix * _sdfWp;
vSdfWorldPos = _sdfWp.xyz;
vSdfWorldNormal = normalize( mat3( modelMatrix ) * _sdfWn );`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vSdfWorldPos;
varying vec3 vSdfWorldNormal;
uniform float uSdfAoIntensity;
uniform float uSdfAoMultiBounce;
uniform vec3 uSdfBounceSky;
uniform vec3 uSdfBounceWarm;
${GENERIC_SDF_AO_GLSL}`
      )
      .replace(
        "#include <aomap_fragment>",
        `#include <aomap_fragment>
{
  vec3 _sdfN = normalize( vSdfWorldNormal );
  float _sdfAo = clamp( mix( 1.0, sdfAOFourTap( vSdfWorldPos, _sdfN ), uSdfAoIntensity ), 0.0, 1.0 );
  vec3 _sdfDiffAo = uSdfAoMultiBounce > 0.5 ? multiBounceAO( _sdfAo, diffuseColor.rgb ) : vec3( _sdfAo );
  vec3 _sdfBounceTint = mix( uSdfBounceWarm, uSdfBounceSky, clamp( _sdfN.y * 0.5 + 0.5, 0.0, 1.0 ) );
  float _sdfBounceMix = ( 1.0 - _sdfAo ) * uSdfAoIntensity * 0.24;
  reflectedLight.indirectDiffuse *= _sdfDiffAo;
  reflectedLight.indirectDiffuse += diffuseColor.rgb * _sdfBounceTint * _sdfBounceMix;
  #ifdef STANDARD
    float _sdfNoV = clamp( dot( geometryNormal, geometryViewDir ), 0.0, 1.0 );
    reflectedLight.indirectSpecular *= specularOcclusion( _sdfNoV, _sdfAo, material.roughness );
  #endif
}`
      );
  };

  const prevKey = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () => `${prevKey ? `${prevKey()}|` : ""}fast-sdf-ao-macro-v2`;
  material.userData.sdfAO = sdfUniforms;
  material.needsUpdate = true;
  return sdfUniforms;
}

export function setSDFAOBounceColors(
  materials: Iterable<THREE.MeshStandardMaterial>,
  skyHex: number,
  warmHex: number
): void {
  for (const mat of materials) {
    const u = mat.userData.sdfAO as SdfAOUniforms | undefined;
    if (u) {
      u.uSdfBounceSky.value.setHex(skyHex);
      u.uSdfBounceWarm.value.setHex(warmHex);
    }
  }
}

export function setSDFAOEnabled(
  materials: Iterable<THREE.MeshStandardMaterial>,
  enabled: boolean,
  intensity = 0.68
): void {
  const target = enabled ? intensity : 0.0;
  for (const mat of materials) {
    const u = mat.userData.sdfAO as SdfAOUniforms | undefined;
    if (u) u.uSdfAoIntensity.value = target;
  }
}
