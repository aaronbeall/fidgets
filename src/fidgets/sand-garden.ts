import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { HeightField } from '../core/heightfield';
import { place, mainUnlock } from '../core/layout';
import { ring } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const SAND_R = 0.92;
const RIM_IN = 0.93;
const RIM_OUT = 1.08;
const GRID = 192;
const SPAN = SAND_R * 2;
const TINES = [-1.5, -0.5, 0.5, 1.5];
const TINE_GAP = 0.072;
const TINE_R = 0.03;
const DEPTH = 0.022;
const TAU = Math.PI * 2;
const STONES: [number, number, number][] = [
  [0.34, 0.22, 0.13],
  [-0.3, -0.28, 0.095],
];

const RAKE_HALF = TINE_GAP * 2 + TINE_R;

/**
 * The rake's cross-section: four rounded grooves with crests between them and a little sand
 * heaped at the outer edges. Raking presses this profile into the sand, like the real thing.
 */
function rakeProfile(s: number) {
  let nearest = Infinity;
  for (const t of TINES) nearest = Math.min(nearest, Math.abs(s - t * TINE_GAP));
  const g = nearest / TINE_R;
  if (g < 1) return -DEPTH * (1 - g * g) ** 1.5;
  // Crest between grooves (and heaped up at the outer edges).
  const outer = Math.abs(s) > TINE_GAP * 1.5;
  const crest = Math.sin(Math.min(1, (g - 1) / ((TINE_GAP / TINE_R - 1) * 0.5 + 0.0001)) * Math.PI * 0.5);
  return DEPTH * (outer ? 0.35 * (1 - (Math.abs(s) - TINE_GAP * 1.5 - TINE_R) / (RAKE_HALF - TINE_GAP * 1.5 - TINE_R)) : 0.25 * crest);
}

/**
 * A round zen tray. Drag to rake grooves (four tines) that stay; turn the tray by its wooden rim
 * and the sand slowly smooths itself out. One rake circle around the tray = 1 spin, and so is
 * one turn of the tray.
 */
