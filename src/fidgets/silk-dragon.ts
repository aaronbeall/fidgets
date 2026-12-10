import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { printMaterial } from '../core/print';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const N = 30; // nodes; N - 1 hinged scales
const L = 0.088;
const STEP = 1 / 240;
let ITER = 6;
/** Hinge stops: how far each joint can bend away from its rest curl. */
const LIMIT = (38 * Math.PI) / 180;
/** How strongly each joint springs back to its rest curl, per substep. */
let SPRING = 0.1;
let DAMP = 1.0;
let SIDE = 8;
/** Test hook: tune the hinge. */
export function tuneDragon(o: { spring?: number; iter?: number; damp?: number; side?: number }) {
  SIDE = o.side ?? SIDE;
  SPRING = o.spring ?? SPRING;
  ITER = o.iter ?? ITER;
  DAMP = o.damp ?? DAMP;
}
const FENCE = 1.08;
/** Fastest a node may move in one substep (units). */
const MAX_STEP = 0.045;
const DETENT = (12 * Math.PI) / 180;
const Z = -0.24;
const TAU = Math.PI * 2;

const wrap = (a: number) => a - TAU * Math.round(a / TAU);

/** Rest curl per joint: gentle at the neck, tight at the tail, about one full coil in all. */
export function restCurl(i: number) {
  const t = i / (N - 1);
  return 0.06 + 0.36 * Math.pow(t, 1.4);
}

export class DragonSim {
  x = new Float64Array(N);
  y = new Float64Array(N);
  px = new Float64Array(N);
  py = new Float64Array(N);
  grab: { k: number; x: number; y: number } | null = null;
  private acc = 0;

  constructor(hx: number, hy: number, heading: number) {
    let a = heading;
    let cx = hx;
    let cy = hy;
    for (let i = 0; i < N; i++) {
      this.x[i] = this.px[i] = cx;
      this.y[i] = this.py[i] = cy;
      if (i > 0) a += restCurl(i);
      cx += Math.cos(a) * L;
      cy += Math.sin(a) * L;
    }
    // Center the coil on the origin.
    let mx = 0;
    let my = 0;
    for (let i = 0; i < N; i++) {
      mx += this.x[i] / N;
      my += this.y[i] / N;
    }
    for (let i = 0; i < N; i++) {
      this.x[i] = this.px[i] = this.x[i] - mx;
      this.y[i] = this.py[i] = this.y[i] - my;
    }
  }

  angle(i: number) {
    return Math.atan2(this.y[i + 1] - this.y[i], this.x[i + 1] - this.x[i]);
  }

  /** Signed bend at joint i (1..N-2). */
  bend(i: number) {
    return wrap(this.angle(i) - this.angle(i - 1));
  }

