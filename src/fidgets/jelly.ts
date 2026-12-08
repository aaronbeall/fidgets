import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { outlinePolar, slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const R = 0.82;
const H = 0.5;
const RINGS = 6;
const SECTORS = 18;
const STEP = 1 / 240;
const MESH_RINGS = 26;
const MESH_SECTORS = 80;
const WOBBLES_PER_SPIN = 2;

const restZ = (rho: number) => H * Math.pow(Math.max(0, 1 - (rho / R) ** 2), 0.62);

/**
 * The jelly's spring mesh: a coarse polar lattice of control points, each sprung to its rest
 * shape and to its neighbours, with a volume term so pressing one side bulges the other.
 * Fingers press down and drag the surface; let go and it jiggles. Exported for tests.
 */
export class JellyBody {
  /** Points: index 0 is the top center, then RINGS rings of SECTORS. */
  n = 1 + RINGS * SECTORS;
  rest: Float64Array;
  d: Float64Array;
  v: Float64Array;
  fingers = new Map<number, { x: number; y: number; sx: number; sy: number; depth: number }>();
  /** Mean vertical displacement (the volume term keeps it near zero). */
  meanZ = 0;

  /** How far the top of the dome is from rest, signed by its sway direction: wobbles cross zero. */
  get sway() {
    return this.d[2] + (this.d[0] + this.d[1]) * 0.7;
  }
  private acc = 0;
  private neighbours: number[][] = [];

  constructor() {
    this.rest = new Float64Array(this.n * 3);
    this.d = new Float64Array(this.n * 3);
    this.v = new Float64Array(this.n * 3);
    this.rest[2] = restZ(0);
    for (let k = 1; k <= RINGS; k++) {
      const rho = (k / RINGS) * R;
      for (let s = 0; s < SECTORS; s++) {
        const a = (s / SECTORS) * Math.PI * 2;
        const i = this.index(k, s);
        this.rest[i * 3] = Math.cos(a) * rho;
        this.rest[i * 3 + 1] = Math.sin(a) * rho;
        this.rest[i * 3 + 2] = restZ(rho);
      }
    }
    for (let i = 0; i < this.n; i++) this.neighbours.push([]);
    for (let s = 0; s < SECTORS; s++) {
      this.neighbours[0].push(this.index(1, s));
      this.neighbours[this.index(1, s)].push(0);
    }
    for (let k = 1; k <= RINGS; k++)
      for (let s = 0; s < SECTORS; s++) {
        const i = this.index(k, s);
        this.neighbours[i].push(this.index(k, (s + 1) % SECTORS), this.index(k, (s + SECTORS - 1) % SECTORS));
        if (k < RINGS) this.neighbours[i].push(this.index(k + 1, s));
        if (k > 1) this.neighbours[i].push(this.index(k - 1, s));
      }
  }

  index(k: number, s: number) {
    return k === 0 ? 0 : 1 + (k - 1) * SECTORS + (((s % SECTORS) + SECTORS) % SECTORS);
  }

  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.substep(STEP);
    }
  }

  private substep(h: number) {
    const { n, d, v, rest } = this;
    for (const f of this.fingers.values()) f.depth += (0.24 - f.depth) * Math.min(1, h * 18);
    let sumZ = 0;
    for (let i = 0; i < n; i++) sumZ += d[i * 3 + 2];
    const meanZ = sumZ / n;
    this.meanZ = meanZ;
    for (let i = 0; i < n; i++) {
      const ring = i === 0 ? 0 : Math.floor((i - 1) / SECTORS) + 1;
      // The bottom edge is stuck to the plate.
      if (ring === RINGS) {
        d[i * 3] = d[i * 3 + 1] = d[i * 3 + 2] = 0;
        v[i * 3] = v[i * 3 + 1] = v[i * 3 + 2] = 0;
        continue;
      }
      const nb = this.neighbours[i];
      for (let c = 0; c < 3; c++) {
        const k = i * 3 + c;
        let avg = 0;
        for (const j of nb) avg += d[j * 3 + c];
        avg /= nb.length;
        let a = -95 * d[k] + 260 * (avg - d[k]) - 1.6 * v[k];
        // Volume: pushing in anywhere lifts everything else a little.
        if (c === 2) a -= 140 * meanZ;
        v[k] += a * h;
      }
      // Fingers: press a dimple, and drag the surface along with them.
      for (const f of this.fingers.values()) {
        const px = rest[i * 3] + d[i * 3];
        const py = rest[i * 3 + 1] + d[i * 3 + 1];
        const dist = Math.hypot(px - f.x, py - f.y);
        const w = Math.exp(-(dist * dist) / 0.05);
        if (w < 0.01) continue;
        const shx = Math.max(-0.28, Math.min(0.28, f.x - f.sx));
        const shy = Math.max(-0.28, Math.min(0.28, f.y - f.sy));
        const tz = -f.depth * w * (0.6 + 0.4 * (rest[i * 3 + 2] / H));
        const kf = 900 * w;
        const cf = 2 * Math.sqrt(kf) * 0.7;
        v[i * 3] += (kf * (shx * w - d[i * 3]) - cf * v[i * 3]) * h;
        v[i * 3 + 1] += (kf * (shy * w - d[i * 3 + 1]) - cf * v[i * 3 + 1]) * h;
        v[i * 3 + 2] += (kf * (tz - d[i * 3 + 2]) - cf * v[i * 3 + 2]) * h;
      }
    }
    for (let k = 0; k < n * 3; k++) d[k] += v[k] * h;
  }

  /** Displacement at polar (rho, angle), bilinear over the lattice. */
  sample(rho: number, a: number, out: [number, number, number]) {
    const kf = Math.min(RINGS, (rho / R) * RINGS);
    const k0 = Math.floor(kf);
    const k1 = Math.min(RINGS, k0 + 1);
    const ft = kf - k0;
    const sf = ((a / (Math.PI * 2)) * SECTORS + SECTORS) % SECTORS;
    const s0 = Math.floor(sf);
    const fs = sf - s0;
    const at = (k: number, s: number, c: number) => this.d[this.index(k, s) * 3 + c];
    for (let c = 0; c < 3; c++) {
      const a0 = k0 === 0 ? at(0, 0, c) : at(k0, s0, c) * (1 - fs) + at(k0, s0 + 1, c) * fs;
      const a1 = at(k1, s0, c) * (1 - fs) + at(k1, s0 + 1, c) * fs;
      out[c] = a0 * (1 - ft) + a1 * ft;
    }
    return out;
  }
}

