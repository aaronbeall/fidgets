import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { smoothstep } from '../core/rotor';
import { Particles } from '../core/pbd';
import { place, sideUnlock } from '../core/layout';
import { printMaterial } from '../core/print';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const NS = 24; // joints
const L = 0.1;
const FLOOR = -0.3;
const MAX_BEND = (30 * Math.PI) / 180;
const DETENT = (10 * Math.PI) / 180;
const TAU = Math.PI * 2;

function wrap(a: number) {
  return a - TAU * Math.round(a / TAU);
}

/**
 * A print-in-place flexi snake. Drag its head and the body follows in a slithering wave
 * (segments slide along their length but grip sideways, like a real snake), every joint
 * clicking through its detents. Each full turn of its heading (one coil) = 1 spin.
 */
export const flexiSnake: FidgetDefinition = {
  id: 'flexi-snake',
  name: 'Flexi Snake',
  position: place('print', 2, 1),
  unlock: sideUnlock('chainmail', 2),
  palette: { bgTop: '#e8eef0', bgBottom: '#cbd9de', ink: '#3b5560' },

  create(ctx) {
    const root = new THREE.Group();
    const sim = new Particles(NS, { floor: null, damping: 0.4, iterations: 4, fence: { radius: 1.05, stiffness: 40 } });
    for (let i = 0; i < NS; i++) {
      // Rest in a lazy S.
      const t = i / (NS - 1);
      sim.set(i, Math.sin(t * 5) * 0.35 - 0.1, 0.8 - t * 1.6 * 0.95, 0);
    }
    for (let i = 0; i < NS - 1; i++) sim.link(i, i + 1, { rest: L });
    for (let i = 0; i < NS - 2; i++) sim.link(i, i + 2, { rest: 2 * L, max: 2 * L, min: 2 * L * Math.cos(MAX_BEND / 2) });
    // Straighten the joints to exact length.
    for (let k = 0; k < 30; k++) sim.update(1 / 60);

    // Anisotropic friction: slide along the body freely, grip sideways.
    const slither = () => {
      const P = sim.pos;
      const Q = sim.prev;
      for (let i = 0; i < NS; i++) {
        if (sim.grabs.has(i)) continue;
        const a = Math.max(0, i - 1);
        const b = Math.min(NS - 1, i + 1);
        let tx = P[b * 3] - P[a * 3];
        let ty = P[b * 3 + 1] - P[a * 3 + 1];
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl;
        ty /= tl;
        const vx = P[i * 3] - Q[i * 3];
        const vy = P[i * 3 + 1] - Q[i * 3 + 1];
        const along = vx * tx + vy * ty;
        const lx = vx - along * tx;
        const ly = vy - along * ty;
        const nvx = along * tx * 0.985 + lx * 0.6;
        const nvy = along * ty * 0.985 + ly * 0.6;
        Q[i * 3] = P[i * 3] - nvx;
        Q[i * 3 + 1] = P[i * 3 + 1] - nvy;
        P[i * 3 + 2] = Q[i * 3 + 2] = 0;
      }
    };

    // Segments: rounded blocks tapering from head to tail, in a two-tone gradient filament.
    const segGeo = new RoundedBoxGeometry(L * 1.02, 0.15, 0.1, 3, 0.035);
    const mat = printMaterial({ color: '#ffffff', envMap: ctx.envMap, layer: 0.012, ridges: 0.7, up: 'z' });
    const segs = new THREE.InstancedMesh(segGeo, mat, NS - 1);
    segs.castShadow = segs.receiveShadow = true;
    segs.frustumCulled = false;
    const cHead = new THREE.Color('#3fb2a5');
    const cTail = new THREE.Color('#8c74d4');
    for (let i = 0; i < NS - 1; i++) segs.setColorAt(i, cHead.clone().lerp(cTail, i / (NS - 2)));
    root.add(segs);

    // Head with eyes.
    const head = new THREE.Group();
    const headMesh = new THREE.Mesh(new RoundedBoxGeometry(0.17, 0.17, 0.1, 4, 0.045), mat.clone());
    (headMesh.material as THREE.MeshPhysicalMaterial).color.copy(cHead);
    headMesh.castShadow = true;
    head.add(headMesh);
    const eyeGeo = new THREE.SphereGeometry(0.022, 16, 12);
    const eyeMat = new THREE.MeshStandardMaterial({ color: '#1d2326', roughness: 0.2 });
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(0.03, s * 0.05, 0.045);
      head.add(eye);
    }
    root.add(head);

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const p3 = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const bend = new Float64Array(NS);
    const detent = new Int32Array(NS);
    let heading = 0;
    let lastHeading = 0;
    let turned = 0;

    const angleOf = (i: number) => Math.atan2(sim.pos[(i + 1) * 3 + 1] - sim.pos[i * 3 + 1], sim.pos[(i + 1) * 3] - sim.pos[i * 3]);
    const draw = () => {
      for (let i = 0; i < NS - 1; i++) {
        const a = angleOf(i);
        p3.set((sim.pos[i * 3] + sim.pos[(i + 1) * 3]) / 2, (sim.pos[i * 3 + 1] + sim.pos[(i + 1) * 3 + 1]) / 2, FLOOR + 0.045);
        q.setFromAxisAngle(zAxis, a);
        const taper = 1 - (i / (NS - 1)) * 0.55;
        scl.set(1, taper, 0.6 + 0.4 * taper);
        m4.compose(p3, q, scl);
        segs.setMatrixAt(i, m4);
      }
      segs.instanceMatrix.needsUpdate = true;
      const a0 = angleOf(0);
      head.position.set(sim.pos[0] - Math.cos(a0) * 0.05, sim.pos[1] - Math.sin(a0) * 0.05, FLOOR + 0.05);
      head.rotation.z = a0 + Math.PI;
    };
    heading = lastHeading = angleOf(0) + Math.PI;
    draw();

    let held: { id: number; k: number } | null = null;
    let energy = 0;

    return {
      object: root,
      radius: 1.05,
      energy: () => energy,
      update(dt) {
        const steps = sim.update(dt, slither);
        if (!steps) {
          energy *= Math.exp(-dt * 4);
          return;
        }
        draw();
        // Joint detents click as the bend passes each step.
        for (let i = 1; i < NS - 1; i++) {
          bend[i] = wrap(angleOf(i) - angleOf(i - 1));
          const d = Math.round(bend[i] / DETENT);
          if (d !== detent[i]) {
            detent[i] = d;
            ctx.sound.noiseHit({ level: 0.12, freq: 1700 + i * 40, q: 5, decay: 0.02, name: 'flexi', gap: 0.022 });
          }
        }
        // Heading: count full turns of the head (coiling up counts as one).
        const h = angleOf(0) + Math.PI;
        heading += wrap(h - lastHeading);
        lastHeading = h;
        if (Math.abs(heading - turned) >= TAU) {
          turned += Math.sign(heading - turned) * TAU;
          ctx.addSpins(1);
        }
        let v = 0;
        for (let i = 1; i < 7; i++) {
          const [vx, vy] = sim.velocity(i);
          v += Math.hypot(vx, vy) / 6;
        }
        energy += (smoothstep(0, 2, v) - energy) * Math.min(1, dt * 6);
      },
      pointerDown(p: FidgetPointer) {
        if (held) return false;
        let best = -1;
        let bestD = Infinity;
        for (let i = 0; i < NS; i++) {
          const d = Math.hypot(p.x - sim.pos[i * 3], p.y - sim.pos[i * 3 + 1]) * (i === 0 ? 0.6 : 1);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        if (bestD > 0.22) return false;
        held = { id: p.id, k: best };
        sim.grab(best, p.x, p.y, 0, 2e-6);
        ctx.haptic(4);
        return true;
      },
      pointerMove(p) {
        if (!held || p.id !== held.id) return;
        sim.moveGrab(held.k, p.x, p.y, 0);
      },
      pointerUp(p) {
        if (!held || p.id !== held.id) return;
        sim.release(held.k);
        held = null;
      },
    };
  },
};
