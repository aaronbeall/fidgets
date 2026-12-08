import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const N = 12;
const STEP = 1 / 240;
/** Bottle interior, in the lamp's frame. */
const Y0 = -0.5;
const Y1 = 0.62;
const PIVOT = -0.92;
/** Cycles of one blob (bottom to top) per spin. */
const CYCLES_PER_SPIN = 3;

/** Half-width of the bottle at height y (a classic tapered lamp: wide low, narrow high). */
export function bottleHalf(y: number) {
  const t = (y - Y0) / (Y1 - Y0);
  return 0.3 - 0.13 * t + 0.02 * Math.sin(t * Math.PI);
}

export interface Wax {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  t: number;
  /** How readily this blob soaks up heat (so they don't all rise together). */
  k: number;
  low: boolean;
}

export class LavaSim {
  wax: Wax[] = [];
  heat = 0.25;
  tilt = 0;
  cycles = 0;
  private acc = 0;

  constructor() {
    for (let i = 0; i < N; i++) {
      const r = 0.055 + 0.04 * ((i * 5) % 7) / 6;
      this.wax.push({ x: ((i % 4) - 1.5) * 0.1, y: Y0 + 0.06 + Math.floor(i / 4) * 0.08, vx: 0, vy: 0, r, t: 0.3, k: 0.55 + ((i * 37) % 11) / 10, low: true });
    }
  }

  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.step(STEP);
    }
  }

  private step(h: number) {
    const ws = this.wax;
    // Gravity in the lamp's frame (it leans when tilted).
    const gx = Math.sin(this.tilt);
    const gy = -Math.cos(this.tilt);
    for (let i = 0; i < ws.length; i++) {
      const a = ws[i];
      for (let j = i + 1; j < ws.length; j++) {
        const b = ws[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1e-6;
        const rr = a.r + b.r;
        let f = 0;
        if (d < rr * 0.7) f = -30 * (rr * 0.7 - d);
        else if (d < rr * 1.05) f = 0.8 * (d - rr * 0.7);
        a.vx += (dx / d) * f * h;
        a.vy += (dy / d) * f * h;
        b.vx -= (dx / d) * f * h;
        b.vy -= (dy / d) * f * h;
        // Touching blobs share heat.
        if (d < rr) {
          const m = (b.t - a.t) * 0.06 * h;
          a.t += m;
          b.t -= m;
        }
      }
    }
    const damp = Math.exp(-2.0 * h);
    for (const w of ws) {
      // Heated at the bottom by the bulb, cooling as it rises.
      const nearBulb = 1 - smoothstep(Y0 + 0.05, Y0 + 0.2, w.y);
      const nearTop = smoothstep(0.0, Y1, w.y);
      w.t += (nearBulb * w.k * (0.04 + 1.8 * this.heat) - (0.03 + 0.9 * nearTop) * (w.t - 0.1)) * h;
      w.t = Math.min(1.2, Math.max(0, w.t));
      // Warm wax is lighter than the liquid, cool wax heavier.
      const buoy = (w.t - 0.5) * 1.6;
      w.vx += -gx * buoy * h;
      w.vy += -gy * buoy * h;
      w.vx *= damp;
      w.vy *= damp;
      w.x += w.vx * h;
      w.y += w.vy * h;
      // Inside the glass.
      const top = Y1 - w.r * 0.6;
      const bot = Y0 + w.r * 0.5;
      if (w.y > top) {
        w.y = top;
        w.vy = Math.min(0, w.vy);
      }
      if (w.y < bot) {
        w.y = bot;
        w.vy = Math.max(0, w.vy);
      }
      const half = bottleHalf(w.y) - w.r * 0.65;
      if (Math.abs(w.x) > half) {
        w.x = Math.sign(w.x) * half;
        w.vx *= -0.2;
      }
      if (w.y < Y0 + 0.15) w.low = true;
      if (w.low && w.y > Y1 - 0.32) {
        w.low = false;
        this.cycles++;
      }
    }
    // The lamp cools slowly when nobody rubs it.
    this.heat = Math.max(0.05, this.heat - h * 0.025);
  }
}

const FIELD_GLSL = /* glsl */ `
uniform vec4 uWax[${N}];
float waxField(vec2 p, out float temp) {
  float f = 0.0;
  temp = 0.0;
  for (int i = 0; i < ${N}; i++) {
    vec2 d = p - uWax[i].xy;
    float R2 = uWax[i].z * uWax[i].z * 2.4;
    float q = dot(d, d) / R2;
    if (q >= 1.0) continue;
    float w = (1.0 - q) * (1.0 - q) / 0.3;
    f += w;
    temp += w * uWax[i].w;
  }
  temp /= max(f, 1e-4);
  return f;
}`;