  /** Sum of all joint bends: about TAU when fully curled, 0 when straight. */
  curl() {
    let c = 0;
    for (let i = 1; i < N - 1; i++) c += this.bend(i);
    return c;
  }

  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    let n = 0;
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.substep(STEP);
      n++;
    }
    return n;
  }

  private substep(h: number) {
    const { x, y, px, py } = this;
    // Lying on the canvas: friction slows it.
    const damp = Math.exp(-DAMP * h);
    const side = Math.exp(-SIDE * h);
    for (let i = 0; i < N; i++) {
      // Lying on its belly: it slides along its length more easily than sideways.
      const a = Math.max(0, i - 1);
      const b = Math.min(N - 1, i + 1);
      let tx = x[b] - x[a];
      let ty = y[b] - y[a];
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl;
      ty /= tl;
      const ux = x[i] - px[i];
      const uy = y[i] - py[i];
      const along = ux * tx + uy * ty;
      const sx = ux - along * tx;
      const sy = uy - along * ty;
      let vx = along * tx * damp + sx * side;
      let vy = along * ty * damp + sy * side;
      // Cap speed per substep so a wild flick can't fold the chain through itself.
      const v = Math.hypot(vx, vy);
      if (v > MAX_STEP) {
        vx *= MAX_STEP / v;
        vy *= MAX_STEP / v;
      }
      px[i] = x[i];
      py[i] = y[i];
      x[i] += vx;
      y[i] += vy;
    }
    for (let it = 0; it < ITER; it++) {
      if (this.grab) {
        const g = this.grab;
        let gx = (g.x - x[g.k]) * 0.6;
        let gy = (g.y - y[g.k]) * 0.6;
        const gl = Math.hypot(gx, gy);
        if (gl > MAX_STEP / ITER) {
          gx *= MAX_STEP / ITER / gl;
          gy *= MAX_STEP / ITER / gl;
        }
        x[g.k] += gx;
        y[g.k] += gy;
      }
      // Hinges: spring toward the rest curl, hard stop at the limit.
      for (let i = 1; i < N - 1; i++) {
        const th = this.bend(i);
        const rest = restCurl(i);
        let target = th + (rest - th) * SPRING;
        target = rest + Math.max(-LIMIT, Math.min(LIMIT, target - rest));
        const d = Math.max(-0.25, Math.min(0.25, target - th));
        if (Math.abs(d) < 1e-7) continue;
        this.rotateJoint(i, d);
      }
      // Links.
      for (let i = 0; i < N - 1; i++) {
        const dx = x[i + 1] - x[i];
        const dy = y[i + 1] - y[i];
        const d = Math.hypot(dx, dy) || 1e-9;
        const c = ((d - L) / d) * 0.5;
        const wa = this.grab?.k === i ? 0.15 : 1;
        const wb = this.grab?.k === i + 1 ? 0.15 : 1;
        const s = wa + wb;
        x[i] += dx * c * (2 * wa) / s;
        y[i] += dy * c * (2 * wa) / s;
        x[i + 1] -= dx * c * (2 * wb) / s;
        y[i + 1] -= dy * c * (2 * wb) / s;
      }
    }
    // A soft fence so it never leaves its spot.
    for (let i = 0; i < N; i++) {
      const r = Math.hypot(x[i], y[i]);
      if (r > FENCE) {
        const push = Math.min(r - FENCE, 0.02) * 0.3;
        x[i] -= (x[i] / r) * push;
        y[i] -= (y[i] / r) * push;
      }
    }
  }

  /** Bend joint i by d: swing both neighbours around it, keeping the trio's centroid still. */
  private rotateJoint(i: number, d: number) {
    const { x, y } = this;
    const cx0 = (x[i - 1] + x[i] + x[i + 1]) / 3;
    const cy0 = (y[i - 1] + y[i] + y[i + 1]) / 3;
    const rot = (k: number, a: number) => {
      const dx = x[k] - x[i];
      const dy = y[k] - y[i];
      const c = Math.cos(a);
      const s = Math.sin(a);
      x[k] = x[i] + dx * c - dy * s;
      y[k] = y[i] + dx * s + dy * c;
    };
    rot(i + 1, d * 0.5);
    rot(i - 1, -d * 0.5);
    const cx1 = (x[i - 1] + x[i] + x[i + 1]) / 3;
    const cy1 = (y[i - 1] + y[i] + y[i + 1]) / 3;
    for (const k of [i - 1, i, i + 1]) {
      x[k] += cx0 - cx1;
      y[k] += cy0 - cy1;
    }
  }

  nearest(px: number, py: number) {
    let best = -1;
    let bd = Infinity;
    for (let i = 0; i < N; i++) {
      const d = Math.hypot(this.x[i] - px, this.y[i] - py);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return { k: best, d: bd };
  }
}

/** One hinged scale: a chevron plate with a raised spine, pointing along +x. */
function scaleGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0.62, 0);
  s.lineTo(0.05, 0.5);
  s.lineTo(-0.55, 0.42);
  s.lineTo(-0.3, 0);
  s.lineTo(-0.55, -0.42);
  s.lineTo(0.05, -0.5);
  s.closePath();
  const plate = new THREE.ExtrudeGeometry(s, { depth: 0.22, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.05, bevelSegments: 2 });
  plate.translate(0, 0, -0.11);
  return plate;
}

