/**
 * Position-based particles: the engine under the spring mesh (soft, squishy things) and
 * linked bodies (chains, chainmail, articulated creatures).
 *
 * Particles carry position and the previous position (Verlet), constraints are solved
 * XPBD-style with compliance so stiffness doesn't depend on the step, and everything runs
 * in fixed substeps so the feel is the same at 30 fps and 144 fps.
 *
 * - Distance constraints with a [min, max] band: rigid rods (min = max), ropes and
 *   chain slack (min < max), or soft springs (compliance > 0).
 * - Bending limits are distance constraints between every other particle with only a minimum.
 * - Self-collision between particle spheres through a spatial hash.
 * - Grabs: a finger is a stiff spring pulling a particle toward a target point.
 * - Sleep: when everything is still and nothing is held, `step` costs almost nothing.
 *
 * Pure TypeScript, no three.js, so it can be tested in Node.
 */

export interface DistanceConstraint {
  a: number;
  b: number;
  min: number;
  max: number;
  /** Inverse stiffness. 0 = rigid. Around 1e-4..1e-2 for springy. */
  compliance: number;
  /** Lagrange multiplier accumulator (internal). */
  lambda: number;
}

export interface Grab {
  index: number;
  x: number;
  y: number;
  z: number;
  /** Inverse stiffness of the finger spring. */
  compliance: number;
  /** Target velocity, smoothed over frames, so a release can fling. */
  vx: number;
  vy: number;
  vz: number;
  lx: number;
  ly: number;
  lz: number;
}

export interface ParticleOptions {
  /** Fixed substep length in seconds. */
  step?: number;
  /** Constraint iterations per substep. */
  iterations?: number;
  gravity?: [number, number, number];
  /** Velocity damping, 1/s. */
  damping?: number;
  /** A floor plane at this z; particles rest on it with friction. */
  floor?: number | null;
  /** Floor friction 0..1 (fraction of sliding removed per substep at full contact, scaled by step). */
  friction?: number;
  /** Soft circular fence in xy keeping the fidget inside its slot. */
  fence?: { radius: number; stiffness: number } | null;
  /** Particle-vs-particle collisions. */
  collide?: boolean;
  /** Skip collisions between particles of the same group whose indices are this close. */
  skipNeighbors?: number;
}

export class Particles {
  readonly n: number;
  pos: Float64Array;
  prev: Float64Array;
  /** Inverse mass; 0 pins a particle in place. */
  inv: Float64Array;
  radius: Float64Array;
  group: Int32Array;
  constraints: DistanceConstraint[] = [];
  grabs = new Map<number, Grab>();
  o: Required<ParticleOptions>;
  asleep = false;
  /** Sum of the largest correction impulses seen this frame (for sounds). */
  impact = 0;
  /** Biggest single collision speed this frame, m/s-ish. */
  hardestHit = 0;

  private acc = 0;
  private still = 0;
  // Spatial hash.
  private cellStart: Int32Array;
  private cellEntries: Int32Array;
  private tableSize: number;

  constructor(n: number, opts: ParticleOptions = {}) {
    this.n = n;
    this.pos = new Float64Array(n * 3);
    this.prev = new Float64Array(n * 3);
    this.inv = new Float64Array(n).fill(1);
    this.radius = new Float64Array(n).fill(0.05);
    this.group = new Int32Array(n);
    this.o = {
      step: 1 / 240,
      iterations: 2,
      gravity: [0, 0, 0],
      damping: 0.5,
      floor: null,
      friction: 0.6,
      fence: null,
      collide: false,
      skipNeighbors: 0,
      ...opts,
    };
    this.tableSize = Math.max(64, n * 2);
    this.cellStart = new Int32Array(this.tableSize + 1);
    this.cellEntries = new Int32Array(n);
  }

