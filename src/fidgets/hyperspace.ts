import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { ring } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const R_GLASS = 0.36;
const LEDS = 14;
/** How far to pull (world units) for a full charge. */
const FULL_PULL = 0.5;
/** Below this charge, letting go just springs back. */
const MIN_JUMP = 0.3;

/**
 * A porthole onto drifting stars. Grab it and pull back like a slingshot: the stars slow, the
 * lights round the rim fill up, the world leans in. Let go and you jump: the stars stretch into
 * streaks across the whole screen, one soft flash, and everything nearby is flung outward before
 * it drifts home. 1 jump = 1 spin.
 */
export const hyperspace: FidgetDefinition = {
  id: 'hyperspace',
  name: 'Hyperspace',
  position: place('flow', 6, 1),
  unlock: sideUnlock('echo', 6),
  palette: { bgTop: '#1b2033', bgBottom: '#0c0f1a', ink: '#c3cdf0' },

  create(ctx) {
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);

    const steel = new THREE.MeshStandardMaterial({ color: '#b9c0cc', metalness: 1, roughness: 0.28, envMap: ctx.envMap });
    const rim = new THREE.Mesh(ring(R_GLASS - 0.01, R_GLASS + 0.085, 0.09, 0.025), steel);
    rim.castShadow = true;
    body.add(rim);
    const boltGeo = new THREE.SphereGeometry(0.014, 12, 8);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.31;
      const b = new THREE.Mesh(boltGeo, steel);
      b.position.set(Math.cos(a) * (R_GLASS + 0.06), Math.sin(a) * (R_GLASS + 0.06), 0.045);
      body.add(b);
    }

    // Charge lights round the rim.
    const ledGeo = new THREE.CircleGeometry(0.017, 14);
    const leds: THREE.MeshBasicMaterial[] = [];
    for (let i = 0; i < LEDS; i++) {
      const a = Math.PI / 2 - (i / LEDS) * Math.PI * 2;
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 0.12, 0.18) });
      const led = new THREE.Mesh(ledGeo, m);
      led.position.set(Math.cos(a) * (R_GLASS + 0.03), Math.sin(a) * (R_GLASS + 0.03), 0.047);
      body.add(led);
      leds.push(m);
    }

    // The view: a starfield flying at you, drawn in the glass.
    const glassU = { uPhase: { value: 0 }, uStretch: { value: 0 }, uTime: { value: 0 } };
    const glass = new THREE.Mesh(
      new THREE.CircleGeometry(R_GLASS, 96),
      new THREE.ShaderMaterial({
        uniforms: glassU,
        vertexShader: /* glsl */ `
          varying vec2 vP;
          void main() { vP = position.xy / ${R_GLASS.toFixed(3)}; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */ `
          varying vec2 vP;
          uniform float uPhase;
          uniform float uStretch;
          uniform float uTime;
          float h1(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
          void main() {
            vec2 p = vP;
            float r = length(p);
            vec3 col = mix(vec3(0.02, 0.025, 0.07), vec3(0.06, 0.03, 0.12), smoothstep(0.0, 1.0, p.y * 0.5 + 0.5));
            // A distant nebula.
            col += vec3(0.12, 0.05, 0.2) * smoothstep(0.9, 0.0, length(p - vec2(0.3, 0.25))) * 0.6;
            float ang = atan(p.y, p.x);
            for (int k = 0; k < 4; k++) {
              float fk = float(k);
              float z = fract(uPhase + fk * 0.25);
              // Stars live in angular cells; depth z grows toward the viewer.
              float cells = 34.0 + fk * 9.0;
              float cid = floor((ang / 6.2832 + 0.5) * cells);
              float hs = h1(vec2(cid, fk + floor(uPhase + fk * 0.25) * 7.0));
              float rs = mix(0.05, 1.3, hs) * (0.15 + z * z * 1.4);
              float ca = (cid + 0.5) / cells * 6.2832 - 3.1416 + (h1(vec2(cid, fk + 3.0)) - 0.5) * 0.12;
              vec2 dir = vec2(cos(ca), sin(ca));
              float along = dot(p, dir);
              float across = abs(p.x * dir.y - p.y * dir.x);
              float len = 0.004 + uStretch * 0.5 * z;
              float d = max(across, max(along - rs, rs - len - along));
              float bright = smoothstep(0.0, 0.25, z) * (1.0 - smoothstep(0.8, 1.0, z));
              float core = smoothstep(0.012 + 0.006 * z, 0.0, d);
              col += mix(vec3(0.7, 0.8, 1.2), vec3(1.4, 1.2, 1.0), hs) * core * bright * (0.8 + uStretch);
            }
            // Glass: a curved highlight and a dark rim.
            col += vec3(0.2, 0.25, 0.35) * smoothstep(0.12, 0.0, abs(length(p - vec2(-0.25, 0.3)) - 0.55)) * smoothstep(-0.2, 0.6, p.y - p.x * 0.3) * 0.5;
            col *= 1.0 - 0.6 * smoothstep(0.75, 1.0, r);
            gl_FragColor = vec4(col, 1.0);
            #include <colorspace_fragment>
          }`,
      }),
    );
    glass.position.z = 0.02;
    body.add(glass);

    // State.
    let finger: { id: number; x0: number; y0: number; x: number; y: number } | null = null;
    let charge = 0;
    let warp = 0; // 0..1 how far into the jump
    let jumpLeft = 0; // seconds of cruise left
    let jumpPower = 0;
    let flash = 0;
    let phase = 0;
    let streakPhase = 0;
    let speed = 0.12;
    let focus = 0;
    const offset = new THREE.Vector2();
    const offV = new THREE.Vector2();
    const engine = ctx.sound.hum(70);
    const ledOn = new THREE.Color(0.5, 1.2, 2.4);
    const ledOff = new THREE.Color(0.1, 0.12, 0.18);

    const uniforms = { uWarp: { value: 0 }, uFlash: { value: 0 }, uStreak: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms,
      head: /* glsl */ `
        uniform float uWarp;
        uniform float uFlash;
        uniform float uStreak;
        float hsHash(float n) { return fract(sin(n * 91.7) * 43758.5453); }`,
      main: /* glsl */ `
        float w = uWarp * uAmount;
        vec2 l = toLocal(vUv);
        float r = length(l);
        // Zoom blur: smear everything outward from the porthole.
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 14; i++) {
          float f = float(i) / 13.0;
          acc += texture2D(tDiffuse, toUv(l * (1.0 - w * 0.3 * f))).rgb;
        }
        vec3 col = acc / 14.0;
        // Star streaks rushing past, thin lines in angular lanes.
        float ang = atan(l.y, l.x) / 6.2832 + 0.5;
        for (int k = 0; k < 2; k++) {
          float lanes = k == 0 ? 160.0 : 97.0;
          float u = ang * lanes;
          float id = floor(u) + float(k) * 1000.0;
          float hs = hsHash(id);
          float s = fract(hs * 7.31 + uStreak * (0.5 + hs)) * 4.0;
          float len = 0.2 + 1.2 * w * hs;
          float inLen = smoothstep(s - len, s, r) * (1.0 - step(s, r));
          float width = abs(fract(u) - 0.5) * 6.2832 / lanes * r;
          float line = 1.0 - smoothstep(0.0, 0.004 + 0.004 * hs, width);
          col += mix(vec3(0.5, 0.7, 1.4), vec3(1.2, 1.1, 1.0), hs) * line * inLen * w * step(0.4, hs) * smoothstep(0.3, 0.6, r);
        }
        // One soft flash, brightest near the porthole.
        col += vec3(0.55, 0.7, 1.0) * uFlash * uAmount * (0.35 + 0.65 * exp(-r * 0.8));
        color = vec4(col, 1.0);`,
      amount: () => focus * smoothstep(0, 0.02, Math.max(warp, flash)),
    };

    const jump = () => {
      jumpPower = charge;
      jumpLeft = 0.35 + 0.6 * charge;
      flash = 0.4 + 0.5 * charge;
      ctx.sound.noiseHit({ level: 0.4 + 0.3 * charge, freq: 900, q: 0.4, decay: 0.9, type: 'lowpass', name: 'jump' });
      ctx.sound.ring({ level: 0.35, freq: 110, bend: 2.5, decay: 0.7, type: 'sawtooth', name: 'jump-rise' });
      ctx.haptic(40);
      ctx.addSpins(1);
    };

    return {
      object: root,
      radius: 0.5,
      screen,
      energy: () => Math.max(warp, charge * 0.6),
      glow: () => 0.2 + 0.5 * Math.max(warp, flash),
      update(dt) {
        dt = Math.min(dt, 0.05);
        // Charging: the pull distance, eased.
        const want = finger ? Math.min(1, Math.hypot(finger.x - finger.x0, finger.y - finger.y0) / FULL_PULL) : 0;
        if (finger) charge += (want - charge) * Math.min(1, dt * 12);
        else charge = Math.max(0, charge - dt * 4);

        // The jump: ramp in fast, cruise, then ease out.
        if (jumpLeft > 0) {
          jumpLeft -= dt;
          warp += (Math.min(1, 0.5 + jumpPower * 0.6) - warp) * Math.min(1, dt * 14);
        } else {
          warp *= Math.exp(-dt * 2.6);
          if (warp < 0.002) warp = 0;
        }
        flash *= Math.exp(-dt * 7);

        // Star speed: drifting, spooling down while charging, screaming during a jump.
        const targetSpeed = 0.12 - 0.1 * charge + 2.4 * warp;
        speed += (targetSpeed - speed) * Math.min(1, dt * 6);
        phase += dt * speed;
        streakPhase += dt * (0.4 + 2.5 * warp);
        glassU.uPhase.value = phase;
        glassU.uStretch.value = smoothstep(0.2, 2.5, speed) * 1.2;
        uniforms.uWarp.value = warp;
        uniforms.uFlash.value = flash;
        uniforms.uStreak.value = streakPhase;

        // The porthole leans after the finger while pulled (elastic), and kicks back on the jump.
        const tx = finger ? (finger.x - finger.x0) * 0.25 : 0;
        const ty = finger ? (finger.y - finger.y0) * 0.25 : 0;
        const k = 220;
        const c = 2 * Math.sqrt(k) * 0.4;
        for (let i = 0; i < 4; i++) {
          const h = dt / 4;
          offV.x += (-(offset.x - tx) * k - offV.x * c) * h;
          offV.y += (-(offset.y - ty) * k - offV.y * c) * h;
          offset.addScaledVector(offV, h);
        }
        body.position.set(offset.x, offset.y, 0);
        body.rotation.z = Math.sin(phase * 0.3) * 0.02;

        const lit = charge * LEDS;
        for (let i = 0; i < LEDS; i++) {
          const f = Math.max(0, Math.min(1, lit - i)) * (charge >= MIN_JUMP || i > 3 ? 1 : 0.6);
          leds[i].color.copy(ledOff).lerp(ledOn, Math.max(f, warp * 0.7));
        }

        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 4);
        if (ctx.isFocused()) {
          // The world leans in while you pull, and is flung outward by the jump.
          const pull = 0.12 * charge * charge - 0.38 * warp;
          if (Math.abs(pull) > 0.002) ctx.world.disturb({ pull, reach: 12 });
        }
        engine.set(ctx.isFocused() ? 0.15 * charge + 0.4 * warp : 0, 0.1 + 0.6 * Math.max(charge, warp));
      },
      pointerDown(p: FidgetPointer) {
        if (finger || Math.hypot(p.x, p.y) > R_GLASS + 0.15) return false;
        finger = { id: p.id, x0: p.x, y0: p.y, x: p.x, y: p.y };
        ctx.sound.noiseHit({ level: 0.15, freq: 1200, q: 2, decay: 0.05, name: 'grip' });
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
        if (charge >= MIN_JUMP) jump();
        else ctx.sound.noiseHit({ level: 0.08, freq: 800, q: 1, decay: 0.08, name: 'fizzle' });
      },
      dispose() {
        engine.set(0, 0);
      },
    };
  },
};
