import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { ParticleSystem } from '../core/particles';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

/** Globe geometry, in the globe's own frame (y up). */
const C = new THREE.Vector3(0, 0.12, 0);
const R_GLASS = 0.72;
const R_IN = 0.69;
const FLOOR = -0.44;
const STEP = 1 / 240;
/** How far the globe can be dragged from its spot. */
const REACH = 0.55;
/** Downward pull and how tightly flakes follow the water: settling speed is GRAVITY / COUPLE. */
const GRAVITY = 0.62;
const COUPLE = 4.2;
const MAX_EDDIES = 10;
/** A direction reversal at this globe speed (units/s) counts as a full half shake. */
const SHAKE_SPEED = 2.4;

interface Eddy {
  c: THREE.Vector3;
  axis: THREE.Vector3;
  s: number;
  r: number;
}

const GLITTER = ['#e9b44c', '#f3d58a', '#c9cfdd', '#f08cb8', '#5fd3cb', '#a98ef0'].map((c) => new THREE.Color(c));

/**
 * A snow globe full of glitter. Drag it to shake (the harder, the more it swirls), or tap the
 * glass for a little swirl. Flakes tumble and flash as they drift back down around a small
 * faceted tree. Each strong back-and-forth shake counts, so 1 big shake = 1 spin.
 */
