import * as THREE from 'three';
import { glowTexture } from '../core/glow';
import { smoothstep } from '../core/rotor';
import { finaleUnlock } from '../core/layout';
import { ParticleSystem } from '../core/particles';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const R_STAR = 0.22;
/** Seconds of holding for a full charge. */
const CHARGE_TIME = 2.2;
/** Held at full charge this long, it goes by itself. */
const OVERLOAD = 0.5;
/** Below this, letting go just lets the star relax. */
const MIN_BURST = 0.45;
/** Seconds for the star to rekindle after a burst. */
const REKINDLE = 2.6;
/** How far the shock front travels (world units), and how fast. */
const SHOCK_END = 9;
const SHOCK_SPEED = 5.5;

/**
 * The finale. A small gold star, breathing. Hold it to charge: it shrinks and burns whiter, the
 * screen brightens, and every fidget in the tree starts to turn and lean in. Let go (or hold on
 * until it can't take any more) and it bursts: a shock front rolls out across the whole tree,
 * flinging everything outward in a slow white-gold bloom before it all settles home and the star
 * rekindles. A full burst = 3 spins (a part-charged one, at least 1.5).
 */
export const supernova: FidgetDefinition = {
  id: 'supernova',
  name: 'Supernova',
  position: [-1.22, 2.74],
  unlock: finaleUnlock(['black-hole', 'reality-peel', 'echo', 'endless-chain']),
  palette: { bgTop: '#221d2c', bgBottom: '#100d16', ink: '#efe2c8' },

  create(ctx) {
    const root = new THREE.Group();
    const tex = glowTexture();

    const starU = { uTime: { value: 0 }, uHeat: { value: 0 }, uBright: { value: 1 } };
    const star = new THREE.Mesh(
      new THREE.SphereGeometry(R_STAR, 64, 32),
      new THREE.ShaderMaterial({
        uniforms: starU,
        vertexShader: /* glsl */ `
          varying vec3 vN;
          varying vec3 vP;
          void main() {
            vN = normalize(normalMatrix * normal);
            vP = position / ${R_STAR.toFixed(3)};
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vN;
          varying vec3 vP;
          uniform float uTime;
          uniform float uHeat;
          uniform float uBright;
          float h3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
          float n3(vec3 p) {
            vec3 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
                       mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z);
          }
          void main() {
            // Boiling granules: two octaves of noise drifting over the surface.
            float t = uTime * (0.25 + uHeat * 1.2);
            float g = n3(vP * 5.0 + vec3(t, -t * 0.7, t * 0.4)) * 0.65 + n3(vP * 11.0 - vec3(t * 1.3, t, 0.0)) * 0.35;
            float limb = clamp(vN.z, 0.0, 1.0);
            vec3 gold = vec3(1.6, 0.85, 0.28);
            vec3 white = vec3(1.7, 1.6, 1.45);
            vec3 base = mix(gold, white, smoothstep(0.2, 1.0, uHeat));
            vec3 col = base * (0.55 + 0.6 * g) * (0.45 + 0.55 * pow(limb, 0.5));
            col += vec3(1.2, 0.5, 0.1) * pow(1.0 - limb, 3.0) * (1.0 - uHeat * 0.5);
            gl_FragColor = vec4(col * uBright, 1.0);
          }`,
      }),
    );
    root.add(star);
    const corona = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: new THREE.Color(1.1, 0.6, 0.18), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    corona.scale.setScalar(1.05);
    root.add(corona);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: new THREE.Color(0.35, 0.2, 0.08), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    halo.scale.setScalar(2.4);
    root.add(halo);

    // The shell thrown off by the burst.
    const shellMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.2, 0.8), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const shell = new THREE.Mesh(new THREE.RingGeometry(0.96, 1, 128), shellMat);
    shell.visible = false;
    root.add(shell);
    const embers = new ParticleSystem(700, { size: 0.05, additive: true, intensity: 1.6, shrink: 0.6, softness: 1, twinkle: 0.3 });
    embers.drag = 1.1;
    root.add(embers.points);

    let finger: number | null = null;
    let charge = 0;
    let atFull = 0;
    let shock = -1; // radius of the shock front, -1 when none
    let after = 0; // the lingering bloom
    let push = 0; // how hard the burst is flinging the world outward
    let spin = 0; // rad/s the world is turning
    let life = 1; // 0 just burst .. 1 fully rekindled
    let focus = 0;
    let now = 0;
    const rumble = ctx.sound.hum(55);
    const ec = new THREE.Color();

    const uniforms = {
      uCharge: { value: 0 },
      uShock: { value: -1 },
      uShockA: { value: 0 },
      uAfter: { value: 0 },
    };
    const screen: ScreenEffect = {
      uniforms,
      head: /* glsl */ `
        uniform float uCharge;
        uniform float uShock;
        uniform float uShockA;
        uniform float uAfter;`,
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        float r = length(l);
        vec2 dir = l / max(r, 1e-4);
        // The shock front bends light as it passes.
        float d = r - uShock;
        float front = uShock < 0.0 ? 0.0 : exp(-d * d * 30.0) * uShockA * uAmount;
        vec2 uv = toUv(l - dir * front * 0.12);
        vec3 col = texture2D(tDiffuse, uv).rgb;
        col += vec3(1.0, 0.82, 0.5) * front * 0.55;
        // Charging: the whole screen brightens toward the star.
        float c = uCharge * uAmount;
        float c2 = c * c;
        float ang = atan(l.y, l.x);
        float rays = pow(max(0.0, 0.5 + 0.5 * sin(ang * 13.0 + uTime * 0.5) * sin(ang * 7.0 - uTime * 0.3)), 3.0);
        col *= 1.0 + 0.5 * c2;
        col += vec3(1.0, 0.7, 0.32) * exp(-r * 0.8) * c2 * 0.55;
        col += vec3(1.1, 0.85, 0.5) * rays * exp(-r * 0.45) * c2 * 0.45;
        // Afterwards, a slow white-gold bloom over everything.
        float a = uAfter * uAmount;
        col = col * (1.0 + 0.35 * a) + vec3(0.9, 0.72, 0.42) * a * (0.025 + 0.35 * exp(-r * 0.6));
        color = vec4(col, 1.0);`,
      amount: () => focus * (charge > 0.001 || shock >= 0 || after > 0.002 ? 1 : 0),
    };

    const burst = () => {
      const power = charge;
      shock = R_STAR;
      push = 0.45 + 0.35 * power;
      after = 0.6 + 0.4 * power;
      spin = Math.max(spin, 2 + 6 * power);
      life = 0;
      charge = 0;
      atFull = 0;
      shell.visible = true;
      const n = Math.round(220 + 260 * power);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = 1.2 + Math.random() * 3.8 * (0.6 + power);
        const hot = Math.random();
        ec.setRGB(1.4, 0.7 + 0.6 * hot, 0.25 + 0.6 * hot * hot);
        embers.emit({
          x: Math.cos(a) * R_STAR * 0.6,
          y: Math.sin(a) * R_STAR * 0.6,
          z: 0.05,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v,
          life: 1.2 + Math.random() * 1.6,
          size: 0.03 + Math.random() * 0.05,
          color: ec,
          spin: 4 + Math.random() * 8,
        });
      }
      ctx.sound.ring({ level: 0.9, freq: 70, bend: 0.4, decay: 2.2, name: 'nova-boom' });
      ctx.sound.noiseHit({ level: 0.7, freq: 400, q: 0.3, decay: 2.4, type: 'lowpass', name: 'nova-roar' });
      ctx.sound.chime();
      ctx.haptic(70);
      ctx.addSpins(1 + 2 * smoothstep(MIN_BURST, 1, power));
    };

    return {
      object: root,
      radius: 0.5,
      screen,
      energy: () => Math.max(charge, push, 1 - life),
      glow: () => 0.4 + 0.5 * Math.max(charge, after),
      update(dt) {
        dt = Math.min(dt, 0.05);
        now += dt;
        if (finger !== null && life > 0.6) {
          charge = Math.min(1, charge + dt / CHARGE_TIME);
          if (charge >= 1) {
            atFull += dt;
            if (atFull >= OVERLOAD) burst();
          }
        } else if (finger === null) {
          charge = Math.max(0, charge - dt * 0.8);
        }
        if (shock >= 0) {
          shock += dt * SHOCK_SPEED * (1 - 0.5 * smoothstep(0, SHOCK_END, shock));
          if (shock > SHOCK_END) shock = -1;
        }
        push *= Math.exp(-dt * 1.4);
        after *= Math.exp(-dt * 0.55);
        spin *= Math.exp(-dt * 0.8);
        life = Math.min(1, life + dt / REKINDLE);

        // The star: shrinks and whitens as it charges, trembling near the end; after a burst a
        // tiny white ember that slowly swells back to gold.
        const tremble = charge > 0.7 ? Math.sin(now * 40) * 0.015 * (charge - 0.7) * 3 : 0;
        const breathe = 1 + 0.03 * Math.sin(now * 1.4) * (1 - charge);
        const s = (1 - 0.3 * charge * charge) * breathe * (0.15 + 0.85 * smoothstep(0, 1, life)) + tremble;
        star.scale.setScalar(s);
        starU.uTime.value = now;
        starU.uHeat.value = Math.max(charge, 1 - smoothstep(0, 0.7, life));
        starU.uBright.value = 1 + 0.5 * charge;
        corona.scale.setScalar(s * (1.05 + 0.6 * charge));
        corona.material.color.setRGB(1.1 + 0.4 * charge, 0.6 + 0.6 * charge, 0.18 + 0.7 * charge);
        halo.scale.setScalar(2.4 * (0.4 + 0.6 * life) + 2 * charge);

        if (shock >= 0) {
          shell.scale.setScalar(shock);
          shellMat.opacity = 0.7 * (1 - smoothstep(0.5, SHOCK_END, shock));
        } else shell.visible = false;
        embers.update(dt);

        uniforms.uCharge.value = charge;
        uniforms.uShock.value = shock;
        uniforms.uShockA.value = shock >= 0 ? 1 - smoothstep(1, SHOCK_END, shock) : 0;
        uniforms.uAfter.value = after;

        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 4);
        if (ctx.isFocused()) {
          // The whole tree: spinning up and leaning in while it charges, flung out by the burst.
          const pull = 0.22 * charge * charge - push;
          const turn = Math.max(spin, 7 * charge * charge);
          if (Math.abs(pull) > 0.002 || turn > 0.01) ctx.world.disturb({ pull, spin: turn, reach: 40 });
        }
        rumble.set(ctx.isFocused() ? 0.1 + 0.6 * charge + 0.4 * push : 0, 0.05 + charge * 0.8);
      },
      pointerDown(p: FidgetPointer) {
        if (finger !== null || Math.hypot(p.x, p.y) > 0.5) return false;
        finger = p.id;
        ctx.sound.ring({ level: 0.2, freq: 220, decay: 0.5, overtone: 1.5, name: 'nova-touch' });
        return true;
      },
      pointerMove() {},
      pointerUp(p) {
        if (p.id !== finger) return;
        finger = null;
        if (charge >= MIN_BURST) burst();
      },
      dispose() {
        rumble.set(0, 0);
      },
    };
  },
};
