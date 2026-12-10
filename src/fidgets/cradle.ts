import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { rayOnPlane } from '../core/pick';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const BALLS = 5;
const RB = 0.135;
const LP = 0.72; // thread length (pivot to ball center)
const TOP = 0.56; // pivot height
const PERIOD = 1.15; // seconds, small-swing
const TAU = Math.PI * 2;
const G = LP * (TAU / PERIOD) ** 2;
const STEP = 1 / 960;
const SPACING = 2 * RB + 0.0015;
/** Clacks per spin. */
const CLACKS_PER_SPIN = 4;

/**
 * Five pendulums with hard contacts. Contacts are swept in both directions several times per
 * substep so an impulse travels down a touching row in one step, which is what makes
 * "one out, one in" come out right. Exported for Node tests.
 */
export class CradleSim {
  th = new Float64Array(BALLS);
  om = new Float64Array(BALLS);
  /** Held balls: index -> target angle. */
  targets = new Map<number, number>();
  /** Hardest impact this frame (units/s). */
  hit = 0;
  private acc = 0;

  pivot(i: number) {
    return (i - (BALLS - 1) / 2) * SPACING;
  }

  ball(i: number): [number, number] {
    return [this.pivot(i) + LP * Math.sin(this.th[i]), TOP - LP * Math.cos(this.th[i])];
  }

  update(dt: number) {
    this.hit = 0;
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.substep(STEP);
    }
  }

  private substep(h: number) {
    const { th, om } = this;
    for (let i = 0; i < BALLS; i++) {
      const t = this.targets.get(i);
      if (t !== undefined) {
        const k = 900;
        om[i] += (k * (t - th[i]) - 2 * Math.sqrt(k) * 0.9 * om[i]) * h;
      } else {
        om[i] += (-(G / LP) * Math.sin(th[i]) - 0.05 * om[i]) * h;
      }
      th[i] += om[i] * h;
    }
    for (let it = 0; it < 4; it++) {
      for (let i = 0; i < BALLS - 1; i++) this.contact(i, i + 1);
      for (let i = BALLS - 2; i >= 0; i--) this.contact(i, i + 1);
    }
  }

  private contact(a: number, b: number) {
    const [ax, ay] = this.ball(a);
    const [bx, by] = this.ball(b);
    let nx = bx - ax;
    let ny = by - ay;
    const d = Math.hypot(nx, ny);
    if (d >= 2 * RB || d < 1e-9) return;
    nx /= d;
    ny /= d;
    // Tangent of each pendulum (direction of motion for +angle).
    const tax = Math.cos(this.th[a]);
    const tay = Math.sin(this.th[a]);
    const tbx = Math.cos(this.th[b]);
    const tby = Math.sin(this.th[b]);
    const na = nx * tax + ny * tay;
    const nb = nx * tbx + ny * tby;
    // Held balls act heavy.
    const ma = this.targets.has(a) ? 0.1 : 1;
    const mb = this.targets.has(b) ? 0.1 : 1;
    const w = na * na * ma + nb * nb * mb;
    if (w < 1e-9) return;
    const pen = 2 * RB - d;
    this.th[a] -= (pen * na * ma) / (LP * w);
    this.th[b] += (pen * nb * mb) / (LP * w);
    const vn = LP * (this.om[a] * na - this.om[b] * nb);
    if (vn <= 0) return;
    // Steel on steel: very bouncy, but gentle touches just rest.
    const e = vn > 0.05 ? 0.985 : 0;
    const j = ((1 + e) * vn) / w;
    this.om[a] -= (j * na * ma) / LP;
    this.om[b] += (j * nb * mb) / LP;
    if (vn > this.hit) this.hit = vn;
  }
}

/**
 * Newton's cradle. Pull a ball (or two, with two fingers) and let go: the click-clack passes
 * through the row. Every two clacks make a spin.
 */