export const glitterGlobe: FidgetDefinition = {
  id: 'glitter-globe',
  name: 'Glitter Globe',
  position: place('touch', 3),
  unlock: mainUnlock('jelly', 3),
  palette: { bgTop: '#eceaf3', bgBottom: '#cdd1e6', ink: '#434a66' },

  create(ctx) {
    const root = new THREE.Group();
    const globe = new THREE.Group();
    root.add(globe);

    // Base: a glossy ceramic plinth with a gold band.
    const baseProfile = [
      [0, -0.86],
      [0.66, -0.86],
      [0.7, -0.83],
      [0.69, -0.78],
      [0.6, -0.62],
      [0.57, -0.5],
      [0.58, -0.47],
      [0.52, -0.43],
      [0, -0.43],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const base = new THREE.Mesh(
      new THREE.LatheGeometry(baseProfile, 96),
      new THREE.MeshPhysicalMaterial({ color: '#f0c4c8', roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.15, envMap: ctx.envMap, envMapIntensity: 0.7 }),
    );
    base.castShadow = base.receiveShadow = true;
    globe.add(base);
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.645, 0.018, 12, 96).rotateX(Math.PI / 2).translate(0, -0.7, 0),
      new THREE.MeshStandardMaterial({ color: '#e8c27a', metalness: 1, roughness: 0.25, envMap: ctx.envMap }),
    );
    globe.add(band);

    // Snowy ground inside, and a little faceted tree.
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(Math.sqrt(R_IN * R_IN - (FLOOR - C.y) ** 2), 64).rotateX(-Math.PI / 2).translate(0, FLOOR, 0),
      new THREE.MeshStandardMaterial({ color: '#f4f2f8', roughness: 0.9 }),
    );
    ground.receiveShadow = true;
    globe.add(ground);
    const treeMat = new THREE.MeshStandardMaterial({ color: '#7fc9ae', roughness: 0.55, flatShading: true });
    const tiers: [number, number, number][] = [
      [0.21, 0.3, FLOOR + 0.26],
      [0.16, 0.26, FLOOR + 0.43],
      [0.1, 0.22, FLOOR + 0.58],
    ];
    for (const [r, h, y] of tiers) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(r, h, 7), treeMat);
      cone.position.y = y;
      cone.castShadow = true;
      globe.add(cone);
    }
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.14, 8), new THREE.MeshStandardMaterial({ color: '#b08a6e', roughness: 0.7 }));
    trunk.position.y = FLOOR + 0.07;
    globe.add(trunk);
    const star = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.045),
      new THREE.MeshStandardMaterial({ color: '#f5cf6e', metalness: 1, roughness: 0.2, envMap: ctx.envMap, emissive: '#f5cf6e', emissiveIntensity: 0.4 }),
    );
    star.position.y = FLOOR + 0.72;
    globe.add(star);

    // Glitter.
    const glitter = new ParticleSystem(760, { size: 0.04, softness: 0.1, shrink: 0, glint: 2.6 });
    glitter.points.renderOrder = 1;
    globe.add(glitter.points);
    const n = glitter.max;
    const couple = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // Start settled in a soft heap on the ground.
      const a = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(Math.random()) * 0.42;
      glitter.emit({
        x: Math.cos(a) * rr,
        y: FLOOR + 0.004,
        z: Math.sin(a) * rr,
        life: 1e9,
        size: 0.026 + Math.random() * 0.024,
        color: GLITTER[i % GLITTER.length],
        spin: 2 + Math.random() * 7,
      });
      // Bigger flakes sink a little faster.
      couple[i] = COUPLE * (0.75 + Math.random() * 0.5);
    }

    // Glass: mostly clear; reflections are added on top and the rim darkens a little.
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: '#1b2030',
      roughness: 0.03,
      clearcoat: 1,
      envMap: ctx.envMap,
      envMapIntensity: 1.5,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    glassMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          float facing = abs(dot(normalize(normal), normalize(vViewPosition)));
          float rim = 1.0 - facing;
          float edge = rim * rim * rim;
          diffuseColor.a = 0.03 + 0.4 * edge;
          // Reflections only near the silhouette (fresnel); keep the light's direct highlight.
          outgoingLight = outgoingLight * (0.05 + 0.95 * edge) + reflectedLight.directSpecular * 0.9;
          outgoingLight += vec3(0.75, 0.82, 0.95) * pow(rim, 4.0) * 0.2;
        }
        #include <opaque_fragment>`,
      );
    };
    glassMat.customProgramCacheKey = () => 'glitter-glass';
    const glass = new THREE.Mesh(new THREE.SphereGeometry(R_GLASS, 64, 48), glassMat);
    glass.position.copy(C);
    glass.renderOrder = 3;
    globe.add(glass);

    // The water: a uniform drift (sloshing as the globe moves) that breaks up into eddies.
    const drift = new THREE.Vector3();
    const eddies: Eddy[] = [];
    let curlBudget = 0;
    const tmp = new THREE.Vector3();
    const tmp2 = new THREE.Vector3();

    function addEddy(c: THREE.Vector3, axis: THREE.Vector3, s: number, r: number) {
      if (eddies.length >= MAX_EDDIES) {
        let weakest = 0;
        for (let i = 1; i < eddies.length; i++) if (Math.abs(eddies[i].s) < Math.abs(eddies[weakest].s)) weakest = i;
        eddies.splice(weakest, 1);
      }
      eddies.push({ c: c.clone(), axis: axis.clone().normalize(), s, r });
    }

    function randomInside(radius: number, out: THREE.Vector3) {
      do out.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1);
      while (out.lengthSq() > 1);
      return out.multiplyScalar(radius).add(C);
    }

    const pos = glitter.pos;
    const vel = glitter.vel;
    glitter.onStep = (i, h) => {
      const k = i * 3;
      const px = pos[k];
      const py = pos[k + 1];
      const pz = pos[k + 2];
      // Water velocity here.
      // The bulk slosh carries flakes only partly; mostly it turns into eddies.
      let ux = drift.x * 0.45;
      let uy = drift.y * 0.45;
      let uz = drift.z * 0.45;
      for (const e of eddies) {
        const dx = px - e.c.x;
        const dy = py - e.c.y;
        const dz = pz - e.c.z;
        const f = e.s * Math.exp(-(dx * dx + dy * dy + dz * dz) / (e.r * e.r));
        if (Math.abs(f) < 1e-3) continue;
        const a = e.axis;
        ux += f * (a.y * dz - a.z * dy);
        uy += f * (a.z * dx - a.x * dz);
        uz += f * (a.x * dy - a.y * dx);
      }
      const t = Math.min(1, couple[i] * h);
      vel[k] += (ux - vel[k]) * t;
      vel[k + 1] += (uy - vel[k + 1]) * t - GRAVITY * h;
      vel[k + 2] += (uz - vel[k + 2]) * t;
      // Resting on the ground: friction, and stay put unless the water lifts it.
      if (py <= FLOOR + 0.004) {
        pos[k + 1] = FLOOR + 0.004;
        if (vel[k + 1] < 0) vel[k + 1] = 0;
        const fr = Math.max(0, 1 - 8 * h);
        vel[k] *= fr;
        vel[k + 2] *= fr;
      }
      // Inside the glass.
      const dx = px - C.x;
      const dy = py - C.y;
      const dz = pz - C.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > R_IN) {
        const s = R_IN / d;
        pos[k] = C.x + dx * s;
        pos[k + 1] = C.y + dy * s;
        pos[k + 2] = C.z + dz * s;
        const vn = (vel[k] * dx + vel[k + 1] * dy + vel[k + 2] * dz) / d;
        if (vn > 0) {
          vel[k] -= (vn * dx) / d;
          vel[k + 1] -= (vn * dy) / d;
          vel[k + 2] -= (vn * dz) / d;
        }
      }
    };

    // The globe itself: springs to the finger while held, wobbles home when let go.
    const off = new THREE.Vector2();
    const gv = new THREE.Vector2();
    const target = new THREE.Vector2();
    const lastDir = new THREE.Vector2(1, 0);
    let lean = 0;
    let leanV = 0;
    let hold: { id: number; dx: number; dy: number; t0: number; x0: number; y0: number; moved: number } | null = null;
    let acc = 0;
    let swish = 0;
    let energy = 0;

    function stepGlobe(h: number) {
      const k = hold ? 520 : 95;
      const c = 2 * Math.sqrt(k) * (hold ? 0.85 : 0.22);
      const ax = k * (target.x - off.x) - c * gv.x;
      const ay = k * (target.y - off.y) - c * gv.y;
      gv.x += ax * h;
      gv.y += ay * h;
      off.x += gv.x * h;
      off.y += gv.y * h;
      // The water lags the glass: in the globe's frame it slides the other way.
      drift.x -= ax * h * 0.85;
      drift.y -= ay * h * 0.85;
      // A little lean in the direction of motion.
      const leanTarget = THREE.MathUtils.clamp(-gv.x * 0.07, -0.28, 0.28);
      leanV += (90 * (leanTarget - lean) - 9 * leanV) * h;
      lean += leanV * h;
    }

    function stepWater(h: number) {
      // The drift hits the glass and curls into eddies.
      const dm = drift.length();
      curlBudget += dm * h * 2.2;
      while (curlBudget > 0.22) {
        curlBudget -= 0.22;
        const c = randomInside(0.42, tmp);
        tmp2.subVectors(c, C);
        const axis = tmp2.cross(drift).normalize();
        axis.x += (Math.random() - 0.5) * 0.8;
        axis.y += (Math.random() - 0.5) * 0.8;
        axis.z += (Math.random() - 0.5) * 0.8;
        if (axis.lengthSq() < 1e-4) axis.set(0, 0, 1);
        addEddy(c, axis, (2.5 + 4.5 * Math.min(1, dm / 1.5)) * (Math.random() < 0.5 ? 1 : -1), 0.28 + Math.random() * 0.18);
      }
      drift.multiplyScalar(Math.exp(-h / 0.35));
      const fade = Math.exp(-h / 2.4);
      for (let i = eddies.length - 1; i >= 0; i--) {
        eddies[i].s *= fade;
        if (Math.abs(eddies[i].s) < 0.05) eddies.splice(i, 1);
      }
    }

    function countShake() {
      const sp = gv.length();
      if (sp < SHAKE_SPEED * 0.45) return;
      if (gv.dot(lastDir) < -0.3 * sp) {
        // A reversal: half of one back-and-forth shake.
        const amount = Math.min(1.2, sp / SHAKE_SPEED);
        ctx.addSpins(0.5 * amount);
        ctx.sound.noiseHit({ level: 0.06 + 0.16 * amount, freq: 5200, q: 0.6, decay: 0.22, type: 'highpass', name: 'glitter', gap: 0.08 });
        ctx.sound.noiseHit({ level: 0.05 + 0.12 * amount, freq: 380, q: 1.2, decay: 0.3, name: 'slosh', gap: 0.08 });
        ctx.haptic(6);
      }
      lastDir.copy(gv).divideScalar(sp);
    }

    // A gentle swirl so the first look has glitter in the air.
    addEddy(new THREE.Vector3(0.1, FLOOR + 0.15, 0), new THREE.Vector3(0.2, 0.1, 1), 6, 0.45);
    addEddy(new THREE.Vector3(-0.15, FLOOR + 0.2, 0.1), new THREE.Vector3(-0.3, 0.2, -1), 5, 0.4);
    for (let t = 0; t < 2.2; t += 1 / 60) {
      for (let s = 0; s < 4; s++) stepWater(STEP);
      glitter.update(1 / 60);
    }

    return {
      object: root,
      radius: 0.95,
      energy: () => energy,
      glow: () => 0.3 + 0.4 * energy,
      update(dt) {
        acc += Math.min(dt, 0.1);
        while (acc >= STEP) {
          acc -= STEP;
          stepGlobe(STEP);
          stepWater(STEP);
          countShake();
        }
        globe.position.set(off.x, off.y, 0);
        globe.rotation.z = lean;
        glitter.update(dt);
        // Energy: how much glitter is moving.
        let sum = 0;
        let cnt = 0;
        for (let i = 0; i < glitter.count; i += 6) {
          const k = i * 3;
          sum += Math.hypot(vel[k], vel[k + 1], vel[k + 2]);
          cnt++;
        }
        const mean = cnt ? sum / cnt : 0;
        energy += (smoothstep(0.08, 0.6, mean) - energy) * Math.min(1, dt * 3);
        star.rotation.y += dt * (0.3 + energy * 3);
        // Faint sparkle sound while it swirls.
        swish += dt * energy * 9;
        if (swish > 1) {
          swish = 0;
          ctx.sound.ring({ level: 0.03 + 0.05 * energy, freq: 5200 + Math.random() * 3000, decay: 0.12, name: 'sparkle', gap: 0.04 });
        }
      },
      pointerDown(p: FidgetPointer) {
        if (hold) return false;
        const lx = p.x - off.x;
        const ly = p.y - off.y;
        const inGlass = Math.hypot(lx - C.x, ly - C.y) < R_GLASS + 0.05;
        const inBase = Math.abs(lx) < 0.72 && ly < -0.4 && ly > -0.9;
        if (!inGlass && !inBase) return false;
        hold = { id: p.id, dx: p.x - off.x, dy: p.y - off.y, t0: p.time, x0: p.x, y0: p.y, moved: 0 };
        target.copy(off);
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id) return;
        hold.moved = Math.max(hold.moved, Math.hypot(p.x - hold.x0, p.y - hold.y0));
        target.set(p.x - hold.dx, p.y - hold.dy);
        // Soft limit: the further out, the more it resists.
        const d = target.length();
        if (d > 0) target.multiplyScalar((REACH * Math.tanh(d / REACH)) / d);
      },
      pointerUp(p) {
        if (!hold || hold.id !== p.id) return;
        if (hold.moved < 0.05 && p.time - hold.t0 < 0.3) {
          // A tap on the glass: tink, a small swirl where you tapped, and a nudge.
          const lx = hold.x0 - off.x;
          const ly = hold.y0 - off.y;
          const at = new THREE.Vector3(lx, ly, 0.2);
          at.sub(C).clampLength(0, 0.45).add(C);
          addEddy(at, new THREE.Vector3((Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6, 1), (Math.random() < 0.5 ? 1 : -1) * 4.5, 0.32);
          drift.x -= lx * 0.5;
          drift.y -= ly * 0.5;
          gv.x -= lx * 0.7;
          gv.y -= ly * 0.7;
          ctx.sound.ring({ level: 0.22, freq: 2350, decay: 0.5, overtone: 2.76, name: 'tink', gap: 0.05 });
          ctx.addSpins(0.1);
          ctx.haptic(5);
        }
        hold = null;
        target.set(0, 0);
      },
    };
  },
};
