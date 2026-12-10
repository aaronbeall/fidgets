import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const R = 0.82;
const G = 80; // grid cells across
const CELL = (2 * R) / (G - 1);
const STEP = 1 / 120;
/** Wave speed (units/s) and damping. */
const SPEED = 0.95;
const DAMP = 0.6;
const TAPS_PER_SPIN = 3;
const RINGS = 8;
/** Ripples that leave the pond keep going across the screen at this speed. */
const RING_SPEED = 1.6;

export class Pond {
  h = new Float32Array(G * G);
  v = new Float32Array(G * G);
  mask = new Uint8Array(G * G);
  private acc = 0;

  constructor() {
    for (let j = 0; j < G; j++)
      for (let i = 0; i < G; i++) {
        const x = -R + i * CELL;
        const y = -R + j * CELL;
        this.mask[j * G + i] = Math.hypot(x, y) < R - CELL * 0.5 ? 1 : 0;
      }
  }

  /** Push the surface down around (x, y). */
  drop(x: number, y: number, strength: number, radius = 0.06) {
    const ci = (x + R) / CELL;
    const cj = (y + R) / CELL;
    const rc = Math.ceil((radius * 2.5) / CELL);
    for (let j = Math.max(0, Math.floor(cj - rc)); j <= Math.min(G - 1, Math.ceil(cj + rc)); j++)
      for (let i = Math.max(0, Math.floor(ci - rc)); i <= Math.min(G - 1, Math.ceil(ci + rc)); i++) {
        const k = j * G + i;
        if (!this.mask[k]) continue;
        const d = Math.hypot(i - ci, j - cj) * CELL;
        this.v[k] -= strength * Math.exp(-(d * d) / (radius * radius));
      }
  }

  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    let n = 0;
    const c2 = (SPEED * SPEED) / (CELL * CELL);
    const damp = Math.exp(-DAMP * STEP);
    const { h, v, mask } = this;
    while (this.acc >= STEP) {
      this.acc -= STEP;
      n++;
      for (let j = 1; j < G - 1; j++)
        for (let i = 1; i < G - 1; i++) {
          const k = j * G + i;
          if (!mask[k]) continue;
          // Walls reflect: a missing neighbour mirrors this cell.
          const hk = h[k];
          const l = mask[k - 1] ? h[k - 1] : hk;
          const r = mask[k + 1] ? h[k + 1] : hk;
          const d = mask[k - G] ? h[k - G] : hk;
          const u = mask[k + G] ? h[k + G] : hk;
          v[k] = (v[k] + (l + r + d + u - 4 * hk) * c2 * STEP) * damp;
        }
      for (let k = 0; k < G * G; k++) h[k] += v[k] * STEP;
    }
    return n;
  }

  energy() {
    let e = 0;
    for (let k = 0; k < G * G; k += 3) e += Math.abs(this.v[k]);
    return e / ((G * G) / 3);
  }
}

/** A sandy bed with pebbles, as an RGBA texture (no DOM needed). */
function pebbleBed(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const rnd = (() => {
    let s = 7;
    return () => ((s = (s * 16807) % 2147483647) / 2147483647);
  })();
  for (let k = 0; k < size * size; k++) {
    const n = rnd() * 14;
    data.set([196 + n, 186 + n, 160 + n, 255], k * 4);
  }
  const pebbleCols = [
    [150, 152, 148],
    [178, 166, 148],
    [128, 132, 130],
    [206, 198, 184],
    [160, 138, 124],
    [118, 124, 112],
  ];
  for (let p = 0; p < 55; p++) {
    const cx = rnd() * size;
    const cy = rnd() * size;
    const rx = 5 + rnd() * 11;
    const ry = rx * (0.6 + rnd() * 0.35);
    const a = rnd() * Math.PI;
    const col = pebbleCols[Math.floor(rnd() * pebbleCols.length)];
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let y = Math.floor(cy - rx - 2); y <= cy + rx + 2; y++)
      for (let x = Math.floor(cx - rx - 2); x <= cx + rx + 2; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const u = (dx * ca + dy * sa) / rx;
        const w = (-dx * sa + dy * ca) / ry;
        const d = u * u + w * w;
        if (d > 1) continue;
        const xx = ((x % size) + size) % size;
        const yy = ((y % size) + size) % size;
        const k = (yy * size + xx) * 4;
        // Rounded: lit from the upper left, darker rim.
        const shade = 0.75 + 0.35 * (1 - d) - 0.18 * (u * 0.6 + w * -0.6);
        data[k] = Math.min(255, col[0] * shade);
        data[k + 1] = Math.min(255, col[1] * shade);
        data[k + 2] = Math.min(255, col[2] * shade);
      }
  }
  const t = new THREE.DataTexture(data, size, size);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/**
 * A round pond of clear water over pebbles. Tap or drag anywhere on it: ripples spread, bounce
 * off the rim, and carry on past the edge, wobbling the whole screen like water.
 * 3 taps = 1 spin (a drag counts a tap for every stretch of water you stir).
 */
