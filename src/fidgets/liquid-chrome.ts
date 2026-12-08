import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const N = 14;
const STEP = 1 / 240;
const BOWL = 0.78;
const FINGER = 0.07;

export interface Drop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

/**
 * Mercury droplets: they repel when squeezed, cling to each other a little further out (surface
 * tension), sit in a shallow bowl that slowly gathers them, and get pushed aside by a finger.
 */
export class Mercury {
  drops: Drop[] = [];
  finger: { x: number; y: number; vx: number; vy: number } | null = null;
  private acc = 0;

  constructor() {
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2 * 2.3;
      const d = 0.05 + 0.18 * Math.sqrt(i / N);
      this.drops.push({ x: Math.cos(a) * d, y: Math.sin(a) * d, vx: 0, vy: 0, r: 0.1 + 0.07 * ((i * 7) % 5) / 4 });
    }
  }

  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    let n = 0;
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.step(STEP);
      n++;
    }
    return n;
  }

  private step(h: number) {
    const ds = this.drops;
    for (let i = 0; i < ds.length; i++) {
      const a = ds[i];
      const ma = a.r * a.r;
      for (let j = i + 1; j < ds.length; j++) {
        const b = ds[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1e-6;
        const rr = a.r + b.r;
        let f = 0;
        // Squeezed: push apart. Nearby: cling (surface tension), strongest just past touching.
        const rest = rr * 0.62;
        if (d < rest) f = -90 * (rest - d);
        else if (d < rr * 1.35) f = 14 * (d - rest) * (1 - smoothstep(rr * 1.0, rr * 1.35, d));
        const mb = b.r * b.r;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        a.vx += (fx * h * mb) / (ma + mb) * 2;
        a.vy += (fy * h * mb) / (ma + mb) * 2;
        b.vx -= (fx * h * ma) / (ma + mb) * 2;
        b.vy -= (fy * h * ma) / (ma + mb) * 2;
      }
    }
    const damp = Math.exp(-2.2 * h);
    const fg = this.finger;
    for (const a of ds) {
      // The bowl gathers everything gently toward the middle.
      a.vx -= a.x * 1.4 * h;
      a.vy -= a.y * 1.4 * h;
      a.vx *= damp;
      a.vy *= damp;
      // The finger is a hard little disc that shoves drops aside (and drags them a bit).
      if (fg) {
        const dx = a.x - fg.x;
        const dy = a.y - fg.y;
        const d = Math.hypot(dx, dy) || 1e-6;
        const lim = FINGER + a.r * 0.75;
        if (d < lim) {
          const push = lim - d;
          a.x += (dx / d) * push;
          a.y += (dy / d) * push;
          const vn = (a.vx - fg.vx) * (dx / d) + (a.vy - fg.vy) * (dy / d);
          if (vn < 0) {
            a.vx -= (dx / d) * vn;
            a.vy -= (dy / d) * vn;
          }
        }
      }
      a.x += a.vx * h;
      a.y += a.vy * h;
      const r = Math.hypot(a.x, a.y);
      const lim = BOWL - a.r * 0.7;
      if (r > lim) {
        a.x *= lim / r;
        a.y *= lim / r;
        const vn = (a.vx * a.x + a.vy * a.y) / lim;
        if (vn > 0) {
          a.vx -= (vn * a.x) / lim * 1.4;
          a.vy -= (vn * a.y) / lim * 1.4;
        }
      }
    }
  }

  /** Number of separate blobs (drops close enough to look joined). */
  clusters() {
    const ds = this.drops;
    const parent = ds.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < ds.length; i++)
      for (let j = i + 1; j < ds.length; j++) {
        if (Math.hypot(ds[i].x - ds[j].x, ds[i].y - ds[j].y) < (ds[i].r + ds[j].r) * 0.92) parent[find(i)] = find(j);
      }
    let c = 0;
    for (let i = 0; i < ds.length; i++) if (find(i) === i) c++;
    return c;
  }
}