  set(i: number, x: number, y: number, z: number) {
    const k = i * 3;
    this.pos[k] = this.prev[k] = x;
    this.pos[k + 1] = this.prev[k + 1] = y;
    this.pos[k + 2] = this.prev[k + 2] = z;
  }

  /** Add a distance constraint; rest length defaults to the current distance. */
  link(a: number, b: number, o: { min?: number; max?: number; rest?: number; compliance?: number } = {}) {
    const rest = o.rest ?? this.dist(a, b);
    const c: DistanceConstraint = {
      a,
      b,
      min: o.min ?? rest,
      max: o.max ?? rest,
      compliance: o.compliance ?? 0,
      lambda: 0,
    };
    this.constraints.push(c);
    return c;
  }

  dist(a: number, b: number) {
    const p = this.pos;
    return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
  }

  grab(index: number, x: number, y: number, z: number, compliance = 1e-6) {
    this.grabs.set(index, { index, x, y, z, compliance, vx: 0, vy: 0, vz: 0, lx: x, ly: y, lz: z });
    this.wake();
  }

  /** How fast the finger holding `index` is moving (units/s), or zeros. */
  grabVelocity(index: number): [number, number, number] {
    const g = this.grabs.get(index);
    return g ? [g.vx, g.vy, g.vz] : [0, 0, 0];
  }

  moveGrab(index: number, x: number, y: number, z: number) {
    const g = this.grabs.get(index);
    if (!g) return;
    g.x = x;
    g.y = y;
    g.z = z;
    this.wake();
  }

  /** Let go; the particle keeps the finger's velocity, so a release can fling. */
  release(index: number) {
    const g = this.grabs.get(index);
    if (!g) return;
    this.grabs.delete(index);
    this.setVelocity(index, g.vx, g.vy, g.vz);
  }

  wake() {
    this.asleep = false;
    this.still = 0;
  }

  /** Velocity of particle i (units/s), from the last substep. */
  velocity(i: number): [number, number, number] {
    const k = i * 3;
    const h = this.o.step;
    return [(this.pos[k] - this.prev[k]) / h, (this.pos[k + 1] - this.prev[k + 1]) / h, (this.pos[k + 2] - this.prev[k + 2]) / h];
  }

  /** Give particle i a velocity (units/s). */
  setVelocity(i: number, vx: number, vy: number, vz: number) {
    const k = i * 3;
    const h = this.o.step;
    this.prev[k] = this.pos[k] - vx * h;
    this.prev[k + 1] = this.pos[k + 1] - vy * h;
    this.prev[k + 2] = this.pos[k + 2] - vz * h;
    this.wake();
  }

  /**
   * Advance by a frame's dt. Returns the number of substeps taken.
   * `onSubstep` runs before each substep's solve (apply custom forces there).
   */
  update(dt: number, onSubstep?: (h: number) => void) {
    this.impact = 0;
    this.hardestHit = 0;
    if (this.asleep) {
      this.acc = 0;
      return 0;
    }
    const h = this.o.step;
    // Track how fast each finger moves, smoothed over a few frames.
    if (dt > 0)
      for (const g of this.grabs.values()) {
        const k = Math.min(1, dt / 0.035);
        g.vx += ((g.x - g.lx) / dt - g.vx) * k;
        g.vy += ((g.y - g.ly) / dt - g.vy) * k;
        g.vz += ((g.z - g.lz) / dt - g.vz) * k;
        g.lx = g.x;
        g.ly = g.y;
        g.lz = g.z;
      }
    this.acc += Math.min(dt, 0.1);
    let steps = 0;
    while (this.acc >= h) {
      this.acc -= h;
      onSubstep?.(h);
      this.substep(h);
      steps++;
    }
    // Sleep after a moment of stillness with nothing held.
    if (steps > 0 && this.grabs.size === 0) {
      let maxV2 = 0;
      for (let i = 0; i < this.n * 3; i++) {
        const d = this.pos[i] - this.prev[i];
        maxV2 = Math.max(maxV2, d * d);
      }
      const v = Math.sqrt(maxV2) / h;
      this.still = v < 0.004 ? this.still + steps * h : 0;
      if (this.still > 0.6) this.asleep = true;
    }
    return steps;
  }