export const sandGarden: FidgetDefinition = {
  id: 'sand-garden',
  name: 'Sand Garden',
  position: place('flow', 2),
  unlock: mainUnlock('bead-loop', 2),
  palette: { bgTop: '#f1ece2', bgBottom: '#ddd3c0', ink: '#5a4e3c' },

  create(ctx) {
    const root = new THREE.Group();
    const tray = new THREE.Group();
    root.add(tray);

    const hf = new HeightField(GRID, SPAN);
    /** Press the rake profile along a short stroke (tray frame). */
    const rakeStroke = (x0: number, y0: number, x1: number, y1: number) => {
      const edge = (h: number, s: number) => {
        // Fade the imprint out at the very ends of the rake so strokes blend.
        const w = 1 - Math.max(0, (Math.abs(s) - RAKE_HALF * 0.85) / (RAKE_HALF * 0.15));
        return h + (rakeProfile(s) - h) * Math.max(0, w) * 0.85;
      };
      hf.sweep(x0, y0, x1, y1, RAKE_HALF, edge);
    };
    const clearStones = () => {
      // Sand slumps flat right against the stones.
      for (const [sx, sy, r] of STONES) hf.stamp(sx, sy, r + 0.02, (h) => h * 0.2);
    };
    /** Rake a circle of radius r around (cx, cy). */
    const rakeCircle = (cx: number, cy: number, r: number) => {
      const n = Math.ceil((Math.PI * 2 * r) / 0.01);
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * TAU;
        const a1 = ((i + 1.5) / n) * TAU;
        rakeStroke(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r);
      }
    };
    // Start freshly raked: rings around the middle, ripples around each stone.
    for (let r = 0.2; r < SAND_R - RAKE_HALF; r += RAKE_HALF * 2) rakeCircle(0, 0, r);
    for (const [sx, sy, sr] of STONES) {
      rakeCircle(sx, sy, sr + RAKE_HALF + 0.015);
    }
    clearStones();
    hf.upload(1.6, 9);

    const sandMat = new THREE.MeshStandardMaterial({
      color: '#eadfc8',
      roughness: 0.95,
      normalMap: hf.normalMap,
      normalScale: new THREE.Vector2(1, 1),
      aoMap: hf.shadeMap,
      aoMapIntensity: 1,
      envMap: ctx.envMap,
      envMapIntensity: 0.3,
    });
    // Fine grain so it reads as sand up close.
    sandMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGrain;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGrain = position.xy;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGrain;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            float g = fract(sin(dot(floor(vGrain * 420.0), vec2(12.9898, 78.233))) * 43758.5453);
            float fade = 1.0 - smoothstep(0.4, 1.0, fwidth(vGrain.x * 420.0));
            diffuseColor.rgb *= 1.0 + (g - 0.5) * 0.12 * fade;
          }`,
        );
    };
    sandMat.customProgramCacheKey = () => 'sand';
    const sand = new THREE.Mesh(new THREE.CircleGeometry(SAND_R, 160), sandMat);
    sand.receiveShadow = true;
    tray.add(sand);

    const woodMat = new THREE.MeshPhysicalMaterial({ color: '#8d6346', roughness: 0.55, clearcoat: 0.35, envMap: ctx.envMap, envMapIntensity: 0.5 });
    const rim = new THREE.Mesh(ring(RIM_IN, RIM_OUT, 0.16, 0.035), woodMat);
    rim.position.z = 0.03;
    rim.castShadow = rim.receiveShadow = true;
    tray.add(rim);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(RIM_OUT, 96), woodMat);
    floor.position.z = -0.05;
    floor.receiveShadow = true;
    tray.add(floor);

    const stoneMat = new THREE.MeshPhysicalMaterial({ color: '#6f7472', roughness: 0.55, clearcoat: 0.3, envMap: ctx.envMap, envMapIntensity: 0.5 });
    for (const [sx, sy, sr] of STONES) {
      const g = new THREE.SphereGeometry(sr, 40, 24);
      g.scale(1, 0.85, 0.6);
      const s = new THREE.Mesh(g, stoneMat);
      s.position.set(sx, sy, 0.01);
      s.rotation.z = sx * 3;
      s.castShadow = s.receiveShadow = true;
      tray.add(s);
    }

    // The rake: a small wooden head with tines, shown while you use it.
    const rake = new THREE.Group();
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.06, TINE_GAP * 4 + 0.05, 0.04), woodMat);
    head.castShadow = true;
    rake.add(head);
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.6, 12).rotateZ(Math.PI / 2), woodMat);
    handle.position.set(-0.32, 0, 0.12);
    handle.rotation.y = -0.35;
    handle.castShadow = true;
    rake.add(handle);
    for (const t of TINES) {
      const tine = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.005, 0.06, 8).rotateX(Math.PI / 2), woodMat);
      tine.position.set(0, t * TINE_GAP, -0.04);
      rake.add(tine);
    }
    rake.visible = false;
    root.add(rake);

    const rotor = new Rotor({ friction: 1.1, drag: 0.25, grip: 600, slip: 0.5, maxSpeed: 14 });
    const hum = ctx.sound.hum(900);
    let mode: { kind: 'rake' | 'tray'; id: number; x: number; y: number; nx: number; ny: number; last: number; wind: number } | null = null;
    let rakeLift = 1;
    let rakeSpeed = 0;
    let lastTrayTurns = 0;

    /** Pointer -> tray frame (the sand turns with the tray). */
    const toTray = (x: number, y: number): [number, number] => {
      const c = Math.cos(-rotor.angle);
      const s = Math.sin(-rotor.angle);
      return [x * c - y * s, x * s + y * c];
    };

    return {
      object: root,
      radius: 1.08,
      energy: () => Math.max(smoothstep(0, 6, rotor.speed), smoothstep(0, 2.5, rakeSpeed)),
      update(dt) {
        rotor.update(dt);
        tray.rotation.z = rotor.angle;
        const trayTurns = Math.floor(Math.abs(rotor.angle) / TAU);
        if (trayTurns > lastTrayTurns) ctx.addSpins(trayTurns - lastTrayTurns);
        lastTrayTurns = Math.max(lastTrayTurns, trayTurns);
        // A turning tray shakes the sand flat again.
        const shake = smoothstep(0.5, 10, rotor.speed);
        if (shake > 0) {
          hf.relax(Math.min(0.6, shake * 0.5));
          for (let k = 0; k < hf.h.length; k++) hf.h[k] *= 1 - shake * 0.02;
        }
        hf.upload(1.6, 9);
        rakeSpeed *= Math.exp(-dt * 6);
        hum.set(smoothstep(0.3, 2.5, rakeSpeed) * 0.5 + shake * 0.4, 0.3);
        // Rake lowers into the sand while pressed.
        rakeLift += ((mode?.kind === 'rake' ? 0 : 1) - rakeLift) * Math.min(1, dt * 14);
        rake.position.z = 0.04 + rakeLift * 0.08;
      },
      pointerDown(p: FidgetPointer) {
        const r = Math.hypot(p.x, p.y);
        if (r > RIM_OUT + 0.05 || mode) return false;
        if (r > RIM_IN - 0.03) {
          rotor.grab(p);
          mode = { kind: 'tray', id: p.id, x: p.x, y: p.y, nx: 0, ny: 1, last: 0, wind: 0 };
        } else {
          mode = { kind: 'rake', id: p.id, x: p.x, y: p.y, nx: 0, ny: 1, last: Math.atan2(p.y, p.x), wind: 0 };
          rake.visible = true;
          rake.position.x = p.x;
          rake.position.y = p.y;
        }
        ctx.haptic(4);
        return true;
      },
      pointerMove(p) {
        if (!mode || p.id !== mode.id) {
          return;
        }
        if (mode.kind === 'tray') {
          rotor.move(p);
          return;
        }
        const dx = p.x - mode.x;
        const dy = p.y - mode.y;
        const d = Math.hypot(dx, dy);
        if (d < 1e-4) return;
        // The rake head turns to face along the drag, smoothly.
        const k = Math.min(1, d / 0.05);
        let nx = mode.nx + (-dy / d - mode.nx) * k;
        let ny = mode.ny + (dx / d - mode.ny) * k;
        const nl = Math.hypot(nx, ny) || 1;
        nx /= nl;
        ny /= nl;
        const [ax, ay] = toTray(mode.x, mode.y);
        const [bx, by] = toTray(p.x, p.y);
        rakeStroke(ax, ay, bx, by);
        clearStones();
        rakeSpeed = Math.max(rakeSpeed, d * 60);
        // Count circles traced around the tray.
        const a = Math.atan2(p.y, p.x);
        let da = a - mode.last;
        da -= TAU * Math.round(da / TAU);
        mode.last = a;
        if (Math.hypot(p.x, p.y) > 0.15) mode.wind += da;
        if (Math.abs(mode.wind) >= TAU) {
          mode.wind -= Math.sign(mode.wind) * TAU;
          ctx.addSpins(1);
        }
        if (Math.random() < d * 6) ctx.sound.noiseHit({ level: 0.08 + Math.min(0.15, d * 3), freq: 5000, q: 0.7, decay: 0.05, name: 'sand', gap: 0.03 });
        mode.x = p.x;
        mode.y = p.y;
        mode.nx = nx;
        mode.ny = ny;
        rake.position.x = p.x;
        rake.position.y = p.y;
        rake.rotation.z = Math.atan2(-nx, ny);
      },
      pointerUp(p) {
        if (!mode || p.id !== mode.id) return;
        if (mode.kind === 'tray') rotor.release(p);
        else rake.visible = false;
        mode = null;
      },
      hover(p) {
        if (mode) return;
        rake.visible = !!p && Math.hypot(p.x, p.y) < RIM_IN - 0.03;
        if (p) {
          rake.position.x = p.x;
          rake.position.y = p.y;
        }
      },
    };
  },
};
