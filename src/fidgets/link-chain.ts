import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { Particles } from '../core/pbd';
import { place, sideUnlock } from '../core/layout';
import { printMaterial } from '../core/print';
import { rayAtZ } from '../core/pick';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const LINKS = 13;
const L = 0.19; // joint to joint
const R = 0.062; // joint sphere: rests the upright links on the table
const TAU = Math.PI * 2;
/** How high a held end is lifted off the table. */
const LIFT = 0.32;

function wrap(a: number) {
  return a - TAU * Math.round(a / TAU);
}

/** A rounded-rectangle loop (stadium) as a tube: one chain link, long axis on x, lying in the xy plane. */
function linkGeometry() {
  const half = L / 2 + 0.012;
  const w = 0.06;
  const straight = half - w;
  const per = 4 * straight + TAU * w;
  // Walk the perimeter: bottom edge, right cap, top edge, left cap.
  const at = (t: number) => {
    let s = t * per;
    if (s < 2 * straight) return new THREE.Vector3(-straight + s, -w, 0);
    s -= 2 * straight;
    if (s < Math.PI * w) {
      const a = -Math.PI / 2 + s / w;
      return new THREE.Vector3(straight + Math.cos(a) * w, Math.sin(a) * w, 0);
    }
    s -= Math.PI * w;
    if (s < 2 * straight) return new THREE.Vector3(straight - s, w, 0);
    s -= 2 * straight;
    const a = Math.PI / 2 + s / w;
    return new THREE.Vector3(-straight + Math.cos(a) * w, Math.sin(a) * w, 0);
  };
  const path = new THREE.CatmullRomCurve3(Array.from({ length: 64 }, (_, i) => at(i / 64)), true);
  // A few-sided tube reads as printed plastic rather than wire.
  return new THREE.TubeGeometry(path, 96, 0.024, 6, true);
}

/**
 * A print-in-place chain lying on the table. Grab either end (or any link) to lift it,
 * swing it in circles, drape it over itself, or fling it and watch it coil.
 * One loop of the held point around the chain = 1 spin.
 */
