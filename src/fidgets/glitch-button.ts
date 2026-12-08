import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { ring, slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const HOUSING = 0.44;
const BUTTON_R = 0.25;
const BUTTON_Y = 0.05;
const TRAVEL = 0.045;
/** How long a press takes to heal, roughly (the glitch decays by e every 1/HEAL seconds). */
const HEAL = 7;

function roundedSquare(h: number, r: number) {
  const pts: THREE.Vector2[] = [];
  const corners: [number, number, number][] = [
    [h - r, h - r, 0],
    [-h + r, h - r, Math.PI / 2],
    [-h + r, -h + r, Math.PI],
    [h - r, -h + r, (Math.PI * 3) / 2],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= 8; i++) {
      const a = a0 + (i / 8) * (Math.PI / 2);
      pts.push(new THREE.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
    }
  }
  return pts;
}

function labelTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f3c63b';
  g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#1d1b22';
  g.font = 'bold 54px ui-monospace, Menlo, Consolas, monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('DO NOT PRESS', 256, 52);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/**
 * A big arcade button that says not to. Press it and the screen tears: slices slide sideways,
 * the colour channels split, blocks of the picture smear into the wrong places. Let go and it heals
 * in about half a second; hold it down to keep the world broken. 1 press = 1 spin.
 */
export const glitchButton: FidgetDefinition = {
  id: 'glitch-button',
  name: 'Glitch Button',
  position: place('touch', 6, 1),
  unlock: sideUnlock('reality-peel', 6),
  palette: { bgTop: '#e3e6eb', bgBottom: '#c8ccd6', ink: '#383d4a' },

  create(ctx) {
    const root = new THREE.Group();

    // Housing: a chunky charcoal box with a chrome bezel and a warning label.
    const housing = new THREE.Mesh(
      slab(roundedSquare(HOUSING, 0.1), { depth: 0.14, bevel: 0.035 }),
      new THREE.MeshPhysicalMaterial({ color: '#2a2833', roughness: 0.45, clearcoat: 0.5, clearcoatRoughness: 0.4, envMap: ctx.envMap, envMapIntensity: 0.5 }),
    );
    housing.castShadow = true;
    housing.receiveShadow = true;
    root.add(housing);
    const chrome = new THREE.MeshStandardMaterial({ color: '#d8dae0', metalness: 1, roughness: 0.18, envMap: ctx.envMap });
    const bezel = new THREE.Mesh(ring(BUTTON_R + 0.012, BUTTON_R + 0.065, 0.05, 0.016), chrome);
    bezel.position.set(0, BUTTON_Y, 0.08);
    bezel.castShadow = true;
    root.add(bezel);
    // The dark well the button sinks into.
    const well = new THREE.Mesh(new THREE.CircleGeometry(BUTTON_R + 0.014, 64), new THREE.MeshBasicMaterial({ color: '#0b0a0f' }));
    well.position.set(0, BUTTON_Y, 0.071);
    root.add(well);
    const label = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.094), new THREE.MeshStandardMaterial({ map: labelTexture(), roughness: 0.6 }));
    label.position.set(0, -0.335, 0.0715);
    root.add(label);
    // Four screws, because arcade cabinets have them.
    const screwGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.01, 20).rotateX(Math.PI / 2);
    for (const [sx, sy] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
      const s = new THREE.Mesh(screwGeo, chrome);
      s.position.set(sx * (HOUSING - 0.07), sy * (HOUSING - 0.07), 0.073);
      root.add(s);
    }

    // The button: a glossy magenta dome on a short skirt, lit from inside.
    const button = new THREE.Group();
    button.position.set(0, BUTTON_Y, 0.1);
    root.add(button);
    const domeMat = new THREE.MeshPhysicalMaterial({
      color: '#ff2f7a',
      emissive: new THREE.Color('#ff1f6a'),
      emissiveIntensity: 0.25,
      roughness: 0.22,
      clearcoat: 1,
      clearcoatRoughness: 0.08,
      envMap: ctx.envMap,
      envMapIntensity: 0.7,
    });
    const capAngle = 0.62;
    const capR = BUTTON_R / Math.sin(capAngle);
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(capR, 64, 16, 0, Math.PI * 2, 0, capAngle).rotateX(Math.PI / 2).translate(0, 0, -capR * Math.cos(capAngle)),
      domeMat,
    );
    dome.castShadow = true;
    button.add(dome);
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(BUTTON_R, BUTTON_R, 0.07, 64, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.035), domeMat);
    button.add(skirt);

    // State.
    let finger: number | null = null;
    let press = 0; // 0 up .. 1 fully in
    let pressV = 0;
    let g = 0; // glitch strength
    let held = 0; // seconds held
    let reseedIn = 0;
    let focus = 0;
    const buzz = ctx.sound.hum(110);

    const uniforms = {
      uG: { value: 0 },
      uSeed: { value: 0 },
    };
    const reseed = () => {
      uniforms.uSeed.value = Math.floor(Math.random() * 997) + 0.37;
    };

    const crunch = (level: number) => {
      ctx.sound.ring({ level: level * 0.8, freq: 70 + Math.random() * 160, bend: 0.45, decay: 0.16, type: 'square', name: 'glitch-bit', gap: 0.05 });
      ctx.sound.noiseHit({ level: level * 0.6, freq: 4000 + Math.random() * 4000, q: 0.8, decay: 0.12, name: 'glitch-hiss', gap: 0.05 });
    };

    const screen: ScreenEffect = {
      uniforms,
      head: /* glsl */ `
        uniform float uG;
        uniform float uSeed;
        float gbHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        vec3 gbSample(vec2 uv) { return texture2D(tDiffuse, vec2(fract(uv.x), clamp(uv.y, 0.0, 1.0))).rgb; }`,
      main: /* glsl */ `
        float g = uG * uAmount;
        vec2 uv = vUv;
        // Slices: bands of uneven height, more of them slipping sideways the harder it glitches.
        float coarse = floor(vUv.y * 9.0);
        float rows = mix(14.0, 46.0, gbHash(vec2(coarse, uSeed)));
        float band = floor(vUv.y * rows) + coarse * 100.0;
        float hb = gbHash(vec2(band, uSeed + 3.1));
        float slip = step(1.0 - g * 0.75, hb);
        float shift = (gbHash(vec2(band, uSeed + 7.7)) - 0.5) * 0.3 * g * slip;
        uv.x += shift;
        // Datamosh: a few blocks show a chunk of the picture from somewhere else.
        vec2 grid = vec2(18.0 * uAspect, 18.0);
        vec2 blk = floor(vUv * grid);
        float hk = gbHash(blk + uSeed * 1.3);
        float mosh = step(hk, g * g * 0.22);
        vec2 from = vec2(gbHash(blk + uSeed + 11.0), gbHash(blk + uSeed + 19.0)) - 0.5;
        uv += mosh * floor(from * 6.0) / grid;
        // Colour channels pulled apart, more on slipping slices.
        float split = (0.004 + 0.016 * slip + 0.01 * mosh) * g;
        vec3 col;
        col.r = gbSample(uv + vec2(split, 0.0)).r;
        col.g = gbSample(uv).g;
        col.b = gbSample(uv - vec2(split, split * 0.3)).b;
        // Moshed blocks lose colour depth; slipping slices pick up a cold tint.
        col = mix(col, floor(clamp(col, 0.0, 1.0) * 4.0 + 0.5) / 4.0, mosh);
        col = mix(col, col * vec3(0.75, 1.05, 1.15), slip * g * 0.6);
        // Faint scanlines while it is properly broken.
        col *= 1.0 - 0.08 * g * step(0.5, fract(vUv.y * 160.0));
        color = vec4(col, 1.0);`,
      amount: () => focus * smoothstep(0, 0.02, g),
    };

    return {
      object: root,
      radius: 0.62,
      screen,
      energy: () => Math.min(1, g + press * 0.3),
      glow: () => 0.15 + 0.5 * g,
      update(dt) {
        dt = Math.min(dt, 0.05);
        // The button: a stiff spring toward in (held) or out.
        const target = finger !== null ? 1 : 0;
        const k = 1400;
        const c = 2 * Math.sqrt(k) * 0.55;
        const steps = 6;
        for (let i = 0; i < steps; i++) {
          const h = dt / steps;
          pressV += (-(press - target) * k - pressV * c) * h;
          press += pressV * h;
        }
        press = Math.max(-0.15, Math.min(1.05, press));
        button.position.z = 0.1 - press * TRAVEL;

        if (finger !== null) {
          held += dt;
          // Held: it stays broken, wandering in strength, the tear rearranging every so often.
          const want = 0.65 + 0.2 * Math.sin(held * 2.3) * Math.sin(held * 0.9 + 1);
          g += (want - g) * Math.min(1, dt * 3);
          reseedIn -= dt;
          if (reseedIn <= 0) {
            reseed();
            reseedIn = 0.14 + Math.random() * 0.22;
            if (ctx.isFocused()) crunch(0.15);
          }
        } else {
          g *= Math.exp(-dt * HEAL);
          if (g < 0.003) g = 0;
          // While healing, the tear settles in a couple of steps rather than freezing.
          reseedIn -= dt;
          if (g > 0.05 && reseedIn <= 0) {
            reseed();
            reseedIn = 0.2;
          }
        }
        uniforms.uG.value = g;
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 4);
        domeMat.emissiveIntensity = 0.25 + 0.9 * g + 0.15 * Math.max(0, press);
        buzz.set(finger !== null && ctx.isFocused() ? 0.35 * g : 0, 0.2 + 0.6 * g);
      },
      pointerDown(p: FidgetPointer) {
        if (finger !== null) return false;
        if (Math.abs(p.x) > HOUSING + 0.04 || Math.abs(p.y) > HOUSING + 0.04) return false;
        finger = p.id;
        held = 0;
        g = 1;
        reseed();
        reseedIn = 0.12;
        ctx.sound.noiseHit({ level: 0.35, freq: 1500, q: 1.4, decay: 0.03, name: 'arcade-down' });
        ctx.sound.ring({ level: 0.4, freq: 180, bend: 0.5, decay: 0.07, name: 'arcade-thud' });
        crunch(0.55);
        ctx.haptic(22);
        ctx.addSpins(1);
        return true;
      },
      pointerMove() {},
      pointerUp(p) {
        if (p.id !== finger) return;
        finger = null;
        ctx.sound.noiseHit({ level: 0.25, freq: 2100, q: 1.6, decay: 0.025, name: 'arcade-up' });
      },
      dispose() {
        buzz.set(0, 0);
      },
    };
  },
};
