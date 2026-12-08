import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import type { FidgetDefinition, ScreenEffect } from '../core/types';

const STEP = 1 / 120;
/** The sky band. */
const W = 2.0;
const H = 1.3;
const N = 64;
/** Rest height of the curtain's lower edge. */
const BASE = -0.22;
/** Width of the band you sweep across that counts as one spin. */
const SWEEP = W * 0.8;

/**
 * The northern lights over a dark ridge of pines. Drag across the sky and the curtain follows your
 * hand, folding and rippling as it settles; sweep fast and it splits into green, teal and violet
 * sheets that slowly slide back together. The canvas sinks into night around it.
 * 1 full sweep across the sky = 1 spin.
 */
export const aurora: FidgetDefinition = {
  id: 'aurora',
  name: 'Aurora',
  position: place('flow', 5, 1),
  unlock: sideUnlock('comet', 5),
  palette: { bgTop: '#1d2a3c', bgBottom: '#0c1420', ink: '#dcefea' },

  create(ctx) {
    const root = new THREE.Group();

    // Three sheets (green, teal, violet). Each is a string of N heights along the band, a wave
    // that carries ripples sideways. Green follows the hand; teal follows green and violet follows
    // teal through soft springs, so slow drags keep them together and fast ones pull them apart.
    const d = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
    const v = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
    const glow = new Float32Array(N).fill(0.4);
    const chainU = Array.from({ length: N }, () => new THREE.Vector4());
    const uniforms = {
      uChain: { value: chainU },
      uTime: { value: 0 },
      uPhase: { value: 0 },
      uFade: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec4 uChain[${N}];
        uniform float uTime;
        uniform float uPhase;
        uniform float uFade;
        varying vec2 vP;
        float hash(float n) { return fract(sin(n) * 43758.5453); }
        float noise(float x) { float i = floor(x); float f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(hash(i), hash(i + 1.0), f); }
        vec4 chainAt(float x) {
          float u = clamp((x / ${W.toFixed(2)} + 0.5) * ${(N - 1).toFixed(1)}, 0.0, ${(N - 1).toFixed(1)});
          int i = int(floor(u));
          int j = min(i + 1, ${N - 1});
          return mix(uChain[i], uChain[j], fract(u));
        }
        float sheet(float y, float edge, float height, float rays) {
          float above = y - edge;
          float lower = smoothstep(-0.025, 0.015, above);
          return lower * exp(-max(above, 0.0) / height) * rays;
        }
        void main() {
          vec4 c = chainAt(vP.x);
          // Slope of the green sheet: where it folds toward us it looks brighter.
          vec4 c2 = chainAt(vP.x + 0.02);
          float fold = 1.0 + 3.0 * min(1.0, abs(c2.x - c.x) / 0.02 * 0.5);
          float base = ${BASE.toFixed(3)};
          // Fine vertical rays drifting sideways.
          float rx = vP.x * 9.0 + uPhase;
          float rays = 0.35 + 0.45 * noise(rx * 1.7 + uTime * 0.15) + 0.4 * pow(noise(rx * 4.3 - uTime * 0.3 + vP.y * 0.4), 2.0);
          // The lower edge frays a little with the rays.
          float fray = (noise(rx * 2.3 + uTime * 0.2) - 0.5) * 0.03;
          float g = sheet(vP.y, base + c.x + fray, 0.15, rays);
          float t = sheet(vP.y, base + c.y + 0.07 + fray, 0.2, rays);
          float vi = sheet(vP.y, base + c.z + 0.16 + fray, 0.26, rays);
          vec3 col = vec3(0.15, 1.0, 0.45) * g * 1.15 + vec3(0.05, 0.75, 0.85) * t * 0.6 + vec3(0.55, 0.25, 1.0) * vi * 0.55;
          col *= c.w * fold;
          // Soft edges all round the band so it melts into the sky.
          float ex = 1.0 - smoothstep(${(W / 2 - 0.5).toFixed(3)}, ${(W / 2).toFixed(3)}, abs(vP.x));
          float ey = 1.0 - smoothstep(${(H / 2 - 0.5).toFixed(3)}, ${(H / 2).toFixed(3)}, vP.y);
          col *= ex * ey * uFade;
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(W, H), mat);
    root.add(sky);

    // A ridge of pines in silhouette along the bottom.
    const ridge = new THREE.Shape();
    const y0 = -H / 2 - 0.02;
    ridge.moveTo(-W / 2, y0);
    let x = -W / 2;
    const hill = (x: number) => -0.43 + 0.06 * Math.sin(x * 2.1 + 0.6) + 0.035 * Math.sin(x * 5.3);
    ridge.lineTo(x, hill(x));
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    while (x < W / 2) {
      const w = 0.035 + rnd() * 0.05;
      const tall = 0.05 + rnd() * 0.12 * (1 - Math.abs(x) / W);
      const gy = hill(x + w / 2);
      // A pine: a few stepped tiers to a point.
      ridge.lineTo(x + w * 0.1, gy + tall * 0.25);
      ridge.lineTo(x + w * 0.3, gy + tall * 0.55);
      ridge.lineTo(x + w * 0.5, gy + tall);
      ridge.lineTo(x + w * 0.7, gy + tall * 0.55);
      ridge.lineTo(x + w * 0.9, gy + tall * 0.25);
      x += w * (0.8 + rnd() * 0.9);
      ridge.lineTo(x, hill(x));
    }
    ridge.lineTo(W / 2, hill(W / 2));
    ridge.lineTo(W / 2, y0);
    // Dark pines that fade out at the ends and toward the bottom, so the ridge has no box edges.
    const ridgeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          float a = 1.0 - smoothstep(${(W / 2 - 0.45).toFixed(3)}, ${(W / 2).toFixed(3)}, abs(vP.x));
          a *= smoothstep(${(-H / 2 - 0.02).toFixed(3)}, ${(-H / 2 + 0.12).toFixed(3)}, vP.y);
          gl_FragColor = vec4(vec3(0.0, 0.003, 0.005), a * 0.95);
          #include <colorspace_fragment>
        }`,
    });
    const ridgeMesh = new THREE.Mesh(new THREE.ShapeGeometry(ridge), ridgeMat);
    ridgeMesh.position.z = 0.01;
    root.add(ridgeMesh);

    // Rest shape: a gentle S-curve that breathes.
    const rest = (i: number, t: number) => {
      const s = i / (N - 1) - 0.5;
      return 0.09 * Math.sin(s * 5.2 + t * 0.21) + 0.05 * Math.sin(s * 11 - t * 0.33);
    };
    for (let L = 0; L < 3; L++) for (let i = 0; i < N; i++) d[L][i] = rest(i, 0);

    let hand: { id: number; x: number; y: number; vx: number; t: number; lastX: number } | null = null;
    let phase = 0;
    let phaseV = 0.25;
    let energy = 0;
    let focus = 0;
    let acc = 0;
    let simT = 0;
    let travel = 0;
    const hum = ctx.sound.hum(240);

    function step(h: number) {
      simT += h;
      const dx = W / (N - 1);
      for (let L = 0; L < 3; L++) {
        const dl = d[L];
        const vl = v[L];
        for (let i = 0; i < N; i++) {
          const l = dl[Math.max(0, i - 1)];
          const r = dl[Math.min(N - 1, i + 1)];
          // Tension carries ripples along; a soft pull back to the breathing rest shape.
          let a = ((l + r - 2 * dl[i]) / (dx * dx)) * 0.35 + (rest(i, simT) - dl[i]) * 1.2 - vl[i] * 1.1;
          if (L > 0) a += (d[L - 1][i] - dl[i]) * 14 - (vl[i] - v[L - 1][i]) * 1.5;
          vl[i] += a * h;
        }
        for (let i = 0; i < N; i++) dl[i] += vl[i] * h;
      }
      if (hand) {
        // The green sheet's edge is drawn to the hand, strongest right under it.
        const target = THREE.MathUtils.clamp(hand.y - BASE - 0.05, -0.3, 0.55);
        for (let i = 0; i < N; i++) {
          const xi = (i / (N - 1) - 0.5) * W;
          const w = Math.exp(-((xi - hand.x) ** 2) / (2 * 0.13 * 0.13));
          if (w < 0.01) continue;
          v[0][i] += ((target - d[0][i]) * 60 - v[0][i] * 4) * w * h;
          glow[i] = Math.min(1.25, glow[i] + w * h * (2.5 + Math.abs(hand.vx) * 2));
        }
      }
      for (let i = 0; i < N; i++) glow[i] += (0.42 + 0.12 * Math.sin(i * 0.31 + simT * 0.4) - glow[i]) * h * 0.45;
      // The rays drift with the hand's sweep, then settle to a slow crawl.
      phaseV += ((hand ? -hand.vx * 4 : 0.25) - phaseV) * h * (hand ? 6 : 0.8);
      phase += phaseV * h;
    }

    const nightU = { uNight: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms: nightU,
      head: 'uniform float uNight;',
      main: /* glsl */ `
        vec4 base = texture2D(tDiffuse, vUv);
        vec2 l = toLocal(vUv);
        // Night falls around the sky band; the aurora's own light is left untouched.
        float k = uAmount * uNight;
        float far = smoothstep(0.6, 1.8, length(l * vec2(0.7, 1.0)));
        vec3 col = mix(base.rgb, base.rgb * vec3(0.3, 0.38, 0.45), k * (0.55 + 0.3 * far));
        // A faint green cast low around the band, as if lit by it.
        col += vec3(0.02, 0.07, 0.05) * k * exp(-length(l) * 1.2);
        color = vec4(col, base.a);`,
      amount: () => focus,
    };

    return {
      object: root,
      radius: 1.0,
      screen,
      energy: () => energy,
      glow: () => 0.55 + 0.3 * energy,
      update(dt, time) {
        acc += Math.min(dt, 0.1);
        while (acc >= STEP) {
          acc -= STEP;
          step(STEP);
        }
        for (let i = 0; i < N; i++) chainU[i].set(d[0][i], d[1][i], d[2][i], glow[i]);
        uniforms.uTime.value = time;
        uniforms.uPhase.value = phase;
        let split = 0;
        for (let i = 0; i < N; i += 4) split = Math.max(split, Math.abs(d[0][i] - d[2][i]));
        const target = hand ? Math.min(1, 0.4 + Math.abs(hand.vx) * 0.25) : 0;
        energy += (Math.max(target, smoothstep(0.02, 0.2, split)) - energy) * Math.min(1, dt * 3);
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2);
        nightU.uNight.value = 0.75 + 0.25 * energy;
        hum.set(ctx.isFocused() ? energy * 0.35 : 0, 0.1 + 0.3 * energy);
        if (travel > 0.02) {
          ctx.addSpins(travel);
          travel = 0;
        }
      },
      pointerDown(p) {
        if (hand || Math.abs(p.x) > W / 2 || Math.abs(p.y) > H / 2) return false;
        hand = { id: p.id, x: p.x, y: p.y, vx: 0, t: p.time, lastX: p.x };
        return true;
      },
      pointerMove(p) {
        if (!hand || p.id !== hand.id) return;
        const dt = Math.max(1e-3, p.time - hand.t);
        const k = 1 - Math.exp(-dt / 0.06);
        hand.vx += ((p.x - hand.x) / dt - hand.vx) * k;
        travel += Math.abs(p.x - hand.x) / SWEEP;
        hand.x = THREE.MathUtils.clamp(p.x, -W / 2, W / 2);
        hand.y = p.y;
        hand.t = p.time;
      },
      pointerUp(p) {
        if (hand && p.id === hand.id) hand = null;
      },
      dispose() {
        hum.set(0, 0);
      },
    };
  },
};
