import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const TAU = Math.PI * 2;
const RL = 0.78; // loop radius
const RB = 0.088; // bead radius
const N = 21;
const D = (2 * RB) / RL; // angular diameter of a bead
const STEP = 1 / 480;

/** Which beads are jade (the rest are wood). */
const isJade = (i: number) => i % 4 === 0;

/**
 * The bead strand as 1D bodies on a circle: angles, velocities, hard contacts with restitution.
 * Exported so it can be tested in Node.
 */
export class BeadStrand {
  s = new Float64Array(N);
  v = new Float64Array(N);
  held = -1;
  target = 0;
  traveled = 0;
  /** Impacts this frame: [relative speed (units/s), bead index]. */
  hits: [number, number][] = [];
  private acc = 0;

  constructor() {
    // Bunched up at the top with the gap at the bottom.
    const start = Math.PI / 2 - ((N - 1) * D) / 2;
    for (let i = 0; i < N; i++) this.s[i] = start + i * D * 1.01;
  }

  update(dt: number) {
    this.hits.length = 0;
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.substep(STEP);
    }
  }

  private substep(h: number) {
    const { s, v } = this;
    for (let i = 0; i < N; i++) {
      if (i === this.held) {
        // The finger: a stiff, well-damped spring toward the pointer.
        const k = 1400;
        const c = 2 * Math.sqrt(k) * 0.85;
        v[i] += (k * (this.target - s[i]) - c * v[i]) * h;
      } else {
        // Cord friction: a little Coulomb plus a little viscous.
        const f = (0.9 + 0.55 * Math.abs(v[i])) * h;
        v[i] = Math.abs(v[i]) <= f ? 0 : v[i] - Math.sign(v[i]) * f;
      }
    }
    for (let i = 0; i < N; i++) {
      s[i] += v[i] * h;
      this.traveled += Math.abs(v[i] * h);
    }
    // Contacts, swept both ways so a push travels through a packed row in one step.
    for (let it = 0; it < 3; it++) {
      for (let i = 0; i < N; i++) this.contact(i, (i + 1) % N);
      for (let i = N - 1; i >= 0; i--) this.contact(i, (i + 1) % N);
    }
  }

  private contact(a: number, b: number) {
    const { s, v } = this;
    const wrapAdd = b === 0 ? TAU : 0;
    const gap = s[b] + wrapAdd - s[a] - D;
    if (gap >= 0) return;
    // The held bead is heavy, so pushing a row feels solid.
    const wa = a === this.held ? 0.08 : 1;
    const wb = b === this.held ? 0.08 : 1;
    const w = wa + wb;
    s[a] += (gap * wa) / w;
    s[b] -= (gap * wb) / w;
    const rel = v[a] - v[b];
    if (rel > 0) {
      const e = rel * RL > 0.4 ? 0.62 : 0; // soft touches just stick
      const j = ((1 + e) * rel) / w;
      v[a] -= j * wa;
      v[b] += j * wb;
      if (rel * RL > 0.15) this.hits.push([rel * RL, a]);
    }
  }
}

