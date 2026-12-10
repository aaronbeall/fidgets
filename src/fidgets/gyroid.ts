import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const SIZE = 0.95;
const BALL = 0.9;

/** GLSL: the morphing lattice (gyroid, Schwarz P, diamond), as a signed distance estimate. */
const LATTICE_GLSL = /* glsl */ `
uniform float uMorph;
float lattice(vec3 q) {
  float gy = sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);
  float sp = cos(q.x) + cos(q.y) + cos(q.z);
  float di = sin(q.x) * sin(q.y) * sin(q.z) + sin(q.x) * cos(q.y) * cos(q.z) + cos(q.x) * sin(q.y) * cos(q.z) + cos(q.x) * cos(q.y) * sin(q.z);
  // uMorph runs 0..3 and wraps: gyroid -> P -> diamond -> gyroid.
  float m = mod(uMorph, 3.0);
  float a = clamp(m, 0.0, 1.0);
  float b = clamp(m - 1.0, 0.0, 1.0);
  float c = clamp(m - 2.0, 0.0, 1.0);
  float g = mix(gy, sp, smoothstep(0.0, 1.0, a));
  g = mix(g, di * 1.2, smoothstep(0.0, 1.0, b));
  g = mix(g, gy, smoothstep(0.0, 1.0, c));
  return g;
}`;

/**
 * A block of gyroid infill in translucent PETG. Drag to roll it in any direction; it keeps
 * tumbling, and as it turns the lattice morphs through gyroid, Schwarz P and diamond. The
 * screen around it ripples as if seen through the lattice. 1 turn = 1 spin.
 */
