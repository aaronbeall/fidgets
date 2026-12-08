import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const R_HOLE = 0.15;
const R_IN = 0.21;
const R_OUT = 0.8;
/** The disk is seen nearly edge-on. */
const TILT = -1.28;

const NOISE_GLSL = /* glsl */ `
  float bhHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float bhNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(bhHash(i), bhHash(i + vec2(1.0, 0.0)), f.x), mix(bhHash(i + vec2(0.0, 1.0)), bhHash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  // Hot gas: white at the inner edge, through gold and orange to a deep red rim.
  vec3 bhHeat(float t) {
    vec3 c = mix(vec3(0.6, 0.06, 0.01), vec3(1.6, 0.55, 0.1), smoothstep(0.0, 0.5, t));
    return mix(c, vec3(2.4, 1.9, 1.3), smoothstep(0.55, 1.0, t));
  }`;

/** The disk's look at polar (r, a), given its spin angle. Used by the disk and its lensed image. */
const DISK_GLSL = /* glsl */ `
  vec4 diskAt(float r, float a, float spin, float heat) {
    // Inner gas laps the outer: each radius turns at its own (Keplerian) rate.
    float kep = pow(${R_IN.toFixed(3)} / r, 1.5);
    float th = a - spin * kep;
    float streak = bhNoise(vec2(th * 7.0 / 6.2831853 * 6.0, r * 26.0)) * 0.6 + bhNoise(vec2(th * 19.0 / 6.2831853 * 6.0, r * 61.0)) * 0.4;
    float t = pow(${R_IN.toFixed(3)} / r, 0.9);
    float inner = smoothstep(${R_IN.toFixed(3)}, ${(R_IN + 0.025).toFixed(3)}, r);
    float outer = 1.0 - smoothstep(${(R_OUT - 0.2).toFixed(3)}, ${R_OUT.toFixed(3)}, r);
    float lum = (0.45 + 0.75 * streak) * inner * outer * (0.6 + 0.6 * heat);
    return vec4(bhHeat(t * (0.8 + 0.3 * streak)) * lum, inner * outer * (0.35 + 0.65 * streak));
  }`;

/**
 * A tiny black hole in a glowing accretion disk. Spin the disk: as it speeds up the screen around
 * it lenses, stars bend into arcs, and the nearby fidgets get dragged in, shrinking toward it.
 * Let it slow down and it spits them back out. 1 turn = 1 spin.
 */