/**
 * A lava lamp. Rub the base to heat it: warm wax rises, stretches, pinches off, cools at the top
 * and sinks. Drag the lamp to tilt it and the blobs slosh. The screen picks up its warm glow.
 * 3 blob cycles (bottom to top) = 1 spin.
 */
export const lavaLamp: FidgetDefinition = {
  id: 'lava-lamp',
  name: 'Lava Lamp',
  position: place('flow', 4, 1),
  unlock: sideUnlock('liquid-chrome', 4),
  palette: { bgTop: '#3d2c3f', bgBottom: '#1e1523', ink: '#f6dccf' },

  create(ctx) {
    const root = new THREE.Group();
    const pivot = new THREE.Group();
    pivot.position.y = PIVOT;
    root.add(pivot);
    const lamp = new THREE.Group();
    lamp.position.y = -PIVOT;
    pivot.add(lamp);
    const sim = new LavaSim();

    const metal = new THREE.MeshStandardMaterial({ color: '#b9a7c9', metalness: 1, roughness: 0.28, envMap: ctx.envMap });
    // Base: a cone up to the bottle; cap on top.
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.4, 0.38, 64), metal);
    base.position.y = Y0 - 0.21;
    base.castShadow = base.receiveShadow = true;
    lamp.add(base);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.06, bottleHalf(Y1) + 0.02, 0.24, 48), metal);
    cap.position.y = Y1 + 0.12;
    cap.castShadow = true;
    lamp.add(cap);

    // The liquid and the wax, drawn on one card inside the bottle.
    const waxU = Array.from({ length: N }, () => new THREE.Vector4());
    const glow = { value: 1 };
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(0.7, Y1 - Y0 + 0.02),
      new THREE.ShaderMaterial({
        uniforms: { uWax: { value: waxU }, uGlow: glow },
        vertexShader: /* glsl */ `
          varying vec2 vP;
          void main() {
            vP = position.xy + vec2(0.0, ${((Y0 + Y1) / 2).toFixed(3)});
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform float uGlow;
          varying vec2 vP;
          ${FIELD_GLSL}
          float half_(float y) {
            float t = (y - ${Y0.toFixed(3)}) / ${(Y1 - Y0).toFixed(3)};
            return 0.3 - 0.13 * t + 0.02 * sin(t * 3.14159);
          }
          void main() {
            float hw = half_(vP.y);
            if (abs(vP.x) > hw) discard;
            float t;
            float f = waxField(vP, t);
            float aa = fwidth(f) * 1.5;
            float inside = smoothstep(1.0 - aa, 1.0 + aa, f);
            float yn = (vP.y - ${Y0.toFixed(3)}) / ${(Y1 - Y0).toFixed(3)};
            // Liquid: deep violet, lit from the bulb below; brighter in the middle of the glass.
            float mid = 1.0 - pow(abs(vP.x) / hw, 2.0) * 0.5;
            vec3 liquid = mix(vec3(0.55, 0.16, 0.42), vec3(0.2, 0.06, 0.25), yn) * mid * (0.7 + 0.5 * uGlow);
            // Wax: hot = yellow-orange, cooling to coral and magenta. Rounded shading from the field.
            vec3 hot = vec3(1.9, 1.05, 0.35);
            vec3 cool = vec3(1.1, 0.25, 0.4);
            vec3 wax = mix(cool, hot, clamp(t, 0.0, 1.0));
            float body = smoothstep(1.0, 2.6, f);
            wax *= (0.75 + 0.45 * body) * mid * (0.75 + 0.35 * uGlow);
            gl_FragColor = vec4(mix(liquid, wax, inside), 1.0);
            #include <colorspace_fragment>
          }`,
      }),
    );
    card.position.y = (Y0 + Y1) / 2;
    lamp.add(card);

    // Glass bottle: clear with bright edges.
    const prof: THREE.Vector2[] = [];
    for (let k = 0; k <= 30; k++) {
      const y = Y0 - 0.02 + ((Y1 - Y0 + 0.04) * k) / 30;
      prof.push(new THREE.Vector2(bottleHalf(Math.min(Y1, Math.max(Y0, y))) + 0.012, y));
    }
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: '#251a2c',
      roughness: 0.05,
      clearcoat: 1,
      envMap: ctx.envMap,
      envMapIntensity: 1.2,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    glassMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          float rim = 1.0 - abs(dot(normalize(normal), normalize(vViewPosition)));
          float edge = rim * rim * rim;
          diffuseColor.a = 0.02 + 0.45 * edge;
          outgoingLight = outgoingLight * (0.04 + 0.96 * edge) + reflectedLight.directSpecular;
        }
        #include <opaque_fragment>`,
      );
    };
    glassMat.customProgramCacheKey = () => 'lava-glass';
    const glass = new THREE.Mesh(new THREE.LatheGeometry(prof, 64), glassMat);
    glass.renderOrder = 3;
    lamp.add(glass);

    let tilt = 0;
    let tiltV = 0;
    let tiltTarget = 0;
    let focus = 0;
    let lastCycles = 0;
    let hold: { id: number; mode: 'rub' | 'tilt'; x: number; y: number; x0: number } | null = null;
    const hum = ctx.sound.hum(90);

    const screenU = { uWarm: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms: screenU,
      head: 'uniform float uWarm;',
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        // A heat shimmer above the cap, and a warm sunset tint everywhere, strongest near the lamp.
        float above = smoothstep(0.7, 1.0, l.y) * exp(-abs(l.x) * 2.5) * exp(-max(0.0, l.y - 1.0) * 1.2);
        vec2 sh = vec2(sin(l.y * 30.0 - uTime * 5.0), 0.0) * 0.012 * above * uWarm * uAmount;
        vec4 c = texture2D(tDiffuse, toUv(l + sh));
        float near = exp(-length(l) * 0.35);
        vec3 tint = vec3(1.12, 0.92, 0.8);
        c.rgb = mix(c.rgb, c.rgb * tint, uWarm * uAmount * (0.5 + 0.5 * near));
        color = c;`,
      amount: () => focus,
    };

    for (let k = 0; k < 60; k++) sim.update(1 / 60);

    return {
      object: root,
      radius: 0.95,
      screen,
      energy: () => smoothstep(0.15, 0.8, sim.heat),
      glow: () => 0.35 + 0.35 * sim.heat,
      update(dt) {
        const h = Math.min(dt, 0.05);
        tiltV += (60 * (tiltTarget - tilt) - 5 * tiltV) * h;
        tilt += tiltV * h;
        pivot.rotation.z = tilt;
        sim.tilt = tilt;
        sim.update(dt);
        for (let i = 0; i < N; i++) {
          const w = sim.wax[i];
          waxU[i].set(w.x, w.y, w.r, w.t);
        }
        glow.value = sim.heat;
        if (sim.cycles !== lastCycles) {
          ctx.addSpins((sim.cycles - lastCycles) / CYCLES_PER_SPIN);
          ctx.sound.ring({ level: 0.06, freq: 220 + Math.random() * 60, bend: 1.3, decay: 0.5, name: 'blob', gap: 0.2 });
          lastCycles = sim.cycles;
        }
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 1.5);
        screenU.uWarm.value = 0.25 + 0.55 * sim.heat;
        hum.set(sim.heat * 0.25, sim.heat * 0.3);
      },
      pointerDown(p: FidgetPointer) {
        if (hold) return false;
        // Into the lamp's frame (undo the lean around the pivot).
        const c = Math.cos(-tilt);
        const s = Math.sin(-tilt);
        const ly = p.y - PIVOT;
        const x = p.x * c - ly * s;
        const y = p.x * s + ly * c + PIVOT;
        if (y < Y0 - 0.42 || y > Y1 + 0.3 || Math.abs(x) > 0.45) return false;
        hold = { id: p.id, mode: y < Y0 - 0.02 ? 'rub' : 'tilt', x: p.x, y: p.y, x0: p.x };
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id) return;
        if (hold.mode === 'rub') {
          const d = Math.hypot(p.x - hold.x, p.y - hold.y);
          sim.heat = Math.min(1, sim.heat + d * 0.35);
          if (d > 0.01) ctx.sound.noiseHit({ level: 0.05, freq: 3000, q: 1, decay: 0.04, name: 'rub', gap: 0.06 });
        } else {
          tiltTarget = Math.max(-0.5, Math.min(0.5, -(p.x - hold.x0) * 0.9));
        }
        hold.x = p.x;
        hold.y = p.y;
      },
      pointerUp(p) {
        if (!hold || hold.id !== p.id) return;
        hold = null;
        tiltTarget = 0;
      },
    };
  },
};
