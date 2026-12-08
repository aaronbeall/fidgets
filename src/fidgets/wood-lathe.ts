import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const HALF = 0.78; // half length of the blank (along x)
const R0 = 0.28; // blank radius
const RMIN = 0.05;
const M = 150; // profile samples
const SEG = 56;
const TOOL = 0.05; // chisel half-width
const SHAVINGS = 48;

/** Wood with growth rings around an off-center pith, so turning reveals figure along the grain. */
function woodMaterial(envMap: THREE.Texture) {
  const mat = new THREE.MeshPhysicalMaterial({ color: '#d9a36c', roughness: 0.62, clearcoat: 0.15, envMap, envMapIntensity: 0.35 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 q = vW.yz - vec2(0.21, 0.09);
          float wobble = sin(vW.x * 3.1) * 0.012 + sin(vW.x * 7.3 + q.y * 9.0) * 0.006;
          float r = (length(q) + wobble) * 48.0;
          float ring = smoothstep(0.55, 1.0, fract(r)) * 0.8 + smoothstep(0.35, 0.0, fract(r)) * 0.2;
          float fibre = sin(vW.y * 420.0 + sin(vW.x * 30.0) * 2.0) * sin(vW.z * 380.0);
          float fade = 1.0 - smoothstep(0.3, 0.8, fwidth(r));
          vec3 late = diffuseColor.rgb * vec3(0.72, 0.6, 0.5);
          diffuseColor.rgb = mix(diffuseColor.rgb, late, ring * fade);
          diffuseColor.rgb *= 1.0 + fibre * 0.025;
        }`,
      );
  };
  mat.customProgramCacheKey = () => 'lathe-wood';
  return mat;
}

/**
 * A little wood lathe. Roll the blank with a finger (or flick it) to spin it up. Then press and
 * hold still on it, use a second finger, or right-drag with a mouse: that's the chisel. It cuts
 * the spinning wood down to wherever your finger is, so you draw the silhouette you want.
 * Shavings curl off; carve it thin enough and the finished piece pops off for a fresh blank.
 * 1 turn = 1 spin.
 */
export const woodLathe: FidgetDefinition = {
  id: 'wood-lathe',
  name: 'Wood Lathe',
  position: place('turn', 2, 1),
  unlock: sideUnlock('gyro-top', 2),
  palette: { bgTop: '#efe8df', bgBottom: '#d9cbb8', ink: '#5d4532' },

  create(ctx) {
    const root = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: '#4d555c', metalness: 0.8, roughness: 0.4, envMap: ctx.envMap });
    const paint = new THREE.MeshPhysicalMaterial({ color: '#5f8f7a', roughness: 0.45, clearcoat: 0.5, envMap: ctx.envMap, envMapIntensity: 0.5 });

    // Bed and the two stocks.
    const bed = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.32, 0.08), paint);
    bed.position.set(0, -0.05, -0.3);
    bed.castShadow = bed.receiveShadow = true;
    root.add(bed);
    for (const s of [-1, 1]) {
      const stock = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.34, 0.44), paint);
      stock.position.set(s * (HALF + 0.12), 0, -0.1);
      stock.castShadow = stock.receiveShadow = true;
      root.add(stock);
      const center = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.08, 24).rotateZ((s * Math.PI) / 2), steel);
      center.position.set(s * (HALF + 0.02), 0, 0);
      root.add(center);
    }

    // The blank: a grid of rings whose radii we carve.
    const radii = new Float32Array(M).fill(R0);
    const xs = Float32Array.from({ length: M }, (_, i) => -HALF + (i / (M - 1)) * HALF * 2);
    const geo = new THREE.BufferGeometry();
    const vCount = M * (SEG + 1) + 2 * (SEG + 2);
    const pos = new Float32Array(vCount * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const idx: number[] = [];
    for (let i = 0; i < M - 1; i++)
      for (let j = 0; j < SEG; j++) {
        const a = i * (SEG + 1) + j;
        const b = a + SEG + 1;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    // End caps as fans.
    const capBase = M * (SEG + 1);
    for (const [k, end] of [
      [0, 0],
      [1, M - 1],
    ]) {
      const c = capBase + k * (SEG + 2);
      for (let j = 0; j < SEG; j++) {
        if (end === 0) idx.push(c, c + 1 + j, c + 1 + j + 1);
        else idx.push(c, c + 1 + j + 1, c + 1 + j);
      }
    }
    geo.setIndex(idx);
    const rebuild = () => {
      for (let i = 0; i < M; i++)
        for (let j = 0; j <= SEG; j++) {
          const a = (j / SEG) * Math.PI * 2;
          const o = (i * (SEG + 1) + j) * 3;
          pos[o] = xs[i];
          pos[o + 1] = Math.cos(a) * radii[i];
          pos[o + 2] = Math.sin(a) * radii[i];
        }
      for (const [k, end] of [
        [0, 0],
        [1, M - 1],
      ]) {
        const c = (capBase + k * (SEG + 2)) * 3;
        pos[c] = xs[end];
        pos[c + 1] = pos[c + 2] = 0;
        for (let j = 0; j <= SEG; j++) {
          const a = (j / SEG) * Math.PI * 2;
          const o = c + (1 + j) * 3;
          pos[o] = xs[end];
          pos[o + 1] = Math.cos(a) * radii[end];
          pos[o + 2] = Math.sin(a) * radii[end];
        }
      }
      geo.attributes.position.needsUpdate = true;
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
    };
    rebuild();
    const blank = new THREE.Mesh(geo, woodMaterial(ctx.envMap));
    blank.castShadow = blank.receiveShadow = true;
    const spinner = new THREE.Group();
    spinner.add(blank);
    root.add(spinner);

    // Shavings: little curls that fly off the cut.
    const curlGeo = (() => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        const a = t * Math.PI * 3;
        const r = 0.035 * (1 - t * 0.5);
        pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, t * 0.03));
      }
      return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.006, 4);
    })();
    const shavings = new THREE.InstancedMesh(curlGeo, new THREE.MeshStandardMaterial({ color: '#ecc79a', roughness: 0.8 }), SHAVINGS);
    shavings.castShadow = true;
    shavings.frustumCulled = false;
    root.add(shavings);
    const flying = Array.from({ length: SHAVINGS }, () => ({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3() }));
    let nextShaving = 0;
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s3 = new THREE.Vector3();
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < SHAVINGS; i++) shavings.setMatrixAt(i, hidden);

    const rotor = new Rotor({ friction: 1.4, drag: 0.08, grip: 700, slip: 0.5, maxSpeed: 42 });
    const whir = ctx.sound.hum(160);
    const hiss = ctx.sound.hum(2400);

    interface Touch {
      id: number;
      x: number;
      y: number;
      t: number;
      startX: number;
      startY: number;
      mode: 'pending' | 'spin' | 'chisel';
    }
    const touches = new Map<number, Touch>();
    let cutting = 0;
    let finish = 0; // >0 while a finished piece flies off
    const volume0 = M * R0 * R0;

    const radiusAt = (x: number) => {
      const i = Math.round(((x + HALF) / (2 * HALF)) * (M - 1));
      return radii[Math.max(0, Math.min(M - 1, i))];
    };
    const spinTouch = () => [...touches.values()].find((t) => t.mode === 'spin');

    const startSpin = (t: Touch, time: number) => {
      t.mode = 'spin';
      rotor.grabBy(t.id, time, 1);
    };

    return {
      object: root,
      radius: 1.05,
      energy: () => smoothstep(0, 30, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        spinner.rotation.x = rotor.angle;

        // A finger that rests still for a moment becomes the chisel.
        for (const t of touches.values()) if (t.mode === 'pending' && performance.now() / 1000 - t.t > 0.22) t.mode = 'chisel';

        // Carve under each chisel: down toward the finger's distance from the axis, faster when spinning fast.
        cutting *= Math.exp(-dt * 10);
        let changed = false;
        const speed = rotor.speed;
        const rate = 0.5 * smoothstep(1, 14, speed) * dt;
        for (const t of touches.values()) {
          if (t.mode !== 'chisel' || finish > 0) continue;
          const target = Math.max(RMIN, Math.abs(t.y));
          let removed = 0;
          for (let i = 0; i < M; i++) {
            const d = Math.abs(xs[i] - t.x) / TOOL;
            if (d >= 1) continue;
            const w = Math.cos((d * Math.PI) / 2);
            const r = radii[i];
            if (r <= target) continue;
            const nr = Math.max(target + (r - target) * (1 - w * 0.05), r - rate * w);
            removed += r - nr;
            radii[i] = nr;
          }
          if (removed > 0) {
            changed = true;
            cutting = Math.min(1, cutting + removed * 40);
            rotor.push(-Math.sign(rotor.velocity) * Math.min(speed, removed * 600));
            // Throw a shaving now and then.
            if (Math.random() < removed * 120) {
              const s = flying[nextShaving];
              nextShaving = (nextShaving + 1) % SHAVINGS;
              const side = t.y >= 0 ? 1 : -1;
              s.life = 1;
              s.p.set(t.x, side * radiusAt(t.x), 0.05);
              s.v.set((Math.random() - 0.5) * 0.6, side * (0.6 + Math.random() * 0.8), 1.2 + Math.random());
              s.r.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
              s.w.set(Math.random() * 20 - 10, Math.random() * 20 - 10, Math.random() * 20 - 10);
            }
          }
        }
        if (changed) rebuild();

        // Finished when most of the wood is gone: it pops off and a fresh blank grows in.
        if (finish === 0 && changed) {
          let vol = 0;
          for (let i = 0; i < M; i++) vol += radii[i] * radii[i];
          if (vol / volume0 < 0.38) {
            finish = 1;
            ctx.sound.chime();
            ctx.addSpins(5);
          }
        }
        if (finish > 0) {
          finish = Math.max(0, finish - dt / 1.2);
          const t = 1 - finish;
          spinner.position.set(0, -t * t * 0.3, t * 0.9);
          spinner.scale.setScalar(Math.max(0.001, 1 - t));
          if (finish === 0) {
            radii.fill(R0);
            rebuild();
            spinner.position.set(0, 0, 0);
            spinner.scale.setScalar(0.001);
          }
        } else if (spinner.scale.x < 1) spinner.scale.setScalar(Math.min(1, spinner.scale.x + dt * 2.5));

        // Shavings fly, tumble and fade.
        for (let i = 0; i < SHAVINGS; i++) {
          const s = flying[i];
          if (s.life <= 0) continue;
          s.life -= dt / 1.1;
          s.v.z -= 6 * dt;
          s.p.addScaledVector(s.v, dt);
          if (s.p.z < -0.3) {
            s.p.z = -0.3;
            s.v.multiplyScalar(0.3);
          }
          s.r.x += s.w.x * dt;
          s.r.y += s.w.y * dt;
          s.r.z += s.w.z * dt;
          q.setFromEuler(s.r);
          s3.setScalar(Math.max(0, Math.min(1, s.life * 3)));
          m4.compose(s.p, q, s3);
          shavings.setMatrixAt(i, s.life > 0 ? m4 : hidden);
        }
        shavings.instanceMatrix.needsUpdate = true;

        whir.set(smoothstep(1, 35, speed) * 0.6, smoothstep(1, 40, speed) * 0.5);
        hiss.set(cutting * 0.8, 0.3 + cutting * 0.4);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.abs(p.x) > HALF + 0.3 || Math.abs(p.y) > 0.55) return false;
        const t: Touch = { id: p.id, x: p.x, y: p.y, t: p.time, startX: p.x, startY: p.y, mode: 'pending' };
        // performance.now and event time share a clock origin; pending checks use it.
        t.t = performance.now() / 1000;
        if (p.secondary || spinTouch()) t.mode = 'chisel';
        touches.set(p.id, t);
        return true;
      },
      pointerMove(p) {
        const t = touches.get(p.id);
        if (!t) return;
        if (t.mode === 'pending' && Math.hypot(p.x - t.startX, p.y - t.startY) > 0.025) startSpin(t, p.time);
        if (t.mode === 'spin') {
          // Rolling the top of the blank: moving down (−y) turns it forward.
          const r = Math.max(0.1, radiusAt(p.x));
          rotor.moveBy(p.id, -(p.y - t.y) / r, p.time, 1);
        }
        t.x = p.x;
        t.y = p.y;
      },
      pointerUp(p) {
        const t = touches.get(p.id);
        if (!t) return;
        if (t.mode === 'spin') rotor.releaseBy(p.id, p.time);
        touches.delete(p.id);
      },
    };
  },
};
