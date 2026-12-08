import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { radialTexture } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const TAU = Math.PI * 2;
const STEP = 1 / 240;
/** Dish height: z = BOWL * r^2. */
const BOWL = 0.13;
const DISH_R = 1.04;
/** Below this spin (rad/s) the top can't stay up. */
const FALL = 9;
/** Rim of the top body: radius and height above the tip (for resting on its side). */
const RIM_R = 0.4;
const RIM_H = 0.27;
const ROTATIONS_PER_SPIN = 5;

/**
 * The top's motion apart from its spin: where its tip is in the dish and how it leans.
 * Lean is a 2D vector (direction and angle of the axis). Precession turns it, faster as the
 * spin slows; a fast top "sleeps" upright, a slow one leans out, wobbles and falls.
 */
export class TopMotion {
  x = 0.15;
  y = -0.1;
  vx = 0;
  vy = 0;
  lx = 0.9;
  ly = 0.6;
  /** Precession phase advanced this frame, for wobble sounds. */
  phase = 0;
  /** Fingers are holding it upright (to twist it). */
  held = false;
  private acc = 0;

  get lean() {
    return Math.hypot(this.lx, this.ly);
  }

  fallen(spin: number) {
    return Math.abs(spin) < FALL;
  }

  update(dt: number, spin: number) {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.substep(STEP, spin);
    }
  }

  nudge(fx: number, fy: number) {
    this.vx += fx;
    this.vy += fy;
    this.lx += fx * 0.35;
    this.ly += fy * 0.35;
  }

  private substep(h: number, spin: number) {
    const s = Math.abs(spin);
    const dir = Math.sign(spin) || 1;
    const up = s >= FALL;
    let m = this.lean;
    // Precession: faster as the top slows; it stops once the top lies still.
    const wp = this.held ? 0 : dir * (up ? 34 / Math.max(s, 6) : 5.5 * smoothstep(0, 4, s));
    const c = Math.cos(wp * h);
    const sn = Math.sin(wp * h);
    const lx = this.lx * c - this.ly * sn;
    const ly = this.lx * sn + this.ly * c;
    this.phase += wp * h;
    // Lean: sleeps upright when fast, leans out as it slows, drops onto its side when it can't stand.
    const target = this.held ? 0.02 : up ? 0.025 + 0.55 * (1 - smoothstep(FALL, 50, s)) ** 2 : 1.22;
    const rate = this.held ? 9 : up ? (m > target ? 0.6 : 0.35) : 4;
    const nm = Math.max(1e-4, m + (target - m) * rate * h);
    const k = nm / Math.max(1e-4, Math.hypot(lx, ly));
    this.lx = lx * k;
    this.ly = ly * k;
    m = nm;
    // Tip: the dish pulls it to the middle; a leaning spinning tip rolls it sideways in circles.
    const ux = this.lx / m;
    const uy = this.ly / m;
    const roll = up ? 0.035 * m * Math.min(s, 60) : 0;
    let ax = -2.6 * this.x + roll * -uy * dir;
    let ay = -2.6 * this.y + roll * ux * dir;
    const fr = this.held ? 12 : up ? 1.6 : 6;
    ax -= fr * this.vx;
    ay -= fr * this.vy;
    this.vx += ax * h;
    this.vy += ay * h;
    this.x += this.vx * h;
    this.y += this.vy * h;
    // Keep it in the dish.
    const r = Math.hypot(this.x, this.y);
    const maxR = 0.55;
    if (r > maxR) {
      this.x *= maxR / r;
      this.y *= maxR / r;
      const vn = (this.vx * this.x + this.vy * this.y) / maxR;
      if (vn > 0) {
        this.vx -= (1.5 * vn * this.x) / maxR;
        this.vy -= (1.5 * vn * this.y) / maxR;
      }
    }
  }
}

/** Classic top silhouette, lathed; tip at the origin, axis along +z. Diamond knurl on the rim band. */
function topGeometry() {
  const prof: [number, number][] = [
    [0.0, 0.0],
    [0.018, 0.004],
    [0.03, 0.018],
    [0.05, 0.045],
    [0.2, 0.13],
    [0.34, 0.2],
    [RIM_R, 0.235],
    [RIM_R + 0.012, 0.255],
    [RIM_R + 0.012, RIM_H + 0.05],
    [RIM_R, RIM_H + 0.07],
    [0.3, 0.355],
    [0.13, 0.37],
    [0.06, 0.38],
    [0.045, 0.4],
    [0.045, 0.56],
    [0.06, 0.575],
    [0.06, 0.6],
    [0.04, 0.615],
    [0.0, 0.618],
  ];
  const g = new THREE.LatheGeometry(
    prof.map(([r, z]) => new THREE.Vector2(r, z)),
    240,
  );
  // Lathe runs around y; we want z up.
  g.rotateX(Math.PI / 2);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    if (z > 0.258 && z < RIM_H + 0.048) {
      const a = Math.atan2(y, x);
      const knurl = Math.abs(Math.sin(40 * a + 70 * z)) * Math.abs(Math.sin(40 * a - 70 * z));
      const r = Math.hypot(x, y) + 0.008 * knurl;
      p.setXY(i, Math.cos(a) * r, Math.sin(a) * r);
    }
  }
  g.computeVertexNormals();
  return g;
}

