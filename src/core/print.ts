import * as THREE from 'three';

/**
 * Looks for the 3D-printed fidgets: matte or silk filament with visible layer lines on the walls
 * and raster lines on top faces, both drawn in the shader so they cost no geometry.
 * The lines fade out before they get finer than a couple of pixels, so they never shimmer.
 */
export interface PrintLook {
  color: THREE.ColorRepresentation;
  /** Layer height in object units. */
  layer?: number;
  /** Extrusion line width on top faces. */
  line?: number;
  /** Silk filament: glossier, with a sheen that slides along the layers. */
  silk?: boolean;
  roughness?: number;
  envMap?: THREE.Texture;
  /** Strength of the wall ridges (0..1). */
  ridges?: number;
  /** Which object axis the printer built along. Defaults to z. */
  up?: 'x' | 'y' | 'z';
}

export function printMaterial(o: PrintLook) {
  const silk = !!o.silk;
  const mat = new THREE.MeshPhysicalMaterial({
    color: o.color,
    roughness: o.roughness ?? (silk ? 0.32 : 0.72),
    metalness: silk ? 0.25 : 0,
    clearcoat: silk ? 0.4 : 0,
    clearcoatRoughness: 0.4,
    sheen: silk ? 1 : 0.25,
    sheenRoughness: silk ? 0.35 : 0.8,
    sheenColor: new THREE.Color(o.color).lerp(new THREE.Color('#ffffff'), 0.5),
    envMap: o.envMap ?? null,
    envMapIntensity: silk ? 0.9 : 0.45,
  });
  const layer = o.layer ?? 0.022;
  const line = o.line ?? 0.03;
  const ridges = o.ridges ?? 1;
  const up = o.up ?? 'z';
  const upVec = up === 'x' ? 'vec3(1.,0.,0.)' : up === 'y' ? 'vec3(0.,1.,0.)' : 'vec3(0.,0.,1.)';
  const across = up === 'z' ? 'vec3(0.7071,0.7071,0.)' : up === 'y' ? 'vec3(0.7071,0.,0.7071)' : 'vec3(0.,0.7071,0.7071)';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vObjPos;
        varying vec3 vObjNormal;
        varying vec3 vUpAxis;
        varying vec3 vAcrossAxis;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vObjPos = position;
        vObjNormal = normal;
        vec3 upDir = ${upVec};
        vec3 acrossDir = ${across};
        #ifdef USE_INSTANCING
          upDir = mat3(instanceMatrix) * upDir;
          acrossDir = mat3(instanceMatrix) * acrossDir;
        #endif
        vUpAxis = normalize(mat3(modelViewMatrix) * upDir);
        vAcrossAxis = normalize(mat3(modelViewMatrix) * acrossDir);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vObjPos;
        varying vec3 vObjNormal;
        varying vec3 vUpAxis;
        varying vec3 vAcrossAxis;`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec3 upO = ${upVec};
          vec3 acO = ${across};
          float h = dot(vObjPos, upO);
          float zf = h / ${layer.toFixed(5)};
          float wall = 1.0 - smoothstep(0.55, 0.85, abs(dot(normalize(vObjNormal), upO)));
          float fadeS = 1.0 - smoothstep(0.22, 0.5, fwidth(zf));
          float bead = cos(6.2831853 * zf);
          normal = normalize(normal - vUpAxis * bead * 0.42 * ${ridges.toFixed(3)} * wall * fadeS);
          float tf = dot(vObjPos, acO) / ${line.toFixed(5)};
          float fadeT = 1.0 - smoothstep(0.22, 0.5, fwidth(tf));
          normal = normalize(normal - vAcrossAxis * cos(6.2831853 * tf) * 0.16 * (1.0 - wall) * fadeT);
          // Seams between layers catch a little shadow.
          float seam = pow(0.5 - 0.5 * bead, 6.0);
          diffuseColor.rgb *= 1.0 - 0.12 * seam * wall * fadeS;
        }`,
      );
  };
  // Same program for every print material with the same settings.
  mat.customProgramCacheKey = () => `print-${layer}-${line}-${ridges}-${up}`;
  return mat;
}

/**
 * The squished first layer ("elephant's foot"): flares the bottom edge of a part outward a touch.
 * `bottom` is the part's lowest z; the flare fades out over `height`.
 */
export function squishFirstLayer(geo: THREE.BufferGeometry, bottom: number, amount = 0.012, height = 0.03) {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    const t = 1 - (z - bottom) / height;
    if (t <= 0) continue;
    const nx = nor.getX(i);
    const ny = nor.getY(i);
    const l = Math.hypot(nx, ny);
    if (l < 1e-3) continue;
    const k = amount * Math.min(1, t) ** 2;
    pos.setXY(i, pos.getX(i) + (nx / l) * k, pos.getY(i) + (ny / l) * k);
  }
  pos.needsUpdate = true;
  return geo;
}

/** Matte PLA colours that read well on the pastel canvas. */
export const PLA = {
  teal: '#4fa39a',
  cream: '#f1e6d2',
  coral: '#ee8a6d',
  mustard: '#e5b84d',
  sky: '#7fb3e0',
  lilac: '#b29ad6',
  mint: '#94d1b0',
  slate: '#56636e',
  white: '#f3f1ec',
};