export const linkChain: FidgetDefinition = {
  id: 'link-chain',
  name: 'Link Chain',
  position: place('print', 1, 1),
  unlock: sideUnlock('gear-ring', 1),
  palette: { bgTop: '#efe9e4', bgBottom: '#d9cdc4', ink: '#5d4a40' },

  create(ctx) {
    const root = new THREE.Group();
    const floor = -0.3;

    const N = LINKS + 1;
    const sim = new Particles(N, {
      gravity: [0, 0, -9.8],
      floor,
      friction: 0.55,
      damping: 0.35,
      iterations: 4,
      collide: true,
      skipNeighbors: 1,
      fence: { radius: 1.0, stiffness: 30 },
    });
    // Start in a loose open loop around the middle of the slot.
    for (let i = 0; i < N; i++) {
      const a = -2.0 + (i / (N - 1)) * 4.1;
      sim.set(i, Math.cos(a) * 0.55, Math.sin(a) * 0.55 - 0.05, floor + R);
      sim.radius[i] = R;
    }
    // Slack links (they rattle) and a bend limit so it curls but never folds flat on itself.
    for (let i = 0; i < N - 1; i++) sim.link(i, i + 1, { min: L * 0.84, max: L, rest: L });
    const maxBend = (80 * Math.PI) / 180;
    for (let i = 0; i < N - 2; i++) sim.link(i, i + 2, { min: 2 * L * 0.84 * Math.cos(maxBend / 2), max: 2 * L, rest: 2 * L });
    // Let it settle into place before the first frame.
    for (let i = 0; i < 120; i++) sim.update(1 / 60);

    const geo = linkGeometry();
    const mat = printMaterial({ color: '#ffffff', envMap: ctx.envMap, layer: 0.012, ridges: 0.6 });
    const links = new THREE.InstancedMesh(geo, mat, LINKS);
    links.castShadow = true;
    links.receiveShadow = true;
    const colA = new THREE.Color('#ee8a6d');
    const colB = new THREE.Color('#f2c46a');
    for (let i = 0; i < LINKS; i++) links.setColorAt(i, i % 2 ? colB : colA);
    root.add(links);

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const xAxis = new THREE.Vector3();
    const yAxis = new THREE.Vector3();
    const zAxis = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const tmpY = new THREE.Vector3();
    const prevY = new THREE.Vector3(0, 0, 1);
    const one = new THREE.Vector3(1, 1, 1);

    let held: { id: number; index: number; last: number; wind: number } | null = null;
    let energy = 0;
    let cooldown = 0;

    const centroid = () => {
      let x = 0;
      let y = 0;
      for (let i = 0; i < N; i++) {
        x += sim.pos[i * 3];
        y += sim.pos[i * 3 + 1];
      }
      return [x / N, y / N];
    };

    const place3 = () => {
      // Each link spans two joints.
      prevY.set(0, 0, 1);
      for (let i = 0; i < LINKS; i++) {
        const a = i * 3;
        const b = (i + 1) * 3;
        xAxis.set(sim.pos[b] - sim.pos[a], sim.pos[b + 1] - sim.pos[a + 1], sim.pos[b + 2] - sim.pos[a + 2]);
        const len = xAxis.length();
        xAxis.divideScalar(len || 1);
        // "Up" for the loop plane: world z, made perpendicular to the link.
        zAxis.set(0, 0, 1).addScaledVector(xAxis, -xAxis.z).normalize();
        yAxis.crossVectors(zAxis, xAxis);
        // Print-in-place chains lie with links rolled ±45°, so every link shows its loop.
        const roll = i % 2 ? Math.PI / 4 : -Math.PI / 4;
        const c = Math.cos(roll);
        const sn = Math.sin(roll);
        tmpY.copy(yAxis).multiplyScalar(c).addScaledVector(zAxis, sn);
        zAxis.multiplyScalar(c).addScaledVector(yAxis, -sn);
        yAxis.copy(tmpY);
        m4.makeBasis(xAxis, yAxis, zAxis);
        q.setFromRotationMatrix(m4);
        mid.set((sim.pos[a] + sim.pos[b]) / 2, (sim.pos[a + 1] + sim.pos[b + 1]) / 2, (sim.pos[a + 2] + sim.pos[b + 2]) / 2);
        m4.compose(mid, q, one);
        links.setMatrixAt(i, m4);
      }
      links.instanceMatrix.needsUpdate = true;
    };
    place3();

    return {
      object: root,
      radius: 1.1,
      energy: () => energy,
      update(dt) {
        const steps = sim.update(dt);
        if (steps > 0) {
          place3();
          // Rattle: taut snaps and link-on-link knocks.
          cooldown -= dt;
          const hit = Math.max(sim.hardestHit * 0.6, sim.impact * 0.02);
          if (hit > 0.35 && cooldown <= 0) {
            const lvl = smoothstep(0.35, 3, hit);
            ctx.sound.noiseHit({ level: 0.15 + 0.4 * lvl, freq: 900 + Math.random() * 500, q: 2.5, decay: 0.03, name: 'chain' });
            cooldown = 0.035 + Math.random() * 0.03;
          }
          let ke = 0;
          for (let i = 0; i < N; i++) {
            const v = sim.velocity(i);
            ke += v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
          }
          energy += (smoothstep(0, 4, Math.sqrt(ke / N)) - energy) * Math.min(1, dt * 6);
        } else energy *= Math.exp(-dt * 4);
      },
      pointerDown(p: FidgetPointer) {
        if (held) return false;
        // Prefer an end if one is near, otherwise the nearest link.
        let best = -1;
        let bestD = Infinity;
        for (let i = 0; i < N; i++) {
          const [x, y] = rayAtZ(p, sim.pos[i * 3 + 2]);
          const bias = i === 0 || i === N - 1 ? 0.7 : 1;
          const d = Math.hypot(x - sim.pos[i * 3], y - sim.pos[i * 3 + 1]) * bias;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        if (bestD > 0.32) return false;
        const [cx, cy] = centroid();
        held = { id: p.id, index: best, last: Math.atan2(p.y - cy, p.x - cx), wind: 0 };
        const [x, y] = rayAtZ(p, floor + LIFT);
        sim.grab(best, x, y, floor + LIFT, 2e-6);
        ctx.haptic(5);
        return true;
      },
      pointerMove(p) {
        if (!held || p.id !== held.id) return;
        const [x, y] = rayAtZ(p, floor + LIFT);
        sim.moveGrab(held.index, x, y, floor + LIFT);
        // Count loops of the held point around the rest of the chain.
        const [cx, cy] = centroid();
        const a = Math.atan2(y - cy, x - cx);
        const d = wrap(a - held.last);
        held.last = a;
        if (Math.hypot(x - cx, y - cy) > 0.12) held.wind += d;
        if (Math.abs(held.wind) >= TAU) {
          held.wind -= Math.sign(held.wind) * TAU;
          ctx.addSpins(1);
        }
      },
      pointerUp(p) {
        if (!held || p.id !== held.id) return;
        sim.release(held.index);
        held = null;
      },
    };
  },
};
