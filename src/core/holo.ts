import * as THREE from 'three';

/**
 * Light-play helpers for the dazzle tier: a diffraction-grating shader patch (holographic
 * foil, CD rainbows), a spectrum colour function, and soft rainbow textures for light spilled
 * onto the canvas.
 */

/** GLSL: wavelength-ish 0..1 (violet..red) to a smooth rainbow colour. */
export const SPECTRUM_GLSL = /* glsl */ `
vec3 spectrum(float x) {
  float h = (1.0 - clamp(x, 0.0, 1.0)) * 0.78;
  vec3 c = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return c * smoothstep(0.0, 0.12, x) * smoothstep(1.0, 0.85, x);
}`;

/** JS twin of SPECTRUM_GLSL. */
export function spectrum(x: number, out = new THREE.Color()) {
  const c = (v: number) => Math.max(0, Math.min(1, v));
  const w = smooth(0, 0.12, x) * smooth(1, 0.85, x);
  const h = (1 - c(x)) * 0.78 * 6;
  const ch = (o: number) => c(Math.abs((((h + o) % 6) + 6) % 6 - 3) - 1) * w;
  return out.setRGB(ch(0), ch(4), ch(2));
}

function smooth(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export interface GratingOptions {
  /** World light direction the rainbow is computed for. */
  light?: THREE.Vector3;
  /** Grating period relative to wavelength: more = more rainbow bands. */
  density?: number;
  /** Brightness of the rainbow (above 1 blooms). */
  strength?: number;
  /** Number of wedges with differently-angled gratings (holographic sticker). 0 = plain circular grooves (a CD). */
  wedges?: number;
}

/**
 * Patch a standard/physical material so its surface diffracts light like a hologram.
 * Grooves are circular around the object's origin in its xy plane (like a CD); with `wedges`,
 * each wedge's grooves are rotated so wedges flash different colours as it turns.
 * Returns a uniform you can animate (strength).
 */
export function addGrating(mat: THREE.MeshStandardMaterial, o: GratingOptions = {}) {
  const uStrength = { value: o.strength ?? 1.6 };
  const uLight = { value: (o.light ?? new THREE.Vector3(-3, 4, 9)).clone().normalize() };
  const density = (o.density ?? 2.2).toFixed(3);
  const wedges = (o.wedges ?? 0).toFixed(1);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHoloStrength = uStrength;
    shader.uniforms.uHoloLight = uLight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vHoloPos;\nvarying vec3 vHoloTx;\nvarying vec3 vHoloTy;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHoloPos = position;\nvHoloTx = (modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz;\nvHoloTy = (modelViewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHoloPos;
        varying vec3 vHoloTx;
        varying vec3 vHoloTy;
        uniform float uHoloStrength;
        uniform vec3 uHoloLight;
        ${SPECTRUM_GLSL}`,
      )
      .replace(
        '#include <opaque_fragment>',
        `{
          vec2 p = vHoloPos.xy;
          float ang = atan(p.y, p.x);
          vec2 radial = length(p) > 1e-4 ? normalize(p) : vec2(1.0, 0.0);
          float w = ${wedges};
          if (w > 0.5) {
            float k = floor((ang / 6.2831853 + 0.5) * w);
            float rot = fract(sin(k * 12.9898) * 43758.5453) * 3.14159;
            radial = vec2(cos(ang + rot), sin(ang + rot));
          }
          vec3 g = normalize(radial.x * vHoloTx + radial.y * vHoloTy);
          vec3 L = normalize((viewMatrix * vec4(uHoloLight, 0.0)).xyz);
          vec3 V = normalize(vViewPosition);
          float u = abs(dot(L + V, g)) * ${density};
          vec3 rainbow = vec3(0.0);
          for (int m = 1; m <= 3; m++) {
            float x = u / float(m);
            rainbow += spectrum(x) / float(m);
          }
          // Strongest when looking near the mirror direction.
          vec3 H = normalize(L + V);
          float near = pow(max(0.0, dot(normal, H)), 2.0);
          outgoingLight += rainbow * uHoloStrength * (0.35 + 0.65 * near);
        }
        #include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => `holo-${density}-${wedges}`;
  return uStrength;
}

/** A soft rainbow halo texture (conic rainbow fading at the center and edge), for light spilling onto the canvas. */
export function rainbowHalo(size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  const col = new THREE.Color();
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5;
      const dy = (y + 0.5) / size - 0.5;
      const r = Math.hypot(dx, dy) * 2;
      const a = (Math.atan2(dy, dx) / (Math.PI * 2) + 0.5) % 1;
      spectrum(0.1 + 0.8 * Math.abs(a * 2 - 1), col);
      const ring = Math.max(0, 1 - Math.abs(r - 0.62) / 0.3);
      const k = (y * size + x) * 4;
      img.data[k] = col.r * 255;
      img.data[k + 1] = col.g * 255;
      img.data[k + 2] = col.b * 255;
      img.data[k + 3] = ring * ring * 255;
    }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