/**
 * A brass spinning top on a shallow dish. Twist or flick it to launch it; it sleeps upright,
 * wanders, then wobbles faster and faster as it winds down and drops onto its side, rattling
 * to a stop. Tap the dish to nudge it. 5 rotations of the top = 1 spin.
 */
export const gyroTop: FidgetDefinition = {
  id: 'gyro-top',
  name: 'Gyro Top',
  position: place('turn', 2),
  unlock: mainUnlock('dial', 2),
  palette: { bgTop: '#f0ece3', bgBottom: '#ddd4c2', ink: '#5b4a2d' },

  create(ctx) {
    const root = new THREE.Group();

    // Dish: a shallow glazed bowl.
    const dishProfile: THREE.Vector2[] = [];
    for (let i = 0; i <= 40; i++) {
      const r = (i / 40) * DISH_R;
      dishProfile.push(new THREE.Vector2(r, BOWL * r * r));
    }
    dishProfile.push(new THREE.Vector2(DISH_R + 0.03, BOWL * DISH_R * DISH_R + 0.02));
    dishProfile.push(new THREE.Vector2(DISH_R + 0.07, BOWL * DISH_R * DISH_R - 0.01));
    dishProfile.push(new THREE.Vector2(DISH_R + 0.06, -0.12));
    dishProfile.push(new THREE.Vector2(0, -0.12));
    const dishGeo = new THREE.LatheGeometry(dishProfile.reverse(), 128).rotateX(Math.PI / 2);
    dishGeo.computeVertexNormals();
    const dish = new THREE.Mesh(
      dishGeo,
      new THREE.MeshPhysicalMaterial({ color: '#f4efe6', roughness: 0.25, clearcoat: 0.9, clearcoatRoughness: 0.15, envMap: ctx.envMap, envMapIntensity: 0.6, side: THREE.DoubleSide }),
    );
    dish.position.z = -0.12;
    dish.receiveShadow = true;
    dish.castShadow = true;
    root.add(dish);

    const brass = new THREE.MeshPhysicalMaterial({
      color: '#d8ae60',
      metalness: 1,
      roughness: 0.3,
      anisotropy: 0.7,
      envMap: ctx.envMap,
      envMapIntensity: 1.1,
    });
    const topPos = new THREE.Group(); // tip position
    const leanG = new THREE.Group(); // lean about the tip
    const spinG = new THREE.Group(); // spin about the axis
    root.add(topPos);
    topPos.add(leanG);
    leanG.add(spinG);
    const body = new THREE.Mesh(topGeometry(), brass);
    body.castShadow = true;
    body.receiveShadow = true;
    spinG.add(body);
    // A tiny engraved dot so slow turns are visible.
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.025, 16), new THREE.MeshStandardMaterial({ color: '#5a3f17', roughness: 0.6 }));
    dot.position.set(0.22, 0, 0.3635);
    dot.rotation.y = -0.09;
    spinG.add(dot);
    // Circular hairline streaks that show up at speed.
    const streakTex = radialTexture(
      Array.from({ length: 24 }, (_, i) => [0.2 + (i / 24) * 0.8, `rgba(255,240,210,${i % 2 ? 0.0 : 0.7})`] as [number, string]).concat([[1, "rgba(255,240,210,0)"]]),
      512,
    );
    const streakMat = new THREE.MeshBasicMaterial({ map: streakTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const streaks = new THREE.Mesh(new THREE.CircleGeometry(RIM_R + 0.01, 64), streakMat);
    streaks.position.z = 0.372;
    leanG.add(streaks);

    const motion = new TopMotion();
    const rotor = new Rotor({
      friction: 1.3,
      drag: 0.018,
      grip: 700,
      slip: 0.6,
      maxSpeed: 140,
      deadRadius: 0.05,
      // Lying on its side it scrubs to a stop.
      torque: (_a, v) => (Math.abs(v) < FALL ? -Math.sign(v) * 7 : 0),
    });
    rotor.velocity = 0;
    const hum = ctx.sound.hum(240);

    let hold: { id: number; last: number; t: number; x: number; y: number; onTop: boolean } | null = null;
    let lastPhaseTick = 0;
    let wasUp = false;

    const tipZ = (x: number, y: number) => BOWL * (x * x + y * y) - 0.12;
    const center = () => {
      // Where the top's body is, roughly, on screen (the lean shifts it off the tip).
      const m = motion.lean;
      const k = Math.sin(m) * 0.3 / Math.max(m, 1e-4);
      return [motion.x + motion.lx * k, motion.y + motion.ly * k];
    };

    return {
      object: root,
      radius: 1.1,
      energy: () => smoothstep(0, 90, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) {
          ctx.addSpins(turns / ROTATIONS_PER_SPIN);
        }
        motion.update(dt, rotor.velocity);
        const m = motion.lean;
        // Lift the tip so a fallen top rests on its rim instead of sinking into the dish.
        const rimZ = RIM_H * Math.cos(m) - RIM_R * Math.sin(m);
        const lift = Math.max(0, -rimZ - 0.02);
        topPos.position.set(motion.x, motion.y, tipZ(motion.x, motion.y) + lift);
        const ax = new THREE.Vector3(-motion.ly, motion.lx, 0).normalize();
        leanG.quaternion.setFromAxisAngle(ax, m);
        spinG.rotation.z = rotor.angle;
        streakMat.opacity = 0.35 * smoothstep(25, 90, rotor.speed);

        // Wobble chatter: one soft tick per precession half-turn once it leans.
        const ph = Math.floor(motion.phase / Math.PI);
        if (ph !== lastPhaseTick) {
          lastPhaseTick = ph;
          const lvl = smoothstep(0.15, 1.1, m) * (motion.fallen(rotor.velocity) ? smoothstep(0, 4, rotor.speed) : 1);
          if (lvl > 0.05) ctx.sound.noiseHit({ level: 0.1 + 0.4 * lvl, freq: 2600 + Math.random() * 400, q: 4, decay: 0.03, name: 'top-chatter', gap: 0.02 });
        }
        const up = !motion.fallen(rotor.velocity);
        if (wasUp && !up) {
          ctx.sound.ring({ level: 0.4, freq: 1250, decay: 0.35, overtone: 2.76, name: 'top-fall' });
          ctx.haptic(12);
        }
        wasUp = up;
        hum.set(smoothstep(5, 100, rotor.speed) * 0.7, smoothstep(10, 140, rotor.speed));
      },
      pointerDown(p: FidgetPointer) {
        if (hold || Math.hypot(p.x, p.y) > DISH_R + 0.08) return false;
        const [cx, cy] = center();
        const onTop = Math.hypot(p.x - cx, p.y - cy) < RIM_R + 0.12;
        hold = { id: p.id, last: Math.atan2(p.y - cy, p.x - cx), t: p.time, x: p.x, y: p.y, onTop };
        if (onTop) {
          rotor.grabBy(p.id, p.time, 1);
          // Fingers set it upright to twist it, like picking up a real top.
          motion.held = true;
          hold.last = Math.atan2(p.y - motion.y, p.x - motion.x);
        }
        return true;
      },
      pointerMove(p) {
        if (!hold || p.id !== hold.id || !hold.onTop) return;
        // Twist around the top's middle: circles spin it, a swipe across the rim flicks it.
        const cx = motion.x;
        const cy = motion.y;
        const a = Math.atan2(p.y - cy, p.x - cx);
        let d = a - hold.last;
        d -= TAU * Math.round(d / TAU);
        hold.last = a;
        const lev = smoothstep(0.04, 0.2, Math.hypot(p.x - cx, p.y - cy));
        // A flick across the rim is worth more than the angle it covers: tops need a lot of spin.
        rotor.moveBy(p.id, d * lev * 3, p.time, lev);
      },
      pointerUp(p) {
        if (!hold || p.id !== hold.id) return;
        if (hold.onTop) {
          rotor.releaseBy(p.id, p.time);
          motion.held = false;
        }
        else if (p.time - hold.t < 0.3 && Math.hypot(p.x - hold.x, p.y - hold.y) < 0.08) {
          // Tap the dish: a nudge away from the tap.
          const dx = motion.x - p.x;
          const dy = motion.y - p.y;
          const d = Math.hypot(dx, dy) || 1;
          const k = 0.9 * smoothstep(1.4, 0.2, d);
          motion.nudge((dx / d) * k, (dy / d) * k);
          ctx.sound.noiseHit({ level: 0.3, freq: 1800, q: 2, decay: 0.05, name: 'dish' });
          ctx.haptic(6);
        }
        hold = null;
      },
    };
  },
};