  private substep(h: number) {
    const { pos, prev, inv, n } = this;
    const o = this.o;
    const [gx, gy, gz] = o.gravity;
    const damp = Math.exp(-o.damping * h);
    // Integrate.
    for (let i = 0; i < n; i++) {
      if (inv[i] === 0) continue;
      const k = i * 3;
      const vx = (pos[k] - prev[k]) * damp;
      const vy = (pos[k + 1] - prev[k + 1]) * damp;
      const vz = (pos[k + 2] - prev[k + 2]) * damp;
      prev[k] = pos[k];
      prev[k + 1] = pos[k + 1];
      prev[k + 2] = pos[k + 2];
      pos[k] += vx + gx * h * h;
      pos[k + 1] += vy + gy * h * h;
      pos[k + 2] += vz + gz * h * h;
    }
    for (const c of this.constraints) c.lambda = 0;
    for (let it = 0; it < o.iterations; it++) {
      this.solveConstraints(h);
      this.solveGrabs(h);
      if (o.collide) this.solveCollisions(h);
      this.solveBounds(h);
    }
  }

  private solveConstraints(h: number) {
    const { pos, inv } = this;
    for (const c of this.constraints) {
      const wa = inv[c.a];
      const wb = inv[c.b];
      const w = wa + wb;
      if (w === 0) continue;
      const ka = c.a * 3;
      const kb = c.b * 3;
      const dx = pos[ka] - pos[kb];
      const dy = pos[ka + 1] - pos[kb + 1];
      const dz = pos[ka + 2] - pos[kb + 2];
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-9) continue;
      let err = 0;
      if (len > c.max) err = len - c.max;
      else if (len < c.min) err = len - c.min;
      else continue;
      const alpha = c.compliance / (h * h);
      const dl = (-err - alpha * c.lambda) / (w + alpha);
      c.lambda += dl;
      const s = dl / len;
      pos[ka] += dx * s * wa;
      pos[ka + 1] += dy * s * wa;
      pos[ka + 2] += dz * s * wa;
      pos[kb] -= dx * s * wb;
      pos[kb + 1] -= dy * s * wb;
      pos[kb + 2] -= dz * s * wb;
      const hit = Math.abs(dl) / h;
      if (hit > this.impact) this.impact = hit;
    }
  }

  private solveGrabs(h: number) {
    const { pos, inv } = this;
    for (const g of this.grabs.values()) {
      const w = inv[g.index];
      if (w === 0) continue;
      const k = g.index * 3;
      const alpha = g.compliance / (h * h);
      const s = w / (w + alpha);
      pos[k] += (g.x - pos[k]) * s;
      pos[k + 1] += (g.y - pos[k + 1]) * s;
      pos[k + 2] += (g.z - pos[k + 2]) * s;
    }
  }

  private solveBounds(h: number) {
    const { pos, prev, n, radius, inv } = this;
    const o = this.o;
    if (o.floor !== null) {
      const fric = Math.min(1, o.friction);
      for (let i = 0; i < n; i++) {
        if (inv[i] === 0) continue;
        const k = i * 3;
        const floorZ = o.floor + radius[i];
        if (pos[k + 2] < floorZ) {
          const pen = floorZ - pos[k + 2];
          pos[k + 2] = floorZ;
          // Coulomb-ish friction: remove sliding in proportion to how hard it was pressed.
          const vx = pos[k] - prev[k];
          const vy = pos[k + 1] - prev[k + 1];
          const vt = Math.hypot(vx, vy);
          if (vt > 1e-12) {
            const cut = Math.min(vt, pen * fric * 2 + vt * fric * h * 10);
            pos[k] -= (vx / vt) * cut;
            pos[k + 1] -= (vy / vt) * cut;
          }
        }
      }
    }
    if (o.fence) {
      const R = o.fence.radius;
      const kf = Math.min(1, o.fence.stiffness * h);
      for (let i = 0; i < n; i++) {
        if (inv[i] === 0) continue;
        const k = i * 3;
        const r = Math.hypot(pos[k], pos[k + 1]);
        if (r > R) {
          const pull = (r - R) * kf;
          pos[k] -= (pos[k] / r) * pull;
          pos[k + 1] -= (pos[k + 1] / r) * pull;
        }
      }
    }
  }

  private hashCell(x: number, y: number, z: number) {
    const h = (Math.imul(x, 92837111) ^ Math.imul(y, 689287499) ^ Math.imul(z, 283923481)) >>> 0;
    return h % this.tableSize;
  }

  private solveCollisions(h: number) {
    const { pos, prev, inv, radius, n, group } = this;
    let maxR = 0;
    for (let i = 0; i < n; i++) maxR = Math.max(maxR, radius[i]);
    const cell = maxR * 2;
    if (cell <= 0) return;
    const start = this.cellStart;
    const entries = this.cellEntries;
    start.fill(0);
    const cellOf = (i: number) =>
      this.hashCell(Math.floor(pos[i * 3] / cell), Math.floor(pos[i * 3 + 1] / cell), Math.floor(pos[i * 3 + 2] / cell));
    for (let i = 0; i < n; i++) start[cellOf(i)]++;
    let sum = 0;
    for (let c = 0; c < this.tableSize; c++) {
      sum += start[c];
      start[c] = sum;
    }
    start[this.tableSize] = sum;
    for (let i = 0; i < n; i++) entries[--start[cellOf(i)]] = i;

    const skip = this.o.skipNeighbors;
    for (let i = 0; i < n; i++) {
      const ki = i * 3;
      const cx = Math.floor(pos[ki] / cell);
      const cy = Math.floor(pos[ki + 1] / cell);
      const cz = Math.floor(pos[ki + 2] / cell);
      for (let ox = -1; ox <= 1; ox++)
        for (let oy = -1; oy <= 1; oy++)
          for (let oz = -1; oz <= 1; oz++) {
            const hc = this.hashCell(cx + ox, cy + oy, cz + oz);
            for (let e = start[hc]; e < start[hc + 1]; e++) {
              const j = entries[e];
              if (j <= i) continue;
              if (skip && group[i] === group[j] && Math.abs(i - j) <= skip) continue;
              const w = inv[i] + inv[j];
              if (w === 0) continue;
              const kj = j * 3;
              const dx = pos[ki] - pos[kj];
              const dy = pos[ki + 1] - pos[kj + 1];
              const dz = pos[ki + 2] - pos[kj + 2];
              const d2 = dx * dx + dy * dy + dz * dz;
              const rr = radius[i] + radius[j];
              if (d2 >= rr * rr || d2 < 1e-12) continue;
              const d = Math.sqrt(d2);
              const pen = rr - d;
              const s = pen / d / w;
              // Relative approach speed, for click sounds.
              const rvx = pos[ki] - prev[ki] - (pos[kj] - prev[kj]);
              const rvy = pos[ki + 1] - prev[ki + 1] - (pos[kj + 1] - prev[kj + 1]);
              const rvz = pos[ki + 2] - prev[ki + 2] - (pos[kj + 2] - prev[kj + 2]);
              const approach = -(rvx * dx + rvy * dy + rvz * dz) / d / h;
              if (approach > this.hardestHit) this.hardestHit = approach;
              pos[ki] += dx * s * inv[i];
              pos[ki + 1] += dy * s * inv[i];
              pos[ki + 2] += dz * s * inv[i];
              pos[kj] -= dx * s * inv[j];
              pos[kj + 1] -= dy * s * inv[j];
              pos[kj + 2] -= dz * s * inv[j];
            }
          }
    }
  }
}
