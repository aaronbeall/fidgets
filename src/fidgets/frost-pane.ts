import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { ParticleSystem } from '../core/particles';
import type { FidgetDefinition } from '../core/types';

/** Window, outer size (square), its frame bars and the cross mullion, world units. */
const W = 1.5;
const FRAME = 0.075;
const MULL = 0.045;
/** Resolution of the crystal pattern and of the wipe/fog grid. */
const BN = 512;
const GN = 96;
/** Seconds for a cleared pane to frost over completely. */
const REGROW = 9;
/** Fraction of the window's full frost that, regrown, makes one spin. */
const SPIN_FRACTION = 0.03;
const BUCKETS = 16;

/** Small seeded random, so each fresh pattern is different but a pattern is stable. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/**
 * Grow a frost pattern: feathery crystals that start at every pane edge and branch inward at
 * ice's 60 degree angles. Returns, per pixel, when the crystal reaches it (0 = first, 1 = never).
 * Exported for tests.
 */
export function growFrost(seed: number) {
  const rand = rng(seed);
  const birth = new Float32Array(BN * BN).fill(1);
  const ppu = BN / W;
  const f = FRAME * ppu;
  const m = (MULL * ppu) / 2;
  const mid = BN / 2;
  // The four panes, either side of the mullion: [x0, x1, y0, y1] in pixels.
  const panes: [number, number, number, number][] = [];
  panes.push([f, mid - m, f, mid - m], [mid + m, BN - f, f, mid - m], [f, mid - m, mid + m, BN - f], [mid + m, BN - f, mid + m, BN - f]);
  const TMAX = 230;

  const stamp = (x: number, y: number, r: number, t: number) => {
    const b = Math.min(0.985, t / TMAX);
    const x0 = Math.max(0, Math.floor(x - r));
    const x1 = Math.min(BN - 1, Math.ceil(x + r));
    const y0 = Math.max(0, Math.floor(y - r));
    const y1 = Math.min(BN - 1, Math.ceil(y + r));
    for (let j = y0; j <= y1; j++) {
      for (let i = x0; i <= x1; i++) {
        const dx = i + 0.5 - x;
        const dy = j + 0.5 - y;
        if (dx * dx + dy * dy > r * r) continue;
        const k = j * BN + i;
        if (b < birth[k]) birth[k] = b;
      }
    }
  };

  for (const [x0, x1, y0, y1] of panes) {
    const inside = (x: number, y: number) => x > x0 && x < x1 && y > y0 && y < y1;
    // Each crystal is a feather: a gently curving stem with short barbs at ice's 60 degrees,
    // and now and then a long side stem that is a feather of its own.
    type Tip = { x: number; y: number; a: number; t: number; left: number; w: number; depth: number; barb: number };
    const tips: Tip[] = [];
    const edges: [number, number, number, number, number][] = [
      // start x, start y, dx, dy along the edge, inward angle
      [x0, y0, 1, 0, Math.PI / 2],
      [x0, y1, 1, 0, -Math.PI / 2],
      [x0, y0, 0, 1, 0],
      [x1, y0, 0, 1, Math.PI],
    ];
    for (const [sx, sy, ex, ey, inward] of edges) {
      const len = ex ? x1 - x0 : y1 - y0;
      for (let s = rand() * 12; s < len; s += 11 + rand() * 22) {
        const corner = Math.min(s, len - s) / len;
        // Longer feathers grow from near the corners, where real frost starts.
        const reach = 16 + 190 * Math.pow(rand(), 2) * (1.3 - corner * 1.2);
        tips.push({ x: sx + ex * s + Math.cos(inward), y: sy + ey * s + Math.sin(inward), a: inward + (rand() - 0.5) * 1.2, t: rand() * 14, left: reach, w: 2.0 + rand() * 0.6, depth: 0, barb: 15 });
      }
    }
    while (tips.length) {
      const tip = tips.pop()!;
      const total = tip.left;
      const speed = (0.75 + rand() * 0.5) * (tip.depth ? 0.7 : 1);
      const curl = (rand() - 0.5) * 0.02;
      let nextBarb = 2 + rand() * 2;
      let side = rand() < 0.5 ? -1 : 1;
      const step = 1.2;
      while (tip.left > 0 && inside(tip.x, tip.y)) {
        tip.a += curl + (rand() - 0.5) * 0.08;
        tip.x += Math.cos(tip.a) * step;
        tip.y += Math.sin(tip.a) * step;
        tip.t += step / speed;
        tip.left -= step;
        stamp(tip.x, tip.y, Math.max(0.72, tip.w * 0.5 * (0.6 + 0.4 * Math.min(1, tip.left / 20))), tip.t);
        nextBarb -= step;
        if (nextBarb < 0 && tip.depth < 2) {
          nextBarb = (3.2 + rand() * 2.8) * (1 + tip.depth * 0.5);
          // Barbs are longest mid-feather and shorten toward the tip.
          const along = 1 - tip.left / total;
          const blen = tip.barb * (0.4 + rand() * 0.6) * Math.sin(Math.PI * Math.min(1, along * 0.85 + 0.15));
          for (const sd of rand() < 0.55 ? [-1, 1] : [side]) {
            const ang = tip.a + sd * (Math.PI / 3) * (0.9 + rand() * 0.2);
            if (tip.depth === 0 && rand() < 0.05) {
              // A side stem: a feather of its own.
              tips.push({ x: tip.x, y: tip.y, a: ang, t: tip.t, left: tip.left * (0.4 + rand() * 0.4), w: tip.w * 0.85, depth: 0, barb: tip.barb * 0.8 });
            } else if (blen > 1.5) {
              tips.push({ x: tip.x, y: tip.y, a: ang, t: tip.t, left: blen, w: 1.5, depth: tip.depth + 1, barb: blen * 0.35 });
            }
          }
          side = -side;
        }
      }
    }
    // A band of fine rime right along the edges.
    for (let j = Math.ceil(y0); j < y1; j++) {
      for (let i = Math.ceil(x0); i < x1; i++) {
        const d = Math.min(i - x0, x1 - i, j - y0, y1 - j);
        if (d > 10) continue;
        if (rand() < (1 - d / 10) ** 2) {
          const b = (d / 10) * 0.1 + rand() * 0.05;
          const k = j * BN + i;
          if (b < birth[k]) birth[k] = b;
        }
      }
    }
  }
  return birth;
}

