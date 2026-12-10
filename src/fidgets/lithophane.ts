import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const R = 0.5;
const H = 1.1;
const TILT = 0.32;
const PICTURES = 3;

/**
 * GLSL: wall thickness (0 thin .. 1 thick) of the print at (u around 0..1, v up 0..1), for
 * picture `pic`. Works in wall units so circles stay round.
 */
const THICKNESS_GLSL = /* glsl */ `
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float tri(float x) { return abs(fract(x) - 0.5) * 2.0; }
float thickness(float u, float v, int pic) {
  float C = ${(2 * Math.PI * R).toFixed(4)};
  vec2 p = vec2(u * C, v * ${H.toFixed(3)});
  float t = 0.0;
  if (pic == 0) {
    // Night ridge: layered peaks, a moon, stars.
    float far = 0.5 + 0.12 * tri(u * 5.0 + 0.2) + 0.05 * tri(u * 13.0);
    float near = 0.3 + 0.16 * tri(u * 3.0 + 0.55) + 0.04 * tri(u * 17.0 + 0.3);
    t = 0.18 + 0.1 * v;
    if (v < far) t = 0.55;
    if (v < near) t = 0.85;
    vec2 moon = vec2(0.22 * C, 0.8);
    float dm = length(p - moon);
    if (dm < 0.11) t = 0.0;
    t = mix(t, 0.08, smoothstep(0.2, 0.11, dm) * step(far, v) * 0.6);
    vec2 cell = floor(p / 0.09);
    vec2 f = fract(p / 0.09) - 0.5;
    float h = hash(cell);
    if (v > far + 0.04 && h > 0.9 && length(f) < 0.18) t = 0.02;
  } else if (pic == 1) {
    // Honeycomb blossoms: hex cells with six-petal flowers.
    vec2 s = vec2(0.17, 0.2944);
    vec2 a = mod(p, s) - s * 0.5;
    vec2 b = mod(p - s * 0.5, s) - s * 0.5;
    vec2 q = dot(a, a) < dot(b, b) ? a : b;
    float r = length(q);
    float ang = atan(q.y, q.x);
    float petal = 0.055 + 0.03 * cos(ang * 6.0);
    t = 0.7;
    if (r < petal) t = 0.15;
    if (r < 0.018) t = 0.5;
    // Thin hex rims.
    vec2 hq = abs(q);
    float hx = max(dot(hq, vec2(0.866, 0.5)), hq.x);
    if (hx > 0.075) t = 0.35;
  } else {
    // Waves under a rising sun.
    float w1 = 0.36 + 0.05 * sin(u * 6.2831 * 4.0);
    float w2 = 0.24 + 0.05 * sin(u * 6.2831 * 5.0 + 1.3);
    float w3 = 0.13 + 0.04 * sin(u * 6.2831 * 7.0 + 2.1);
    t = 0.2;
    vec2 sun = vec2(0.6 * C, 0.62);
    float ds = length(p - sun);
    if (ds < 0.2) t = 0.0;
    if (ds > 0.24 && ds < 0.27) t = 0.05;
    if (v < w1) t = 0.5;
    if (v < w2) t = 0.68;
    if (v < w3) t = 0.86;
    // Foam lines just under each crest.
    if (abs(v - w1 + 0.025) < 0.008 || abs(v - w2 + 0.025) < 0.008) t = 0.25;
  }
  return t;
}`;

/**
 * A lithophane lamp: a thin cylindrical print around a warm light. Drag sideways to turn it.
 * Where the wall is thin the light shines through, so a picture appears (a night ridge,
 * honeycomb blossoms, or waves; tap to change) and its glow spills onto the canvas.
 * 1 turn = 1 spin.
 */