export const cradle: FidgetDefinition = {
  id: 'cradle',
  name: 'Cradle',
  position: place('flow', 1, 2),
  unlock: sideUnlock('bead-loop', 1),
  palette: { bgTop: '#e9ebee', bgBottom: '#cdd2d9', ink: '#47505c' },

  create(ctx) {
    const root = new THREE.Group();
    // Stand the cradle up and lean it back a little so we look at it from the front and above.
    const stand = new THREE.Group();
    stand.rotation.x = -0.32;
    stand.position.set(0, 0.04, 0.12);
    root.add(stand);

    const steel = new THREE.MeshStandardMaterial({ color: '#e6e8eb', metalness: 1, roughness: 0.16, envMap: ctx.envMap, envMapIntensity: 1.2 });
    const frameMat = new THREE.MeshStandardMaterial({ color: '#c9ccd1', metalness: 0.9, roughness: 0.38, envMap: ctx.envMap });
    const baseMat = new THREE.MeshPhysicalMaterial({ color: '#3b4048', roughness: 0.4, clearcoat: 0.8, clearcoatRoughness: 0.25, envMap: ctx.envMap, envMapIntensity: 0.6 });

    const ZF = 0.2; // half depth of the frame
    const W = 0.86; // half width
    const BOTTOM = -0.62;
    const base = new THREE.Mesh(new THREE.BoxGeometry(W * 2 + 0.16, 0.08, ZF * 2 + 0.22), baseMat);
    base.position.set(0, BOTTOM - 0.04, 0);
    base.castShadow = base.receiveShadow = true;
    stand.add(base);

    // Four posts and two top rails, like the classic desk toy.
    const rod = 0.016;
    const postGeo = new THREE.CylinderGeometry(rod, rod, TOP - BOTTOM + 0.02, 16);
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, frameMat);
        post.position.set(sx * W, (TOP + BOTTOM) / 2, sz * ZF);
        post.castShadow = true;
        stand.add(post);
      }
    const railGeo = new THREE.CylinderGeometry(rod, rod, W * 2, 16).rotateZ(Math.PI / 2);
    for (const sz of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, frameMat);
      rail.position.set(0, TOP, sz * ZF);
      rail.castShadow = true;
      stand.add(rail);
    }

    const sim = new CradleSim();
    const ballGeo = new THREE.SphereGeometry(RB, 48, 32);
    const eyeGeo = new THREE.TorusGeometry(0.018, 0.005, 8, 16);
    const balls = Array.from({ length: BALLS }, () => {
      const g = new THREE.Group();
      const b = new THREE.Mesh(ballGeo, steel);
      b.castShadow = b.receiveShadow = true;
      const eye = new THREE.Mesh(eyeGeo, frameMat);
      eye.position.y = RB + 0.012;
      eye.rotation.y = Math.PI / 2;
      g.add(b, eye);
      stand.add(g);
      return g;
    });

    // Two fine threads per ball, from each top rail.
    const threadPos = new Float32Array(BALLS * 2 * 2 * 3);
    const threadGeo = new THREE.BufferGeometry();
    threadGeo.setAttribute('position', new THREE.BufferAttribute(threadPos, 3));
    const threads = new THREE.LineSegments(threadGeo, new THREE.LineBasicMaterial({ color: '#6d737c', transparent: true, opacity: 0.75 }));
    threads.frustumCulled = false;
    stand.add(threads);

    const holds = new Map<number, number>(); // pointer -> ball
    let lastClack = -1;
    let clock = 0;
    let energy = 0;

    const draw = () => {
      for (let i = 0; i < BALLS; i++) {
        const [x, y] = sim.ball(i);
        balls[i].position.set(x, y, 0);
        balls[i].rotation.z = sim.th[i];
        const tx = x - Math.sin(sim.th[i]) * (RB + 0.018);
        const ty = y + Math.cos(sim.th[i]) * (RB + 0.018);
        for (let s = 0; s < 2; s++) {
          const k = (i * 2 + s) * 6;
          threadPos.set([sim.pivot(i), TOP, s ? ZF : -ZF, tx, ty, 0], k);
        }
      }
      threadGeo.attributes.position.needsUpdate = true;
    };
    draw();

    return {
      object: root,
      radius: 1.05,
      energy: () => energy,
      update(dt) {
        clock += dt;
        sim.update(dt);
        draw();
        if (sim.hit > 0.06) {
          // A whole run through the row counts as one clack.
          if (clock - lastClack > 0.1) {
            const lvl = smoothstep(0.06, 2.2, sim.hit);
            ctx.sound.ring({ level: 0.2 + lvl * 0.8, freq: 3900 + Math.random() * 150, decay: 0.05 + lvl * 0.05, overtone: 1.47, name: 'clack-ring', gap: 0.03 });
            ctx.sound.noiseHit({ level: 0.2 + lvl * 0.7, freq: 5200, q: 1.5, decay: 0.02, name: 'clack', gap: 0.03 });
            if (sim.hit > 0.3) ctx.addSpins(1 / CLACKS_PER_SPIN);
            if (holds.size) ctx.haptic(5);
          }
          lastClack = clock;
        }
        let e = 0;
        for (let i = 0; i < BALLS; i++) e = Math.max(e, Math.abs(sim.om[i]));
        energy += (smoothstep(0, 6, e) - energy) * Math.min(1, dt * 5);
      },
      pointerDown(p: FidgetPointer) {
        const [x, y] = rayOnPlane(p, root, stand);
        let best = -1;
        let bestD = Infinity;
        for (let i = 0; i < BALLS; i++) {
          if ([...holds.values()].includes(i)) continue;
          const [bx, by] = sim.ball(i);
          const d = Math.hypot(x - bx, y - by);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        if (best < 0 || bestD > RB * 1.9) return false;
        holds.set(p.id, best);
        this.pointerMove(p);
        return true;
      },
      pointerMove(p) {
        const i = holds.get(p.id);
        if (i === undefined) return;
        const [x, y] = rayOnPlane(p, root, stand);
        const t = Math.atan2(x - sim.pivot(i), TOP - y);
        sim.targets.set(i, Math.max(-1.35, Math.min(1.35, t)));
      },
      pointerUp(p) {
        const i = holds.get(p.id);
        if (i === undefined) return;
        holds.delete(p.id);
        sim.targets.delete(i);
      },
    };
  },
};