/** Wood grain for beads: rings around the bead's drill axis (x), with a little wobble. */
function woodMaterial(envMap: THREE.Texture) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    roughness: 0.5,
    clearcoat: 0.5,
    clearcoatRoughness: 0.35,
    envMap,
    envMapIntensity: 0.5,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWood;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWood = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWood;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float r = length(vWood.yz + vec2(0.03, -0.02)) * 70.0 + sin(vWood.x * 40.0 + vWood.y * 25.0) * 0.8;
          float ring = smoothstep(0.0, 0.5, abs(fract(r) - 0.5));
          diffuseColor.rgb *= mix(0.78, 1.04, ring);
        }`,
      );
  };
  mat.customProgramCacheKey = () => 'wood-bead';
  return mat;
}

/**
 * Prayer-bead strand: drag beads around a closed cord. They knock into each other and carry
 * momentum, so a flick sends a click running round the loop. One lap (on average) = 1 spin.
 */
export const beadLoop: FidgetDefinition = {
  id: 'bead-loop',
  name: 'Bead Loop',
  position: place('flow', 1),
  unlock: mainUnlock('classic', 1),
  palette: { bgTop: '#eef0e6', bgBottom: '#d6dcc8', ink: '#4c5a3e' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    root.add(tiltGroup);

    const cord = new THREE.Mesh(
      new THREE.TorusGeometry(RL, 0.011, 8, 160),
      new THREE.MeshStandardMaterial({ color: '#7a3b2e', roughness: 0.85 }),
    );
    cord.castShadow = true;
    tiltGroup.add(cord);

    const beadGeo = new THREE.SphereGeometry(RB, 32, 20);
    beadGeo.scale(0.94, 1, 1); // a touch flattened along the cord
    const jadeCount = Array.from({ length: N }, (_, i) => i).filter(isJade).length;
    const wood = new THREE.InstancedMesh(beadGeo, woodMaterial(ctx.envMap), N - jadeCount);
    const jade = new THREE.InstancedMesh(
      beadGeo,
      new THREE.MeshPhysicalMaterial({
        color: '#6fb595',
        roughness: 0.18,
        clearcoat: 1,
        clearcoatRoughness: 0.1,
        sheen: 0.6,
        sheenColor: new THREE.Color('#d9f5e6'),
        envMap: ctx.envMap,
        envMapIntensity: 0.9,
      }),
      jadeCount,
    );
    for (const m of [wood, jade]) {
      m.castShadow = true;
      m.receiveShadow = true;
      tiltGroup.add(m);
    }
    // Each wood bead gets its own tone.
    const woodTones = ['#b98055', '#a86f47', '#c28d61', '#9d6540'];
    let wi = 0;
    for (let i = 0; i < N; i++) if (!isJade(i)) wood.setColorAt(wi, new THREE.Color(woodTones[wi++ % woodTones.length]));

    const strand = new BeadStrand();
    const tilt = new Tilt(1.0, { hover: 0.1, press: 0.12, stiffness: 140, damping: 11 });
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const pos = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    // Beads tumble a little as they slide (drill holes are never perfectly snug).
    const roll = new Float64Array(N);
    const rollQ = new THREE.Quaternion();
    const xAxis = new THREE.Vector3(1, 0, 0);

    let hold: { id: number; last: number; unwrapped: number } | null = null;
    let lastTraveled = 0;
    let energy = 0;

    const draw = () => {
      let wj = 0;
      let jj = 0;
      for (let i = 0; i < N; i++) {
        const a = strand.s[i];
        pos.set(Math.cos(a) * RL, Math.sin(a) * RL, 0);
        q.setFromAxisAngle(zAxis, a + Math.PI / 2);
        rollQ.setFromAxisAngle(xAxis, roll[i]);
        q.multiply(rollQ);
        m4.compose(pos, q, one);
        if (isJade(i)) jade.setMatrixAt(jj++, m4);
        else wood.setMatrixAt(wj++, m4);
      }
      wood.instanceMatrix.needsUpdate = true;
      jade.instanceMatrix.needsUpdate = true;
    };
    draw();

    return {
      object: root,
      radius: 1.0,
      energy: () => energy,
      update(dt) {
        const before = strand.s.slice();
        strand.update(dt);
        for (let i = 0; i < N; i++) roll[i] += (strand.s[i] - before[i]) * 0.6;
        draw();

        // Clicks: wood knocks low, jade rings a little higher.
        const hits = strand.hits.sort((a, b) => b[0] - a[0]).slice(0, 2);
        for (const [speed, i] of hits) {
          const lvl = smoothstep(0.15, 2.5, speed);
          if (isJade(i) || isJade((i + 1) % N)) {
            ctx.sound.ring({ level: 0.25 + lvl * 0.6, freq: 2300 + Math.random() * 200, decay: 0.06, overtone: 2.7, name: 'jade', gap: 0.02 });
          } else {
            ctx.sound.noiseHit({ level: 0.3 + lvl * 0.6, freq: 1050 + Math.random() * 150, q: 3.5, decay: 0.03, name: 'wood', gap: 0.018 });
          }
          if (lvl > 0.2) tilt.kick(0, 0.08 * lvl);
        }

        const laps = Math.floor(strand.traveled / (TAU * N)) - Math.floor(lastTraveled / (TAU * N));
        lastTraveled = strand.traveled;
        if (laps > 0) ctx.addSpins(laps);

        let ke = 0;
        for (let i = 0; i < N; i++) ke += Math.abs(strand.v[i]);
        energy += (smoothstep(0, 40, ke) - energy) * Math.min(1, dt * 5);
        tilt.update(dt);
        tilt.apply(tiltGroup);
      },
      pointerDown(p: FidgetPointer) {
        if (hold) return false;
        const r = Math.hypot(p.x, p.y);
        if (r < RL - 0.38 || r > RL + 0.38) return false;
        const a = Math.atan2(p.y, p.x);
        // Nearest bead by arc distance.
        let best = -1;
        let bestD = Infinity;
        for (let i = 0; i < N; i++) {
          const d = Math.abs(Math.atan2(Math.sin(a - strand.s[i]), Math.cos(a - strand.s[i])));
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        if (bestD * RL > 0.3) return false;
        const sb = strand.s[best];
        const unwrapped = sb + Math.atan2(Math.sin(a - sb), Math.cos(a - sb));
        hold = { id: p.id, last: a, unwrapped };
        strand.held = best;
        strand.target = unwrapped;
        tilt.press(p);
        ctx.haptic(4);
        return true;
      },
      pointerMove(p) {
        if (!hold || p.id !== hold.id) return;
        const a = Math.atan2(p.y, p.x);
        let d = a - hold.last;
        d -= TAU * Math.round(d / TAU);
        hold.last = a;
        // Near the center the angle gets twitchy; damp it there.
        hold.unwrapped += d * smoothstep(0.1, 0.35, Math.hypot(p.x, p.y));
        strand.target = hold.unwrapped;
        tilt.press(p);
      },
      pointerUp(p) {
        if (!hold || p.id !== hold.id) return;
        hold = null;
        strand.held = -1;
        tilt.press(null);
      },
      hover(p) {
        tilt.hover(p);
      },
    };
  },
};
