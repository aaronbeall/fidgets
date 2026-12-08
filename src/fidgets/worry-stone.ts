import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { place, sideUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const SX = 0.95;
const SY = 0.7;
const SZ = 0.3;
const HEAT = 64;
/** Units of rubbing (finger travel over the stone) per spin: about one small circle. */
const RUB_PER_SPIN = 2.2;

/** Cheap smooth value noise for shaping the pebble. */
function noise3(x: number, y: number, z: number) {
  return (
    Math.sin(x * 1.7 + y * 0.9) * 0.5 +
    Math.sin(y * 2.3 - z * 1.3 + 1.2) * 0.3 +
    Math.sin(z * 2.9 + x * 1.1 + 2.1) * 0.2
  );
}

/** A river pebble with a shallow thumb dip on top. UVs are planar (xy) for the warmth map. */
function pebbleGeometry() {
  const g = new THREE.SphereGeometry(1, 96, 64);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    let y = p.getY(i);
    let z = p.getZ(i);
    const n = 1 + 0.05 * noise3(x * 1.3, y * 1.3, z * 1.3);
    x *= SX * n;
    y *= SY * n;
    z *= SZ * n;
    // Flatter underneath so it sits on the table.
    if (z < 0) z *= 0.7;
    // The thumb dip: a soft hollow just off center.
    const dx = x + 0.06;
    const dy = y - 0.04;
    const dip = Math.exp(-(dx * dx) / 0.12 - (dy * dy) / 0.07);
    if (z > 0) z -= 0.09 * dip * smoothstep(0, SZ * 0.6, z);
    p.setXYZ(i, x, y, z);
    uv.setXY(i, x / (2 * SX * 1.06) + 0.5, y / (2 * SY * 1.06) + 0.5);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * A smooth river stone. Rub it with your thumb: it rocks under the pressure, turns a hair with
 * the rub, and warms where you've rubbed, cooling slowly. About one small rubbing circle = 1 spin.
 */
export const worryStone: FidgetDefinition = {
  id: 'worry-stone',
  name: 'Worry Stone',
  position: place('touch', 1, 1),
  unlock: sideUnlock('bubble-pop', 1),
  palette: { bgTop: '#ece9e4', bgBottom: '#d3cdc4', ink: '#55504a' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    const yawGroup = new THREE.Group();
    root.add(tiltGroup);
    tiltGroup.add(yawGroup);

    const heatData = new Uint8Array(HEAT * HEAT * 4);
    const heat = new Float32Array(HEAT * HEAT);
    const heatTex = new THREE.DataTexture(heatData, HEAT, HEAT);
    heatTex.magFilter = THREE.LinearFilter;
    heatTex.minFilter = THREE.LinearFilter;
    heatTex.needsUpdate = true;

    const mat = new THREE.MeshPhysicalMaterial({
      color: '#8f9da3',
      roughness: 0.38,
      clearcoat: 0.7,
      clearcoatRoughness: 0.3,
      sheen: 0.4,
      sheenColor: new THREE.Color('#ffe0c8'),
      emissive: new THREE.Color('#ff8a4c'),
      emissiveMap: heatTex,
      emissiveIntensity: 0.55,
      envMap: ctx.envMap,
      envMapIntensity: 0.6,
    });
    // Faint mineral speckle and banding, so it reads as stone rather than plastic.
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vStone;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStone = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vStone;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            float band = sin(vStone.x * 7.0 + sin(vStone.y * 5.0) * 1.3 + vStone.z * 4.0);
            float speck = fract(sin(dot(floor(vStone * 90.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
            diffuseColor.rgb *= 0.94 + 0.06 * band;
            diffuseColor.rgb *= 1.0 - 0.05 * step(0.93, speck);
          }`,
        );
    };
    mat.customProgramCacheKey = () => 'worry-stone';

    const stone = new THREE.Mesh(pebbleGeometry(), mat);
    stone.castShadow = true;
    stone.receiveShadow = true;
    stone.position.z = 0;
    yawGroup.add(stone);

    // Rocking: a soft, slow tilt that leans hard into presses.
    const tilt = new Tilt(0.8, { hover: 0.06, press: 0.3, stiffness: 55, damping: 6 });
    const hum = ctx.sound.hum(520);

    const fingers = new Map<number, { x: number; y: number; t: number; speed: number }>();
    let yaw = 0;
    let yawV = 0;
    let rubbed = 0;
    let rubSpeed = 0;
    let warm = 0;
    let dirty = false;

    const paint = (x: number, y: number, amount: number) => {
      // Back into the stone's own frame (it may have turned a little).
      const c = Math.cos(-yaw);
      const s = Math.sin(-yaw);
      const lx = x * c - y * s;
      const ly = x * s + y * c;
      const u = (lx / (2 * SX * 1.06) + 0.5) * HEAT;
      const v = (ly / (2 * SY * 1.06) + 0.5) * HEAT;
      const rad = 5;
      for (let j = Math.max(0, Math.floor(v - rad)); j < Math.min(HEAT, Math.ceil(v + rad)); j++) {
        for (let i = Math.max(0, Math.floor(u - rad)); i < Math.min(HEAT, Math.ceil(u + rad)); i++) {
          const d2 = ((i - u) ** 2 + (j - v) ** 2) / (rad * rad * 0.35);
          const k = j * HEAT + i;
          heat[k] = Math.min(1, heat[k] + amount * Math.exp(-d2));
        }
      }
      dirty = true;
    };

    return {
      object: root,
      radius: 1.0,
      energy: () => Math.max(smoothstep(0, 3, rubSpeed), warm * 0.4),
      update(dt) {
        // Cool down slowly; push the warmth map to the GPU only when it changes.
        if (dirty || warm > 0.001) {
          let total = 0;
          const cool = Math.exp(-dt * 0.35);
          for (let k = 0; k < heat.length; k++) {
            const h = (heat[k] *= cool);
            total += h;
            const b = Math.min(255, h * 255);
            heatData[k * 4] = b;
            heatData[k * 4 + 1] = b;
            heatData[k * 4 + 2] = b;
            heatData[k * 4 + 3] = 255;
          }
          warm = total / 300;
          heatTex.needsUpdate = true;
          dirty = false;
        }
        // The rub nudges the stone around; a spring brings it home.
        yawV += (-14 * yaw - 3.5 * yawV) * dt;
        yaw += yawV * dt;
        yawGroup.rotation.z = yaw;
        rubSpeed *= Math.exp(-dt * 6);
        hum.set(smoothstep(0.2, 3, rubSpeed) * 0.8, 0.1 + 0.2 * smoothstep(0, 4, rubSpeed));
        tilt.update(dt);
        tilt.apply(tiltGroup);
      },
      pointerDown(p: FidgetPointer) {
        const e = (p.x / (SX + 0.1)) ** 2 + (p.y / (SY + 0.1)) ** 2;
        if (e > 1.2) return false;
        fingers.set(p.id, { x: p.x, y: p.y, t: p.time, speed: 0 });
        tilt.press(p);
        ctx.haptic(4);
        return true;
      },
      pointerMove(p) {
        const f = fingers.get(p.id);
        if (!f) return;
        const dx = p.x - f.x;
        const dy = p.y - f.y;
        const d = Math.hypot(dx, dy);
        const dt = Math.max(1e-3, p.time - f.t);
        f.speed += (d / dt - f.speed) * Math.min(1, dt / 0.05);
        rubSpeed = Math.max(rubSpeed, f.speed);
        // Only rubbing on the stone counts.
        const onStone = (p.x / SX) ** 2 + (p.y / SY) ** 2 < 1.05;
        if (onStone && d > 0) {
          rubbed += d;
          while (rubbed >= RUB_PER_SPIN) {
            rubbed -= RUB_PER_SPIN;
            ctx.addSpins(1);
          }
          paint(p.x, p.y, Math.min(0.25, d * 0.9));
          // Tangential rubbing twists it a touch (torque = r x drag).
          yawV += (p.x * dy - p.y * dx) * 2.2;
        }
        f.x = p.x;
        f.y = p.y;
        f.t = p.time;
        tilt.press(p);
      },
      pointerUp(p) {
        fingers.delete(p.id);
        if (!fingers.size) tilt.press(null);
      },
      hover(p) {
        tilt.hover(p);
      },
    };
  },
};
