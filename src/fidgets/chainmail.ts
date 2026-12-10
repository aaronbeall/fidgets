import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { smoothstep } from '../core/rotor';
import { Particles } from '../core/pbd';
import { place, mainUnlock } from '../core/layout';
import { printMaterial } from '../core/print';
import { rayAtZ } from '../core/pick';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const G = 13; // tiles per side
const D = 0.118; // tile spacing when stretched flat
const FLOOR = -0.3;
const LIFT = 0.5;
const R = D * 0.36; // collision radius per tile
/** Drag distance (units, held tile) per spin; a big fling adds one more. */
const DRAG_PER_SPIN = 3;

/** One printed chainmail tile: a small rounded plate with a raised ring on top. */
function tileGeometry() {
  const plate = new THREE.CylinderGeometry(D * 0.42, D * 0.44, 0.02, 6).rotateX(Math.PI / 2).rotateZ(Math.PI / 6);
  const ringGeo = new THREE.TorusGeometry(D * 0.26, 0.011, 6, 18);
  ringGeo.translate(0, 0, 0.014);
  // Same attributes on both (torus and cylinder both have uv + normal).
  return mergeGeometries([plate.toNonIndexed(), ringGeo.toNonIndexed()])!;
}

/**
 * A sheet of print-in-place chainmail: hundreds of linked tiles in silk filament. Pick it up by
 * any tile and it drapes from your finger; drag, scrunch, or fling it and it ripples, folds over
 * itself and settles. Big flings and long drags earn spins.
 */
