/**
 * A flat rigid body you can push around with fingers: position, angle, and their velocities.
 * Each finger is a damped spring pinned to the point where it grabbed, so dragging near the
 * edge twists it and dragging near the middle slides it, like moving a coaster with one finger.
 * An optional tether spring pulls it back toward home. Fixed substeps; no three.js.
 */
const STEP = 1 / 240;

export interface PlateOptions {
  mass?: number;
  /** Radius of gyration (inertia = mass * r^2). */
  gyration?: number;
  /** Spring pulling the center back home, 1/s^2. 0 = free. */
  tether?: number;
  /** Linear and angular damping, 1/s. */
  damping?: number;
  angularDamping?: number;
  /** Constant angular friction, rad/s^2 (lets spins come to a clean stop). */
  angularFriction?: number;
  /** Finger spring, 1/s^2. */
  grip?: number;
  /** Hard limit on how far the center can slide. */
  maxSlide?: number;
}

interface Finger {
  /** Anchor in the plate's own frame. */
  ax: number;
  ay: number;
  /** Finger position and velocity. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  t: number;
}

export class Plate {
  x = 0;
  y = 0;
  angle = 0;
  vx = 0;
  vy = 0;
  w = 0;
  /** Total absolute rotation. */
  traveled = 0;
  fingers = new Map<number, Finger>();
  private o: Required<PlateOptions>;
  private acc = 0;

  constructor(opts: PlateOptions = {}) {
    this.o = {
      mass: 1,
      gyration: 0.6,
      tether: 60,
      damping: 4,
      angularDamping: 0.25,
      angularFriction: 0.4,
      grip: 500,
      maxSlide: 0.4,
      ...opts,
    };
  }

  /** World point -> plate frame. */
  toLocal(x: number, y: number): [number, number] {
    const c = Math.cos(-this.angle);
    const s = Math.sin(-this.angle);
    const dx = x - this.x;
    const dy = y - this.y;
    return [dx * c - dy * s, dx * s + dy * c];
  }

  /** Plate frame point -> world. */
  toWorld(ax: number, ay: number): [number, number] {
    const c = Math.cos(this.angle);
    const s = Math.sin(this.angle);
    return [this.x + ax * c - ay * s, this.y + ax * s + ay * c];
  }

  grab(id: number, x: number, y: number, t: number) {
    const [ax, ay] = this.toLocal(x, y);
    this.fingers.set(id, { ax, ay, x, y, vx: 0, vy: 0, t });
  }

  move(id: number, x: number, y: number, t: number) {
    const f = this.fingers.get(id);
    if (!f) return;
    const dt = Math.max(1e-3, t - f.t);
    const k = 1 - Math.exp(-dt / 0.03);
    f.vx += ((x - f.x) / dt - f.vx) * k;
    f.vy += ((y - f.y) / dt - f.vy) * k;
    f.x = x;
    f.y = y;
    f.t = t;
  }

  release(id: number, t: number) {
    const f = this.fingers.get(id);
    if (!f) return;
    // A finger that stopped before lifting shouldn't fling.
    if (t - f.t > 0.08) {
      f.vx = 0;
      f.vy = 0;
    }
    this.fingers.delete(id);
  }

  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.substep(STEP);
    }
  }

  private substep(h: number) {
    const o = this.o;
    const I = o.mass * o.gyration * o.gyration;
    let fx = -o.tether * o.mass * this.x;
    let fy = -o.tether * o.mass * this.y;
    let tq = 0;
    const k = o.grip * o.mass;
    const c = 2 * Math.sqrt(k * o.mass) * 0.8;
    for (const f of this.fingers.values()) {
      const [wx, wy] = this.toWorld(f.ax, f.ay);
      const rx = wx - this.x;
      const ry = wy - this.y;
      // Velocity of the anchor point.
      const pvx = this.vx - this.w * ry;
      const pvy = this.vy + this.w * rx;
      const sx = k * (f.x - wx) + c * (f.vx - pvx);
      const sy = k * (f.y - wy) + c * (f.vy - pvy);
      fx += sx;
      fy += sy;
      tq += rx * sy - ry * sx;
      // Finger velocity decays if it rests without move events.
      f.vx *= Math.exp(-h / 0.06);
      f.vy *= Math.exp(-h / 0.06);
    }
    this.vx += (fx / o.mass) * h;
    this.vy += (fy / o.mass) * h;
    this.w += (tq / I) * h;
    const ld = Math.exp(-o.damping * h);
    this.vx *= ld;
    this.vy *= ld;
    this.w *= Math.exp(-o.angularDamping * h);
    if (!this.fingers.size) {
      const fr = o.angularFriction * h;
      this.w = Math.abs(this.w) <= fr ? 0 : this.w - Math.sign(this.w) * fr;
    }
    this.x += this.vx * h;
    this.y += this.vy * h;
    const r = Math.hypot(this.x, this.y);
    if (r > o.maxSlide) {
      this.x *= o.maxSlide / r;
      this.y *= o.maxSlide / r;
      // Lose the outward part of the velocity at the stop.
      const nx = this.x / o.maxSlide;
      const ny = this.y / o.maxSlide;
      const vn = this.vx * nx + this.vy * ny;
      if (vn > 0) {
        this.vx -= vn * nx;
        this.vy -= vn * ny;
      }
    }
    this.angle += this.w * h;
    this.traveled += Math.abs(this.w * h);
  }
}