/**
 * A wobbly jelly dome on a plate. Poke it, press and drag, pinch with two fingers; let go and it
 * jiggles back. A little air bubble is trapped inside. 2 big wobbles = 1 spin.
 */
export const jelly: FidgetDefinition = {
  id: 'jelly',
  name: 'Jelly',
  position: place('touch', 2),
  unlock: mainUnlock('bubble-pop', 2),
  palette: { bgTop: '#f6e9ea', bgBottom: '#e8cfd3', ink: '#6b3d45' },

  create(ctx) {
    const root = new THREE.Group();

    const plate = new THREE.Mesh(
      slab(outlinePolar(() => 1.02, 128), { depth: 0.06, bevel: 0.025 }),
      new THREE.MeshPhysicalMaterial({ color: '#fbf8f4', roughness: 0.2, clearcoat: 1, envMap: ctx.envMap, envMapIntensity: 0.6 }),
    );
    plate.position.z = -0.1;
    plate.castShadow = plate.receiveShadow = true;
    root.add(plate);

    const body = new JellyBody();

    // Dome mesh on a finer polar grid, displaced by sampling the lattice.
    const verts = 1 + MESH_RINGS * MESH_SECTORS;
    const pos = new Float32Array(verts * 3);
    const restPos = new Float32Array(verts * 3);
    const polar: [number, number][] = [[0, 0]];
    for (let k = 1; k <= MESH_RINGS; k++)
      for (let s = 0; s < MESH_SECTORS; s++) polar.push([(k / MESH_RINGS) * R, (s / MESH_SECTORS) * Math.PI * 2]);
    polar.forEach(([rho, a], i) => {
      // A fluted mould: soft ridges round the sides, fading out toward the top.
      const flute = 1 + 0.055 * Math.cos(10 * a) * smoothstep(0.25, 0.9, rho / R);
      restPos[i * 3] = Math.cos(a) * rho * flute;
      restPos[i * 3 + 1] = Math.sin(a) * rho * flute;
      restPos[i * 3 + 2] = restZ(rho);
    });
    const index: number[] = [];
    const vi = (k: number, s: number) => (k === 0 ? 0 : 1 + (k - 1) * MESH_SECTORS + (s % MESH_SECTORS));
    for (let s = 0; s < MESH_SECTORS; s++) index.push(0, vi(1, s), vi(1, s + 1));
    for (let k = 1; k < MESH_RINGS; k++)
      for (let s = 0; s < MESH_SECTORS; s++) index.push(vi(k, s), vi(k + 1, s), vi(k + 1, s + 1), vi(k, s), vi(k + 1, s + 1), vi(k, s + 1));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(index);

    const gel = new THREE.MeshPhysicalMaterial({
      color: '#f2506c',
      roughness: 0.06,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      emissive: new THREE.Color('#ff3d62'),
      emissiveIntensity: 0.3,
      sheen: 0.5,
      sheenColor: new THREE.Color('#ffd0d8'),
      transparent: true,
      opacity: 0.8,
      envMap: ctx.envMap,
      envMapIntensity: 1.1,
    });
    // Thicker-looking edges: more opaque and deeper in colour where we look through more gel.
    gel.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          float facing = abs(dot(normalize(normal), normalize(vViewPosition)));
          float rim = 1.0 - facing;
          outgoingLight *= mix(1.12, 0.62, rim);
          diffuseColor.a = mix(0.8, 0.97, rim * rim);
        }
        #include <opaque_fragment>`,
      );
    };
    gel.customProgramCacheKey = () => 'jelly-gel';
    const dome = new THREE.Mesh(geo, gel);
    dome.castShadow = true;
    dome.renderOrder = 2;
    root.add(dome);

    // The trapped bubble (and a tiny friend).
    const bubbleMat = new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0, clearcoat: 1, transparent: true, opacity: 0.55, envMap: ctx.envMap, envMapIntensity: 1.6 });
    const bubbles = [
      { rho: 0.28, a: 2.2, z: 0.22, r: 0.075, mesh: new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), bubbleMat) },
      { rho: 0.42, a: 0.6, z: 0.12, r: 0.03, mesh: new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), bubbleMat) },
    ];
    // Drawn after the gel and through it, faintly, so it reads as inside.
    bubbleMat.depthTest = false;
    bubbleMat.opacity = 0.32;
    for (const b of bubbles) {
      b.mesh.scale.setScalar(b.r);
      b.mesh.renderOrder = 3;
      root.add(b.mesh);
    }

    const tmp: [number, number, number] = [0, 0, 0];
    const draw = () => {
      for (let i = 0; i < verts; i++) {
        const [rho, a] = polar[i];
        body.sample(rho, a, tmp);
        pos[i * 3] = restPos[i * 3] + tmp[0];
        pos[i * 3 + 1] = restPos[i * 3 + 1] + tmp[1];
        pos[i * 3 + 2] = Math.max(0.005, restPos[i * 3 + 2] + tmp[2]);
      }
      geo.attributes.position.needsUpdate = true;
      geo.computeVertexNormals();
      for (const b of bubbles) {
        body.sample(b.rho, b.a, tmp);
        b.mesh.position.set(Math.cos(b.a) * b.rho + tmp[0] * 0.8, Math.sin(b.a) * b.rho + tmp[1] * 0.8, b.z + tmp[2] * 0.6);
      }
    };
    draw();
    geo.computeBoundingSphere();

    let lastSign = 0;
    let peak = 0;
    let energy = 0;
    let lastSquish = 0;

    return {
      object: root,
      radius: 1.0,
      energy: () => energy,
      update(dt) {
        body.update(dt);
        draw();
        // Count wobbles: each swing of the whole dome past rest with some size to it.
        const z = body.sway;
        peak = Math.max(peak, Math.abs(z));
        const sign = Math.sign(z);
        if (sign !== 0 && sign !== lastSign) {
          if (peak > 0.02 && !body.fingers.size) {
            ctx.addSpins(1 / WOBBLES_PER_SPIN);
            if (peak > 0.03 && performance.now() - lastSquish > 90) {
              lastSquish = performance.now();
              ctx.sound.ring({ level: smoothstep(0.02, 0.12, peak) * 0.35, freq: 140 + Math.random() * 30, bend: 1.4, decay: 0.12, name: 'jelly' });
            }
          }
          peak = 0;
          lastSign = sign;
        }
        let ke = 0;
        for (let k = 0; k < body.v.length; k++) ke += Math.abs(body.v[k]);
        energy += (smoothstep(0, 40, ke) - energy) * Math.min(1, dt * 6);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > R + 0.12) return false;
        body.fingers.set(p.id, { x: p.x, y: p.y, sx: p.x, sy: p.y, depth: 0 });
        ctx.sound.ring({ level: 0.25, freq: 180, bend: 0.6, decay: 0.1, name: 'jelly-press' });
        ctx.haptic(6);
        return true;
      },
      pointerMove(p) {
        const f = body.fingers.get(p.id);
        if (!f) return;
        f.x = p.x;
        f.y = p.y;
      },
      pointerUp(p) {
        if (body.fingers.delete(p.id)) {
          ctx.sound.ring({ level: 0.3, freq: 120, bend: 2, decay: 0.12, name: 'jelly-release' });
        }
      },
    };
  },
};
