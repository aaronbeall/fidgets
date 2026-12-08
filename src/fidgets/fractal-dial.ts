import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { outlinePolar, slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const R_KNOB = 0.42;
/** Turns of the dial per loop of the zoom. */
const TURNS_PER_LOOP = 1.5;
/**
 * The zoom dives into the period-3 "minibrot" on the Mandelbrot set's needle, which is a near-exact
 * copy of the whole set at 0.0186 times the size. At the bottom of the dive the view matches the
 * start, so the zoom loops forever without running out of float precision.
 */
const SHRINK = 0.0186;
const C0 = -0.75;
const C1 = -1.7687;
/** The fixed point of the similarity that maps the full view onto the minibrot view. */
const FIX = (C1 - SHRINK * C0) / (1 - SHRINK);

/**
 * A dial that zooms forever into a fractal that fills the screen. Turn it clockwise to dive in,
 * back to come out; it never bottoms out. Leave it and the screen fades back to the calm canvas.
 * 1 turn = 1 spin.
 */
export const fractalDial: FidgetDefinition = {
  id: 'fractal-dial',
  name: 'Fractal Dial',
  position: place('turn', 6, 1),
  unlock: sideUnlock('black-hole', 6),
  palette: { bgTop: '#232432', bgBottom: '#111119', ink: '#e8e6f4' },

  create(ctx) {
    const root = new THREE.Group();
    const knob = new THREE.Group();
    root.add(knob);
    const rotor = new Rotor({ friction: 0.6, drag: 0.4, grip: 1100, slip: 0.5, maxSpeed: 30, deadRadius: 0.1 });

    // A machined black knob: knurled rim, brushed face, a glowing index line.
    const knurl = outlinePolar((a) => R_KNOB + 0.012 * Math.pow(Math.abs(Math.sin(a * 36)), 0.5), 720);
    const body = new THREE.Mesh(
      slab(knurl, { depth: 0.2, bevel: 0.02 }),
      new THREE.MeshStandardMaterial({ color: '#1c1c22', metalness: 0.85, roughness: 0.32, envMap: ctx.envMap }),
    );
    body.castShadow = true;
    knob.add(body);
    const face = new THREE.Mesh(
      new THREE.CircleGeometry(R_KNOB * 0.82, 96),
      new THREE.MeshStandardMaterial({ color: '#2b2b33', metalness: 0.9, roughness: 0.22, envMap: ctx.envMap }),
    );
    face.position.z = 0.111;
    knob.add(face);
    const indexMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 1.1, 2.0) });
    const index = new THREE.Mesh(new THREE.PlaneGeometry(0.035, R_KNOB * 0.5), indexMat);
    index.position.set(0, R_KNOB * 0.5, 0.113);
    knob.add(index);
    // A ring of ticks around it, fixed.
    const ticks = new THREE.Group();
    const tickMat = new THREE.MeshBasicMaterial({ color: '#8f8aa6' });
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const long = i % 4 === 0;
      const t = new THREE.Mesh(new THREE.PlaneGeometry(0.012, long ? 0.07 : 0.04), tickMat);
      const rr = R_KNOB + 0.1 + (long ? 0.035 : 0.02);
      t.position.set(Math.sin(a) * rr, Math.cos(a) * rr, 0);
      t.rotation.z = -a;
      ticks.add(t);
    }
    root.add(ticks);

    let focus = 0;
    let active = 0;
    let idle = 10;
    let lastAngle = 0;
    const hum = ctx.sound.hum(200);

    const uniforms = { uZoom: { value: 0 }, uShimmer: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms,
      head: /* glsl */ `
        uniform float uZoom;
        uniform float uShimmer;
        vec3 fdPalette(float t) {
          // Deep indigo through violet, rose and gold.
          return 0.5 + 0.5 * cos(6.2831853 * (vec3(0.95, 0.85, 0.75) * t + vec3(0.62, 0.72, 0.85)));
        }
        vec3 fdSample(vec2 c, float maxIt) {
          vec2 z = vec2(0.0);
          float it = 0.0;
          for (int i = 0; i < 400; i++) {
            if (float(i) >= maxIt) break;
            z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
            if (dot(z, z) > 256.0) break;
            it += 1.0;
          }
          if (it >= maxIt) return vec3(0.02, 0.015, 0.04);
          // Smooth iteration count; colour by its log so each level of the dive (where the
          // minibrot needs 3x the iterations) shifts the palette by exactly one cycle.
          float sm = it + 1.0 - log2(log2(dot(z, z)) * 0.5);
          float t = log2(max(sm, 1.0)) / log2(3.0) * 1.0 + uShimmer;
          return fdPalette(t) * (0.35 + 0.65 * smoothstep(0.0, 6.0, sm));
        }`,
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        float r = length(l);
        vec4 base = texture2D(tDiffuse, vUv);
        // Where in the dive: t in 0..1 of one loop.
        float t = fract(uZoom);
        float s = pow(${SHRINK.toFixed(5)}, t);
        vec2 center = vec2(${FIX.toFixed(6)} + (${C0.toFixed(4)} - ${FIX.toFixed(6)}) * s, 0.0);
        // About 1.25 units of screen per unit of the full set's half-height.
        vec2 c = center + l * (1.2 / 1.9) * s;
        float its = 64.0 * pow(3.0, t);
        vec3 f = fdSample(c, its);
        // Near the end of each loop, blend into the start (they match) so the seam never shows.
        if (t > 0.9) {
          float k = smoothstep(0.9, 1.0, t);
          float s0 = pow(${SHRINK.toFixed(5)}, t - 1.0);
          vec2 c0 = vec2(${FIX.toFixed(6)} + (${C0.toFixed(4)} - ${FIX.toFixed(6)}) * s0, 0.0) + l * (1.2 / 1.9) * s0;
          f = mix(f, fdSample(c0, 64.0 * pow(3.0, t - 1.0)), k);
        }
        // The dial stays itself in the middle, in a dark well.
        float well = smoothstep(${(R_KNOB + 0.2).toFixed(3)}, ${(R_KNOB + 0.5).toFixed(3)}, r);
        vec3 col = mix(base.rgb * 0.6, f, well * uAmount);
        col = mix(base.rgb, col, uAmount);
        color = vec4(col, base.a);`,
      amount: () => focus * active,
    };

    return {
      object: root,
      radius: 0.75,
      screen,
      energy: () => active * smoothstep(0, 8, rotor.speed),
      glow: () => 0.2,
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        knob.rotation.z = rotor.angle;
        // Clockwise dives in.
        uniforms.uZoom.value = -rotor.angle / (Math.PI * 2 * TURNS_PER_LOOP);
        uniforms.uShimmer.value += dt * 0.01;
        const moved = Math.abs(rotor.angle - lastAngle);
        lastAngle = rotor.angle;
        idle = moved > 1e-3 || rotor.held ? 0 : idle + dt;
        // Fades in as soon as it turns; fades back to the calm canvas a few seconds after it stops.
        active += ((idle < 4 ? 1 : 0) - active) * Math.min(1, dt * (idle < 4 ? 3 : 0.8));
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
        indexMat.color.setRGB(1.0 + 0.6 * active, 0.8 + 0.4 * active, 1.6 + 0.6 * active);
        hum.set(ctx.isFocused() ? smoothstep(0.5, 12, rotor.speed) * 0.5 : 0, 0.2 + smoothstep(0, 20, rotor.speed) * 0.6);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > R_KNOB + 0.25) return false;
        return rotor.grab(p);
      },
      pointerMove(p) {
        rotor.move(p);
      },
      pointerUp(p) {
        rotor.release(p);
      },
      dispose() {
        hum.set(0, 0);
      },
    };
  },
};
