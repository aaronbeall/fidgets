import * as THREE from 'three';
import { glowTexture } from '../core/glow';
import { smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { ParticleSystem } from '../core/particles';
import { Trail } from '../core/trails';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const STEP = 1 / 240;
const GRAVITY = 3;
/** How strongly a circling hand pulls the poi into step with it (1/s). */
const DRIVE = 2.5;
const LENGTHS = [0.52, 0.6];
const REST = new THREE.Vector2(0, 0.55);

interface Poi {
  x: number;
  y: number;
  px: number;
  py: number;
  len: number;
  hand: number;
  angle: number;
  /** Signed winding around the hand (loops) with a one-loop ratchet band, so swinging back and forth never counts. */
  wind: number;
  hi: number;
  lo: number;
}

/**
 * Fire poi: two flaming balls on chains. Grab and circle your finger and they swing round it,
 * streaming rings and figure-eights of flame; a second finger takes the second poi. Let go and
 * they swing back to hang from their hook. 1 loop (averaged over both) = 1 spin.
 */
export const firePoi: FidgetDefinition = {
  id: 'fire-poi',
  name: 'Fire Poi',
  position: place('turn', 5, 1),
  unlock: sideUnlock('flint-wheel', 5),
  palette: { bgTop: '#2d2330', bgBottom: '#140f17', ink: '#f4dfcf' },

  create(ctx) {
    const root = new THREE.Group();
    const hands = [REST.clone(), REST.clone()];
    const handTarget = [REST.clone(), REST.clone()];
    const pois: Poi[] = LENGTHS.map((len, i) => {
      const x = REST.x + (i ? 0.08 : -0.08);
      const y = REST.y - len;
      return { x, y, px: x, py: y, len, hand: 0, angle: Math.atan2(y - REST.y, x - REST.x), wind: 0, hi: 0, lo: -1 };
    });
    let fingers: { id: number; hand: number }[] = [];
    const handVel = [new THREE.Vector2(), new THREE.Vector2()];
    const handSpin = [0, 0];
    const handDrive = [0, 0];
    const lastDir = [0, 0];
    const dirAge = [1, 1];
    const lastPt = [{ x: 0, y: 0, t: 0 }, { x: 0, y: 0, t: 0 }];

    // Hook and handle loops.
    const handleMat = new THREE.MeshStandardMaterial({ color: '#b8a58a', metalness: 1, roughness: 0.35, envMap: ctx.envMap });
    const handles = hands.map(() => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.012, 8, 24), handleMat);
      root.add(m);
      return m;
    });
    // Chains: dotted links as short line segments.
    const chainGeo = new THREE.BufferGeometry();
    const chainPos = new Float32Array(2 * 2 * 3);
    chainGeo.setAttribute('position', new THREE.BufferAttribute(chainPos, 3).setUsage(THREE.DynamicDrawUsage));
    const chains = new THREE.LineSegments(chainGeo, new THREE.LineDashedMaterial({ color: '#8d8a8f', dashSize: 0.025, gapSize: 0.012 }));
    chains.frustumCulled = false;
    root.add(chains);
    // The wicks: dark wrapped balls with a burning glow.
    const wickMat = new THREE.MeshStandardMaterial({ color: '#2a1d18', roughness: 0.95, emissive: new THREE.Color(0.9, 0.22, 0.04), emissiveIntensity: 0.6 });
    const balls = pois.map(() => {
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.06, 2), wickMat);
      root.add(m);
      return m;
    });
    // Each wick wears a flickering flame: a hot core and a wider orange halo.
    const flames = pois.map(() => {
      const core = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.8, 1.2, 0.5), blending: THREE.AdditiveBlending, depthWrite: false }));
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.1, 0.35, 0.05), blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.8 }));
      core.position.z = halo.position.z = 0.05;
      root.add(halo, core);
      return { core, halo };
    });

    const flame = (t: number, out: THREE.Color) => {
      // Head: white-yellow; through orange; tail: deep red.
      if (t < 0.15) return out.setRGB(1.6, 1.05 - t * 2, 0.35 - t * 2);
      if (t < 0.55) return out.setRGB(1.6 - (t - 0.15) * 1.5, 0.75 - (t - 0.15) * 1.3, 0.05);
      return out.setRGB(1.0 - (t - 0.55) * 1.6, 0.23 - (t - 0.55) * 0.5, 0.02);
    };
    const trails = pois.map(() => {
      const tr = new Trail({ length: 140, fade: 0.42, width: 0.17, taper: 0.05, ramp: flame, additive: true, intensity: 2.2, spacing: 0.012 });
      tr.mesh.position.z = 0.01;
      root.add(tr.mesh);
      return tr;
    });
    const embers = new ParticleSystem(500, { size: 0.025, additive: true, intensity: 2.6, shrink: 1, softness: 0.8 });
    embers.gravity.set(0, 0.7, 0);
    embers.drag = 1.2;
    root.add(embers.points);
    const emberCol = new THREE.Color(2.4, 0.9, 0.2);

    let acc = 0;
    let loops = 0;
    let whoosh = [0, 0];
    let energy = 0;

    function step(h: number) {
      for (let k = 0; k < 2; k++) {
        // Hands follow fingers closely; free hands drift back to the hook.
        const held = fingers.some((f) => f.hand === k);
        const pull = held ? 0.5 : 0.04;
        const ox = hands[k].x;
        const oy = hands[k].y;
        hands[k].lerp(handTarget[k], pull);
        const f = 1 - Math.exp(-h / 0.08);
        handVel[k].x += ((hands[k].x - ox) / h - handVel[k].x) * f;
        handVel[k].y += ((hands[k].y - oy) / h - handVel[k].y) * f;
        dirAge[k] += h;
        if (dirAge[k] > 0.25) handSpin[k] *= Math.exp(-h / 0.1);
        const v2 = handVel[k].lengthSq();
        handDrive[k] += ((held ? smoothstep(0.15, 0.6, Math.sqrt(v2)) : 0) - handDrive[k]) * f;
      }
      for (const p of pois) {
        const hnd = hands[p.hand];
        // A wrist's worth of help: a circling hand nudges the poi to go round at the hand's own rate,
        // the way a spinner's wrist leads the ball. Without it small fast circles just tangle.
        const rx = p.x - hnd.x;
        const ry = p.y - hnd.y;
        const r2 = rx * rx + ry * ry;
        if (handDrive[p.hand] > 0 && r2 > p.len * p.len * 0.25) {
          const pvx = (p.x - p.px) / h - handVel[p.hand].x;
          const pvy = (p.y - p.py) / h - handVel[p.hand].y;
          const w = (rx * pvy - ry * pvx) / r2;
          const want = handSpin[p.hand];
          const dw = (want - w) * DRIVE * handDrive[p.hand] * h;
          // Tangential velocity change, applied by moving the previous position.
          p.px += ry * dw * h;
          p.py -= rx * dw * h;
        }
        const vx = (p.x - p.px) * Math.exp(-0.25 * h);
        const vy = (p.y - p.py) * Math.exp(-0.25 * h) - GRAVITY * h * h;
        p.px = p.x;
        p.py = p.y;
        p.x += vx;
        p.y += vy;
        // The chain: it can go slack but never stretch.
        const dx = p.x - hnd.x;
        const dy = p.y - hnd.y;
        const d = Math.hypot(dx, dy) || 1e-6;
        if (d > p.len) {
          p.x = hnd.x + (dx / d) * p.len;
          p.y = hnd.y + (dy / d) * p.len;
        }
        const a = Math.atan2(p.y - hnd.y, p.x - hnd.x);
        let da = a - p.angle;
        da -= Math.PI * 2 * Math.round(da / (Math.PI * 2));
        p.angle = a;
        if (d > p.len * 0.7) {
          p.wind += da / (Math.PI * 2);
          if (p.wind > p.hi) {
            loops += (p.wind - p.hi) / 2;
            p.hi = p.wind;
            p.lo = p.hi - 1;
          } else if (p.wind < p.lo) {
            loops += (p.lo - p.wind) / 2;
            p.lo = p.wind;
            p.hi = p.lo + 1;
          }
        }
      }
      // The two balls knock rather than pass through each other when sharing a hand.
      const [a, b] = pois;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d < 0.14 && d > 1e-6) {
        const push = (0.14 - d) / 2;
        a.x -= (dx / d) * push;
        a.y -= (dy / d) * push;
        b.x += (dx / d) * push;
        b.y += (dy / d) * push;
      }
    }

    return {
      object: root,
      radius: 0.9,
      energy: () => energy,
      glow: () => 0.5 + 0.4 * energy,
      update(dt) {
        acc += Math.min(dt, 0.1);
        while (acc >= STEP) {
          acc -= STEP;
          step(STEP);
        }
        if (loops > 0.05) {
          ctx.addSpins(loops);
          loops = 0;
        }
        let speed = 0;
        for (let k = 0; k < 2; k++) {
          const p = pois[k];
          const v = Math.hypot(p.x - p.px, p.y - p.py) / STEP;
          speed = Math.max(speed, v);
          balls[k].position.set(p.x, p.y, 0.02);
          const flick = 1 + 0.12 * Math.sin(performance.now() / 45 + k * 2) + 0.08 * Math.sin(performance.now() / 23 + k);
          flames[k].core.position.set(p.x, p.y + 0.02, 0.05);
          flames[k].core.scale.set(0.2 * flick, 0.24 * flick, 1);
          flames[k].halo.position.set(p.x, p.y + 0.05, 0.04);
          flames[k].halo.scale.set(0.42 * flick, 0.5 * flick, 1);
          balls[k].rotation.z += v * dt * 3;
          trails[k].push(p.x, p.y, 0.01);
          trails[k].update(dt);
          // Embers shed more the faster it flies; a few always, like a lit wick.
          const rate = 18 + v * 40;
          if (Math.random() < rate * dt) {
            embers.emit({
              x: p.x + (Math.random() - 0.5) * 0.06,
              y: p.y + (Math.random() - 0.5) * 0.06,
              z: 0.03,
              vx: -(p.x - p.px) / STEP * 0.15 + (Math.random() - 0.5) * 0.4,
              vy: -(p.y - p.py) / STEP * 0.15 + Math.random() * 0.4,
              life: 0.4 + Math.random() * 0.7,
              color: emberCol,
            });
          }
          // A roar as each ball whips past.
          whoosh[k] += v * dt;
          if (whoosh[k] > 2.2) {
            whoosh[k] = 0;
            ctx.sound.noiseHit({ level: 0.05 + 0.15 * smoothstep(1, 8, v), freq: 380 + v * 30, q: 0.7, decay: 0.22, name: 'whoosh' + k, gap: 0.1 });
          }
        }
        embers.update(dt);
        energy += (smoothstep(0.5, 6, speed) - energy) * Math.min(1, dt * 4);
        wickMat.emissiveIntensity = 0.6 + 0.15 * Math.sin(performance.now() / 70) + 0.3 * energy;
        for (let k = 0; k < 2; k++) {
          const hnd = hands[pois[k].hand];
          chainPos.set([hnd.x, hnd.y, 0.015, pois[k].x, pois[k].y, 0.015], k * 6);
        }
        chainGeo.attributes.position.needsUpdate = true;
        chains.computeLineDistances();
        handles[0].position.set(hands[0].x, hands[0].y, 0.02);
        handles[1].position.set(hands[1].x, hands[1].y, 0.02);
        handles[1].visible = pois[1].hand === 1;
      },
      pointerDown(p: FidgetPointer) {
        if (fingers.length >= 2) return false;
        const nearAny = Math.hypot(p.x - hands[0].x, p.y - hands[0].y) < 0.35 || pois.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 0.25) || Math.hypot(p.x, p.y) < 0.9;
        if (!nearAny) return false;
        if (fingers.length === 0) {
          fingers.push({ id: p.id, hand: 0 });
          handTarget[0].set(p.x, p.y);
          lastPt[0] = { x: p.x, y: p.y, t: p.time };
          dirAge[0] = 1;
          // One hand holds both until a second finger arrives.
          pois[0].hand = pois[1].hand = 0;
        } else {
          fingers.push({ id: p.id, hand: 1 });
          lastPt[1] = { x: p.x, y: p.y, t: p.time };
          dirAge[1] = 1;
          hands[1].set(p.x, p.y);
          handTarget[1].set(p.x, p.y);
          pois[1].hand = 1;
        }
        return true;
      },
      pointerMove(p) {
        const f = fingers.find((q) => q.id === p.id);
        if (!f) return;
        handTarget[f.hand].set(p.x, p.y);
        // How fast the finger is circling: the turning rate of its direction of travel, sampled
        // every ~2 cm of path so it holds up whatever the event or frame rate.
        const k = f.hand;
        const mx = p.x - lastPt[k].x;
        const my = p.y - lastPt[k].y;
        if (mx * mx + my * my < 0.02 * 0.02) return;
        const dir = Math.atan2(my, mx);
        const dt = Math.max(1e-3, p.time - lastPt[k].t);
        if (dirAge[k] < 0.25) {
          let dd = dir - lastDir[k];
          dd -= Math.PI * 2 * Math.round(dd / (Math.PI * 2));
          // A reversal (shaking back and forth) is not a circle.
          const sample = Math.abs(dd) > 2 ? 0 : THREE.MathUtils.clamp(dd / dt, -25, 25);
          handSpin[k] += (sample - handSpin[k]) * (1 - Math.exp(-dt / 0.15));
        }
        lastDir[k] = dir;
        dirAge[k] = 0;
        lastPt[k].x = p.x;
        lastPt[k].y = p.y;
        lastPt[k].t = p.time;
      },
      pointerUp(p) {
        const f = fingers.find((q) => q.id === p.id);
        if (!f) return;
        fingers = fingers.filter((q) => q.id !== p.id);
        if (f.hand === 1 || fingers.length === 0) {
          // The second poi goes back to the first hand (or both drift home).
          if (f.hand === 1) {
            pois[1].hand = 0;
          }
        }
        if (fingers.length === 0) {
          handTarget[0].copy(REST);
          handTarget[1].copy(REST);
        } else if (fingers[0].hand === 1) {
          // The remaining finger becomes the main hand.
          hands[0].copy(hands[1]);
          handVel[0].copy(handVel[1]);
          handSpin[0] = handSpin[1];
          handDrive[0] = handDrive[1];
          lastDir[0] = lastDir[1];
          dirAge[0] = dirAge[1];
          lastPt[0] = { ...lastPt[1] };
          handTarget[0].copy(handTarget[1]);
          fingers[0].hand = 0;
          pois[0].hand = pois[1].hand = 0;
        }
      },
    };
  },
};
