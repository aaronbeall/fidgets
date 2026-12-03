import type * as THREE from 'three';
import type { FidgetPointer } from './types';

/**
 * Springy tilt for a fidget body. Hover leans it toward the pointer,
 * pressing pushes the pressed side down, and everything settles with a soft wobble.
 */
export class Tilt {
  x = 0;
  y = 0;
  private vx = 0;
  private vy = 0;
  private hoverX = 0;
  private hoverY = 0;
  private pressX = 0;
  private pressY = 0;
  private pressing = false;
  private hovering = false;

  constructor(
    private radius: number,
    private opts = { hover: 0.12, press: 0.2, stiffness: 140, damping: 11 },
  ) {}

  hover(p: FidgetPointer | null) {
    this.hovering = !!p;
    if (p) {
      this.hoverX = clamp(p.x / (this.radius * 2), -1, 1);
      this.hoverY = clamp(p.y / (this.radius * 2), -1, 1);
    }
  }

  press(p: FidgetPointer | null) {
    this.pressing = !!p;
    if (p) {
      this.pressX = clamp(p.x / this.radius, -1, 1);
      this.pressY = clamp(p.y / this.radius, -1, 1);
    }
  }

  /** Add an instant shove (radians/second) e.g. on impacts. */
  kick(x: number, y: number) {
    this.vx += x;
    this.vy += y;
  }

  update(dt: number, wobble = 0, phase = 0) {
    const o = this.opts;
    let tx = 0;
    let ty = 0;
    if (this.hovering) {
      tx += -this.hoverY * o.hover;
      ty += this.hoverX * o.hover;
    }
    if (this.pressing) {
      tx += -this.pressY * o.press;
      ty += this.pressX * o.press;
    }
    // Precession-like wobble while spinning.
    tx += Math.sin(phase) * wobble;
    ty += Math.cos(phase) * wobble;
    const steps = Math.ceil(dt / (1 / 240));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.vx += (o.stiffness * (tx - this.x) - o.damping * this.vx) * h;
      this.vy += (o.stiffness * (ty - this.y) - o.damping * this.vy) * h;
      this.x += this.vx * h;
      this.y += this.vy * h;
    }
  }

  apply(obj: THREE.Object3D) {
    obj.rotation.set(this.x, this.y, 0, 'XYZ');
  }
}

function clamp(v: number, a: number, b: number) {
  return Math.max(a, Math.min(b, v));
}