/**
 * A frosted window at night. Hold a finger on the glass and your breath fogs it, melting the frost;
 * trace through fog or frost to wipe it clear and see the night outside. Feathery ice crystals
 * grow back in from the edges. A sharp tap shatters the frost into falling shards.
 * 1 spin = 3% of the window's frost regrown.
 */
export const frostPane: FidgetDefinition = {
  id: 'frost-pane',
  name: 'Frost Pane',
  position: place('touch', 5, 1),
  unlock: sideUnlock('plasma-globe', 5),
  palette: { bgTop: '#2b3446', bgBottom: '#141a26', ink: '#e3ecf7' },

  create(ctx) {
    const root = new THREE.Group();

    // The crystal pattern and, per grid cell, how much of it shows at each clock value.
    let birth = growFrost((Math.random() * 1e9) | 0);
    const bData = new Uint8Array(BN * BN * 4);
    const birthTex = new THREE.DataTexture(bData, BN, BN);
    birthTex.generateMipmaps = true;
    birthTex.minFilter = THREE.LinearMipmapLinearFilter;
    birthTex.magFilter = THREE.LinearFilter;
    const cdf = new Float32Array(GN * GN * (BUCKETS + 1));
    let fullCover = 1;
    function loadPattern() {
      for (let k = 0; k < BN * BN; k++) {
        const v = Math.round(birth[k] * 255);
        bData[k * 4] = v;
        bData[k * 4 + 1] = v;
        bData[k * 4 + 2] = v;
        bData[k * 4 + 3] = 255;
      }
      birthTex.needsUpdate = true;
      cdf.fill(0);
      const per = BN / GN;
      for (let j = 0; j < BN; j++) {
        const gj = Math.min(GN - 1, Math.floor(j / per));
        for (let i = 0; i < BN; i++) {
          const b = birth[j * BN + i];
          if (b >= 1) continue;
          const gi = Math.min(GN - 1, Math.floor(i / per));
          cdf[(gj * GN + gi) * (BUCKETS + 1) + 1 + Math.min(BUCKETS - 1, Math.floor(b * BUCKETS))] += 1;
        }
      }
      fullCover = 0;
      for (let c = 0; c < GN * GN; c++) {
        const o = c * (BUCKETS + 1);
        for (let b = 1; b <= BUCKETS; b++) cdf[o + b] += cdf[o + b - 1];
        fullCover += cdf[o + BUCKETS];
      }
    }
    loadPattern();
    const coverOf = (c: number, clock: number) => {
      const o = c * (BUCKETS + 1);
      const x = Math.max(0, Math.min(1, clock)) * BUCKETS;
      const b = Math.min(BUCKETS - 1, Math.floor(x));
      return cdf[o + b] + (cdf[o + b + 1] - cdf[o + b]) * (x - b);
    };

    // Per cell: the frost clock (how far regrowth has got) and the fog.
    const clock = new Float32Array(GN * GN).fill(1);
    const fog = new Float32Array(GN * GN);
    const gData = new Uint8Array(GN * GN * 4);
    const gridTex = new THREE.DataTexture(gData, GN, GN);
    gridTex.magFilter = gridTex.minFilter = THREE.LinearFilter;
    let gridDirty = true;

    const uniforms = {
      uBirth: { value: birthTex },
      uGrid: { value: gridTex },
      uTime: { value: 0 },
      uSpark: { value: 0 },
    };
    const glassMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uBirth;
        uniform sampler2D uGrid;
        uniform float uTime;
        uniform float uSpark;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main() {
          // Outside: a clear winter night, a moon and a few stars.
          vec3 sky = mix(vec3(0.012, 0.022, 0.06), vec3(0.04, 0.07, 0.16), vUv.y);
          vec2 sc = floor(vUv * 180.0);
          float st = step(0.993, hash(sc));
          sky += vec3(0.8, 0.85, 1.0) * st * (0.4 + 0.6 * sin(uTime * (1.0 + hash(sc + 3.0) * 2.0) + hash(sc) * 30.0)) * smoothstep(0.35, 0.0, length(fract(vUv * 180.0) - 0.5));
          float md = length((vUv - vec2(0.74, 0.78)) * vec2(1.0, 1.0));
          sky = mix(sky, vec3(0.95, 0.93, 0.85), smoothstep(0.052, 0.046, md));
          sky += vec3(0.25, 0.3, 0.45) * exp(-md * 14.0) * 0.5;

          vec4 g = texture2D(uGrid, vUv);
          float clk = g.r;
          float fogA = g.g;
          float b = texture2D(uBirth, vUv).r;
          float bb = texture2D(uBirth, vUv, 2.5).r;
          // Crystals appear as the clock passes their birth; the soft haze fills in behind them.
          float line = smoothstep(0.0, 0.035, clk - b) * step(b, 0.99);
          float haze = smoothstep(0.0, 0.35, clk - bb) * pow(1.0 - bb, 1.5) * 0.4;
          float fresh = 1.0 - smoothstep(0.0, 0.2, clk - b);
          vec3 frostCol = vec3(0.74, 0.84, 0.95);
          vec3 c = sky;
          c = mix(c, frostCol * 0.85, clamp(haze, 0.0, 1.0));
          c = mix(c, frostCol, line * 0.8);
          // Cold blue glints on the crystals; brighter on fresh growth and when touched.
          vec2 px = floor(vUv * 512.0);
          float h = hash(px);
          float tw = 0.5 + 0.5 * sin(uTime * (2.0 + h * 5.0) + h * 60.0);
          float glint = step(0.995, h) * line * pow(tw, 8.0) * (0.6 + 1.4 * fresh + 1.5 * uSpark);
          c += vec3(0.55, 0.8, 1.6) * glint;
          // Breath fog: milky, slightly uneven, with a few beads of water.
          float n = hash(floor(vUv * 90.0)) * 0.5 + hash(floor(vUv * 37.0)) * 0.5;
          float bead = smoothstep(0.45, 0.2, length(fract(vUv * 90.0) - 0.5)) * step(0.93, hash(floor(vUv * 90.0) + 7.0));
          c = mix(c, vec3(0.62, 0.68, 0.76), fogA * (0.68 + 0.12 * n));
          c += vec3(0.35, 0.4, 0.5) * bead * fogA * 0.6;
          // The glass itself: a faint diagonal sheen.
          c += vec3(0.06, 0.07, 0.09) * smoothstep(0.08, 0.0, abs(vUv.x + vUv.y - 1.1 - 0.15 * sin(vUv.x * 3.0)));
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(W, W), glassMat);
    root.add(glass);

    // The frame: painted wood with a cross mullion.
    const wood = new THREE.MeshStandardMaterial({ color: '#e8e6e1', roughness: 0.55, metalness: 0 });
    const bar = (w: number, h: number, x: number, y: number, d: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wood);
      m.position.set(x, y, d / 2 - 0.01);
      m.castShadow = true;
      m.receiveShadow = true;
      root.add(m);
    };
    const hw = W / 2;
    bar(W, FRAME, 0, hw - FRAME / 2, 0.08);
    bar(W, FRAME, 0, -hw + FRAME / 2, 0.08);
    bar(FRAME, W - 2 * FRAME, -hw + FRAME / 2, 0, 0.08);
    bar(FRAME, W - 2 * FRAME, hw - FRAME / 2, 0, 0.08);
    bar(MULL, W - 2 * FRAME, 0, 0, 0.06);
    bar(W - 2 * FRAME, MULL, 0, 0, 0.06);
    // A sill.
    const sill = new THREE.Mesh(new THREE.BoxGeometry(W + 0.12, 0.05, 0.18), wood);
    sill.position.set(0, -hw - 0.025, 0.05);
    sill.castShadow = true;
    root.add(sill);

    // Shattered frost: small hard shards that tumble down and glint.
    const shards = new ParticleSystem(500, { size: 0.03, additive: false, softness: 0, shrink: 0.3, glint: 1.2, twinkle: 0.4 });
    shards.gravity.set(0, -2.6, 0);
    shards.drag = 0.6;
    shards.points.position.z = 0.09;
    root.add(shards.points);
    const shardCol = new THREE.Color(0.85, 0.92, 1.0);

    interface Touch {
      id: number;
      x: number;
      y: number;
      downAt: number;
      moved: number;
      stillFor: number;
      breath: number;
    }
    let touches: Touch[] = [];
    let energy = 0;
    let spark = 0;
    let lastCover = -1;
    let coverTimer = 0;
    let spinAcc = 0;
    const breathHum = ctx.sound.hum(420);
    const scrapeHum = ctx.sound.hum(1600);
    let scrape = 0;

    const cellOf = (x: number, y: number) => [(x / W + 0.5) * GN - 0.5, (y / W + 0.5) * GN - 0.5];

    function paint(x: number, y: number, r: number, fn: (c: number, w: number) => void) {
      const [cx, cy] = cellOf(x, y);
      const rc = (r / W) * GN;
      const i0 = Math.max(0, Math.floor(cx - rc));
      const i1 = Math.min(GN - 1, Math.ceil(cx + rc));
      const j0 = Math.max(0, Math.floor(cy - rc));
      const j1 = Math.min(GN - 1, Math.ceil(cy + rc));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const d = Math.hypot(i - cx, j - cy) / rc;
          if (d >= 1) continue;
          fn(j * GN + i, smoothstep(1, 0.55, d));
        }
      }
      gridDirty = true;
    }

    /** Wipe a stroke clear of fog and frost. */
    function wipe(x0: number, y0: number, x1: number, y1: number) {
      const len = Math.hypot(x1 - x0, y1 - y0);
      const n = Math.max(1, Math.ceil(len / 0.015));
      for (let s = 0; s <= n; s++) {
        const t = s / n;
        paint(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 0.075, (c, w) => {
          clock[c] = Math.min(clock[c], clock[c] * (1 - w));
          fog[c] *= 1 - w;
        });
      }
    }

    function shatter(x: number, y: number) {
      let ice = 0;
      paint(x, y, 0.2, (c, w) => {
        const had = coverOf(c, clock[c]);
        ice += had * w;
        const i = c % GN;
        const j = Math.floor(c / GN);
        if (had > 0.5 && Math.random() < w * 0.9) {
          const px = ((i + 0.5) / GN - 0.5) * W;
          const py = ((j + 0.5) / GN - 0.5) * W;
          const dx = px - x;
          const dy = py - y;
          shards.emit({ x: px, y: py, z: 0, vx: dx * 4 + (Math.random() - 0.5) * 0.4, vy: dy * 4 + Math.random() * 0.6, vz: 0.4 + Math.random() * 0.8, life: 0.7 + Math.random() * 0.8, size: 0.018 + Math.random() * 0.022, color: shardCol, spin: 6 + Math.random() * 10 });
        }
        clock[c] *= 1 - w;
      });
      if (ice > 3) {
        ctx.sound.noiseHit({ level: 0.22, freq: 4200, q: 0.6, decay: 0.09, name: 'crack' });
        ctx.sound.ring({ level: 0.08, freq: 2900 + Math.random() * 600, decay: 0.5, overtone: 2.76, name: 'tink' });
        ctx.haptic(14);
        spark = 1;
      } else {
        // Bare glass: just a tap on the pane.
        ctx.sound.ring({ level: 0.06, freq: 1900, decay: 0.15, overtone: 2.3, name: 'tink' });
        ctx.haptic(5);
      }
    }

    function writeGrid() {
      for (let c = 0; c < GN * GN; c++) {
        gData[c * 4] = Math.round(Math.min(1, clock[c]) * 255);
        gData[c * 4 + 1] = Math.round(Math.min(1, fog[c]) * 255);
        gData[c * 4 + 3] = 255;
      }
      gridTex.needsUpdate = true;
      gridDirty = false;
    }
    writeGrid();

    return {
      object: root,
      radius: 0.85,
      energy: () => energy,
      glow: () => 0.35 + 0.3 * spark,
      update(dt, time) {
        dt = Math.min(dt, 0.1);
        // Breath: a finger held still fogs a growing circle and melts the frost under it.
        let breathing = 0;
        for (const t of touches) {
          t.stillFor += dt;
          if (t.stillFor > 0.3) {
            t.breath = Math.min(1, t.breath + dt * 0.6);
            breathing = Math.max(breathing, t.breath);
            const r = 0.1 + 0.24 * t.breath;
            paint(t.x, t.y, r, (c, w) => {
              fog[c] = Math.min(1, fog[c] + dt * 1.4 * w);
              clock[c] = Math.max(0, clock[c] - dt * 1.2 * w);
            });
          } else t.breath = Math.max(0, t.breath - dt * 2);
        }
        // Fog slowly evaporates; frost creeps back wherever the glass is not fogged.
        let changing = false;
        for (let c = 0; c < GN * GN; c++) {
          if (fog[c] > 0) {
            fog[c] = Math.max(0, fog[c] - dt * 0.07);
            changing = true;
          }
          if (clock[c] < 1) {
            clock[c] = Math.min(1, clock[c] + (dt / REGROW) * (1 - Math.min(1, fog[c] * 1.5)));
            changing = true;
          }
        }
        if (changing || gridDirty) writeGrid();

        // Regrowth earns spins.
        coverTimer -= dt;
        if (coverTimer <= 0) {
          coverTimer = 0.1;
          let cover = 0;
          for (let c = 0; c < GN * GN; c++) cover += coverOf(c, clock[c]);
          cover /= fullCover;
          if (lastCover >= 0 && cover > lastCover) spinAcc += (cover - lastCover) / SPIN_FRACTION;
          lastCover = cover;
          if (spinAcc > 0.05) {
            ctx.addSpins(spinAcc);
            spinAcc = 0;
          }
        }

        shards.update(dt);
        spark = Math.max(0, spark - dt * 1.5);
        scrape *= Math.exp(-dt * 10);
        uniforms.uTime.value = time;
        uniforms.uSpark.value = spark;
        energy += (Math.min(1, breathing * 0.6 + scrape + spark) - energy) * Math.min(1, dt * 5);
        const focused = ctx.isFocused();
        breathHum.set(focused ? breathing * 0.5 : 0, 0.1);
        scrapeHum.set(focused ? Math.min(1, scrape) * 0.35 : 0, 0.3 + scrape * 0.4);
      },
      pointerDown(p) {
        if (Math.abs(p.x) > W / 2 + 0.03 || Math.abs(p.y) > W / 2 + 0.03) return false;
        touches.push({ id: p.id, x: p.x, y: p.y, downAt: p.time, moved: 0, stillFor: 0, breath: 0 });
        return true;
      },
      pointerMove(p) {
        const t = touches.find((q) => q.id === p.id);
        if (!t) return;
        const d = Math.hypot(p.x - t.x, p.y - t.y);
        if (d < 0.004) return;
        wipe(t.x, t.y, p.x, p.y);
        t.moved += d;
        if (d > 0.01) t.stillFor = 0;
        scrape = Math.min(1.2, scrape + d * 6);
        t.x = p.x;
        t.y = p.y;
      },
      pointerUp(p) {
        const t = touches.find((q) => q.id === p.id);
        if (!t) return;
        touches = touches.filter((q) => q.id !== p.id);
        if (p.time - t.downAt < 0.22 && t.moved < 0.03) shatter(t.x, t.y);
      },
      dispose() {
        breathHum.set(0, 0);
        scrapeHum.set(0, 0);
        birth = new Float32Array(0);
      },
    };
  },
};
