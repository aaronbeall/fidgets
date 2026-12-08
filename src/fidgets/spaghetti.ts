import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { outlinePolar, slab } from '../core/shapes';
import { printMaterial } from '../core/print';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const STRANDS = 26;
const PTS = 40;
const STEP = 1 / 240;
const ITER = 4;
const AIR = 3.2;
/** Grab radius of the "fork", and how close a strand must come to be wound onto the knot. */
const REACH = 0.38;
const CAPTURE = 0.11;
/** Spins for gathering a whole mess, and for the clean print coming back. */
const GATHER_SPINS = 2.5;
const REBUILD_SPINS = 0.5;
/** Fraction gathered at which the rest rewinds by itself. */
const DONE_AT = 0.85;
const LAYERS = 16;
const STAR_R = 0.2;
const PRINT_H = 0.16;

type Mode = 'clean' | 'mess' | 'rewind';

/**
 * A 3D print that fails on purpose. Press the neat little print and it bursts into a tangle of
 * glowing filament flung across the screen. Then twirl it up like spaghetti on a fork: drag
 * through the strands and they wind round your finger into a knot. Gather most of it and the
 * strands rewind, and the print builds itself back up, layer by layer.
 * Gathering a whole mess = 2.5 spins, plus half a spin when the print is rebuilt.
 */
