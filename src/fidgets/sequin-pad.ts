import * as THREE from 'three';
import { Tilt } from '../core/tilt';
import { place, sideUnlock } from '../core/layout';
import { slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const HALF = 0.86; // half size of the pad
const ROW = 0.072;
const COL = 0.082;
const DISC = 0.043;
const HINGE = 0.04; // hinge to disc center
const BRUSH = 0.13;
const FLIPS_PER_SPIN = 60;
const STEP = 1 / 240;

/** Rounded square outline. */
function roundedSquare(h: number, r: number) {
  const pts: THREE.Vector2[] = [];
  const corners: [number, number, number][] = [
    [h - r, -h + r, -Math.PI / 2],
    [h - r, h - r, 0],
    [-h + r, h - r, Math.PI / 2],
    [-h + r, -h + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners)
    for (let i = 0; i <= 10; i++) {
      const a = a0 + (i / 10) * (Math.PI / 2);
      pts.push(new THREE.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
    }
  return pts;
}

/**
 * A pad of two-sided mermaid sequins. Brush up (or right) to flip them to pearl, brush down
 * (or left) to flip them back to blush, and draw pictures with the difference.
 * Every 60 sequins flipped = 1 spin.
 */
export const sequinPad: FidgetDefinition = {
  id: 'sequin-pad',
  name: 'Sequin Pad',
  position: place('touch', 2, 1),
  unlock: sideUnlock('jelly', 2),
  palette: { bgTop: '#f3eaee', bgBottom: '#e2d0d8', ink: '#634552' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    root.add(tiltGroup);

    const velvet = new THREE.MeshPhysicalMaterial({ color: '#7d4a5a', roughness: 0.95, sheen: 1, sheenRoughness: 0.5, sheenColor: new THREE.Color('#ffd9e2') });
    const pad = new THREE.Mesh(slab(roundedSquare(HALF + 0.08, 0.2), { depth: 0.12, bevel: 0.05, bevelSegments: 6 }), velvet);
    pad.position.z = -0.09;
    pad.castShadow = pad.receiveShadow = true;
    tiltGroup.add(pad);

    // Sequin layout: offset rows; each sequin hangs from a hinge above its center.
    const seq: { hx: number; hy: number; a: number; v: number; target: number; jitter: number; yaw: number }[] = [];
    for (let row = 0; ; row++) {
      const hy = HALF - row * ROW;
      if (hy < -HALF + 0.02) break;
      const off = row % 2 ? COL / 2 : 0;
      for (let hx = -HALF + 0.04 + off; hx <= HALF - 0.04; hx += COL) seq.push({ hx, hy, a: 0, v: 0, target: 0, jitter: Math.random(), yaw: (Math.random() - 0.5) * 0.7 });
    }

    // Start with a pearl heart on blush, as an invitation.
    for (const s of seq) {
      const x = s.hx / 0.5;
      const y = (s.hy - HINGE) / 0.5 + 0.35;
      if ((x * x + y * y - 1) ** 3 - x * x * y * y * y < 0) s.a = s.target = Math.PI;
    }

    // A slightly cupped disc; one shader picks the side's look by which face we see.
    const geo = new THREE.CircleGeometry(DISC, 20);
    const gp = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) {
      const r = Math.hypot(gp.getX(i), gp.getY(i));
      gp.setZ(i, (r / DISC) ** 2 * 0.006);
    }
    geo.translate(0, -HINGE, 0);
    geo.computeVertexNormals();
    const mat = new THREE.MeshPhysicalMaterial({
      color: '#ffffff',
      roughness: 0.6,
      metalness: 0.2,
      iridescence: 0.7,
      iridescenceIOR: 1.6,
      side: THREE.DoubleSide,
      envMap: ctx.envMap,
      envMapIntensity: 1.2,
    });
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          diffuseColor.rgb = gl_FrontFacing ? vec3(0.72, 0.28, 0.38) : vec3(0.9, 0.86, 0.84);`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = gl_FrontFacing ? 0.36 : 0.08;`,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
          metalnessFactor = gl_FrontFacing ? 0.55 : 0.25;`,
        );
    };
    mat.customProgramCacheKey = () => 'sequin';
    const sequins = new THREE.InstancedMesh(geo, mat, seq.length);
    sequins.castShadow = true;
    sequins.receiveShadow = true;
    tiltGroup.add(sequins);

    const tilt = new Tilt(1.0, { hover: 0.07, press: 0.08, stiffness: 150, damping: 12 });
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const xAxis = new THREE.Vector3(1, 0, 0);
    const yAxis = new THREE.Vector3(0, 1, 0);
    const qy = new THREE.Quaternion();
    const p3 = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    let acc = 0;
    let moving = seq.length;
    let flips = 0;
    let shimmer = 0;
    const fingers = new Map<number, { x: number; y: number }>();

    const draw = () => {
      seq.forEach((s, i) => {
        // Rows lower on the pad lie under the row above; flipped ones ride a hair higher.
        const lift = 0.004 + (s.hy + HALF) * 0.012 + Math.sin(s.a) * 0.05 + (s.a > Math.PI / 2 ? 0.006 : 0);
        p3.set(s.hx, s.hy, lift);
        // Each sequin sits a little askew so they catch the light one by one.
        q.setFromAxisAngle(xAxis, -0.3 - s.a + s.jitter * 0.3);
        qy.setFromAxisAngle(yAxis, s.yaw * Math.cos(s.a));
        q.premultiply(qy);
        m4.compose(p3, q, one);
        sequins.setMatrixAt(i, m4);
      });
      sequins.instanceMatrix.needsUpdate = true;
    };
    draw();

    const brush = (x0: number, y0: number, x1: number, y1: number) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) return;
      const up = Math.abs(dy) > 0.3 * len ? dy > 0 : dx > 0;
      const target = up ? Math.PI : 0;
      let changed = 0;
      for (const s of seq) {
        // Distance from the sequin to the brushed segment.
        const t = Math.max(0, Math.min(1, ((s.hx - x0) * dx + (s.hy - HINGE - y0) * dy) / (len * len)));
        const d = Math.hypot(s.hx - (x0 + dx * t), s.hy - HINGE - (y0 + dy * t));
        if (d < BRUSH && s.target !== target) {
          s.target = target;
          s.v += (up ? 1 : -1) * (6 + s.jitter * 6);
          changed++;
        }
      }
      if (changed) {
        moving = seq.length;
        flips += changed;
        shimmer = Math.min(1, shimmer + changed * 0.05);
        ctx.sound.noiseHit({ level: Math.min(0.5, 0.08 + changed * 0.03), freq: 6500 + Math.random() * 1500, q: 1.2, decay: 0.05, name: 'sequin', gap: 0.025 });
        while (flips >= FLIPS_PER_SPIN) {
          flips -= FLIPS_PER_SPIN;
          ctx.addSpins(1);
        }
      }
    };

    return {
      object: root,
      radius: 1.08,
      energy: () => shimmer,
      update(dt) {
        if (moving > 0) {
          acc += Math.min(dt, 0.1);
          while (acc >= STEP) {
            acc -= STEP;
            moving = 0;
            for (const s of seq) {
              const err = s.target - s.a;
              if (Math.abs(err) < 1e-4 && Math.abs(s.v) < 1e-3) continue;
              moving++;
              // A springy flip that overshoots a touch and settles flat.
              s.v += (420 * err - 22 * s.v) * STEP;
              s.a += s.v * STEP;
              if (s.a < -0.08) {
                s.a = -0.08;
                s.v *= -0.3;
              } else if (s.a > Math.PI + 0.08) {
                s.a = Math.PI + 0.08;
                s.v *= -0.3;
              }
            }
          }
          draw();
        }
        shimmer *= Math.exp(-dt * 2);
        tilt.update(dt);
        tilt.apply(tiltGroup);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.abs(p.x) > HALF + 0.15 || Math.abs(p.y) > HALF + 0.15) return false;
        fingers.set(p.id, { x: p.x, y: p.y });
        tilt.press(p);
        return true;
      },
      pointerMove(p) {
        const f = fingers.get(p.id);
        if (!f) return;
        brush(f.x, f.y, p.x, p.y);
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
