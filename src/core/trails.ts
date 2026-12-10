import * as THREE from 'three';

/**
 * A ribbon that follows a moving point and fades behind it: pen lines, comet tails, flame rings.
 * Points are kept in a ring buffer with their birth time; each frame the ribbon is rebuilt in the
 * xy plane (facing the camera), tapering and fading with age along a colour ramp.
 */
export interface TrailOptions {
  /** How many points to remember. */
  length: number;
  /** Seconds until a point has fully faded. */
  fade: number;
  /** Width at the head, world units. */
  width: number;
  /** Width multiplier at the tail end (0..1). */
  taper?: number;
  /** Colour from head (t=0) to tail (t=1). */
  ramp?: (t: number, out: THREE.Color) => THREE.Color;
  additive?: boolean;
  /** Brightness multiplier (above 1 feeds bloom). */
  intensity?: number;
  /** Minimum distance between stored points. */
  spacing?: number;
}

export class Trail {
  readonly mesh: THREE.Mesh;
  private xs: Float32Array;
  private ys: Float32Array;
  private zs: Float32Array;
  private ts: Float32Array;
  private head = 0;
  private n = 0;
  private o: Required<TrailOptions>;
  private pos: Float32Array;
  private col: Float32Array;
  private geo: THREE.BufferGeometry;
  private tmp = new THREE.Color();
  now = 0;

  constructor(opts: TrailOptions) {
    this.o = {
      taper: 0.2,
      ramp: (_t, out) => out.set(1, 1, 1),
      additive: true,
      intensity: 1,
      spacing: 0.005,
      ...opts,
    };
    const L = this.o.length;
    this.xs = new Float32Array(L);
    this.ys = new Float32Array(L);
    this.zs = new Float32Array(L);
    this.ts = new Float32Array(L);
    this.pos = new Float32Array(L * 2 * 3);
    this.col = new Float32Array(L * 2 * 4);
    const idx: number[] = [];
    for (let i = 0; i < L - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setIndex(idx);
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: this.o.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
  }

  /** Add the moving point's current position. */
  push(x: number, y: number, z = 0) {
    if (this.n > 1) {
      // Compare with the last settled point (the one before the newest), so slow motion
      // still lays down points every `spacing` instead of dragging the head forever.
      const L = this.o.length;
      const p = (this.head - 1 + L) % L;
      const q = (this.head - 2 + L) % L;
      if (Math.hypot(x - this.xs[q], y - this.ys[q]) < this.o.spacing) {
        // Too close: just move the newest point (keeps the head attached).
        this.xs[p] = x;
        this.ys[p] = y;
        this.zs[p] = z;
        this.ts[p] = this.now;
        return;
      }
    }
    this.xs[this.head] = x;
    this.ys[this.head] = y;
    this.zs[this.head] = z;
    this.ts[this.head] = this.now;
    this.head = (this.head + 1) % this.o.length;
    this.n = Math.min(this.o.length, this.n + 1);
  }

  /** Change the brightness multiplier (e.g. a glow that fades). */
  setIntensity(v: number) {
    this.o.intensity = v;
  }

  /** Break the line (e.g. when the pen lifts): the next push starts fresh. */
  clear() {
    this.n = 0;
  }

  update(dt: number) {
    this.now += dt;
    const L = this.o.length;
    const o = this.o;
    // Walk from newest to oldest.
    let count = 0;
    for (let k = 0; k < this.n; k++) {
      const i = (this.head - 1 - k + L * 2) % L;
      const age = (this.now - this.ts[i]) / o.fade;
      if (age >= 1) break;
      count++;
    }
    for (let k = 0; k < count; k++) {
      const i = (this.head - 1 - k + L * 2) % L;
      const j0 = (this.head - 1 - Math.max(0, k - 1) + L * 2) % L;
      const j1 = (this.head - 1 - Math.min(count - 1, k + 1) + L * 2) % L;
      let tx = this.xs[j0] - this.xs[j1];
      let ty = this.ys[j0] - this.ys[j1];
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl;
      ty /= tl;
      const age = Math.min(1, (this.now - this.ts[i]) / o.fade);
      const along = count > 1 ? k / (count - 1) : 0;
      const w = o.width * 0.5 * (1 - (1 - o.taper) * Math.max(along, age));
      const a = (1 - age) * (1 - age);
      o.ramp(Math.max(along, age), this.tmp);
      for (let s = 0; s < 2; s++) {
        const side = s ? -1 : 1;
        const v = (k * 2 + s) * 3;
        this.pos[v] = this.xs[i] - ty * w * side;
        this.pos[v + 1] = this.ys[i] + tx * w * side;
        this.pos[v + 2] = this.zs[i];
        const c = (k * 2 + s) * 4;
        this.col[c] = this.tmp.r * o.intensity;
        this.col[c + 1] = this.tmp.g * o.intensity;
        this.col[c + 2] = this.tmp.b * o.intensity;
        this.col[c + 3] = a;
      }
    }
    this.geo.setDrawRange(0, Math.max(0, count - 1) * 6);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }
}