/**
 * An articulated print-in-place dragon in rainbow silk. It rests curled up; drag or flick it
 * and it uncurls, then springs back into its coil with a whip of the tail, every scale clicking
 * on its hinge. Each full curl (uncurling and coiling back) = 1 spin.
 */
export const silkDragon: FidgetDefinition = {
  id: 'silk-dragon',
  name: 'Silk Dragon',
  position: place('print', 3),
  unlock: mainUnlock('chainmail', 3),
  palette: { bgTop: '#eeeaf2', bgBottom: '#cfc8dc', ink: '#463e5a' },

  create(ctx) {
    const root = new THREE.Group();
    const sim = new DragonSim(-0.25, 0.42, -0.25);
    const mat = printMaterial({ color: '#ffffff', envMap: ctx.envMap, silk: true, layer: 0.012, up: 'z' });
    const scales = new THREE.InstancedMesh(scaleGeometry(), mat, N - 1);
    scales.castShadow = scales.receiveShadow = true;
    scales.frustumCulled = false;
    root.add(scales);
    const hue = (i: number, out: THREE.Color) => out.setHSL((0.98 + (i / (N - 1)) * 0.8) % 1, 0.82, 0.54);
    const baseCol = Array.from({ length: N - 1 }, (_, i) => hue(i, new THREE.Color()));
    const tmpCol = new THREE.Color();

    // Head: a wedge with horns and eyes, in the first scale's colour.
    const head = new THREE.Group();
    const headMat = printMaterial({ color: baseCol[0], envMap: ctx.envMap, silk: true, layer: 0.012, up: 'z' });
    const hs = new THREE.Shape();
    hs.moveTo(0.16, 0);
    hs.lineTo(0.06, 0.075);
    hs.lineTo(-0.07, 0.085);
    hs.lineTo(-0.05, 0);
    hs.lineTo(-0.07, -0.085);
    hs.lineTo(0.06, -0.075);
    hs.closePath();
    const headGeo = new THREE.ExtrudeGeometry(hs, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.012, bevelSegments: 2 });
    headGeo.translate(0, 0, -0.025);
    const headMesh = new THREE.Mesh(headGeo, headMat);
    headMesh.castShadow = true;
    head.add(headMesh);
    for (const s of [-1, 1]) {
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.11, 8), headMat);
      horn.rotation.z = Math.PI / 2 + s * 0.5;
      horn.position.set(-0.09, s * 0.07, 0.03);
      head.add(horn);
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.016, 12, 10), new THREE.MeshStandardMaterial({ color: '#1f1b2a', roughness: 0.15 }));
      eye.position.set(0.05, s * 0.045, 0.045);
      head.add(eye);
    }
    head.scale.setScalar(1.45);
    root.add(head);

    // Little legs on two body segments.
    const legs: { seg: number; mesh: THREE.Group }[] = [];
    for (const seg of [4, 12]) {
      const g = new THREE.Group();
      const legMat = printMaterial({ color: baseCol[seg], envMap: ctx.envMap, silk: true, layer: 0.012, up: 'z' });
      for (const s of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.02, 0.12, 4, 8), legMat);
        leg.rotation.z = s * 0.9;
        leg.position.set(-0.01, s * 0.14, 0);
        leg.castShadow = true;
        g.add(leg);
      }
      root.add(g);
      legs.push({ seg, mesh: g });
    }

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const p3 = new THREE.Vector3();
    const scl = new THREE.Vector3();
    let shimmer = 0;

    function draw() {
      for (let i = 0; i < N - 1; i++) {
        const t = i / (N - 2);
        const w = 0.27 * (1 - 0.72 * Math.pow(t, 1.1));
        p3.set((sim.x[i] + sim.x[i + 1]) / 2, (sim.y[i] + sim.y[i + 1]) / 2, Z + 0.06 + 0.002 * (N - i));
        q.setFromAxisAngle(zAxis, sim.angle(i) + Math.PI);
        scl.set(L * 1.3, w, 0.24);
        m4.compose(p3, q, scl);
        scales.setMatrixAt(i, m4);
        // A shimmer that runs down the body while it moves.
        const wave = Math.pow(0.5 + 0.5 * Math.sin(shimmer - i * 0.45), 6);
        tmpCol.copy(baseCol[i]).multiplyScalar(1 + 0.45 * wave);
        scales.setColorAt(i, tmpCol);
      }
      scales.instanceMatrix.needsUpdate = true;
      if (scales.instanceColor) scales.instanceColor.needsUpdate = true;
      const a0 = sim.angle(0) + Math.PI;
      head.position.set(sim.x[0] + Math.cos(a0) * 0.08, sim.y[0] + Math.sin(a0) * 0.08, Z + 0.09);
      head.rotation.z = a0;
      for (const l of legs) {
        const a = sim.angle(l.seg);
        l.mesh.position.set((sim.x[l.seg] + sim.x[l.seg + 1]) / 2, (sim.y[l.seg] + sim.y[l.seg + 1]) / 2, Z + 0.035);
        l.mesh.rotation.z = a;
      }
    }

    // Settle into the coil.
    for (let k = 0; k < 120; k++) sim.update(1 / 60);
    draw();

    let hold: { id: number } | null = null;
    let lastCurl = sim.curl();
    let curlTravel = 0;
    let energy = 0;
    const detent = new Int32Array(N);
    for (let i = 1; i < N - 1; i++) detent[i] = Math.round(sim.bend(i) / DETENT);
    const lastX = Float64Array.from(sim.x);
    const lastY = Float64Array.from(sim.y);

    return {
      object: root,
      radius: 1.05,
      energy: () => energy,
      update(dt) {
        const steps = sim.update(dt);
        if (!steps) return;
        // Motion energy.
        let move = 0;
        for (let i = 0; i < N; i++) {
          move += Math.hypot(sim.x[i] - lastX[i], sim.y[i] - lastY[i]);
          lastX[i] = sim.x[i];
          lastY[i] = sim.y[i];
        }
        const speed = move / N / Math.max(dt, 1e-3);
        energy += (smoothstep(0.02, 1.2, speed) - energy) * Math.min(1, dt * 5);
        shimmer += dt * (1.2 + 10 * energy);
        draw();
        // Curl: uncurling then coiling back up (about 1.5 turns of bend in all) counts as 1.
        const c = sim.curl();
        curlTravel += Math.abs(c - lastCurl);
        lastCurl = c;
        if (curlTravel > 0.05) {
          ctx.addSpins(curlTravel / (1.5 * TAU));
          curlTravel = 0;
        }
        // Hinge clicks.
        let clicks = 0;
        for (let i = 1; i < N - 1; i++) {
          const d = Math.round(sim.bend(i) / DETENT);
          if (d !== detent[i]) {
            detent[i] = d;
            clicks++;
          }
        }
        if (clicks) ctx.sound.noiseHit({ level: Math.min(0.2, 0.05 + clicks * 0.02), freq: 2300 + Math.random() * 900, q: 6, decay: 0.018, name: 'dragon', gap: 0.025 });
      },
      pointerDown(p: FidgetPointer) {
        if (hold) return false;
        const n = sim.nearest(p.x, p.y);
        if (n.d > 0.16) return false;
        hold = { id: p.id };
        sim.grab = { k: n.k, x: p.x, y: p.y };
        ctx.haptic(5);
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id || !sim.grab) return;
        sim.grab.x = p.x;
        sim.grab.y = p.y;
      },
      pointerUp(p) {
        if (!hold || hold.id !== p.id) return;
        hold = null;
        sim.grab = null;
      },
    };
  },
};