export const chainmail: FidgetDefinition = {
  id: 'chainmail',
  name: 'Chainmail',
  position: place('print', 2),
  unlock: mainUnlock('gear-ring', 2),
  palette: { bgTop: '#e9e9ee', bgBottom: '#cfd0db', ink: '#44465a' },

  create(ctx) {
    const root = new THREE.Group();
    const N = G * G;
    const sim = new Particles(N, {
      gravity: [0, 0, -9.8],
      floor: FLOOR,
      friction: 0.45,
      damping: 0.6,
      step: 1 / 180,
      iterations: 2,
      collide: true,
      fence: { radius: 1.1, stiffness: 20 },
    });
    const at = (i: number, j: number) => j * G + i;
    for (let j = 0; j < G; j++)
      for (let i = 0; i < G; i++) {
        const k = at(i, j);
        // Start slightly rotated and rumpled so it looks dropped, not placed.
        const x = (i - (G - 1) / 2) * D * 0.97;
        const y = (j - (G - 1) / 2) * D * 0.97;
        const a = 0.35;
        sim.set(k, x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), FLOOR + R + 0.002);
        sim.radius[k] = R;
      }
    const link = (a: number, b: number, rest: number, slack: number) => sim.link(a, b, { rest, max: rest, min: rest * slack });
    for (let j = 0; j < G; j++)
      for (let i = 0; i < G; i++) {
        // Links can bunch up (scrunch) but never stretch past the ring size.
        if (i < G - 1) link(at(i, j), at(i + 1, j), D, 0.55);
        if (j < G - 1) link(at(i, j), at(i, j + 1), D, 0.55);
        if (i < G - 1 && j < G - 1) {
          link(at(i, j), at(i + 1, j + 1), D * Math.SQRT2, 0.5);
          link(at(i + 1, j), at(i, j + 1), D * Math.SQRT2, 0.5);
        }
        // Loose bend limits: it folds, but not to a knife edge.
        if (i < G - 2) sim.link(at(i, j), at(i + 2, j), { rest: 2 * D, max: 2 * D, min: D * 0.9 });
        if (j < G - 2) sim.link(at(i, j), at(i, j + 2), { rest: 2 * D, max: 2 * D, min: D * 0.9 });
      }
    for (let k = 0; k < 60; k++) sim.update(1 / 60);

    const mat = printMaterial({ color: '#ffffff', silk: true, envMap: ctx.envMap, layer: 0.006, ridges: 0.4 });
    const tiles = new THREE.InstancedMesh(tileGeometry(), mat, N);
    tiles.castShadow = true;
    tiles.receiveShadow = true;
    tiles.frustumCulled = false;
    // Silk gradient filament: copper to rose gold across the sheet.
    const c0 = new THREE.Color('#d38b5d');
    const c1 = new THREE.Color('#e8b7a8');
    const c2 = new THREE.Color('#c9a35a');
    for (let j = 0; j < G; j++)
      for (let i = 0; i < G; i++) {
        const t = (i + j) / (2 * (G - 1));
        const c = t < 0.5 ? c0.clone().lerp(c1, t * 2) : c1.clone().lerp(c2, (t - 0.5) * 2);
        tiles.setColorAt(at(i, j), c);
      }
    root.add(tiles);

    const m4 = new THREE.Matrix4();
    const u = new THREE.Vector3();
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    const p = new THREE.Vector3();
    const P = sim.pos;
    const vec = (k: number, out: THREE.Vector3) => out.set(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]);
    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const draw = () => {
      for (let j = 0; j < G; j++)
        for (let i = 0; i < G; i++) {
          const k = at(i, j);
          // Local frame from the neighbours.
          vec(at(Math.min(G - 1, i + 1), j), tmpA);
          vec(at(Math.max(0, i - 1), j), tmpB);
          u.subVectors(tmpA, tmpB).normalize();
          vec(at(i, Math.min(G - 1, j + 1)), tmpA);
          vec(at(i, Math.max(0, j - 1)), tmpB);
          v.subVectors(tmpA, tmpB);
          n.crossVectors(u, v).normalize();
          if (n.lengthSq() < 0.5) n.set(0, 0, 1);
          v.crossVectors(n, u).normalize();
          vec(k, p);
          p.z -= R * 0.6;
          m4.makeBasis(u, v, n).setPosition(p);
          tiles.setMatrixAt(k, m4);
        }
      tiles.instanceMatrix.needsUpdate = true;
    };
    draw();

    let held: { id: number; k: number; travel: number; lx: number; ly: number } | null = null;
    let energy = 0;
    let rustleCooldown = 0;

    return {
      object: root,
      radius: 1.1,
      energy: () => energy,
      update(dt) {
        const steps = sim.update(dt);
        if (steps) draw();
        // Rustle: a dry metallic-plastic shimmer when tiles knock.
        rustleCooldown -= dt;
        if (steps && sim.hardestHit > 0.4 && rustleCooldown <= 0) {
          const lvl = smoothstep(0.4, 3, sim.hardestHit);
          ctx.sound.noiseHit({ level: 0.06 + lvl * 0.25, freq: 3500 + Math.random() * 2500, q: 1.5, decay: 0.04, name: 'mail' });
          rustleCooldown = 0.03 + Math.random() * 0.04;
        }
        let s = 0;
        for (let k = 0; k < N; k += 7) {
          const [vx, vy, vz] = sim.velocity(k);
          s += Math.hypot(vx, vy, vz);
        }
        s /= N / 7;
        energy += (smoothstep(0, 2, s) - energy) * Math.min(1, dt * 6);
      },
      pointerDown(p: FidgetPointer) {
        if (held) return false;
        let best = -1;
        let bestD = Infinity;
        for (let k = 0; k < N; k++) {
          const [x, y] = rayAtZ(p, P[k * 3 + 2]);
          const d = Math.hypot(x - P[k * 3], y - P[k * 3 + 1]);
          if (d < bestD) {
            bestD = d;
            best = k;
          }
        }
        if (bestD > 0.25) return false;
        const [x, y] = rayAtZ(p, FLOOR + LIFT);
        held = { id: p.id, k: best, travel: 0, lx: x, ly: y };
        sim.grab(best, x, y, FLOOR + LIFT, 3e-6);
        ctx.haptic(5);
        return true;
      },
      pointerMove(p) {
        if (!held || p.id !== held.id) return;
        const [x, y] = rayAtZ(p, FLOOR + LIFT);
        sim.moveGrab(held.k, x, y, FLOOR + LIFT);
        held.travel += Math.hypot(x - held.lx, y - held.ly);
        held.lx = x;
        held.ly = y;
        while (held.travel >= DRAG_PER_SPIN) {
          held.travel -= DRAG_PER_SPIN;
          ctx.addSpins(1);
        }
      },
      pointerUp(p) {
        if (!held || p.id !== held.id) return;
        const [vx, vy] = sim.grabVelocity(held.k);
        if (Math.hypot(vx, vy) > 2.2) {
          ctx.addSpins(1);
          ctx.sound.noiseHit({ level: 0.35, freq: 4200, q: 0.8, decay: 0.12, name: 'fling' });
        }
        sim.release(held.k);
        held = null;
      },
    };
  },
};