export const gyroid: FidgetDefinition = {
  id: 'gyroid',
  name: 'Gyroid',
  position: place('print', 4, 1),
  unlock: sideUnlock('twist-vase', 4),
  palette: { bgTop: '#e3ecea', bgBottom: '#bfd2cf', ink: '#2f4a47' },

  create(ctx) {
    const root = new THREE.Group();
    const block = new THREE.Group();
    root.add(block);
    block.quaternion.setFromEuler(new THREE.Euler(0.55, 0.65, 0.1));

    const morph = { value: 0 };
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMorph: morph },
      transparent: true,
      vertexShader: /* glsl */ `
        varying vec3 vObj;
        varying vec3 vCam;
        void main() {
          vObj = position;
          vCam = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vObj;
        varying vec3 vCam;
        ${LATTICE_GLSL}
        const float B = ${(SIZE / 2).toFixed(4)};
        const float F = 8.0;
        float sdBox(vec3 p) { vec3 d = abs(p) - B; return length(max(d, 0.0)) + min(max(d.x, max(d.y, d.z)), 0.0); }
        float sdf(vec3 p) {
          float shell = (abs(lattice(p * F)) - 0.32) / (F * 1.7);
          return max(shell, sdBox(p));
        }
        vec3 normalAt(vec3 p) {
          const vec2 k = vec2(1.0, -1.0) * 0.0015;
          return normalize(k.xyy * sdf(p + k.xyy) + k.yyx * sdf(p + k.yyx) + k.yxy * sdf(p + k.yxy) + k.xxx * sdf(p + k.xxx));
        }
        void main() {
          vec3 rd = normalize(vObj - vCam);
          // Exit of the box along the ray.
          vec3 inv = 1.0 / rd;
          vec3 t1 = (-B - vObj) * inv;
          vec3 t2 = (B - vObj) * inv;
          vec3 tm = max(t1, t2);
          float tExit = min(tm.x, min(tm.y, tm.z));
          float t = 0.0;
          bool hit = false;
          vec3 p = vObj;
          for (int i = 0; i < 72; i++) {
            p = vObj + rd * t;
            float d = sdf(p);
            if (d < 0.0008) { hit = true; break; }
            t += max(d * 0.8, 0.002);
            if (t > tExit) break;
          }
          if (!hit) discard;
          vec3 n = normalAt(p);
          vec3 L = normalize(vec3(-0.4, 0.7, 0.6));
          float diff = 0.45 + 0.55 * max(dot(n, L), 0.0);
          float rim = pow(1.0 - abs(dot(n, -rd)), 3.0);
          float spec = pow(max(dot(reflect(rd, n), L), 0.0), 40.0);
          // Deeper inside the block = more plastic in the way = deeper colour.
          float depth = clamp(t / (${SIZE.toFixed(2)} * 1.2), 0.0, 1.0);
          vec3 petg = mix(vec3(0.42, 0.86, 0.8), vec3(0.06, 0.4, 0.44), depth);
          vec3 c = petg * diff + vec3(0.9, 1.0, 1.0) * (rim * 0.5 + spec * 0.9);
          gl_FragColor = vec4(c, 0.8 + 0.2 * rim);
          #include <colorspace_fragment>
        }`,
    });
    const cube = new THREE.Mesh(new THREE.BoxGeometry(SIZE, SIZE, SIZE), mat);
    block.add(cube);
    // A soft shadow from an invisible stand-in.
    const caster = new THREE.Mesh(new THREE.BoxGeometry(SIZE * 0.85, SIZE * 0.85, SIZE * 0.85), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    caster.castShadow = true;
    block.add(caster);

    // Rotation: trackball drag, then free tumbling with gentle friction.
    const omega = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    const axis = new THREE.Vector3();
    let hold: { id: number; x: number; y: number; t: number } | null = null;
    let travel = 0;
    let focus = 0;
    let tick = 0;

    const screenU = { uMorph: morph, uSwirl: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms: screenU,
      head: LATTICE_GLSL + '\nuniform float uSwirl;',
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        float r = length(l);
        // The world around the block, seen through a slice of the lattice: a soft cellular ripple.
        vec3 q = vec3(l * 3.2, uSwirl);
        float e = 0.02;
        float g0 = lattice(q);
        vec2 grad = vec2(lattice(q + vec3(e, 0.0, 0.0)) - g0, lattice(q + vec3(0.0, e, 0.0)) - g0) / e;
        float ring = smoothstep(0.45, 0.8, r) * exp(-max(0.0, r - 0.8) * 0.6);
        color = texture2D(tDiffuse, toUv(l + grad * 0.022 * ring * uAmount));`,
      amount: () => focus * (0.35 + 0.65 * smoothstep(0.2, 6, omega.length())),
    };

    return {
      object: root,
      radius: 0.85,
      screen,
      energy: () => smoothstep(0.2, 8, omega.length()),
      update(dt) {
        const h = Math.min(dt, 0.05);
        const w = omega.length();
        if (hold) omega.multiplyScalar(Math.exp(-5 * h));
        else {
          const fr = Math.max(0, w - 0.15 * h) / Math.max(w, 1e-6);
          omega.multiplyScalar(fr * Math.exp(-0.15 * h));
        }
        if (w > 1e-4) {
          axis.copy(omega).divideScalar(w);
          tmpQ.setFromAxisAngle(axis, w * h);
          block.quaternion.premultiply(tmpQ);
          travel += w * h;
          morph.value += w * h * 0.08;
          screenU.uSwirl.value += w * h * 0.05;
        }
        if (travel > 0.05) {
          ctx.addSpins(travel / (Math.PI * 2));
          tick += travel;
          travel = 0;
        }
        if (tick > Math.PI / 4) {
          tick = 0;
          ctx.sound.noiseHit({ level: 0.05 + 0.08 * smoothstep(0.5, 8, w), freq: 2200, q: 5, decay: 0.03, name: 'gyroid', gap: 0.05 });
        }
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
      },
      pointerDown(p: FidgetPointer) {
        if (hold || Math.hypot(p.x, p.y) > BALL) return false;
        hold = { id: p.id, x: p.x, y: p.y, t: p.time };
        omega.multiplyScalar(0.3);
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id) return;
        const dx = p.x - hold.x;
        const dy = p.y - hold.y;
        const dtp = Math.max(1 / 240, p.time - hold.t);
        // Rolling a ball under the finger: moving right turns it about +y, up about -x.
        const wx = -dy / BALL / dtp;
        const wy = dx / BALL / dtp;
        omega.lerp(new THREE.Vector3(wx, wy, 0), 0.6);
        if (omega.length() > 25) omega.setLength(25);
        hold.x = p.x;
        hold.y = p.y;
        hold.t = p.time;
      },
      pointerUp(p) {
        if (hold && hold.id === p.id) hold = null;
      },
    };
  },
};
