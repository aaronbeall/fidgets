import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { place, mainUnlock } from '../core/layout';
import { outlinePolar, slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const R = 0.88;
const TAU = Math.PI * 2;
const wrap = (a: number) => a - TAU * Math.round(a / TAU);

/** GLSL: rotate a colour's hue by `a` radians (YIQ rotation, keeps brightness). */
export const HUE_ROTATE_GLSL = /* glsl */ `
vec3 hueRotate(vec3 c, float a) {
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * c;
  float cs = cos(a);
  float sn = sin(a);
  yiq.yz = vec2(yiq.y * cs - yiq.z * sn, yiq.y * sn + yiq.z * cs);
  return max(toRGB * yiq, 0.0);
}`;

/**
 * A smooth colour wheel. Spin it and the whole screen's hue turns with it; at speed the colours
 * split into chromatic fringes. Left alone, the world eases back to its own colours.
 * 1 turn = 1 spin.
 */
export const hueWheel: FidgetDefinition = {
  id: 'hue-wheel',
  name: 'Hue Wheel',
  position: place('turn', 4),
  unlock: mainUnlock('holo-disc', 4),
  palette: { bgTop: '#ecebf1', bgBottom: '#cfcfdc', ink: '#3f3f55' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    root.add(tiltGroup);
    const spin = new THREE.Group();
    tiltGroup.add(spin);

    // The disc: hue by angle, from white at the hub to full colour at the rim.
    const geo = slab(outlinePolar(() => R, 192), { depth: 0.08, bevel: 0.025, bevelSegments: 4 });
    const pos = geo.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const r = Math.hypot(x, y) / R;
      const h = (Math.atan2(y, x) / TAU + 1) % 1;
      c.setHSL(h, 0.85, 0.92 - 0.42 * smoothstep(0.05, 0.9, r));
      colors.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const disc = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.12, envMap: ctx.envMap, envMapIntensity: 0.5 }));
    disc.castShadow = disc.receiveShadow = true;
    spin.add(disc);
    // Polar grid lines, faint, so the spin reads even when the hue seems to stand still.
    const ticks = new THREE.Group();
    const tickMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35 });
    for (let i = 0; i < 12; i++) {
      const t = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.012), tickMat);
      const a = (i / 12) * TAU;
      t.position.set(Math.cos(a) * (R - 0.12), Math.sin(a) * (R - 0.12), 0.042);
      t.rotation.z = a;
      ticks.add(t);
    }
    spin.add(ticks);
    const hub = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 32, 16).scale(1, 1, 0.5),
      new THREE.MeshPhysicalMaterial({ color: '#f7f5fb', roughness: 0.2, clearcoat: 1, envMap: ctx.envMap, envMapIntensity: 0.8 }),
    );
    hub.position.z = 0.04;
    tiltGroup.add(hub);

    const rotor = new Rotor({ friction: 0.45, drag: 0.05, grip: 900, slip: 0.4, maxSpeed: 50 });
    const tilt = new Tilt(R, { hover: 0.1, press: 0.16, stiffness: 120, damping: 11 });
    const hum = ctx.sound.hum(260);
    let hue = 0;
    let fringe = 0;
    let focus = 0;
    let lastAngle = 0;
    let chime = 0;

    const uniforms = { uHue: { value: 0 }, uFringe: { value: 0 }, uTint: { value: new THREE.Color() }, uTintAmt: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms,
      head: /* glsl */ `
        uniform float uHue;
        uniform float uFringe;
        uniform vec3 uTint;
        uniform float uTintAmt;
        ${HUE_ROTATE_GLSL}`,
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        float r = length(l);
        // The wheel itself keeps its own colours; everything around it turns.
        float mask = smoothstep(${(R + 0.02).toFixed(3)}, ${(R + 0.25).toFixed(3)}, r);
        vec2 dir = l / max(r, 1e-4);
        vec2 off = vec2(dir.x / uAspect, dir.y) * uFringe * uAmount * 0.014 * mask * smoothstep(0.0, 3.0, r);
        vec4 base = texture2D(tDiffuse, vUv);
        vec3 col = vec3(texture2D(tDiffuse, vUv + off).r, base.g, texture2D(tDiffuse, vUv - off).b);
        col = hueRotate(col, uHue * uAmount * mask);
        // The pale canvas has little hue to turn, so wash it with the wheel's colour too.
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(col, uTint * luma * 1.25, uTintAmt * uAmount * mask * 0.55);
        color = vec4(col, base.a);`,
      amount: () => focus * Math.min(1, Math.abs(wrap(hue)) * 6 + fringe * 4),
    };

    return {
      object: root,
      radius: 0.95,
      screen,
      energy: () => smoothstep(0, 30, rotor.speed),
      glow: () => 0.15,
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        spin.rotation.z = rotor.angle;
        tilt.update(dt, 0.015 * smoothstep(5, 40, rotor.speed), rotor.angle);
        tilt.apply(tiltGroup);
        // The world's hue follows the wheel while it turns, and eases home when it slows.
        hue += rotor.angle - lastAngle;
        lastAngle = rotor.angle;
        const rest = 1 - smoothstep(0.3, 3, rotor.speed);
        hue -= wrap(hue) * Math.min(1, dt * 0.9 * rest);
        hue = wrap(hue);
        fringe += (smoothstep(8, 40, rotor.speed) - fringe) * Math.min(1, dt * 3);
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
        uniforms.uHue.value = hue;
        uniforms.uFringe.value = fringe;
        // The colour at the top of the wheel (the "pointer"), stronger the further from home.
        uniforms.uTint.value.setHSL((((0.25 - rotor.angle / TAU) % 1) + 1) % 1, 0.8, 0.62);
        uniforms.uTintAmt.value = smoothstep(0.05, 1.2, Math.abs(hue));
        hum.set(smoothstep(2, 40, rotor.speed) * 0.4, 0.2 + 0.8 * ((hue / TAU) + 0.5));
        // A soft chime each time a full colour cycle passes.
        chime += rotor.speed * dt;
        if (chime > TAU / 6) {
          chime = 0;
          const s = smoothstep(1, 30, rotor.speed);
          ctx.sound.ring({ level: 0.05 + 0.08 * (1 - s), freq: 520 * Math.pow(2, Math.round(((hue / TAU) + 0.5) * 7) / 7), decay: 0.7, overtone: 2.0, name: 'hue', gap: 0.12 });
        }
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > R + 0.1 || !rotor.grab(p)) return false;
        tilt.press(p);
        return true;
      },
      pointerMove(p) {
        rotor.move(p);
        if (rotor.held) tilt.press(p);
      },
      pointerUp(p) {
        rotor.release(p);
        tilt.press(null);
      },
      hover(p) {
        tilt.hover(p);
      },
    };
  },
};
