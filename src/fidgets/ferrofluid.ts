import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { rayOnPlane } from '../core/pick';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const POOL = 0.66;
const DISH = 0.86;
const SPACING = 0.072;
const SPIKE_H = 0.3;
/** How far the magnet (finger) reaches, in world units. */
const REACH = 0.42;

/**
 * A pool of ferrofluid. Hold a finger on or near it and the black liquid rises into a crown of
 * spikes that follows the finger and leans toward it; let go and they slump back with a wobble.
 * On desktop, hovering raises a smaller crown. 1 hold-and-release = 1 spin (scaled by how
 * strongly the spikes stood).
 */
export const ferrofluid: FidgetDefinition = {
  id: 'ferrofluid',
  name: 'Ferrofluid',
  position: place('touch', 4, 1),
  unlock: sideUnlock('ripple-pond', 4),
  palette: { bgTop: '#e6e7ea', bgBottom: '#c4c7cf', ink: '#33363f' },

  create(ctx) {
    const root = new THREE.Group();
    // Seen at an angle, so the spikes stand up against the background.
    const tray = new THREE.Group();
    tray.rotation.x = -0.64;
    tray.position.y = -0.08;
    root.add(tray);

    // The dish.
    const dishProfile = [
      [0, -0.06],
      [DISH - 0.04, -0.06],
      [DISH, -0.03],
      [DISH + 0.01, 0.05],
      [DISH - 0.03, 0.07],
      [POOL + 0.05, 0.0],
      [0, 0.0],
    ].map(([r, z]) => new THREE.Vector2(r, z));
    const dish = new THREE.Mesh(
      new THREE.LatheGeometry(dishProfile, 128).rotateX(Math.PI / 2),
      new THREE.MeshPhysicalMaterial({ color: '#eceae6', roughness: 0.35, clearcoat: 0.6, envMap: ctx.envMap, envMapIntensity: 0.5 }),
    );
    dish.castShadow = dish.receiveShadow = true;
    tray.add(dish);

    // The fluid: a fine disc whose vertices are pushed up into spikes in the vertex shader.
    const uniforms = {
      uMag: { value: new THREE.Vector2(0, 0) },
      uStrength: { value: 0 },
      uTime: { value: 0 },
    };
    const fluidMat = new THREE.MeshPhysicalMaterial({
      color: '#050507',
      roughness: 0.07,
      metalness: 0.1,
      clearcoat: 0.45,
      clearcoatRoughness: 0.03,
      envMap: ctx.envMap,
      envMapIntensity: 0.75,
      flatShading: true,
    });
    fluidMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec2 uMag;
          uniform float uStrength;
          uniform float uTime;
          float hash2(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
          // Nearest centre on a hex lattice.
          vec2 hexCenter(vec2 p) {
            const float S = ${SPACING.toFixed(4)};
            vec2 b1 = vec2(S, 0.0);
            vec2 b2 = vec2(S * 0.5, S * 0.8660254);
            float q = (p.x - p.y * 0.5773503) / S;
            float r = p.y / (S * 0.8660254);
            vec2 best = vec2(0.0);
            float bd = 1e9;
            for (int i = 0; i <= 1; i++) for (int j = 0; j <= 1; j++) {
              vec2 c = (floor(q) + float(i)) * b1 + (floor(r) + float(j)) * b2;
              float d = distance(c, p);
              if (d < bd) { bd = d; best = c; }
            }
            return best;
          }
          float fieldAt(vec2 c) {
            float d = distance(c, uMag);
            return smoothstep(${REACH.toFixed(3)}, 0.0, d);
          }`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            vec2 p = position.xy;
            float edge = smoothstep(${POOL.toFixed(3)}, ${(POOL - 0.1).toFixed(3)}, length(p));
            // A soft mound under the magnet.
            float f = fieldAt(p);
            float z = 0.05 * f * f * uStrength * edge;
            // Spikes appear past a threshold (the instability), tallest nearest the magnet.
            vec2 c = hexCenter(p);
            float fc = fieldAt(c) * uStrength;
            float h = max(0.0, fc - 0.12) / 0.88;
            h *= 0.8 + 0.3 * hash2(c) + 0.06 * sin(uTime * 9.0 + hash2(c) * 30.0);
            // Lean toward the magnet.
            vec2 toward = uMag - c;
            vec2 apex = c + toward * 0.18 * h;
            float rad = ${(SPACING * 0.62).toFixed(4)};
            float d = distance(p, apex) / rad;
            float cone = pow(max(0.0, 1.0 - d), 1.25);
            z += ${SPIKE_H.toFixed(3)} * h * cone * smoothstep(${(POOL - 0.02).toFixed(3)}, ${(POOL - 0.12).toFixed(3)}, length(c));
            transformed.z += z;
          }`,
        );
    };
    fluidMat.customProgramCacheKey = () => 'ferrofluid';
    const fluidGeo = new THREE.CircleGeometry(POOL, 1, 0, Math.PI * 2);
    // Build a dense grid disc instead of a fan so spikes have vertices to rise with.
    const grid = new THREE.PlaneGeometry(POOL * 2, POOL * 2, 230, 230);
    {
      const pos = grid.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const r = Math.hypot(x, y);
        if (r > POOL) {
          pos.setXY(i, (x / r) * POOL, (y / r) * POOL);
        }
      }
    }
    fluidGeo.dispose();
    const fluid = new THREE.Mesh(grid, fluidMat);
    fluid.position.z = 0.005;
    fluid.castShadow = true;
    fluid.receiveShadow = true;
    // Its outline is drawn by the dish; spikes cast onto the dish.
    tray.add(fluid);

    let strength = 0;
    let strengthV = 0;
    let peak = 0;
    let focus = 0;
    const mag = new THREE.Vector2(0, 0);
    const magTarget = new THREE.Vector2(0, 0);
    let hold: { id: number } | null = null;
    let hovering = false;
    let time = 0;
    const hum = ctx.sound.hum(70);

    const screenU = { uMagL: { value: mag }, uPull: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms: screenU,
      head: 'uniform vec2 uMagL; uniform float uPull;',
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        vec2 d = uMagL - l;
        float r2 = dot(d, d);
        // Everything leans toward the magnet a little, like iron filings on paper.
        float pull = uPull * uAmount * 0.12 * exp(-r2 / 1.2) * smoothstep(0.5, 1.2, length(l));
        color = texture2D(tDiffuse, toUv(l + d * pull));`,
      amount: () => focus * Math.min(1, strength * 3),
    };

    return {
      object: root,
      radius: 0.95,
      screen,
      energy: () => smoothstep(0, 1, strength),
      update(dt) {
        time += dt;
        const want = hold ? 1 : hovering ? 0.45 : 0;
        // Rises with a little lag, slumps back with a wobble.
        const k = hold ? 40 : 60;
        const c = hold ? 9 : 5;
        const h = Math.min(dt, 0.05);
        strengthV += (k * (want - strength) - c * strengthV) * h;
        strength = Math.max(-0.1, strength + strengthV * h);
        peak = Math.max(peak, strength);
        // The crown follows the finger smoothly.
        mag.lerp(magTarget, Math.min(1, dt * 14));
        uniforms.uMag.value.copy(mag);
        uniforms.uStrength.value = Math.max(0, strength);
        uniforms.uTime.value = time;
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
        screenU.uPull.value = Math.max(0, strength);
        hum.set(Math.max(0, strength) * 0.45, 0.15 + 0.3 * Math.max(0, strength));
      },
      pointerDown(p: FidgetPointer) {
        const [x, y] = rayOnPlane(p, root, tray);
        if (hold || Math.hypot(x, y) > DISH + 0.15) return false;
        hold = { id: p.id };
        magTarget.set(x, y);
        if (strength < 0.05) mag.set(x, y);
        peak = 0;
        ctx.haptic(8);
        return true;
      },
      pointerMove(p) {
        if (hold && hold.id === p.id) magTarget.set(...rayOnPlane(p, root, tray));
      },
      pointerUp(p) {
        if (!hold || hold.id !== p.id) return;
        hold = null;
        // One hold-and-release; a full crown is a whole spin.
        ctx.addSpins(Math.min(1, peak));
        ctx.sound.noiseHit({ level: 0.12 + 0.15 * Math.min(1, peak), freq: 260, q: 1.4, decay: 0.25, name: 'slump', gap: 0.06 });
        peak = 0;
      },
      hover(p) {
        if (!p) {
          hovering = false;
          return;
        }
        const [x, y] = rayOnPlane(p, root, tray);
        hovering = Math.hypot(x, y) < DISH + 0.2;
        if (!hold) {
          magTarget.set(x, y);
          if (strength < 0.05) mag.set(x, y);
        }
      },
    };
  },
};