/** GLSL: the metaball field and its gradient for the drops in `uDrops` (x, y, r). */
const FIELD_GLSL = /* glsl */ `
uniform vec3 uDrops[${N}];
// Compact metaballs: each drop's kernel reaches 1.5 radii; the surface is where f = 1.
float field(vec2 p, out vec2 grad) {
  float f = 0.0;
  grad = vec2(0.0);
  for (int i = 0; i < ${N}; i++) {
    vec2 d = p - uDrops[i].xy;
    float R2 = uDrops[i].z * uDrops[i].z * 2.2;
    float q = dot(d, d) / R2;
    if (q >= 1.0) continue;
    float w = 1.0 - q;
    f += w * w / 0.3;
    grad -= 4.0 * w * d / R2 / 0.3;
  }
  return f;
}`;

/**
 * A blob of mercury in a shallow bowl. Drag through it: it smears, splits into droplets, and
 * the droplets roll back together and merge. Chrome-bright, reflecting a soft studio and the
 * canvas colours. 1 split plus 1 merge = 1 spin.
 */
export const liquidChrome: FidgetDefinition = {
  id: 'liquid-chrome',
  name: 'Liquid Chrome',
  position: place('flow', 4),
  unlock: mainUnlock('spirograph', 4),
  palette: { bgTop: '#e8e9ee', bgBottom: '#c3c6d2', ink: '#363a4a' },

  create(ctx) {
    const root = new THREE.Group();
    const sim = new Mercury();

    // A shallow matte bowl: a floor and a soft rim.
    const bowlMat = new THREE.MeshStandardMaterial({ color: '#dcdde3', roughness: 0.85 });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(BOWL + 0.04, 96), bowlMat);
    floor.position.z = -0.02;
    floor.receiveShadow = true;
    root.add(floor);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(BOWL + 0.06, 0.05, 16, 128), bowlMat);
    rim.castShadow = rim.receiveShadow = true;
    root.add(rim);

    const dropU = Array.from({ length: N }, () => new THREE.Vector3());
    const palTop = new THREE.Color('#e8e9ee');
    const palBottom = new THREE.Color('#c3c6d2');
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uDrops: { value: dropU }, uTop: { value: palTop }, uBottom: { value: palBottom } },
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop;
        uniform vec3 uBottom;
        varying vec2 vP;
        ${FIELD_GLSL}
        // A soft studio: bright sky, two softboxes, the canvas below and around.
        vec3 env(vec3 r) {
          vec3 c = mix(uBottom * 0.8, uTop * 1.2, smoothstep(-0.6, 0.6, r.y));
          c += vec3(1.6) * smoothstep(0.82, 0.9, r.y) * smoothstep(0.5, 0.2, abs(r.x));
          c += vec3(1.1) * smoothstep(0.06, 0.0, abs(r.x - 0.62)) * smoothstep(-0.2, 0.3, r.y);
          c += vec3(0.6) * smoothstep(0.05, 0.0, abs(r.x + 0.7)) * smoothstep(0.1, 0.5, r.y);
          c *= 0.7 + 0.3 * smoothstep(-0.9, 0.2, r.z);
          return c;
        }
        void main() {
          vec2 g;
          float f = field(vP, g);
          float aa = fwidth(f) * 1.2;
          float inside = smoothstep(1.0 - aa, 1.0 + aa, f);
          // Soft contact shadow, offset down-right.
          vec2 gs;
          float fs = field(vP - vec2(0.035, -0.05), gs);
          float shadow = smoothstep(0.2, 1.0, fs) * 0.25;
          if (inside <= 0.001 && shadow <= 0.001) discard;
          // Treat the field as a height: steep at the rim, flat on top.
          vec3 n = normalize(vec3(-g * 0.06, 1.0));
          vec3 v = vec3(0.0, 0.0, 1.0);
          vec3 r = reflect(-v, n);
          vec3 c = env(r) * vec3(0.93, 0.95, 1.0);
          // A thin dark line where the rim turns away.
          c *= 0.45 + 0.55 * smoothstep(0.0, 0.45, n.z);
          vec4 chrome = vec4(c, 1.0);
          vec4 sh = vec4(0.0, 0.0, 0.0, shadow);
          gl_FragColor = mix(sh, chrome, inside);
          #include <colorspace_fragment>
        }`,
    });
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(BOWL * 2.1, BOWL * 2.1), mat);
    blob.position.z = 0.02;
    blob.renderOrder = 2;
    root.add(blob);

    // Screen: the canvas next to the mercury bends toward it a touch, like a lens of surface tension.
    const screen: ScreenEffect = {
      uniforms: { uDrops: { value: dropU } },
      head: FIELD_GLSL,
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        vec2 g;
        float f = field(l, g);
        float halo = smoothstep(0.0, 0.9, f) * (1.0 - smoothstep(0.9, 1.0, f));
        vec2 off = -g / max(length(g), 1e-3) * halo * 0.035 * uAmount;
        color = texture2D(tDiffuse, toUv(l + off));`,
      amount: () => focus * Math.min(1, motion * 3 + 0.25),
    };

    let focus = 0;
    let motion = 0;
    let clusters = sim.clusters();
    let pending = clusters;
    let pendingFor = 0;
    let hold: { id: number; x: number; y: number; t: number } | null = null;
    for (let k = 0; k < 120; k++) sim.update(1 / 60);
    clusters = pending = sim.clusters();

    return {
      object: root,
      radius: 0.95,
      screen,
      energy: () => motion,
      update(dt) {
        const n = sim.update(dt);
        if (sim.finger && hold) {
          sim.finger.vx *= Math.exp(-dt * 10);
          sim.finger.vy *= Math.exp(-dt * 10);
        }
        let ke = 0;
        for (let i = 0; i < N; i++) {
          const d = sim.drops[i];
          dropU[i].set(d.x, d.y, d.r);
          ke += Math.hypot(d.vx, d.vy);
        }
        motion += (smoothstep(0.02, 0.6, ke / N) - motion) * Math.min(1, dt * 4);
        if (n) {
          // Only count a split or merge once it has held for a moment (no flicker at the threshold).
          const now = sim.clusters();
          if (now !== pending) {
            pending = now;
            pendingFor = 0;
          } else pendingFor += dt;
          const c = pendingFor > 0.18 ? pending : clusters;
          if (c !== clusters) {
            ctx.addSpins(Math.abs(c - clusters) * 0.5);
            if (c > clusters) ctx.sound.noiseHit({ level: 0.1, freq: 1400, q: 4, decay: 0.05, name: 'split', gap: 0.04 });
            else ctx.sound.ring({ level: 0.12, freq: 700 + Math.random() * 300, bend: 1.6, decay: 0.09, name: 'merge', gap: 0.05 });
            clusters = c;
          }
        }
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
      },
      pointerDown(p: FidgetPointer) {
        if (hold || Math.hypot(p.x, p.y) > BOWL + 0.1) return false;
        hold = { id: p.id, x: p.x, y: p.y, t: p.time };
        sim.finger = { x: p.x, y: p.y, vx: 0, vy: 0 };
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id || !sim.finger) return;
        const dtp = Math.max(1 / 240, p.time - hold.t);
        sim.finger.vx = (p.x - hold.x) / dtp;
        sim.finger.vy = (p.y - hold.y) / dtp;
        sim.finger.x = p.x;
        sim.finger.y = p.y;
        hold.x = p.x;
        hold.y = p.y;
        hold.t = p.time;
      },
      pointerUp(p) {
        if (!hold || hold.id !== p.id) return;
        hold = null;
        sim.finger = null;
      },
    };
  },
};
