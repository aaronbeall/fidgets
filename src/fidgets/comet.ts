import * as THREE from 'three';
import { glowTexture } from '../core/glow';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { ParticleSystem } from '../core/particles';
import { Trail } from '../core/trails';
import type { FidgetDefinition, ScreenEffect } from '../core/types';

const STEP = 1 / 240;
/** Gravity of the planet (G*M): a loop at r = 0.5 takes about 1.2 s. */
const GM = 3.4;
const R_PLANET = 0.16;
/** The comet skims the air at this radius: fast hits bounce, slow ones land. */
const R_AIR = 0.215;
/** Past this the comet is gently reeled back in. */
const R_FAR = 1.25;
/**
 * Thin air: it slowly rounds the orbit out (radial damping) and bleeds the sideways speed, so the
 * loops spiral down (radius halves in ~4 s) and land. A sideways throw that is too slow to orbit
 * is helped up to one that does.
 */
const ROUND = 0.25;
const DECAY = 0.085;
const RESCUE = 3;
const MAX_THROW = 6;

/**
 * A comet you throw around a little planet. Grab it (anywhere nearby: it leaps to your finger),
 * fling it and gravity bends it into loops that trail a rainbow; fling harder for wider loops.
 * The air slowly bleeds its speed until it spirals down and settles on the planet. The canvas
 * goes to a starry night while it flies. 1 orbit = 1 spin.
 */
