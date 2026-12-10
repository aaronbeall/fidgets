import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { Plate } from '../core/plate';
import { place, sideUnlock } from '../core/layout';
import { outlinePolar, ring, slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const PERIOD = 0.048;
const BOTTOM_R = 1.0;
const TOP_R = 0.9;

/**
 * Fine parallel lines drawn analytically, antialiased, and faded to their average grey before
 * they get finer than the pixels (so the only moiré is the one you make on purpose).
 */
function linesMaterial(o: { period: number; ink: string; paper: string | null; duty: number }) {
  return new THREE.ShaderMaterial({
    transparent: o.paper === null,
    depthWrite: o.paper !== null,
    uniforms: {
      uPeriod: { value: o.period },
      uInk: { value: new THREE.Color(o.ink) },
      uPaper: { value: new THREE.Color(o.paper ?? '#ffffff') },
      uDuty: { value: o.duty },
    },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() {
        vP = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uPeriod;
      uniform vec3 uInk;
      uniform vec3 uPaper;
      uniform float uDuty;
      varying vec2 vP;
      void main() {
        float f = vP.x / uPeriod;
        float w = fwidth(f);
        float d = abs(fract(f) - 0.5);           // 0 at line center
        float ink = clamp((uDuty * 0.5 - d) / max(w, 1e-4) + 0.5, 0.0, 1.0);
        ink = mix(ink, uDuty, smoothstep(0.25, 0.55, w));
        ${
          o.paper === null
            ? 'gl_FragColor = vec4(uInk, ink * 0.92);'
            : 'gl_FragColor = vec4(mix(uPaper, uInk, ink * 0.9), 1.0);'
        }
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * Two plates of fine lines, one over the other. Drag the top plate to slide and twist it and the
 * interference bands bloom, swim and turn far faster than your hand. 1 turn of the top plate = 1 spin.
 */
export const moireSlide: FidgetDefinition = {
  id: 'moire-slide',
  name: 'Moiré Slide',
  position: place('flow', 1, 1),
  unlock: sideUnlock('bead-loop', 1),
  palette: { bgTop: '#f2eee5', bgBottom: '#ddd6c7', ink: '#3a3833' },

  create(ctx) {
    const root = new THREE.Group();

    // Bottom: cream card on a dark base.
    const baseMat = new THREE.MeshPhysicalMaterial({ color: '#2f2d2a', roughness: 0.5, clearcoat: 0.4, envMap: ctx.envMap, envMapIntensity: 0.4 });
    const base = new THREE.Mesh(slab(outlinePolar(() => BOTTOM_R + 0.04, 160), { depth: 0.1, bevel: 0.03 }), baseMat);
    base.position.z = -0.1;
    base.castShadow = base.receiveShadow = true;
    root.add(base);
    const card = new THREE.Mesh(
      new THREE.CircleGeometry(BOTTOM_R, 160),
      linesMaterial({ period: PERIOD, ink: '#1d1c1a', paper: '#f3ecdc', duty: 0.34 }),
    );
    card.position.z = -0.049;
    root.add(card);

    // Top: a thin clear disc with its own lines, an amber edge, and a grip tab.
    const top = new THREE.Group();
    top.position.z = 0;
    root.add(top);
    const glass = new THREE.Mesh(
      slab(outlinePolar(() => TOP_R, 160), { depth: 0.03, bevel: 0.01 }),
      new THREE.MeshPhysicalMaterial({
        color: '#ffffff',
        roughness: 0.08,
        clearcoat: 1,
        transparent: true,
        opacity: 0.12,
        envMap: ctx.envMap,
        envMapIntensity: 1,
        depthWrite: false,
      }),
    );
    top.add(glass);
    const lines = new THREE.Mesh(
      new THREE.CircleGeometry(TOP_R - 0.01, 160),
      linesMaterial({ period: PERIOD * 1.03, ink: '#141312', paper: null, duty: 0.32 }),
    );
    lines.position.z = 0.016;
    lines.renderOrder = 2;
    top.add(lines);
    const edgeMat = new THREE.MeshPhysicalMaterial({ color: '#e6a04f', roughness: 0.3, clearcoat: 1, envMap: ctx.envMap, envMapIntensity: 0.8 });
    const edge = new THREE.Mesh(ring(TOP_R - 0.015, TOP_R + 0.012, 0.04, 0.01), edgeMat);
    edge.castShadow = true;
    top.add(edge);
    const tab = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.05, 32).rotateX(Math.PI / 2), edgeMat);
    tab.position.set(TOP_R - 0.02, 0, 0.01);
    tab.castShadow = true;
    top.add(tab);

    const plate = new Plate({ mass: 1, gyration: 0.62, tether: 45, damping: 5, angularDamping: 0.2, angularFriction: 0.35, grip: 420, maxSlide: 0.32 });
    // Start a few degrees off so the bands are already there, inviting a nudge.
    plate.angle = 0.07;
    const hum = ctx.sound.hum(320);
    let lastTurns = 0;
    let lastBand = 0;

    return {
      object: root,
      radius: 1.04,
      energy: () => smoothstep(0, 12, Math.abs(plate.w) + Math.hypot(plate.vx, plate.vy) * 3),
      update(dt) {
        plate.update(dt);
        top.position.x = plate.x;
        top.position.y = plate.y;
        top.rotation.z = plate.angle;
        const turns = Math.floor(plate.traveled / (Math.PI * 2));
        if (turns > lastTurns) ctx.addSpins(turns - lastTurns);
        lastTurns = turns;
        // A whisper of a tick as each band sweeps past the middle.
        const band = Math.round((plate.angle * 12) / Math.PI);
        if (band !== lastBand) {
          lastBand = band;
          ctx.sound.noiseHit({ level: 0.06 + 0.08 * smoothstep(0, 10, Math.abs(plate.w)), freq: 3200, q: 6, decay: 0.02, name: 'moire', gap: 0.03 });
        }
        const sp = Math.abs(plate.w);
        hum.set(smoothstep(1, 15, sp) * 0.5, smoothstep(1, 15, sp) * 0.6);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > BOTTOM_R + 0.1) return false;
        plate.grab(p.id, p.x, p.y, p.time);
        ctx.haptic(3);
        return true;
      },
      pointerMove(p) {
        plate.move(p.id, p.x, p.y, p.time);
      },
      pointerUp(p) {
        plate.release(p.id, p.time);
      },
    };
  },
};
