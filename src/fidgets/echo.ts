import * as THREE from 'three';
import { glowTexture } from '../core/glow';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

/** Spring that pulls the orb to the finger: soft and underdamped, so swirling makes it whip round. */
const K_FINGER = 120;
const ZETA_FINGER = 0.32;
/** Spring back to the centre once let go: it keeps orbiting in slow ellipses and spirals home. */
const K_HOME = 7;
const DRAG_FREE = 0.45;
const SUBSTEPS = 4;

/**
 * Video feedback. Swirl the glowing orb (and the moon that circles it) and every frame of the
 * screen is fed back into itself, a touch larger and a touch shifted in hue, so it leaves
 * blooming, rainbow echoes that rush outward. The faster it goes, the longer the echoes last.
 * Let go and it keeps orbiting, spiralling slowly home. 1 loop around the centre = 1 spin.
 */
export const echo: FidgetDefinition = {
  id: 'echo',
  name: 'Echo',
  position: place('flow', 6),
  unlock: mainUnlock('comet', 6),
  palette: { bgTop: '#17132b', bgBottom: '#0a0915', ink: '#c9c2ee' },

  create(ctx) {
    const root = new THREE.Group();
    const tex = glowTexture();

    const orb = new THREE.Group();
    root.add(orb);
    const coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.6, 2.6) });
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.055, 32, 16), coreMat);
    orb.add(core);
    const haloMat = new THREE.SpriteMaterial({ map: tex, color: new THREE.Color(0.9, 0.3, 1.2), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    const halo = new THREE.Sprite(haloMat);
    halo.scale.setScalar(0.42);
    orb.add(halo);

    const moon = new THREE.Group();
    root.add(moon);
    const moonMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 2.0, 2.2) });
    moon.add(new THREE.Mesh(new THREE.SphereGeometry(0.025, 20, 10), moonMat));
    const moonHaloMat = new THREE.SpriteMaterial({ map: tex, color: new THREE.Color(0.2, 0.9, 1.1), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    const moonHalo = new THREE.Sprite(moonHaloMat);
    moonHalo.scale.setScalar(0.2);
    moon.add(moonHalo);

    // A faint ring marks the home of the orb, so the fidget reads as something when idle.
    const homeMat = new THREE.MeshBasicMaterial({ color: '#8c7fd6', transparent: true, opacity: 0.35, depthWrite: false });
    const home = new THREE.Mesh(new THREE.RingGeometry(0.11, 0.118, 64), homeMat);
    root.add(home);

    const P = new THREE.Vector2();
    const V = new THREE.Vector2();
    let finger: { id: number; x: number; y: number } | null = null;
    let moonAngle = 0;
    let lastAngle = 0;
    let wind = 0;
    let speedAvg = 0;
    let hue = 0;
    let focus = 0;
    const whoosh = ctx.sound.hum(320);
    const tmpC = new THREE.Color();

    const uniforms = {
      uDecay: { value: 0.9 },
      uZoom: { value: 0.99 },
      uTurn: { value: 0 },
      uHue: { value: 0 },
      uFloor: { value: 0 },
    };
    const screen: ScreenEffect = {
      feedback: true,
      uniforms,
      head: /* glsl */ `
        uniform float uDecay;
        uniform float uZoom;
        uniform float uTurn;
        uniform float uHue;
        uniform float uFloor;
        vec3 echoHue(vec3 c, float a) {
          // Rotate hue about the grey axis.
          const vec3 k = vec3(0.57735);
          float ca = cos(a);
          return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
        }`,
      main: /* glsl */ `
        vec3 cur = texture2D(tDiffuse, vUv).rgb;
        vec2 l = toLocal(vUv);
        float s = sin(uTurn), c = cos(uTurn);
        vec2 q = mat2(c, -s, s, c) * l * uZoom;
        vec2 puv = toUv(q);
        vec3 prev = texture2D(tPrev, puv).rgb * uPrevValid;
        // Only light echoes: the dark canvas would otherwise smear over itself.
        prev = max(echoHue(prev, uHue) * uDecay - uFloor, 0.0);
        float edge = step(0.0, puv.x) * step(puv.x, 1.0) * step(0.0, puv.y) * step(puv.y, 1.0);
        // Only around the orb's playground, so neighbouring fidgets don't smear.
        float near = 1.0 - smoothstep(1.3, 2.3, length(l));
        vec3 col = max(cur, prev * edge * near * uAmount);
        color = vec4(col, 1.0);`,
      // Resting, there is nothing to echo; the trails fade out with the motion.
      amount: () => focus * smoothstep(0.03, 0.4, speedAvg),
    };

    const step = (h: number) => {
      if (finger) {
        const c = 2 * Math.sqrt(K_FINGER) * ZETA_FINGER;
        V.x += (-(P.x - finger.x) * K_FINGER - V.x * c) * h;
        V.y += (-(P.y - finger.y) * K_FINGER - V.y * c) * h;
      } else {
        V.x += (-P.x * K_HOME - V.x * DRAG_FREE) * h;
        V.y += (-P.y * K_HOME - V.y * DRAG_FREE) * h;
      }
      P.addScaledVector(V, h);
      // A soft wall keeps it near the fidget.
      const r = P.length();
      if (r > 1.1) {
        P.multiplyScalar(1.1 / r);
        const out = (V.x * P.x + V.y * P.y) / 1.1;
        if (out > 0) V.addScaledVector(P, (-out / 1.1) * 1.3);
      }
    };

    return {
      object: root,
      radius: 0.6,
      screen,
      energy: () => smoothstep(0.1, 3, speedAvg),
      glow: () => 0.35 + 0.4 * smoothstep(0.3, 3, speedAvg),
      update(dt) {
        dt = Math.min(dt, 0.05);
        for (let i = 0; i < SUBSTEPS; i++) step(dt / SUBSTEPS);
        orb.position.set(P.x, P.y, 0.05);
        const speed = V.length();
        speedAvg += (speed - speedAvg) * Math.min(1, dt * 3);

        // Winding around the centre: count signed loops, ignoring the jitter right at the middle.
        const r = P.length();
        const a = Math.atan2(P.y, P.x);
        if (r > 0.04) {
          let d = a - lastAngle;
          if (d > Math.PI) d -= Math.PI * 2;
          if (d < -Math.PI) d += Math.PI * 2;
          wind += d;
          if (Math.abs(wind) >= Math.PI * 2) {
            wind -= Math.sign(wind) * Math.PI * 2;
            ctx.addSpins(1);
            ctx.sound.ring({ level: 0.12, freq: 660 + 220 * Math.sin(hue * 6), decay: 0.6, overtone: 2.01, name: 'echo-loop', gap: 0.15 });
          }
        } else {
          wind *= Math.exp(-dt * 2);
        }
        lastAngle = a;

        // The moon circles the orb, faster as the orb moves.
        moonAngle += dt * (3 + speed * 4);
        moon.position.set(P.x + Math.cos(moonAngle) * 0.14, P.y + Math.sin(moonAngle) * 0.14, 0.06);

        // Colours drift, quicker with speed.
        hue = (hue + dt * (0.03 + 0.05 * smoothstep(0, 3, speed))) % 1;
        tmpC.setHSL(hue, 0.9, 0.55);
        haloMat.color.setRGB(tmpC.r * 1.3, tmpC.g * 1.3, tmpC.b * 1.3);
        coreMat.color.setRGB(1 + tmpC.r * 1.4, 1 + tmpC.g * 1.4, 1 + tmpC.b * 1.4);
        tmpC.setHSL((hue + 0.45) % 1, 0.9, 0.55);
        moonHaloMat.color.setRGB(tmpC.r * 1.1, tmpC.g * 1.1, tmpC.b * 1.1);
        moonMat.color.setRGB(0.8 + tmpC.r * 1.4, 0.8 + tmpC.g * 1.4, 0.8 + tmpC.b * 1.4);
        halo.scale.setScalar(0.42 + 0.06 * smoothstep(0.5, 3, speed));
        homeMat.opacity = 0.35 * (1 - smoothstep(0.1, 0.4, r)) + 0.12;

        // Feedback: faster swirls make longer echoes. Everything per second, so frame rate doesn't matter.
        const fast = smoothstep(0.2, 3.5, speedAvg);
        const life = 0.25 + 1.6 * fast; // seconds for an echo to fade by e
        uniforms.uDecay.value = Math.exp(-dt / life);
        uniforms.uZoom.value = Math.exp(-dt * (0.35 + 0.25 * fast));
        uniforms.uTurn.value = dt * 0.25 * Math.sign(wind || 1) * fast;
        uniforms.uHue.value = dt * (0.8 + 1.2 * fast);
        // Dim light (the canvas, the halos' outer haze) fades out quickly, so only bright light echoes.
        uniforms.uFloor.value = dt * 0.9;

        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 4);
        whoosh.set(ctx.isFocused() ? 0.3 * smoothstep(0.3, 4, speed) : 0, smoothstep(0.3, 5, speed));
      },
      claims: (x, y) => Math.hypot(x - P.x, y - P.y) < 0.25,
      pointerDown(p: FidgetPointer) {
        if (finger) return false;
        if (Math.hypot(p.x, p.y) > 0.6 && Math.hypot(p.x - P.x, p.y - P.y) > 0.25) return false;
        finger = { id: p.id, x: p.x, y: p.y };
        ctx.sound.ring({ level: 0.15, freq: 440, decay: 0.3, overtone: 3, name: 'echo-grab' });
        return true;
      },
      pointerMove(p) {
        if (!finger || p.id !== finger.id) return;
        finger.x = p.x;
        finger.y = p.y;
      },
      pointerUp(p) {
        if (!finger || p.id !== finger.id) return;
        finger = null;
      },
      dispose() {
        whoosh.set(0, 0);
      },
    };
  },
};