export const ripplePond: FidgetDefinition = {
  id: 'ripple-pond',
  name: 'Ripple Pond',
  position: place('touch', 4),
  unlock: mainUnlock('glitter-globe', 4),
  palette: { bgTop: '#e3ecec', bgBottom: '#bcd0d0', ink: '#34504f' },

  create(ctx) {
    const root = new THREE.Group();
    const pond = new Pond();

    // Surface texture: normals in rg, height in b.
    const surf = new Uint8Array(G * G * 4);
    const surfTex = new THREE.DataTexture(surf, G, G);
    surfTex.magFilter = THREE.LinearFilter;
    surfTex.minFilter = THREE.LinearFilter;
    function upload() {
      const h = pond.h;
      for (let j = 0; j < G; j++)
        for (let i = 0; i < G; i++) {
          const k = j * G + i;
          const l = h[j * G + Math.max(0, i - 1)];
          const r = h[j * G + Math.min(G - 1, i + 1)];
          const d = h[Math.max(0, j - 1) * G + i];
          const u = h[Math.min(G - 1, j + 1) * G + i];
          const gx = (r - l) / (2 * CELL);
          const gy = (u - d) / (2 * CELL);
          surf[k * 4] = Math.max(0, Math.min(255, 128 + gx * 900));
          surf[k * 4 + 1] = Math.max(0, Math.min(255, 128 + gy * 900));
          surf[k * 4 + 2] = Math.max(0, Math.min(255, 128 + h[k] * 600));
          surf[k * 4 + 3] = 255;
        }
      surfTex.needsUpdate = true;
    }
    upload();

    const waterMat = new THREE.ShaderMaterial({
      uniforms: { uSurf: { value: surfTex }, uBed: { value: pebbleBed() }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec2 vP;
        varying vec3 vView;
        void main() {
          vP = position.xy;
          vUv = position.xy / ${(2 * R).toFixed(3)} + 0.5;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uSurf;
        uniform sampler2D uBed;
        varying vec2 vUv;
        varying vec2 vP;
        varying vec3 vView;
        void main() {
          vec4 s = texture2D(uSurf, vUv);
          vec2 g = (s.rg - 0.5) * (2.0 / 900.0) * 255.0 * 0.5;
          float r = length(vP) / ${R.toFixed(3)};
          // Refraction: the bed shifts against the slope, and shallow water at the edge shifts less.
          vec2 bedUv = vUv * 1.25 - g * 0.12;
          vec3 bed = texture2D(uBed, bedUv).rgb;
          // Depth tint: deeper (teal) in the middle, clearer at the shallow rim.
          float depth = 1.0 - r * r;
          vec3 water = mix(vec3(0.95, 0.98, 0.96), vec3(0.62, 0.8, 0.8), depth);
          vec3 c = bed * water;
          // Caustics: light gathers where the surface curves up.
          float curve = (s.b - 0.5) * 4.0;
          c *= 1.0 + clamp(-curve * 3.0, -0.25, 0.6) + length(g) * 0.4;
          // Sky reflection and a sun glint.
          vec3 n = normalize(vec3(-g * 1.3, 1.0));
          vec3 v = normalize(vView);
          float fres = 0.04 + 0.5 * pow(1.0 - max(dot(n, v), 0.0), 4.0);
          vec3 L = normalize(vec3(-0.4, 0.6, 1.0));
          float spec = pow(max(dot(reflect(-L, n), v), 0.0), 120.0);
          c = mix(c, vec3(0.92, 0.97, 1.0), fres) + spec * 1.6;
          // Soft edge where the water meets the stones.
          c *= 0.85 + 0.15 * smoothstep(1.0, 0.92, r);
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const water = new THREE.Mesh(new THREE.CircleGeometry(R, 128), waterMat);
    water.receiveShadow = true;
    root.add(water);

    // Rim of smooth stones.
    const stoneMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6, envMap: ctx.envMap, envMapIntensity: 0.3 });
    const stoneGeo = new THREE.SphereGeometry(1, 20, 14);
    const STONES = 46;
    const stones = new THREE.InstancedMesh(stoneGeo, stoneMat, STONES);
    const m4 = new THREE.Matrix4();
    const col = new THREE.Color();
    for (let i = 0; i < STONES; i++) {
      const a = (i / STONES) * Math.PI * 2 + Math.sin(i * 7.1) * 0.04;
      const s = 0.052 + 0.02 * Math.abs(Math.sin(i * 3.7));
      m4.compose(
        new THREE.Vector3(Math.cos(a) * (R + 0.04), Math.sin(a) * (R + 0.04), 0.0),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), a + Math.sin(i) * 0.5),
        new THREE.Vector3(s * 1.5, s, s * 0.45),
      );
      stones.setMatrixAt(i, m4);
      stones.setColorAt(i, col.set(i % 3 === 0 ? '#b9b8b2' : i % 3 === 1 ? '#d6d0c6' : '#9fa3a0').offsetHSL(0, 0, Math.sin(i * 5.3) * 0.05));
    }
    stones.castShadow = stones.receiveShadow = true;
    root.add(stones);

    // Rings that leave the pond and cross the screen.
    const ringData = Array.from({ length: RINGS }, () => new THREE.Vector4(0, 0, 99, 0));
    let nextRing = 0;
    const uniforms = { uRings: { value: ringData } };
    const screen: ScreenEffect = {
      uniforms,
      head: `uniform vec4 uRings[${RINGS}];`,
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        vec2 off = vec2(0.0);
        for (int i = 0; i < ${RINGS}; i++) {
          vec4 rg = uRings[i];
          if (rg.w <= 0.0) continue;
          vec2 d = l - rg.xy;
          float dist = length(d);
          float front = rg.z * ${RING_SPEED.toFixed(2)};
          float x = dist - front;
          // A short train of waves behind the front, fading with age and distance.
          float env = exp(-x * x / 0.09) * rg.w * exp(-rg.z * 0.9) / (1.0 + dist * 0.6);
          off += d / max(dist, 1e-3) * sin(x * 22.0) * env;
        }
        // Only outside the pond (the pond draws its own water).
        float outside = smoothstep(${(R + 0.05).toFixed(3)}, ${(R + 0.3).toFixed(3)}, length(l));
        color = texture2D(tDiffuse, toUv(l + off * 0.06 * uAmount * outside));`,
      amount: () => {
        let a = 0;
        for (const r of ringData) if (r.w > 0 && r.z < 4) a = 1;
        return a * focus;
      },
    };

    let focus = 0;
    let hold: { id: number; x: number; y: number; t: number; stir: number } | null = null;
    let taps = 0;
    let energy = 0;

    function splash(x: number, y: number, strength: number) {
      pond.drop(x, y, strength);
      const r = ringData[nextRing];
      nextRing = (nextRing + 1) % RINGS;
      r.set(x, y, 0, Math.min(1, strength / 6));
    }

    function addTaps(n: number) {
      taps += n;
      if (taps >= 1) {
        ctx.addSpins(Math.floor(taps) / TAPS_PER_SPIN);
        taps -= Math.floor(taps);
      }
    }

    // A first drop so the water is alive when you arrive.
    pond.drop(0.15, -0.1, 5);
    for (let k = 0; k < 40; k++) pond.update(1 / 60);

    return {
      object: root,
      radius: 0.95,
      screen,
      energy: () => energy,
      update(dt) {
        const n = pond.update(dt);
        if (n) upload();
        for (const r of ringData) if (r.w > 0) {
          r.z += dt;
          if (r.z > 4) r.w = 0;
        }
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
        energy += (smoothstep(0.002, 0.05, pond.energy()) - energy) * Math.min(1, dt * 4);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > R) return false;
        hold = { id: p.id, x: p.x, y: p.y, t: p.time, stir: 0 };
        splash(p.x, p.y, 6);
        addTaps(1);
        ctx.sound.ring({ level: 0.25, freq: 520 + Math.random() * 260, bend: 1.9, decay: 0.16, name: 'drop', gap: 0.03 });
        ctx.haptic(6);
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id) return;
        const d = Math.hypot(p.x - hold.x, p.y - hold.y);
        if (d < 1e-4) return;
        // Stirring: a trail of small pushes along the finger.
        if (Math.hypot(p.x, p.y) < R) pond.drop(p.x, p.y, Math.min(3, d * 40), 0.05);
        hold.stir += d;
        hold.x = p.x;
        hold.y = p.y;
        if (hold.stir > 0.8) {
          hold.stir = 0;
          addTaps(1);
          const r = ringData[nextRing];
          nextRing = (nextRing + 1) % RINGS;
          r.set(p.x, p.y, 0, 0.5);
          ctx.sound.noiseHit({ level: 0.1, freq: 700, q: 1.5, decay: 0.12, name: 'stir', gap: 0.05 });
        }
      },
      pointerUp(p) {
        if (hold && hold.id === p.id) hold = null;
      },
    };
  },
};