export const lithophane: FidgetDefinition = {
  id: 'lithophane',
  name: 'Lithophane',
  position: place('print', 3, 1),
  unlock: sideUnlock('silk-dragon', 3),
  palette: { bgTop: '#3e3447', bgBottom: '#1f1a26', ink: '#f1e4d8' },

  create(ctx) {
    const root = new THREE.Group();
    const lamp = new THREE.Group();
    lamp.rotation.x = TILT;
    lamp.position.y = 0.05;
    root.add(lamp);

    const uniforms = {
      uRot: { value: 0 },
      uPic: { value: 0 },
      uFade: { value: 0 },
      uLamp: { value: 1 },
    };
    const wallMat = new THREE.ShaderMaterial({
      uniforms,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vN;
        varying vec3 vView;
        void main() {
          vUv = uv;
          vN = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = -mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uRot;
        uniform int uPic;
        uniform float uFade;
        uniform float uLamp;
        varying vec2 vUv;
        varying vec3 vN;
        varying vec3 vView;
        ${THICKNESS_GLSL}
        void main() {
          float u = fract(vUv.x - uRot);
          float v = vUv.y;
          float t = thickness(u, v, uPic);
          if (uFade > 0.0) t = mix(t, thickness(u, v, uPic == 0 ? ${PICTURES - 1} : uPic - 1), uFade);
          // Print layers: faint horizontal lines.
          float layers = 0.5 + 0.5 * sin(v * 520.0);
          vec3 warm = vec3(1.0, 0.7, 0.42);
          vec3 c;
          if (gl_FrontFacing) {
            // Outside: light coming through the wall.
            float through = exp(-t * 3.4) * 1.55 * uLamp;
            float facing = abs(dot(normalize(vN), normalize(vView)));
            c = warm * through * (0.75 + 0.25 * facing) * (0.96 + 0.04 * layers);
            c += vec3(0.5, 0.36, 0.28) * 0.08;
          } else {
            // Inside (seen over the rim): plastic lit by the lamp directly, relief faintly visible.
            c = warm * (0.55 + 0.12 * (1.0 - t)) * uLamp * (0.95 + 0.05 * layers);
          }
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(R, R, H, 160, 1, true), wallMat);
    lamp.add(wall);
    // Rim: the top edge, a little thicker.
    const rimMat = new THREE.MeshStandardMaterial({ color: '#f3eadf', roughness: 0.7, emissive: '#ffb46b', emissiveIntensity: 0.35 });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.012, 8, 160).rotateX(Math.PI / 2), rimMat);
    rim.position.y = H / 2;
    lamp.add(rim);
    // The bulb's glow seen through the top.
    const bulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.7, 1.25, 0.8), transparent: true, opacity: 0.9 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 24, 16), bulbMat);
    bulb.position.y = -H / 2 + 0.22;
    lamp.add(bulb);
    // Base.
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(R + 0.06, R + 0.09, 0.12, 96),
      new THREE.MeshStandardMaterial({ color: '#6b4f3f', roughness: 0.55, envMap: ctx.envMap, envMapIntensity: 0.4 }),
    );
    base.position.y = -H / 2 - 0.06;
    base.castShadow = base.receiveShadow = true;
    lamp.add(base);
    // Shadow caster for the shade (no colour, just so it sits on the canvas).
    const caster = new THREE.Mesh(new THREE.CylinderGeometry(R, R, H, 48), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    caster.castShadow = true;
    lamp.add(caster);

    // Light thrown onto the canvas: the picture's brightness around the lamp, by direction.
    const spillMat = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uAmount: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uRot;
        uniform int uPic;
        uniform float uAmount;
        varying vec2 vP;
        ${THICKNESS_GLSL}
        void main() {
          float r = length(vP);
          // Canvas direction around the lamp maps to the angle around the shade (u = 0 faces us).
          float az = atan(vP.x, -vP.y * 0.6) / 6.2831853;
          float u = fract(0.5 - az - uRot);
          // Average a few heights and angles: a soft fan of light by direction, like a real diffuse bulb.
          float through = 0.0;
          for (int j = 0; j < 3; j++)
            for (int k = -1; k <= 1; k++) through += exp(-thickness(fract(u + float(k) * 0.015), 0.3 + 0.22 * float(j), uPic) * 3.4);
          through = mix(0.3, 1.0, through / 9.0);
          float fall = smoothstep(0.45, 0.7, r) * exp(-max(0.0, r - 0.6) * 1.4) * (1.0 - smoothstep(1.3, 2.4, r));
          vec3 warm = vec3(1.0, 0.66, 0.36);
          gl_FragColor = vec4(warm * through * fall * uAmount, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const spill = new THREE.Mesh(new THREE.PlaneGeometry(5, 5), spillMat);
    spill.position.set(0, -0.35, -0.31);
    root.add(spill);

    const rotor = new Rotor({ friction: 0.55, drag: 0.08, grip: 700, slip: 0.5, maxSpeed: 25 });
    let hold: { id: number; x: number; y: number; t: number; moved: number; lastX: number } | null = null;
    let fade = 0;
    let breathe = 0;
    const hum = ctx.sound.hum(150);

    return {
      object: root,
      radius: 0.85,
      energy: () => smoothstep(0, 14, rotor.speed),
      glow: () => 0.55,
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        uniforms.uRot.value = rotor.angle / (Math.PI * 2);
        fade = Math.max(0, fade - dt * 1.6);
        uniforms.uFade.value = fade;
        breathe += dt;
        const lampLevel = 1 + 0.025 * Math.sin(breathe * 1.3) + 0.015 * Math.sin(breathe * 3.7);
        uniforms.uLamp.value = lampLevel;
        const want = ctx.isFocused() ? 0.42 : 0.02;
        const u = spillMat.uniforms.uAmount;
        u.value += (want * lampLevel - u.value) * Math.min(1, dt * 2);
        hum.set(smoothstep(0.5, 18, rotor.speed) * 0.3, smoothstep(0, 20, rotor.speed) * 0.5);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.abs(p.x) > R + 0.15 || p.y < -0.75 || p.y > 0.85) return false;
        if (!rotor.grabBy(p.id, p.time, 1)) return false;
        hold = { id: p.id, x: p.x, y: p.y, t: p.time, moved: 0, lastX: p.x };
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id) return;
        // Dragging across the front turns it: the wall under the finger follows it.
        const d = (p.x - hold.lastX) / R;
        hold.lastX = p.x;
        rotor.moveBy(p.id, d, p.time, 1);
        hold.moved = Math.max(hold.moved, Math.hypot(p.x - hold.x, p.y - hold.y));
      },
      pointerUp(p) {
        if (!hold || hold.id !== p.id) return;
        rotor.releaseBy(p.id, p.time);
        if (hold.moved < 0.04 && p.time - hold.t < 0.3) {
          uniforms.uPic.value = (uniforms.uPic.value + 1) % PICTURES;
          fade = 1;
          ctx.sound.ring({ level: 0.12, freq: 660, decay: 0.6, overtone: 2.0, name: 'litho' });
          ctx.haptic(5);
        }
        hold = null;
      },
    };
  },
};
