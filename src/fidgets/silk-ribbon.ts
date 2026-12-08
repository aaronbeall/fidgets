import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { Particles } from '../core/pbd';
import { place, sideUnlock } from '../core/layout';
import { rayAtZ } from '../core/pick';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const NR = 40; // particles along each edge
const SEG = 0.064;
const WIDTH = 0.12;
const FLOOR = -0.3;
const LIFT = 0.55;
const TAU = Math.PI * 2;

/**
 * A long satin ribbon. Pick it up anywhere (the ends are easiest) and draw it through the air:
 * it flows, folds over and slowly drifts back down. The sheen shifts colour as it twists.
 * Each loop the held point makes around the ribbon = 1 spin.
 */
export const silkRibbon: FidgetDefinition = {
  id: 'silk-ribbon',
  name: 'Silk Ribbon',
  position: place('flow', 2, 1),
  unlock: sideUnlock('sand-garden', 2),
  palette: { bgTop: '#ece9f3', bgBottom: '#d3cde3', ink: '#4a4268' },

  create(ctx) {
    const root = new THREE.Group();
    // A ladder of particles: edge A is 0..NR-1, edge B is NR..2NR-1.
    const sim = new Particles(NR * 2, {
      gravity: [0, 0, -2.2],
      damping: 2.6,
      floor: FLOOR,
      friction: 0.5,
      iterations: 3,
      fence: { radius: 1.15, stiffness: 25 },
    });
    for (let i = 0; i < NR; i++) {
      const t = i / (NR - 1);
      const a = (t - 0.5) * 5.2;
      const x = Math.sin(a) * 0.5;
      const y = (t - 0.5) * 1.6;
      // Edge offset perpendicular to the path.
      const dx = Math.cos(a) * 0.5 * 5.2;
      const dy = 1.6;
      const l = Math.hypot(dx, dy);
      const nx = -dy / l;
      const ny = dx / l;
      sim.set(i, x + (nx * WIDTH) / 2, y + (ny * WIDTH) / 2, FLOOR + 0.01);
      sim.set(NR + i, x - (nx * WIDTH) / 2, y - (ny * WIDTH) / 2, FLOOR + 0.01);
      sim.radius[i] = sim.radius[NR + i] = 0.005;
    }
    const diag = Math.hypot(SEG, WIDTH);
    for (let i = 0; i < NR; i++) {
      sim.link(i, NR + i, { rest: WIDTH, compliance: 1e-7 });
      if (i < NR - 1) {
        sim.link(i, i + 1, { rest: SEG, min: SEG * 0.98, max: SEG });
        sim.link(NR + i, NR + i + 1, { rest: SEG, min: SEG * 0.98, max: SEG });
        // Shear: silk resists skewing a little, so it twists instead of crumpling.
        sim.link(i, NR + i + 1, { rest: diag, compliance: 2e-6 });
        sim.link(NR + i, i + 1, { rest: diag, compliance: 2e-6 });
      }
      // Very soft bending: it folds, but in curves.
      if (i < NR - 2) {
        sim.link(i, i + 2, { min: SEG * 1.2, max: SEG * 2, rest: SEG * 2 });
        sim.link(NR + i, NR + i + 2, { min: SEG * 1.2, max: SEG * 2, rest: SEG * 2 });
      }
    }
    for (let i = 0; i < 90; i++) sim.update(1 / 60);

    const pos = new Float32Array(NR * 2 * 3);
    const uv = new Float32Array(NR * 2 * 2);
    for (let i = 0; i < NR; i++) {
      uv.set([i / (NR - 1), 0], i * 2);
      uv.set([i / (NR - 1), 1], (NR + i) * 2);
    }
    const idx: number[] = [];
    for (let i = 0; i < NR - 1; i++) idx.push(i, i + 1, NR + i, i + 1, NR + i + 1, NR + i);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);

    const satin = new THREE.MeshPhysicalMaterial({
      color: '#9c86d6',
      roughness: 0.38,
      sheen: 1,
      sheenRoughness: 0.28,
      sheenColor: new THREE.Color('#ffd3f1'),
      iridescence: 0.55,
      iridescenceIOR: 1.35,
      anisotropy: 0.6,
      side: THREE.DoubleSide,
      envMap: ctx.envMap,
      envMapIntensity: 0.9,
    });
    const ribbon = new THREE.Mesh(geo, satin);
    ribbon.castShadow = true;
    ribbon.receiveShadow = true;
    ribbon.frustumCulled = false;
    root.add(ribbon);

    const draw = () => {
      for (let k = 0; k < NR * 2 * 3; k++) pos[k] = sim.pos[k];
      geo.attributes.position.needsUpdate = true;
      geo.computeVertexNormals();
    };
    draw();

    let held: { id: number; i: number; nx: number; ny: number; last: number; wind: number; x: number; y: number } | null = null;
    let energy = 0;
    const whoosh = ctx.sound.hum(700);

    const centroid = () => {
      let x = 0;
      let y = 0;
      for (let i = 0; i < NR * 2; i++) {
        x += sim.pos[i * 3];
        y += sim.pos[i * 3 + 1];
      }
      return [x / (NR * 2), y / (NR * 2)];
    };
    const setGrab = (x: number, y: number) => {
      if (!held) return;
      const z = FLOOR + LIFT;
      sim.moveGrab(held.i, x + (held.nx * WIDTH) / 2, y + (held.ny * WIDTH) / 2, z);
      sim.moveGrab(NR + held.i, x - (held.nx * WIDTH) / 2, y - (held.ny * WIDTH) / 2, z);
    };

    return {
      object: root,
      radius: 1.1,
      energy: () => energy,
      update(dt) {
        const steps = sim.update(dt);
        if (steps) draw();
        let v = 0;
        for (let i = 0; i < NR * 2; i += 4) {
          const [vx, vy, vz] = sim.velocity(i);
          v += Math.hypot(vx, vy, vz);
        }
        v /= NR / 2;
        energy += (smoothstep(0, 2.5, v) - energy) * Math.min(1, dt * 6);
        whoosh.set(smoothstep(0.6, 3, v) * 0.5, smoothstep(0.5, 4, v) * 0.6);
      },
      pointerDown(p: FidgetPointer) {
        if (held) return false;
        let best = -1;
        let bestD = Infinity;
        for (let i = 0; i < NR; i++) {
          const mx = (sim.pos[i * 3] + sim.pos[(NR + i) * 3]) / 2;
          const my = (sim.pos[i * 3 + 1] + sim.pos[(NR + i) * 3 + 1]) / 2;
          const mz = (sim.pos[i * 3 + 2] + sim.pos[(NR + i) * 3 + 2]) / 2;
          const [x, y] = rayAtZ(p, mz);
          // Ends are a little easier to catch.
          const bias = i < 3 || i > NR - 4 ? 0.7 : 1;
          const d = Math.hypot(x - mx, y - my) * bias;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        if (bestD > 0.3) return false;
        // Keep the ribbon's current width direction where it's held.
        const ax = sim.pos[best * 3] - sim.pos[(NR + best) * 3];
        const ay = sim.pos[best * 3 + 1] - sim.pos[(NR + best) * 3 + 1];
        const al = Math.hypot(ax, ay) || 1;
        const [cx, cy] = centroid();
        const [x, y] = rayAtZ(p, FLOOR + LIFT);
        held = { id: p.id, i: best, nx: ax / al, ny: ay / al, last: Math.atan2(y - cy, x - cx), wind: 0, x, y };
        sim.grab(best, x, y, FLOOR + LIFT, 1e-5);
        sim.grab(NR + best, x, y, FLOOR + LIFT, 1e-5);
        setGrab(x, y);
        return true;
      },
      pointerMove(p) {
        if (!held || p.id !== held.id) return;
        const [x, y] = rayAtZ(p, FLOOR + LIFT);
        // Turn the held edge gently to lie across the direction of travel, like a wand ribbon.
        const dx = x - held.x;
        const dy = y - held.y;
        const d = Math.hypot(dx, dy);
        if (d > 1e-4) {
          const k = Math.min(1, d * 3);
          held.nx += (-dy / d - held.nx) * k * 0.3;
          held.ny += (dx / d - held.ny) * k * 0.3;
          const l = Math.hypot(held.nx, held.ny) || 1;
          held.nx /= l;
          held.ny /= l;
        }
        held.x = x;
        held.y = y;
        setGrab(x, y);
        const [cx, cy] = centroid();
        const a = Math.atan2(y - cy, x - cx);
        let da = a - held.last;
        da -= TAU * Math.round(da / TAU);
        held.last = a;
        if (Math.hypot(x - cx, y - cy) > 0.1) held.wind += da;
        if (Math.abs(held.wind) >= TAU) {
          held.wind -= Math.sign(held.wind) * TAU;
          ctx.addSpins(1);
        }
      },
      pointerUp(p) {
        if (!held || p.id !== held.id) return;
        sim.release(held.i);
        sim.release(NR + held.i);
        held = null;
      },
    };
  },
};