export const blackHole: FidgetDefinition = {
  id: 'black-hole',
  name: 'Black Hole',
  position: place('turn', 6),
  unlock: mainUnlock('flint-wheel', 6),
  palette: { bgTop: '#1d1b26', bgBottom: '#0b0a10', ink: '#e9e2f2' },

  create(ctx) {
    const root = new THREE.Group();
    const rotor = new Rotor({ friction: 0.18, drag: 0.03, grip: 900, slip: 0.5, maxSpeed: 60, deadRadius: 0.12 });

    const uniforms = { uSpin: { value: 0 }, uHeat: { value: 0 } };
    // The disk, nearly edge-on.
    const diskMat = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uSpin;
        uniform float uHeat;
        varying vec2 vP;
        ${NOISE_GLSL}
        ${DISK_GLSL}
        void main() {
          float r = length(vP);
          float a = atan(vP.y, vP.x);
          vec4 d = diskAt(r, a, uSpin, uHeat);
          // Doppler beaming: the side swinging toward us is brighter.
          d.rgb *= 1.0 + 0.45 * cos(a) * (0.4 + 0.6 * uHeat);
          gl_FragColor = vec4(d.rgb, d.a);
          #include <colorspace_fragment>
        }`,
    });
    const disk = new THREE.Mesh(new THREE.RingGeometry(R_IN, R_OUT, 160, 8), diskMat);
    disk.rotation.x = TILT;
    disk.renderOrder = 1;
    root.add(disk);

    // The far side of the disk, bent up over the hole and under it by gravity: a camera-facing halo.
    const haloMat = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: diskMat.vertexShader,
      fragmentShader: /* glsl */ `
        uniform float uSpin;
        uniform float uHeat;
        varying vec2 vP;
        ${NOISE_GLSL}
        ${DISK_GLSL}
        void main() {
          float r = length(vP);
          float a = atan(vP.y, vP.x);
          // Map the halo back to the disk: radius outward from the photon ring.
          float dr = ${R_IN.toFixed(3)} + (r - ${(R_HOLE * 1.18).toFixed(3)}) * 2.2;
          vec4 d = diskAt(dr, -a, uSpin, uHeat);
          // Strong over the top, thin underneath.
          float arc = mix(0.35, 1.0, smoothstep(-0.2, 0.6, sin(a)));
          float fadeR = smoothstep(${(R_HOLE * 1.12).toFixed(3)}, ${(R_HOLE * 1.25).toFixed(3)}, r) * (1.0 - smoothstep(${(R_HOLE * 2.0).toFixed(3)}, ${(R_HOLE * 2.7).toFixed(3)}, r));
          gl_FragColor = vec4(d.rgb * arc * 0.9, d.a * arc * fadeR);
          #include <colorspace_fragment>
        }`,
    });
    const halo = new THREE.Mesh(new THREE.RingGeometry(R_HOLE * 1.1, R_HOLE * 2.8, 128, 6), haloMat);
    halo.position.z = -0.02;
    root.add(halo);

    // The horizon and its thin bright photon ring.
    const hole = new THREE.Mesh(new THREE.SphereGeometry(R_HOLE, 48, 32), new THREE.MeshBasicMaterial({ color: '#000000' }));
    hole.renderOrder = 2;
    root.add(hole);
    const photon = new THREE.Mesh(
      new THREE.RingGeometry(R_HOLE * 1.0, R_HOLE * 1.05, 128),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.1, 0.7), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    // Drawn before the disk, so the near side of the disk passes in front of it.
    photon.renderOrder = 0;
    root.add(photon);
    // The front of the disk must pass in front of the hole: draw the hole with depth, disk after.
    hole.material.depthWrite = true;

    let focus = 0;
    let lens = 0;
    let swirl = 0;
    const hum = ctx.sound.hum(55);

    const screenU = { uLens: { value: 0 }, uSwirl: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms: screenU,
      head: /* glsl */ `
        uniform float uLens;
        uniform float uSwirl;
        float sHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 15731.743); }`,
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        float r = max(length(l), 1e-4);
        vec2 dir = l / r;
        // Light passing the hole bends toward it, so each pixel sees a source nearer the hole;
        // frame dragging twists it round as well. Strongest just outside the disk.
        float rs = ${R_HOLE.toFixed(3)} * (1.0 + 3.0 * uLens);
        float bend = rs * rs * 2.2 / r;
        float ang = uSwirl / (r * r * 2.5 + 0.15);
        float cs = cos(ang);
        float sn = sin(ang);
        vec2 src = mat2(cs, sn, -sn, cs) * (l - dir * bend);
        // Keep the disk itself crisp; bend everything around it.
        float w = smoothstep(${(R_OUT * 0.85).toFixed(3)}, ${(R_OUT * 1.5).toFixed(3)}, r) * uAmount;
        vec2 uv = toUv(mix(l, src, w));
        vec4 base = texture2D(tDiffuse, clamp(uv, 0.0, 1.0));
        vec3 col = base.rgb;
        // Stars behind it, bent into arcs near the hole.
        vec2 g = src * 7.0;
        vec2 cell = floor(g);
        float h = sHash(cell);
        vec2 at = vec2(sHash(cell + 3.1), sHash(cell + 7.7)) * 0.7 + 0.15;
        float star = step(0.8, h) * smoothstep(0.09, 0.0, length(fract(g) - at));
        col += vec3(0.9, 0.85, 1.0) * star * w * (0.5 + 0.5 * h) * smoothstep(${(R_OUT * 0.9).toFixed(3)}, ${(R_OUT * 1.4).toFixed(3)}, r);
        // The shadow: light that would have come from inside the horizon never arrives.
        float shadow = smoothstep(${(R_HOLE * 0.9).toFixed(3)}, ${(R_HOLE * 1.5).toFixed(3)}, length(src)) ;
        col *= mix(1.0, shadow, w);
        // A faint glow ring around it all, hottest when it spins.
        col += vec3(0.5, 0.25, 0.08) * exp(-abs(r - rs * 2.2) * 6.0) * uLens * uAmount * 0.12;
        color = vec4(col, base.a);`,
      amount: () => focus * (0.35 + 0.65 * lens),
    };

    return {
      object: root,
      radius: 0.95,
      screen,
      energy: () => smoothstep(0, 45, rotor.speed),
      glow: () => 0.55 + 0.35 * lens,
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        const sp = rotor.speed;
        uniforms.uSpin.value = rotor.angle;
        uniforms.uHeat.value = smoothstep(2, 45, sp);
        lens += (smoothstep(4, 50, sp) - lens) * Math.min(1, dt * 2.5);
        swirl += ((Math.sign(rotor.velocity) * smoothstep(6, 55, sp) * 0.9 - swirl) * Math.min(1, dt * 2));
        screenU.uLens.value = lens;
        screenU.uSwirl.value = swirl;
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2);
        // Fast enough, it starts eating the neighbourhood; slow down and they fly back out.
        if (ctx.isFocused()) {
          const pull = smoothstep(18, 55, sp) * 0.85;
          if (pull > 0.001) ctx.world.disturb({ pull, spin: rotor.velocity * 0.08 * pull, reach: 9 });
        }
        hum.set(ctx.isFocused() ? 0.1 + 0.6 * lens : 0, 0.05 + 0.4 * lens);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > R_OUT + 0.15) return false;
        return rotor.grab(p);
      },
      pointerMove(p) {
        rotor.move(p);
      },
      pointerUp(p) {
        rotor.release(p);
      },
      dispose() {
        hum.set(0, 0);
      },
    };
  },
};
