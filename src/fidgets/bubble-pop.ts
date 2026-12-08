import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { place, mainUnlock } from '../core/layout';
import { outlinePolar, slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const RB = 0.1; // bubble radius
const PITCH = 0.228;
const SHEET = 1.04;
const POPS_PER_SPIN = 3;

interface Bubble {
  x: number;
  y: number;
  /** 1 = full, 0 = popped flat. */
  inflate: number;
  /** 0..1 how pressed in it is right now. */
  dent: number;
  /** Seconds a finger has been pressing it. */
  press: number;
  /** Seconds until it starts to reinflate. */
  wait: number;
  /** How long a press takes to pop this one (bubbles are never quite the same). */
  popTime: number;
  spin: number;
}

/** A crumpled, flattened dome for popped bubbles. */
function crumpleGeometry() {
  const g = new THREE.SphereGeometry(RB, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const a = Math.atan2(y, x);
    const n = Math.sin(a * 7 + z * 40) * 0.5 + Math.sin(a * 13 - x * 60) * 0.35;
    p.setXYZ(i, x * (1.05 + 0.06 * n), y * (1.05 + 0.06 * n), z * (0.18 + 0.12 * n));
  }
  g.computeVertexNormals();
  return g;
}

/**
 * Bubble wrap that heals. Press a bubble and it dents, then pops with a snap; drag across the
 * sheet to pop a whole row. Popped bubbles reinflate after a few seconds. 3 pops = 1 spin.
 */
export const bubblePop: FidgetDefinition = {
  id: 'bubble-pop',
  name: 'Bubble Pop',
  position: place('touch', 1),
  unlock: mainUnlock('classic', 1),
  palette: { bgTop: '#f0e9f2', bgBottom: '#dccbe1', ink: '#5b4566' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    root.add(tiltGroup);

    const sheetMat = new THREE.MeshPhysicalMaterial({
      color: '#cfb2e2',
      roughness: 0.35,
      clearcoat: 1,
      clearcoatRoughness: 0.2,
      transparent: true,
      opacity: 0.82,
      envMap: ctx.envMap,
      envMapIntensity: 0.7,
    });
    const sheet = new THREE.Mesh(slab(outlinePolar(() => SHEET, 160), { depth: 0.05, bevel: 0.02 }), sheetMat);
    sheet.position.z = -0.025;
    sheet.castShadow = true;
    sheet.receiveShadow = true;
    tiltGroup.add(sheet);

    // Bubbles on a hex grid inside the sheet.
    const bubbles: Bubble[] = [];
    for (let row = -6; row <= 6; row++) {
      for (let col = -6; col <= 6; col++) {
        const x = (col + (row % 2 ? 0.5 : 0)) * PITCH;
        const y = row * PITCH * 0.866;
        if (Math.hypot(x, y) > SHEET - RB - 0.06) continue;
        bubbles.push({ x, y, inflate: 1, dent: 0, press: 0, wait: 0, popTime: 0.07 + Math.random() * 0.07, spin: Math.random() * 6 });
      }
    }
    const domeGeo = new THREE.SphereGeometry(RB, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2);
    const domeMat = new THREE.MeshPhysicalMaterial({
      color: '#dcc2ee',
      roughness: 0.12,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      transparent: true,
      opacity: 0.7,
      envMap: ctx.envMap,
      envMapIntensity: 1.3,
      depthWrite: false,
    });
    const crumpleMat = new THREE.MeshPhysicalMaterial({
      color: '#f6f0f8',
      roughness: 0.55,
      transparent: true,
      opacity: 0.85,
      envMap: ctx.envMap,
      envMapIntensity: 0.6,
    });
    const domes = new THREE.InstancedMesh(domeGeo, domeMat, bubbles.length);
    const crumples = new THREE.InstancedMesh(crumpleGeometry(), crumpleMat, bubbles.length);
    domes.renderOrder = 2;
    tiltGroup.add(crumples, domes);

    const tilt = new Tilt(1.05, { hover: 0.08, press: 0.12, stiffness: 160, damping: 12 });
    const m4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    const zAxis = new THREE.Vector3(0, 0, 1);

    const fingers = new Map<number, { x: number; y: number; bubble: Bubble | null }>();
    let energy = 0;

    const under = (x: number, y: number) => {
      let best: Bubble | null = null;
      let bestD = RB * 1.15;
      for (const b of bubbles) {
        const d = Math.hypot(x - b.x, y - b.y);
        if (d < bestD) {
          bestD = d;
          best = b;
        }
      }
      return best;
    };

    const pop = (b: Bubble) => {
      b.inflate = 0;
      b.press = 0;
      b.wait = 3 + Math.random() * 3;
      ctx.sound.pop(0.55 + Math.random() * 0.3, 0.85 + Math.random() * 0.35);
      ctx.haptic(9);
      ctx.addSpins(1 / POPS_PER_SPIN);
      tilt.kick(-b.y * 0.6, b.x * 0.6);
      energy = Math.min(1, energy + 0.12);
    };

    const draw = () => {
      bubbles.forEach((b, i) => {
        // Inflated dome: flattens as it's pressed, grows back from a pucker as it reinflates.
        const full = smoothstep(0.25, 1, b.inflate);
        const zs = full * (0.78 - 0.55 * b.dent);
        const xy = full * (0.86 + 0.14 * full) * (1 + 0.08 * b.dent);
        pos.set(b.x, b.y, 0);
        q.setFromAxisAngle(zAxis, b.spin);
        scl.set(Math.max(1e-4, xy), Math.max(1e-4, xy), Math.max(1e-4, zs));
        m4.compose(pos, q, scl);
        domes.setMatrixAt(i, m4);
        const c = 1 - smoothstep(0.3, 0.7, b.inflate);
        scl.setScalar(Math.max(1e-4, c));
        m4.compose(pos, q, scl);
        crumples.setMatrixAt(i, m4);
      });
      domes.instanceMatrix.needsUpdate = true;
      crumples.instanceMatrix.needsUpdate = true;
    };
    draw();

    return {
      object: root,
      radius: 1.06,
      energy: () => energy,
      update(dt) {
        // Fingers press whatever is under them.
        const pressed = new Set<Bubble>();
        for (const f of fingers.values()) {
          if (f.bubble) pressed.add(f.bubble);
        }
        for (const b of bubbles) {
          if (b.inflate < 1) {
            if (b.wait > 0) b.wait -= dt;
            else {
              // Reinflate with a soft ease; a pressed bubble waits for the finger to lift.
              if (!pressed.has(b)) b.inflate = Math.min(1, b.inflate + dt / 1.1);
            }
          }
          if (pressed.has(b) && b.inflate >= 1) {
            b.press += dt;
            b.dent = smoothstep(0, b.popTime, b.press);
            if (b.press >= b.popTime) pop(b);
          } else {
            b.press = 0;
            b.dent += (0 - b.dent) * Math.min(1, dt * 20);
          }
        }
        draw();
        energy *= Math.exp(-dt * 1.5);
        tilt.update(dt);
        tilt.apply(tiltGroup);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > SHEET + 0.08) return false;
        fingers.set(p.id, { x: p.x, y: p.y, bubble: under(p.x, p.y) });
        tilt.press(p);
        return true;
      },
      pointerMove(p) {
        const f = fingers.get(p.id);
        if (!f) return;
        // Walk along the drag so a fast swipe doesn't skip bubbles.
        const steps = Math.ceil(Math.hypot(p.x - f.x, p.y - f.y) / (RB * 0.5));
        for (let s = 1; s <= steps; s++) {
          const x = f.x + ((p.x - f.x) * s) / steps;
          const y = f.y + ((p.y - f.y) * s) / steps;
          const b = under(x, y);
          if (b && b !== f.bubble && b.inflate >= 1 && steps > 1) {
            // Swiping across a bubble pops it outright, a little quicker than a press.
            b.press = b.popTime;
            pop(b);
          }
          f.bubble = b;
        }
        f.x = p.x;
        f.y = p.y;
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
