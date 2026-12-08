import type { FidgetPointer } from './types';

const TAU = Math.PI * 2;
const STEP = 1 / 240;

function wrap(a: number) {
  return a - TAU * Math.round(a / TAU);
}

export interface RotorOptions {
  /** Constant bearing friction, rad/s². */
  friction?: number;
  /** Speed-proportional air drag, 1/s. */
  drag?: number;
  /** How hard a finger grips, 1/s². */
  grip?: number;
  /** How far (radians) the body can lag the finger before the finger slips over it. */
  slip?: number;
  maxSpeed?: number;
  /** Pointer grabs nearer than this to the axis get little leverage. */
  deadRadius?: number;
  /** Extra torque each step, e.g. detents. Receives angle and velocity. */
  torque?: (angle: number, velocity: number) => number;
}

/**
 * A 1-axis rotating body you can grab, drag and flick.
 * The finger is a stiff spring that can slip, so grabbing a fast spinner
 * brakes it like a real fingertip instead of snapping it to a stop.
 */
export class Rotor {
  angle = 0;
  velocity = 0;
  /** Total absolute rotation, for spin counting. */
  traveled = 0;
  held = false;

  private o: Required<RotorOptions>;
  private pointerId = -1;
  private pointerAngle = 0;
  private pointerVel = 0;
  private lastRaw = 0;
  private lastTime = 0;
  private offset = 0;
  private leverage = 1;
  private acc = 0;

  constructor(opts: RotorOptions = {}) {
    this.o = {
      friction: 0.35,
      drag: 0.06,
      grip: 900,
      slip: 0.35,
      maxSpeed: 70,
      deadRadius: 0.25,
      torque: () => 0,
      ...opts,
    };
  }

  get speed() {
    return Math.abs(this.velocity);
  }

  grab(p: FidgetPointer) {
    if (!this.grabBy(p.id, p.time, smoothstep(this.o.deadRadius * 0.4, this.o.deadRadius, Math.hypot(p.x, p.y)))) return false;
    this.lastRaw = Math.atan2(p.y, p.x);
    return true;
  }

  move(p: FidgetPointer) {
    if (!this.held || p.id !== this.pointerId) return;
    const raw = Math.atan2(p.y, p.x);
    const lev = smoothstep(this.o.deadRadius * 0.4, this.o.deadRadius, Math.hypot(p.x, p.y));
    const d = wrap(raw - this.lastRaw);
    this.lastRaw = raw;
    this.moveBy(p.id, d * lev, p.time, lev);
  }

  /**
   * Grab with a custom drag mapping (e.g. a ring turning on a tilted axis).
   * Pair with `moveBy`, which takes the angle the finger moved since the last call.
   */
  grabBy(id: number, time: number, leverage = 1) {
    if (this.held) return false;
    this.held = true;
    this.pointerId = id;
    this.pointerAngle = 0;
    this.pointerVel = this.velocity;
    this.lastTime = time;
    this.offset = this.angle;
    this.leverage = leverage;
    return true;
  }

  moveBy(id: number, d: number, time: number, leverage = 1) {
    if (!this.held || id !== this.pointerId) return;
    this.pointerAngle += d;
    const dt = Math.max(1e-3, time - this.lastTime);
    this.lastTime = time;
    // Smooth the pointer's angular velocity over ~25ms.
    const k = 1 - Math.exp(-dt / 0.025);
    this.pointerVel += (d / dt - this.pointerVel) * k;
    this.leverage = leverage;
  }

  release(p: FidgetPointer) {
    this.releaseBy(p.id, p.time);
  }

  releaseBy(id: number, time: number) {
    if (!this.held || id !== this.pointerId) return;
    this.held = false;
    this.pointerId = -1;
    // If the pointer stopped a moment before lifting, don't fling.
    if (time - this.lastTime > 0.08) this.pointerVel = 0;
  }

  /** Spin it by hand from code (e.g. a coupled neighbour), in rad/s. */
  push(dv: number) {
    this.velocity += dv;
  }

  /** Advance physics. Returns whole revolutions completed this frame. */
  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    const before = Math.floor(this.traveled / TAU);
    const o = this.o;
    while (this.acc >= STEP) {
      this.acc -= STEP;
      let a = o.torque(this.angle, this.velocity);
      if (this.held) {
        // Finger as a spring toward its target, with a slip limit.
        let target = this.pointerAngle + this.offset;
        const err = target - this.angle;
        if (Math.abs(err) > o.slip) {
          this.offset -= err - Math.sign(err) * o.slip;
          target = this.pointerAngle + this.offset;
        }
        const k = o.grip * this.leverage;
        const c = 2 * Math.sqrt(k) * 0.9;
        a += k * (target - this.angle) + c * (this.pointerVel - this.velocity);
        // Pointer velocity decays if no move events arrive (finger resting).
        this.pointerVel *= Math.exp(-STEP / 0.06);
      } else {
        const v = this.velocity;
        const f = o.friction + o.drag * Math.abs(v);
        const dv = f * STEP;
        this.velocity = Math.abs(v) <= dv ? 0 : v - Math.sign(v) * dv;
      }
      this.velocity += a * STEP;
      this.velocity = Math.max(-o.maxSpeed, Math.min(o.maxSpeed, this.velocity));
      const step = this.velocity * STEP;
      this.angle += step;
      this.traveled += Math.abs(step);
    }
    return Math.floor(this.traveled / TAU) - before;
  }
}

export function smoothstep(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
