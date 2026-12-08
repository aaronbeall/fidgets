import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { printMaterial } from '../core/print';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const BOTTOM = -0.68;
const TOP = 0.72;
const H = TOP - BOTTOM;
const LOBES = 7;
const BUILT_TWIST = 1.1;
const STEP = 1 / 240;
/** Torsion stiffness and damping of the thin wall (per unit inertia). */
const K_TWIST = 70;
const C_TWIST = 2.2;
const SPIN_FRICTION = 0.6;
const MAX_TWIST = 2.6;

/** Radius of the vase's profile at normalized height t (0 bottom .. 1 top). */
export function profile(t: number) {
  const belly = 0.43 * Math.exp(-((t - 0.32) ** 2) / 0.06);
  const neck = 0.26 + 0.17 * smoothstep(0.75, 1, t);
  return Math.max(0.12, 0.28 + belly * (1 - smoothstep(0.45, 0.8, t)) + (neck - 0.26) * smoothstep(0.6, 1, t) - 0.08 * smoothstep(0.5, 0.75, t) * (1 - smoothstep(0.8, 1, t)));
}

function vaseGeometry() {
  const around = 210;
  const rows = 90;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= rows; j++) {
    const t = j / rows;
    const y = BOTTOM + t * H;
    const r0 = profile(t);
    for (let i = 0; i <= around; i++) {
      const a = (i / around) * Math.PI * 2;
      const r = r0 * (1 + 0.1 * Math.cos(LOBES * (a - BUILT_TWIST * t)));
      pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      uv.push(i / around, t);
    }
  }
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < around; i++) {
      const a = j * (around + 1) + i;
      const b = a + around + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  // Closed bottom.
  const c = pos.length / 3;
  pos.push(0, BOTTOM, 0);
  uv.push(0.5, 0);
  for (let i = 0; i < around; i++) idx.push(c, i, i + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * A spiral vase-mode print: one thin wall, seven twisting lobes. Drag across it: near the base
 * you spin the whole vase, higher up you twist the wall, and it springs back with a wobble. The
 * whole screen twists along its layer lines with it. 1 turn (spin plus twist) = 1 spin.
 */
export const twistVase: FidgetDefinition = {
  id: 'twist-vase',
  name: 'Twist Vase',
  position: place('print', 4),
  unlock: mainUnlock('silk-dragon', 4),
  palette: { bgTop: '#ece6ea', bgBottom: '#d3c6cf', ink: '#4f3c49' },

  create(ctx) {
    const root = new THREE.Group();
    const lean = new THREE.Group();
    lean.rotation.x = 0.22;
    root.add(lean);
    const body = new THREE.Group();
    lean.add(body);

    const mat = printMaterial({ color: '#d98a8a', envMap: ctx.envMap, silk: true, layer: 0.016, up: 'y' });
    mat.side = THREE.DoubleSide;
    const uTwist = { value: 0 };
    const printPatch = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      printPatch.call(mat, shader, renderer);
      shader.uniforms.uTwist = uTwist;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nuniform float uTwist;\nmat2 twistAt(float y) { float a = uTwist * clamp((y - ${BOTTOM.toFixed(3)}) / ${H.toFixed(3)}, 0.0, 1.0); float c = cos(a); float s = sin(a); return mat2(c, -s, s, c); }`)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal.xz = twistAt(position.y) * objectNormal.xz;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.xz = twistAt(position.y) * transformed.xz;');
    };
    mat.customProgramCacheKey = () => 'twist-vase';
    const vase = new THREE.Mesh(vaseGeometry(), mat);
    vase.castShadow = vase.receiveShadow = true;
    body.add(vase);
    const lip = new THREE.Mesh(new THREE.TorusGeometry(profile(1) * 1.0, 0.012, 8, 160).rotateX(Math.PI / 2), mat);
    lip.position.y = TOP;
    body.add(lip);

    // State: the vase's spin (theta) and the wall's twist (phi, top relative to bottom).
    let theta = 0;
    let omega = 0;
    let phi = 0;
    let phiV = 0;
    let acc = 0;
    let hold: { id: number; t: number; target: number; lastX: number } | null = null;
    let travel = 0;
    let focus = 0;
    let creak = 0;

    function step(h: number) {
      if (hold) {
        // The finger holds the wall at its height: spring toward where it has dragged it.
        const e = hold.target - (theta + phi * hold.t);
        const f = e * 260;
        omega += f * (1 - 0.75 * hold.t) * h;
        phiV += f * hold.t * 2.2 * h;
        omega *= Math.exp(-14 * h);
        phiV *= Math.exp(-10 * h);
      }
      phiV += (-K_TWIST * phi - C_TWIST * phiV) * h;
      omega -= Math.sign(omega) * Math.min(Math.abs(omega), SPIN_FRICTION * h);
      omega *= Math.exp(-0.08 * h);
      phi += phiV * h;
      if (Math.abs(phi) > MAX_TWIST) {
        phi = Math.sign(phi) * MAX_TWIST;
        phiV = 0;
      }
      theta += omega * h;
      travel += Math.abs(omega * h) + Math.abs(phiV * h);
    }

    const uniforms = { uTw: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms,
      head: 'uniform float uTw;',
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        // Twist about the vase's vertical axis: rows shift sideways in proportion to their
        // height, as if the screen were wrapped around it. Strongest near, fading far away.
        float yn = clamp((l.y - ${BOTTOM.toFixed(2)}) / ${H.toFixed(2)}, -0.5, 1.6);
        float fall = exp(-abs(l.x) * 0.22) * smoothstep(-3.5, -0.5, l.y) * (1.0 - smoothstep(2.0, 5.0, l.y));
        float tw = uTw * uAmount * fall;
        float shift = sin(tw * yn) * 0.55;
        vec2 q = vec2(l.x - shift, l.y);
        vec4 c = texture2D(tDiffuse, toUv(q));
        // Layer-line ridges appear in the canvas while it is twisted.
        float ridge = 0.5 + 0.5 * cos(l.y * 6.2831853 / 0.07);
        c.rgb *= 1.0 - 0.07 * abs(tw) * ridge * smoothstep(0.0, 0.4, abs(tw));
        color = c;`,
      amount: () => focus * Math.min(1, Math.abs(phi) * 3),
    };

    return {
      object: root,
      radius: 0.8,
      screen,
      energy: () => Math.max(smoothstep(0, 1.5, Math.abs(phi)), smoothstep(0, 12, Math.abs(omega))),
      update(dt) {
        acc += Math.min(dt, 0.1);
        while (acc >= STEP) {
          acc -= STEP;
          step(STEP);
        }
        if (travel > 0.05) {
          ctx.addSpins(travel / (Math.PI * 2));
          travel = 0;
        }
        body.rotation.y = theta;
        uTwist.value = phi;
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
        uniforms.uTw.value = phi;
        // A soft plastic creak while the wall is strained and moving.
        creak += Math.abs(phiV) * dt;
        if (creak > 0.35) {
          creak = 0;
          ctx.sound.noiseHit({ level: 0.04 + 0.08 * smoothstep(0.2, 2, Math.abs(phi)), freq: 900 + Math.abs(phi) * 500, q: 3, decay: 0.05, name: 'vase', gap: 0.04 });
        }
      },
      pointerDown(p: FidgetPointer) {
        if (hold) return false;
        const t = (p.y - BOTTOM) / H;
        if (t < -0.1 || t > 1.1) return false;
        if (Math.abs(p.x) > profile(Math.min(1, Math.max(0, t))) * 1.15 + 0.1) return false;
        const tc = Math.min(1, Math.max(0, t));
        hold = { id: p.id, t: tc, target: theta + phi * tc, lastX: p.x };
        ctx.haptic(4);
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id) return;
        // The front surface follows the finger: angle = sideways travel over the radius there.
        const r = profile(hold.t) * 1.05;
        hold.target += (p.x - hold.lastX) / r;
        hold.lastX = p.x;
      },
      pointerUp(p) {
        if (hold && hold.id === p.id) hold = null;
      },
    };
  },
};
