import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

/** Spacing between link centres. */
const LINK = 0.06;
const MAX_LINKS = 420;
/** Links printed per spin (about a hand-width of chain). */
const LINKS_PER_SPIN = 15;
const STEP = 1 / 240;
const ITER = 6;
/** Sliding friction on the table, 1/s: the chain stops soon after you do. */
const FRICTION = 7;
/** How far a link may wander from the printer, so it can't be lost off in the world. */
const FENCE = 7;
const NOZZLE = new THREE.Vector2(0, -0.17);
/** Reel speed builds up to this (world units/s). */
const REEL_MAX = 7;
const HEAT_TIME = 1.1;

const HEAT_GLSL = /* glsl */ `
  vec3 chainHeat(float heat) {
    vec3 c = mix(vec3(0.9, 0.1, 0.0), vec3(2.2, 0.75, 0.1), smoothstep(0.3, 1.0, heat));
    return c * smoothstep(0.0, 0.25, heat);
  }`;

/**
 * A print head that prints chain. Grab the end and pull: link after link comes out of the nozzle
 * glowing hot, cooling to silk rainbow as it trails along your path. Drag it round the other
 * fidgets and it drapes over them; grab it anywhere along its length. Let go and it reels back
 * into the nozzle, clattering, faster and faster. 15 links = 1 spin.
 */
