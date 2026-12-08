import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { place, sideUnlock } from '../core/layout';
import { outlinePolar, slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const R = 0.8;
const MAX_WIND = 7;

/**
 * A dark swirl disc. Spin it and the whole screen twists around it, tighter the faster it goes;
 * let it slow and the world unwinds with a little overshoot. 1 turn = 1 spin.
 */
export const vortex: FidgetDefinition = {
  id: 'vortex',
  name: 'Vortex',
  position: place('turn', 4, 1),
  unlock: sideUnlock('hue-wheel', 4),
  palette: { bgTop: '#e4e1ef', bgBottom: '#bdb8d4', ink: '#3a3556' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    root.add(tiltGroup);
    const spin = new THREE.Group();
    tiltGroup.add(spin);

    const mat = new THREE.MeshPhysicalMaterial({ color: '#1f1b3a', roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1, envMap: ctx.envMap, envMapIntensity: 0.6 });
    const uGlow = { value: 0.3 };
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGlow = uGlow;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSpiral;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSpiral = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSpiral;\nuniform float uGlow;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          {
            float r = length(vSpiral.xy);
            float a = atan(vSpiral.y, vSpiral.x);
            // Five logarithmic spiral arms, brighter toward the eye of the swirl.
            float arm = 0.5 + 0.5 * cos(a * 5.0 + log(max(r, 0.02)) * 9.0);
            arm = smoothstep(0.55, 1.0, arm);
            float eye = exp(-r * 4.0);
            vec3 tint = mix(vec3(0.45, 0.35, 0.95), vec3(0.95, 0.55, 0.9), eye);
            diffuseColor.rgb = mix(diffuseColor.rgb, tint * 0.7, arm * smoothstep(0.03, 0.12, r));
            totalEmissiveRadiance += tint * (arm * 0.2 + eye * 0.8) * uGlow;
          }`,
        );
    };
    mat.customProgramCacheKey = () => 'vortex-disc';
    const disc = new THREE.Mesh(slab(outlinePolar(() => R, 160), { depth: 0.08, bevel: 0.03 }), mat);
    disc.castShadow = disc.receiveShadow = true;
    spin.add(disc);
    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(R, 0.025, 12, 160),
      new THREE.MeshStandardMaterial({ color: '#c9c2ea', metalness: 1, roughness: 0.25, envMap: ctx.envMap }),
    );
    tiltGroup.add(rim);

    const rotor = new Rotor({ friction: 0.5, drag: 0.05, grip: 900, slip: 0.4, maxSpeed: 45 });
    const tilt = new Tilt(R, { hover: 0.1, press: 0.16, stiffness: 120, damping: 11 });
    const hum = ctx.sound.hum(110);
    let wind = 0;
    let windV = 0;
    let lastAngle = 0;
    let focus = 0;

    const uniforms = { uWind: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms,
      head: 'uniform float uWind;',
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        float r = length(l);
        // Twist strongest just outside the disc, fading with distance; the disc itself stays put.
        float fall = exp(-max(0.0, r - ${R.toFixed(2)}) * 0.75) * smoothstep(${(R - 0.02).toFixed(2)}, ${(R + 0.3).toFixed(2)}, r);
        float a = uWind * uAmount * fall;
        float cs = cos(a);
        float sn = sin(a);
        vec2 q = vec2(l.x * cs - l.y * sn, l.x * sn + l.y * cs);
        // A slight pull inward as it winds, like water going down a drain.
        q *= 1.0 + 0.05 * abs(uWind) * uAmount * fall;
        color = texture2D(tDiffuse, toUv(q));`,
      amount: () => focus * Math.min(1, Math.abs(wind) * 4),
    };

    return {
      object: root,
      radius: 0.9,
      screen,
      energy: () => smoothstep(0, 30, rotor.speed),
      glow: () => 0.3 + 0.4 * smoothstep(5, 35, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        spin.rotation.z = rotor.angle;
        tilt.update(dt, 0.012 * smoothstep(5, 40, rotor.speed), rotor.angle);
        tilt.apply(tiltGroup);
        // The world winds up with the spin (more at speed) and springs back as it slows.
        const turn = rotor.angle - lastAngle;
        lastAngle = rotor.angle;
        const h = Math.min(dt, 0.05);
        windV += turn * 1.8 * (1 + smoothstep(5, 40, rotor.speed) * 2);
        windV += (-wind * 6 - windV * 2.2) * h;
        wind += windV * h;
        if (Math.abs(wind) > MAX_WIND) {
          wind = Math.sign(wind) * MAX_WIND;
          windV *= 0.5;
        }
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
        uniforms.uWind.value = wind;
        uGlow.value = 0.3 + 0.9 * smoothstep(3, 35, rotor.speed);
        hum.set(smoothstep(2, 40, rotor.speed) * 0.5, smoothstep(0, 45, rotor.speed) * 0.6);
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