export const comet: FidgetDefinition = {
  id: 'comet',
  name: 'Comet',
  position: place('flow', 5),
  unlock: mainUnlock('liquid-chrome', 5),
  palette: { bgTop: '#232a44', bgBottom: '#0f1222', ink: '#e4e6f6' },

  create(ctx) {
    const root = new THREE.Group();

    // The planet: a banded world with a tilted ring, turning slowly.
    const planetMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8, envMap: ctx.envMap, envMapIntensity: 0.3 });
    planetMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vObj;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vObj;').replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float lat = vObj.y / ${R_PLANET.toFixed(3)};
          float band = sin(lat * 9.0 + sin(atan(vObj.z, vObj.x) * 3.0 + lat * 4.0) * 0.6);
          vec3 a = vec3(0.36, 0.42, 0.8);
          vec3 b = vec3(0.62, 0.52, 0.86);
          vec3 c = vec3(0.86, 0.72, 0.78);
          diffuseColor.rgb = mix(mix(a, b, smoothstep(-0.6, 0.4, band)), c, smoothstep(0.6, 0.95, band) * 0.7);
        }`,
      );
    };
    const planet = new THREE.Mesh(new THREE.SphereGeometry(R_PLANET, 48, 32), planetMat);
    planet.castShadow = true;
    const tilt = new THREE.Group();
    tilt.rotation.set(0.35, 0, 0.32);
    tilt.add(planet);
    const ringGeo = new THREE.RingGeometry(R_PLANET * 1.35, R_PLANET * 1.85, 96, 1).rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(
      ringGeo,
      new THREE.MeshStandardMaterial({ color: '#d9cbe6', roughness: 0.6, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }),
    );
    tilt.add(ring);
    root.add(tilt);
    // A thin glow of atmosphere.
    const air = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(0.35, 0.45, 0.9), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.5 }));
    air.scale.setScalar(R_PLANET * 4.2);
    air.position.z = -0.05;
    root.add(air);

    // The comet: a white-hot head in a cyan halo.
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.035, 20, 14), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.3, 2.5) }));
    root.add(head);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(0.9, 1.3, 1.8), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    halo.scale.setScalar(0.3);
    root.add(halo);

    const rainbow = (t: number, out: THREE.Color) => {
      // White at the head, then the spectrum along the tail.
      out.setHSL((t * 1.1 + 0.02) % 1, 0.95, 0.6);
      return out.lerp(new THREE.Color(1.6, 1.6, 1.7), Math.max(0, 1 - t * 9));
    };
    const trail = new Trail({ length: 260, fade: 1.6, width: 0.085, taper: 0.08, ramp: rainbow, additive: true, intensity: 1.5, spacing: 0.008 });
    trail.mesh.position.z = 0.02;
    root.add(trail.mesh);
    const dust = new ParticleSystem(400, { size: 0.02, additive: true, intensity: 2, twinkle: 0.6, softness: 0.7, shrink: 1 });
    dust.drag = 1.5;
    root.add(dust.points);
    const dustCol = new THREE.Color();

    // State. Starts resting on the planet's top.
    const pos = new THREE.Vector2(0, R_AIR);
    const vel = new THREE.Vector2();
    let landed = true;
    let landAngle = Math.PI / 2;
    let grabbed: { id: number; x: number; y: number; vx: number; vy: number; t: number } | null = null;
    let lastAngle = Math.atan2(pos.y, pos.x);
    let wind = 0;
    let hi = 0;
    let lo = -1;
    let loops = 0;
    let energy = 0;
    let focus = 0;
    let night = 0;
    let acc = 0;
    /** Leaping to a finger: no trail until it arrives. */
    let leap = false;

    function step(h: number) {
      if (grabbed) {
        // Held: the comet leaps to the finger and follows it closely.
        const k = 1 - Math.exp(-h / 0.035);
        const nx = pos.x + (grabbed.x - pos.x) * k;
        const ny = pos.y + (grabbed.y - pos.y) * k;
        vel.set((nx - pos.x) / h, (ny - pos.y) / h);
        pos.set(nx, ny);
        return;
      }
      if (landed) {
        landAngle += h * 0.25;
        pos.set(Math.cos(landAngle) * R_AIR, Math.sin(landAngle) * R_AIR);
        vel.set(0, 0);
        return;
      }
      const r = pos.length();
      const g = GM / (r * r * r);
      let ax = -pos.x * g;
      let ay = -pos.y * g;
      {
        const nx = pos.x / r;
        const ny = pos.y / r;
        const vr = vel.x * nx + vel.y * ny;
        const vt = -vel.x * ny + vel.y * nx;
        const vc = Math.sqrt(GM / r);
        let dt_ = -vt * DECAY;
        if (Math.abs(vt) > 0.3 * vc && Math.abs(vt) < 0.9 * vc) dt_ += (Math.sign(vt) * 0.9 * vc - vt) * RESCUE;
        ax += -nx * vr * ROUND - ny * dt_;
        ay += -ny * vr * ROUND + nx * dt_;
      }
      if (r > R_FAR) {
        // Reeled back in: a soft pull, damping only the outward speed so the loop carries on.
        const nx = pos.x / r;
        const ny = pos.y / r;
        const vr = Math.max(0, vel.x * nx + vel.y * ny);
        const pull = (r - R_FAR) * 6 + vr * 1.5;
        ax -= nx * pull;
        ay -= ny * pull;
      }
      vel.x += ax * h;
      vel.y += ay * h;
      pos.x += vel.x * h;
      pos.y += vel.y * h;
      const r2 = pos.length();
      if (r2 < R_AIR) {
        const nx = pos.x / r2;
        const ny = pos.y / r2;
        pos.set(nx * R_AIR, ny * R_AIR);
        const vr = vel.x * nx + vel.y * ny;
        if (vr < 0) {
          const tangential = Math.abs(-vel.x * ny + vel.y * nx);
          if (-vr > 0.5 || tangential > 0.9) {
            // A skip off the air.
            vel.x -= 1.6 * vr * nx;
            vel.y -= 1.6 * vr * ny;
            vel.multiplyScalar(0.85);
            puff(nx * R_AIR, ny * R_AIR, 14);
            ctx.sound.noiseHit({ level: 0.07, freq: 900, q: 0.6, decay: 0.2, name: 'skip', gap: 0.12 });
          } else {
            landed = true;
            landAngle = Math.atan2(ny, nx);
            puff(nx * R_AIR, ny * R_AIR, 8);
            ctx.sound.ring({ level: 0.05, freq: 880, decay: 0.6, overtone: 2, name: 'land' });
          }
        }
      }
      // Loops round the planet, with a one-loop band so a wobble back and forth never counts.
      const a = Math.atan2(pos.y, pos.x);
      let da = a - lastAngle;
      da -= Math.PI * 2 * Math.round(da / (Math.PI * 2));
      lastAngle = a;
      wind += da / (Math.PI * 2);
      if (wind > hi) {
        loops += wind - hi;
        hi = wind;
        lo = hi - 1;
      } else if (wind < lo) {
        loops += lo - wind;
        lo = wind;
        hi = lo + 1;
      }
    }

    function puff(x: number, y: number, n: number) {
      for (let i = 0; i < n; i++) {
        dustCol.setHSL(Math.random(), 0.8, 0.7);
        const a = Math.random() * Math.PI * 2;
        const s = 0.2 + Math.random() * 0.5;
        dust.emit({ x, y, z: 0.03, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5 + Math.random() * 0.5, color: dustCol, spin: 8 });
      }
    }

    const uniforms = { uNight: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms,
      head: /* glsl */ `
        uniform float uNight;
        float sh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        vec4 base = texture2D(tDiffuse, vUv);
        vec3 col = base.rgb;
        // A hush: the room dims to a deep night blue, and stars come out across it.
        float k = uAmount * uNight;
        col = mix(col, col * vec3(0.42, 0.46, 0.68), k * 0.65);
        vec2 g = l * 9.0;
        vec2 cell = floor(g);
        float h = sh(cell);
        vec2 at = vec2(sh(cell + 1.7), sh(cell + 4.3)) * 0.8 + 0.1;
        float d = length(fract(g) - at);
        float tw = 0.5 + 0.5 * sin(uTime * (0.8 + h * 2.0) + h * 40.0);
        float star = step(0.86, h) * smoothstep(0.07, 0.0, d) * (0.35 + 0.65 * tw);
        // Stars stay off the planet and comet in the middle.
        star *= smoothstep(0.35, 0.7, length(l));
        col += vec3(0.85, 0.9, 1.0) * star * k * 0.9;
        color = vec4(col, base.a);`,
      amount: () => focus,
    };

    return {
      object: root,
      radius: 0.9,
      screen,
      energy: () => energy,
      glow: () => 0.6 + 0.3 * energy,
      update(dt, time) {
        acc += Math.min(dt, 0.1);
        while (acc >= STEP) {
          acc -= STEP;
          step(STEP);
        }
        if (loops > 0.05) {
          ctx.addSpins(loops);
          loops = 0;
        }
        planet.rotation.y += dt * 0.25;
        head.position.set(pos.x, pos.y, 0.04);
        halo.position.set(pos.x, pos.y, 0.05);
        const speed = vel.length();
        const flying = !landed;
        halo.scale.setScalar(0.22 + 0.08 * smoothstep(0, 4, speed) + 0.02 * Math.sin(time * 9));
        if (leap && grabbed && Math.hypot(grabbed.x - pos.x, grabbed.y - pos.y) < 0.03) {
          leap = false;
          trail.clear();
        }
        if (!leap) trail.push(pos.x, pos.y, 0.02);
        trail.update(dt);
        if (flying && Math.random() < dt * (10 + speed * 25)) {
          dustCol.setHSL((time * 0.3) % 1, 0.7, 0.75);
          dust.emit({ x: pos.x, y: pos.y, z: 0.03, vx: -vel.x * 0.08 + (Math.random() - 0.5) * 0.15, vy: -vel.y * 0.08 + (Math.random() - 0.5) * 0.15, life: 0.6 + Math.random() * 0.8, color: dustCol, spin: 6 });
        }
        dust.update(dt);
        energy += ((flying ? 0.35 + 0.65 * smoothstep(0.5, 4, speed) : 0) - energy) * Math.min(1, dt * 3);
        // The night comes while the comet flies and lifts slowly after it lands.
        night += ((flying || grabbed ? 1 : 0.25) - night) * Math.min(1, dt * (flying ? 1.5 : 0.4));
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
        uniforms.uNight.value = night * (ctx.reducedMotion ? 0.6 : 1);
      },
      pointerDown(p) {
        if (grabbed || Math.hypot(p.x, p.y) > 1.2) return false;
        grabbed = { id: p.id, x: p.x, y: p.y, vx: 0, vy: 0, t: p.time };
        landed = false;
        leap = Math.hypot(p.x - pos.x, p.y - pos.y) > 0.12;
        lastAngle = Math.atan2(pos.y, pos.x);
        ctx.sound.ring({ level: 0.04, freq: 1320, decay: 0.3, name: 'grab' });
        return true;
      },
      pointerMove(p) {
        if (!grabbed || p.id !== grabbed.id) return;
        const dt = Math.max(1e-3, p.time - grabbed.t);
        // Throw velocity: the finger's speed over the last ~60 ms.
        const k = 1 - Math.exp(-dt / 0.06);
        grabbed.vx += ((p.x - grabbed.x) / dt - grabbed.vx) * k;
        grabbed.vy += ((p.y - grabbed.y) / dt - grabbed.vy) * k;
        grabbed.x = p.x;
        grabbed.y = p.y;
        grabbed.t = p.time;
      },
      pointerUp(p) {
        if (!grabbed || p.id !== grabbed.id) return;
        // A finger that stopped before letting go drops the comet rather than throwing it.
        const keep = Math.exp(-Math.max(0, p.time - grabbed.t - 0.05) / 0.08);
        vel.set(grabbed.vx * keep, grabbed.vy * keep);
        // Never fast enough to escape: the hardest flings make the widest loops.
        const cap = Math.min(MAX_THROW, 0.8 * Math.sqrt((2 * GM) / Math.max(R_AIR, pos.length())));
        if (vel.length() > cap) vel.setLength(cap);
        grabbed = null;
        if (leap) {
          leap = false;
          trail.clear();
        }
        if (pos.length() < R_AIR) pos.setLength(R_AIR + 0.01);
        lastAngle = Math.atan2(pos.y, pos.x);
        const s = vel.length();
        if (s > 0.6) ctx.sound.noiseHit({ level: 0.05 + 0.08 * smoothstep(0.5, 5, s), freq: 1400, q: 0.7, decay: 0.25, name: 'whoosh' });
      },
    };
  },
};