export const spaghetti: FidgetDefinition = {
  id: 'spaghetti',
  name: 'Spaghetti',
  position: place('print', 6, 1),
  unlock: sideUnlock('endless-chain', 6),
  palette: { bgTop: '#1d1a26', bgBottom: '#0f0d15', ink: '#d9cfe8' },

  create(ctx) {
    const root = new THREE.Group();

    // Bed and the print on it.
    const bed = new THREE.Mesh(
      slab(outlinePolar(() => 0.36, 4).map((v) => v.clone().rotateAround(new THREE.Vector2(), Math.PI / 4)), { depth: 0.04, bevel: 0.012 }),
      new THREE.MeshStandardMaterial({ color: '#2b2733', roughness: 0.85, metalness: 0.1 }),
    );
    bed.position.z = -0.03;
    bed.receiveShadow = true;
    root.add(bed);
    const starGeo = slab(outlinePolar((a) => STAR_R * (1 + 0.3 * Math.cos(5 * a)), 160), { depth: PRINT_H, bevel: 0.008, bevelSegments: 2 });
    starGeo.translate(0, 0, PRINT_H / 2);
    const printMat = printMaterial({ color: '#ff4fa8', silk: true, envMap: ctx.envMap, layer: PRINT_H / LAYERS, ridges: 0.8, up: 'z' });
    const print = new THREE.Mesh(starGeo, printMat);
    print.castShadow = true;
    root.add(print);

    // Strands: verlet ropes, drawn as glowing ribbons in one mesh.
    const N = STRANDS * PTS;
    const px = new Float32Array(N);
    const py = new Float32Array(N);
    const ox = new Float32Array(N);
    const oy = new Float32Array(N);
    const tx = new Float32Array(N); // where the burst flings each point
    const ty = new Float32Array(N);
    const caught = new Uint8Array(N);
    const orbitA = new Float32Array(N);
    const orbitR = new Float32Array(N);
    const seg = new Float32Array(STRANDS);
    const hue = new Float32Array(STRANDS);

    const verts = new Float32Array(N * 2 * 3);
    const colors = new Float32Array(N * 2 * 3);
    const idx: number[] = [];
    for (let s = 0; s < STRANDS; s++) {
      for (let i = 0; i < PTS - 1; i++) {
        const a = (s * PTS + i) * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const ribbonGeo = new THREE.BufferGeometry();
    ribbonGeo.setAttribute('position', new THREE.BufferAttribute(verts, 3).setUsage(THREE.DynamicDrawUsage));
    ribbonGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    ribbonGeo.setIndex(idx);
    const ribbons = new THREE.Mesh(ribbonGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, depthWrite: false }));
    ribbons.frustumCulled = false;
    ribbons.renderOrder = 2;
    root.add(ribbons);

    let mode: Mode = 'clean';
    let build = 1; // 0..1 how much of the print stands
    let rewindT = 0;
    let finger: { id: number; x: number; y: number } | null = null;
    const knot = new THREE.Vector2();
    let knotSpin = 0;
    let caughtCount = 0;
    let calm = 0; // seconds until the flung strands can be gathered
    let paid = 0; // fraction of the gather already paid out in spins
    let acc = 0;
    let fingerSpeed = 0;
    let lastFx = 0;
    let lastFy = 0;
    const fizz = ctx.sound.hum(900);
    const c = new THREE.Color();

    const burst = () => {
      mode = 'mess';
      caught.fill(0);
      caughtCount = 0;
      paid = 0;
      for (let s = 0; s < STRANDS; s++) {
        // Each strand: a curly path flung outward from a point on the print's edge.
        const a0 = (s / STRANDS) * Math.PI * 2 + Math.random() * 0.4;
        const len = 1.3 + Math.random() * 1.4;
        seg[s] = len / (PTS - 1);
        hue[s] = Math.random();
        let x = Math.cos(a0) * STAR_R;
        let y = Math.sin(a0) * STAR_R;
        let dir = a0 + (Math.random() - 0.5) * 0.8;
        const curl = (Math.random() < 0.5 ? -1 : 1) * (0.25 + Math.random() * 0.5);
        const wob = 2 + Math.random() * 4;
        for (let i = 0; i < PTS; i++) {
          const k = s * PTS + i;
          tx[k] = x;
          ty[k] = y;
          dir += curl * 0.35 + Math.sin(i / wob) * 0.35;
          x += Math.cos(dir) * seg[s];
          y += Math.sin(dir) * seg[s];
          // Keep the mess within a couple of units of the printer.
          const r = Math.hypot(x, y);
          if (r > 2.1) {
            x *= 2.1 / r;
            y *= 2.1 / r;
            dir += Math.PI * 0.6;
          }
        }
        // Start on the print, already moving toward the flung shape (air drag brings it to rest there).
        for (let i = 0; i < PTS; i++) {
          const k = s * PTS + i;
          const sx = Math.cos(a0) * STAR_R * 0.8;
          const sy = Math.sin(a0) * STAR_R * 0.8;
          px[k] = sx;
          py[k] = sy;
          const vx = (tx[k] - sx) * AIR;
          const vy = (ty[k] - sy) * AIR;
          ox[k] = sx - vx * STEP;
          oy[k] = sy - vy * STEP;
        }
      }
      build = 0.12;
      calm = 0.6;
      ctx.sound.noiseHit({ level: 0.5, freq: 600, q: 0.5, decay: 0.5, type: 'lowpass', name: 'burst' });
      ctx.sound.noiseHit({ level: 0.3, freq: 5000, q: 0.7, decay: 0.35, name: 'burst-hiss' });
      ctx.haptic(30);
    };

    const solve = () => {
      const keep = Math.exp(-AIR * STEP);
      const spin = finger ? 7 + fingerSpeed * 2 : 1.5;
      knotSpin += spin * STEP;
      for (let k = 0; k < N; k++) {
        if (caught[k]) {
          // Wound on the knot: round and round with it.
          const a = orbitA[k] + knotSpin;
          const nx = knot.x + Math.cos(a) * orbitR[k];
          const ny = knot.y + Math.sin(a) * orbitR[k] * 0.8;
          ox[k] = px[k];
          oy[k] = py[k];
          px[k] = nx;
          py[k] = ny;
          continue;
        }
        const vx = (px[k] - ox[k]) * keep;
        const vy = (py[k] - oy[k]) * keep;
        ox[k] = px[k];
        oy[k] = py[k];
        px[k] += vx;
        py[k] += vy;
        if (finger && calm <= 0) {
          // The fork: nearby strands are drawn in, and wound on once they're close.
          const dx = knot.x - px[k];
          const dy = knot.y - py[k];
          const d = Math.hypot(dx, dy);
          if (d < CAPTURE) {
            caught[k] = 1;
            caughtCount++;
            orbitA[k] = Math.atan2(-dy, -dx) - knotSpin;
            orbitR[k] = 0.03 + 0.03 * Math.sqrt(caughtCount / N) * 3 * Math.random();
          } else if (d < REACH) {
            const pull = (1 - d / REACH) * 9 * STEP;
            px[k] += dx * pull;
            py[k] += dy * pull;
          }
        }
      }
      for (let it = 0; it < ITER; it++) {
        for (let s = 0; s < STRANDS; s++) {
          const L = seg[s];
          for (let i = 0; i < PTS - 1; i++) {
            const a = s * PTS + i;
            const b = a + 1;
            const dx = px[b] - px[a];
            const dy = py[b] - py[a];
            const d = Math.hypot(dx, dy);
            if (d <= L || d < 1e-6) continue;
            const wa = caught[a] ? 0 : 1;
            const wb = caught[b] ? 0 : 1;
            const w = wa + wb;
            if (!w) continue;
            const corr = (d - L) / d;
            px[a] += dx * corr * (wa / w);
            py[a] += dy * corr * (wa / w);
            px[b] -= dx * corr * (wb / w);
            py[b] -= dy * corr * (wb / w);
          }
        }
      }
    };

    const draw = (time: number) => {
      ribbons.visible = mode !== 'clean';
      if (!ribbons.visible) return;
      const fade = mode === 'rewind' ? 1 - smoothstep(0.55, 1, rewindT) : 1;
      for (let s = 0; s < STRANDS; s++) {
        c.setHSL(hue[s], 1, 0.5);
        for (let i = 0; i < PTS; i++) {
          const k = s * PTS + i;
          const pa = Math.max(0, i - 1) + s * PTS;
          const pb = Math.min(PTS - 1, i + 1) + s * PTS;
          let nx = -(py[pb] - py[pa]);
          let ny = px[pb] - px[pa];
          const nl = Math.hypot(nx, ny) || 1;
          const taper = Math.min(1, i / 3, (PTS - 1 - i) / 3) * 0.6 + 0.4;
          const w = 0.0085 * taper;
          nx = (nx / nl) * w;
          ny = (ny / nl) * w;
          const z = 0.12 + (caught[k] ? 0.03 : 0) + s * 0.0006;
          const v = k * 6;
          verts[v] = px[k] + nx;
          verts[v + 1] = py[k] + ny;
          verts[v + 2] = z;
          verts[v + 3] = px[k] - nx;
          verts[v + 4] = py[k] - ny;
          verts[v + 5] = z;
          // Neon, with a slow pulse running along each strand.
          const pulse = 1.15 + 0.35 * Math.sin(i * 0.5 - time * 3 + s);
          const br = pulse * fade;
          colors[v] = colors[v + 3] = c.r * br;
          colors[v + 1] = colors[v + 4] = c.g * br;
          colors[v + 2] = colors[v + 5] = c.b * br;
        }
      }
      (ribbonGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (ribbonGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    };

    const nearMess = (x: number, y: number) => {
      if (mode !== 'mess') return false;
      for (let k = 0; k < N; k += 2) if (Math.abs(px[k] - x) < REACH && Math.abs(py[k] - y) < REACH) return true;
      return false;
    };

    return {
      object: root,
      radius: 0.42,
      energy: () => (mode === 'mess' ? 0.4 + 0.6 * smoothstep(0, 3, fingerSpeed) : mode === 'rewind' ? 0.8 : 0),
      glow: () => (mode === 'clean' ? 0.1 : 0.55),
      update(dt, time) {
        dt = Math.min(dt, 0.05);
        if (finger) {
          const sp = Math.hypot(finger.x - lastFx, finger.y - lastFy) / Math.max(dt, 1e-3);
          fingerSpeed += (sp - fingerSpeed) * Math.min(1, dt * 6);
          lastFx = finger.x;
          lastFy = finger.y;
          knot.set(finger.x, finger.y);
        } else {
          fingerSpeed *= Math.exp(-dt * 4);
        }
        calm -= dt;
        if (mode === 'mess') {
          const before = caughtCount;
          acc += dt;
          while (acc >= STEP) {
            acc -= STEP;
            solve();
          }
          if (caughtCount > before) {
            ctx.sound.tick(0.12, 0.8 + Math.random() * 0.4);
          }
          const frac = caughtCount / N;
          const owed = Math.min(frac, DONE_AT) / DONE_AT;
          if (owed > paid + 0.004) {
            ctx.addSpins((owed - paid) * GATHER_SPINS);
            paid = owed;
          }
          if (frac >= DONE_AT) {
            mode = 'rewind';
            rewindT = 0;
            ctx.sound.ring({ level: 0.25, freq: 520, bend: 1.5, decay: 0.8, overtone: 2, name: 'rewind' });
          }
        } else if (mode === 'rewind') {
          // Everything spools back into the print, which rebuilds layer by layer.
          rewindT = Math.min(1, rewindT + dt / 1.4);
          const k = 1 - Math.exp(-dt * 6);
          for (let i = 0; i < N; i++) {
            const s = Math.floor(i / PTS);
            const a = (s / STRANDS) * Math.PI * 2;
            px[i] += (Math.cos(a) * STAR_R * 0.6 - px[i]) * k;
            py[i] += (Math.sin(a) * STAR_R * 0.6 - py[i]) * k;
          }
          build = Math.max(build, smoothstep(0.15, 1, rewindT));
          if (rewindT >= 1) {
            mode = 'clean';
            build = 1;
            ctx.addSpins(REBUILD_SPINS);
            ctx.sound.chime();
          }
        }
        // The print grows in whole layers.
        const layers = Math.max(1, Math.round(build * LAYERS));
        print.scale.z = layers / LAYERS;
        fizz.set(ctx.isFocused() && finger && mode === 'mess' ? 0.12 * smoothstep(0.2, 3, fingerSpeed) : 0, 0.5);
        draw(time);
      },
      claims: nearMess,
      pointerDown(p: FidgetPointer) {
        if (finger) return false;
        if (mode === 'clean') {
          if (Math.hypot(p.x, p.y) > 0.4) return false;
          burst();
          // The same press can start gathering straight away.
        } else if (mode === 'rewind') {
          return false;
        } else if (Math.hypot(p.x, p.y) > 0.5 && !nearMess(p.x, p.y)) {
          return false;
        }
        finger = { id: p.id, x: p.x, y: p.y };
        lastFx = p.x;
        lastFy = p.y;
        // Pick the knot up where the finger lands (wound strands come with it).
        knot.set(p.x, p.y);
        return true;
      },
      pointerMove(p) {
        if (!finger || p.id !== finger.id) return;
        finger.x = p.x;
        finger.y = p.y;
      },
      pointerUp(p) {
        if (!finger || p.id !== finger.id) return;
        finger = null;
      },
      dispose() {
        fizz.set(0, 0);
      },
    };
  },
};