export const endlessChain: FidgetDefinition = {
  id: 'endless-chain',
  name: 'Endless Chain',
  position: place('print', 6),
  unlock: mainUnlock('hot-end', 6),
  palette: { bgTop: '#ebe6df', bgBottom: '#d6cdc1', ink: '#4a4038' },

  create(ctx) {
    const root = new THREE.Group();
    const time = { value: 0 };

    // The print head: a dark shroud with a fan, an aluminium heater block and a brass nozzle.
    const head = new THREE.Group();
    root.add(head);
    const shroud = new THREE.Mesh(
      new THREE.BoxGeometry(0.46, 0.34, 0.16, 1, 1, 1),
      new THREE.MeshPhysicalMaterial({ color: '#2f2c33', roughness: 0.5, clearcoat: 0.3, envMap: ctx.envMap, envMapIntensity: 0.4 }),
    );
    shroud.position.set(0, 0.1, 0.04);
    shroud.castShadow = true;
    head.add(shroud);
    const fanMat = new THREE.MeshStandardMaterial({ color: '#4a4650', roughness: 0.6 });
    const fanHole = new THREE.Mesh(new THREE.CircleGeometry(0.105, 40), new THREE.MeshBasicMaterial({ color: '#141216' }));
    fanHole.position.set(0, 0.1, 0.121);
    head.add(fanHole);
    const fan = new THREE.Group();
    fan.position.set(0, 0.1, 0.123);
    head.add(fan);
    for (let i = 0; i < 7; i++) {
      const blade = new THREE.Mesh(new THREE.CircleGeometry(0.09, 12, 0, 0.55), fanMat);
      blade.rotation.z = (i / 7) * Math.PI * 2;
      fan.add(blade);
    }
    fan.add(new THREE.Mesh(new THREE.CircleGeometry(0.03, 20), new THREE.MeshStandardMaterial({ color: '#d8a94a', metalness: 0.6, roughness: 0.4 })));
    const alu = new THREE.MeshStandardMaterial({ color: '#c9ccd2', metalness: 0.9, roughness: 0.35, envMap: ctx.envMap });
    const block = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.08, 0.1), alu);
    block.position.set(0, -0.09, 0.02);
    block.castShadow = true;
    head.add(block);
    const brass = new THREE.MeshStandardMaterial({ color: '#d9a640', metalness: 1, roughness: 0.25, envMap: ctx.envMap });
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.012, 0.06, 6), brass);
    nozzle.position.set(NOZZLE.x, NOZZLE.y + 0.03, 0.02);
    head.add(nozzle);
    const tipGlowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 0.5, 0.08), transparent: true, opacity: 0.5 });
    const tipGlow = new THREE.Mesh(new THREE.CircleGeometry(0.02, 16), tipGlowMat);
    tipGlow.position.set(NOZZLE.x, NOZZLE.y, 0.07);
    head.add(tipGlow);

    // The chain: torus links, every other one turned edge-on, as one instanced mesh.
    const linkGeo = new THREE.TorusGeometry(0.03, 0.0095, 8, 22);
    linkGeo.scale(1.45, 1, 1);
    const birth = new Float32Array(MAX_LINKS).fill(-100);
    const birthAttr = new THREE.InstancedBufferAttribute(birth, 1);
    birthAttr.setUsage(THREE.DynamicDrawUsage);
    linkGeo.setAttribute('aBirth', birthAttr);
    const linkMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.3, metalness: 0.25, envMap: ctx.envMap, envMapIntensity: 0.9 });
    linkMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = time;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aBirth;\nvarying float vBirth;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBirth = aBirth;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uTime;\nvarying float vBirth;\n${HEAT_GLSL}`)
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float heat = exp(-max(uTime - vBirth, 0.0) / ${HEAT_TIME.toFixed(2)});
          diffuseColor.rgb *= 1.0 - 0.85 * smoothstep(0.2, 0.8, heat);`,
        )
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += chainHeat(heat);');
    };
    linkMat.customProgramCacheKey = () => 'endless-chain-link';
    const links = new THREE.InstancedMesh(linkGeo, linkMat, MAX_LINKS);
    links.castShadow = true;
    links.frustumCulled = false;
    links.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    links.setColorAt(0, new THREE.Color());
    root.add(links);

    // Rope particles: index 0 is the free end (oldest link), the last one is next to the nozzle.
    const px = new Float32Array(MAX_LINKS + 1);
    const py = new Float32Array(MAX_LINKS + 1);
    const ox = new Float32Array(MAX_LINKS + 1);
    const oy = new Float32Array(MAX_LINKS + 1);
    const pBirth = new Float32Array(MAX_LINKS + 1);
    const pHue = new Float32Array(MAX_LINKS + 1);
    let n = 0;
    let printed = 0;
    let now = 0;

    const add = (x: number, y: number) => {
      px[n] = ox[n] = x;
      py[n] = oy[n] = y;
      pBirth[n] = now;
      pHue[n] = (printed * 0.008) % 1;
      printed++;
      n++;
    };
    // A short stub hangs out of the nozzle to grab.
    for (let i = 3; i >= 1; i--) add(NOZZLE.x, NOZZLE.y - i * LINK);
    for (let i = 0; i < n; i++) pBirth[i] = -100;

    let grab: { id: number; index: number; x: number; y: number } | null = null;
    // Pulling the free end lays the chain along the finger's path: the path is a track from the
    // nozzle, and links slide out along it. (Grabbing the middle is plain rope physics instead.)
    const trackX: number[] = [];
    const trackY: number[] = [];
    let trackLen = 0;
    let onTrack = false;
    const pushOut = (x: number, y: number): [number, number] => {
      for (const nb of neighbors) {
        const rr = nb.r * 0.85;
        const dx = x - nb.x;
        const dy = y - nb.y;
        const d = Math.hypot(dx, dy);
        if (d < rr && d > 1e-6) {
          x = nb.x + (dx / d) * rr;
          y = nb.y + (dy / d) * rr;
        }
      }
      return [x, y];
    };
    const trackPush = (x: number, y: number) => {
      [x, y] = pushOut(x, y);
      const k = trackX.length;
      if (k) trackLen += Math.hypot(x - trackX[k - 1], y - trackY[k - 1]);
      trackX.push(x);
      trackY.push(y);
    };
    const startTrack = (fromHead: boolean) => {
      trackX.length = 0;
      trackY.length = 0;
      trackLen = 0;
      trackPush(NOZZLE.x, NOZZLE.y);
      // Picked up by its end: the chain already out stays where it lies. Pressed on the print head:
      // the stub is drawn back in and the chain starts afresh from the nozzle.
      if (!fromHead) for (let i = n - 1; i >= 0; i--) trackPush(px[i], py[i]);
      onTrack = true;
    };
    /** Place the links along the track, the free end at its tip; print new ones as it grows. */
    const layOnTrack = () => {
      if (grab) {
        const k = trackX.length - 1;
        if (Math.hypot(grab.x - trackX[k], grab.y - trackY[k]) > LINK * 0.5) trackPush(grab.x, grab.y);
      }
      const want = Math.min(MAX_LINKS, Math.floor(trackLen / LINK) + 1);
      while (n < want) {
        // New links are born at the nozzle end of the array.
        add(NOZZLE.x, NOZZLE.y);
        printedSinceFrame++;
      }
      if (n >= MAX_LINKS && trackLen > MAX_LINKS * LINK) {
        // Out of chain: from here the finger just drags it.
        onTrack = false;
        return;
      }
      // Walk the track from the tip back toward the nozzle, dropping a link every LINK.
      let seg = trackX.length - 1;
      let segPos = 0; // distance back from the tip of segment `seg`'s end point
      for (let i = 0; i < n; i++) {
        const back = i * LINK;
        let x = NOZZLE.x;
        let y = NOZZLE.y;
        while (seg > 0) {
          const ax = trackX[seg - 1];
          const ay = trackY[seg - 1];
          const bx = trackX[seg];
          const by = trackY[seg];
          const L = Math.hypot(bx - ax, by - ay);
          if (back - segPos <= L) {
            const t = L > 1e-9 ? (back - segPos) / L : 0;
            x = bx + (ax - bx) * t;
            y = by + (ay - by) * t;
            break;
          }
          segPos += L;
          seg--;
        }
        ox[i] = px[i];
        oy[i] = py[i];
        px[i] = x;
        py[i] = y;
      }
    };
    let reel = 0; // current reel speed
    let acc = 0;
    let printRate = 0;
    let printedSinceFrame = 0;
    let reeledSinceFrame = 0;
    const motor = ctx.sound.hum(240);
    let neighbors: { x: number; y: number; r: number }[] = [];

    const solve = () => {
      // Verlet with table friction.
      const keep = Math.exp(-FRICTION * STEP);
      for (let i = 0; i < n; i++) {
        const vx = (px[i] - ox[i]) * keep;
        const vy = (py[i] - oy[i]) * keep;
        ox[i] = px[i];
        oy[i] = py[i];
        px[i] += vx;
        py[i] += vy;
      }
      // Reeling: the nozzle drags the newest link in.
      if (!grab && n > 3) {
        const j = n - 1;
        const dx = NOZZLE.x - px[j];
        const dy = NOZZLE.y - py[j];
        const d = Math.hypot(dx, dy);
        const s = Math.min(d, reel * STEP);
        if (d > 1e-6) {
          px[j] += (dx / d) * s;
          py[j] += (dy / d) * s;
        }
        if (d < LINK * 0.35) {
          n--;
          reeledSinceFrame++;
        }
      }
      for (let it = 0; it < ITER; it++) {
        if (grab) {
          px[grab.index] = grab.x;
          py[grab.index] = grab.y;
        }
        // Links: a rope that can bunch up a little but not stretch. Last link ties to the nozzle.
        for (let i = 0; i < n; i++) {
          const last = i === n - 1;
          const bx = last ? NOZZLE.x : px[i + 1];
          const by = last ? NOZZLE.y : py[i + 1];
          const dx = bx - px[i];
          const dy = by - py[i];
          const d = Math.hypot(dx, dy);
          // (The nozzle only pulls; it must be free to swallow the last link while reeling.)
          const lo = last ? 0 : LINK * 0.62;
          let corr = 0;
          if (d > LINK) corr = d - LINK;
          else if (d < lo) corr = d - lo;
          else continue;
          if (d < 1e-6) continue;
          const ux = dx / d;
          const uy = dy / d;
          const pinnedA = grab !== null && grab.index === i;
          const pinnedB = last || (grab !== null && grab.index === i + 1);
          const wa = pinnedA ? 0 : 1;
          const wb = pinnedB ? 0 : 1;
          const w = wa + wb;
          if (w === 0) continue;
          px[i] += ux * corr * (wa / w);
          py[i] += uy * corr * (wa / w);
          if (!last) {
            px[i + 1] -= ux * corr * (wb / w);
            py[i + 1] -= uy * corr * (wb / w);
          }
        }
        // The other fidgets are posts on the table: the chain slides round them.
        for (const nb of neighbors) {
          const rr = nb.r * 0.85;
          for (let i = 0; i < n; i++) {
            const dx = px[i] - nb.x;
            const dy = py[i] - nb.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < rr * rr && d2 > 1e-8) {
              const d = Math.sqrt(d2);
              px[i] = nb.x + (dx / d) * rr;
              py[i] = nb.y + (dy / d) * rr;
            }
          }
        }
      }
      // Fence.
      for (let i = 0; i < n; i++) {
        const d = Math.hypot(px[i], py[i]);
        if (d > FENCE) {
          px[i] *= FENCE / d;
          py[i] *= FENCE / d;
        }
      }
      // Printing: when the pull draws the newest link a full link away from the nozzle, a new one
      // comes out behind it.
      if (grab && n < MAX_LINKS) {
        const j = n - 1;
        const dx = px[j] - NOZZLE.x;
        const dy = py[j] - NOZZLE.y;
        const d = Math.hypot(dx, dy);
        if (d > LINK * 0.97) {
          add(NOZZLE.x + (dx / d) * (d - LINK), NOZZLE.y + (dy / d) * (d - LINK));
          // It leaves the nozzle moving with the chain.
          ox[n - 1] = px[n - 1] - (px[j] - ox[j]);
          oy[n - 1] = py[n - 1] - (py[j] - oy[j]);
          printedSinceFrame++;
        }
      }
    };

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const qz = new THREE.Quaternion();
    const qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3(1, 1, 1);
    const col = new THREE.Color();
    const zAxis = new THREE.Vector3(0, 0, 1);

    const draw = () => {
      for (let i = 0; i < n; i++) {
        const last = i === n - 1;
        const bx = last ? NOZZLE.x : px[i + 1];
        const by = last ? NOZZLE.y : py[i + 1];
        const ang = Math.atan2(by - py[i], bx - px[i]);
        pos.set((px[i] + bx) / 2, (py[i] + by) / 2, 0.03);
        qz.setFromAxisAngle(zAxis, ang);
        // Alternate links stand on edge; count from the oldest so they don't flip as more print.
        const id = printed - n + i;
        if (id % 2 === 0) q.copy(qz);
        else q.copy(qz).multiply(qx);
        m4.compose(pos, q, scl);
        links.setMatrixAt(i, m4);
        col.setHSL(pHue[i], 0.85, 0.52);
        links.setColorAt(i, col);
        birth[i] = pBirth[i];
      }
      links.count = n;
      links.instanceMatrix.needsUpdate = true;
      if (links.instanceColor) links.instanceColor.needsUpdate = true;
      birthAttr.needsUpdate = true;
    };
    draw();

    return {
      object: root,
      radius: 0.45,
      energy: () => Math.min(1, printRate / 25 + reel / REEL_MAX),
      glow: () => 0.15 + 0.4 * smoothstep(0, 20, printRate),
      update(dt) {
        dt = Math.min(dt, 0.05);
        now += dt;
        time.value = now;
        neighbors = ctx.world.neighbors();
        if (!grab && n > 3) reel = Math.min(REEL_MAX, reel + dt * (2 + reel * 1.5));
        else reel = 0;
        if (onTrack && grab) {
          acc = 0;
          layOnTrack();
        } else {
          acc += dt;
          while (acc >= STEP) {
            acc -= STEP;
            solve();
          }
        }
        if (printedSinceFrame) {
          ctx.addSpins(printedSinceFrame / LINKS_PER_SPIN);
          ctx.sound.tick(0.25, 1.3 + Math.random() * 0.2);
        }
        if (reeledSinceFrame) {
          ctx.sound.noiseHit({ level: 0.12 + 0.12 * Math.min(1, reeledSinceFrame / 3), freq: 2600 + Math.random() * 600, q: 3, decay: 0.03, name: 'reel', gap: 0.03 });
          if (n <= 3) ctx.sound.noiseHit({ level: 0.3, freq: 900, q: 1.5, decay: 0.06, name: 'reel-end' });
        }
        printRate += (printedSinceFrame / Math.max(dt, 1e-3) - printRate) * Math.min(1, dt * 5);
        printedSinceFrame = 0;
        reeledSinceFrame = 0;
        fan.rotation.z -= dt * (4 + printRate * 0.6 + reel * 3);
        tipGlowMat.opacity = 0.25 + 0.6 * smoothstep(0, 20, printRate);
        motor.set(ctx.isFocused() ? 0.08 * smoothstep(0, 25, printRate) + 0.06 * (reel / REEL_MAX) : 0, 0.3 + 0.4 * (reel / REEL_MAX));
        draw();
      },
      claims(x, y) {
        for (let i = 0; i < n; i++) if (Math.abs(px[i] - x) < 0.12 && Math.abs(py[i] - y) < 0.12) return true;
        return false;
      },
      pointerDown(p: FidgetPointer) {
        if (grab) return false;
        // Grab the nearest link, or the free end if pressing on the print head.
        let best = -1;
        let bestD = 0.14;
        for (let i = 0; i < n; i++) {
          const d = Math.hypot(px[i] - p.x, py[i] - p.y);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        let fromHead = false;
        if (best < 0) {
          if (Math.abs(p.x) > 0.3 || p.y > 0.3 || p.y < -0.32) return false;
          // On the print head: with only the stub out, start a fresh pull; with chain out, catch it
          // at the nozzle (that stops the reel).
          fromHead = n <= 4;
          best = fromHead ? 0 : n - 1;
        }
        grab = { id: p.id, index: best, x: p.x, y: p.y };
        if (best === 0) startTrack(fromHead);
        ctx.sound.noiseHit({ level: 0.15, freq: 2000, q: 2, decay: 0.04, name: 'chain-grab' });
        return true;
      },
      pointerMove(p) {
        if (!grab || p.id !== grab.id) return;
        grab.x = p.x;
        grab.y = p.y;
      },
      pointerUp(p) {
        if (!grab || p.id !== grab.id) return;
        grab = null;
        onTrack = false;
      },
      dispose() {
        motor.set(0, 0);
      },
    };
  },
};
