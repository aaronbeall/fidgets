import * as THREE from 'three';

/**
 * A square grid of heights you paint into: grooves in sand, ripples on a pond, frost on glass.
 * It lives on the CPU (small grids are cheap and easy to step in fixed substeps) and uploads
 * two textures when it changes:
 *  - `normalMap`: tangent-space normals for lighting the bumps (plain RGBA8, works everywhere)
 *  - `shadeMap`: brightness by height, for use as an aoMap (hollows darker, crests brighter)
 * UVs run 0..1 over the grid; world size is `span` units across.
 */
export class HeightField {
  readonly size: number;
  readonly span: number;
  h: Float32Array;
  normalMap: THREE.DataTexture;
  shadeMap: THREE.DataTexture;
  /** Set when heights change; `upload` clears it. */
  dirty = true;
  private nData: Uint8Array;
  private sData: Uint8Array;
  private tmp: Float32Array;

  constructor(size: number, span: number) {
    this.size = size;
    this.span = span;
    this.h = new Float32Array(size * size);
    this.tmp = new Float32Array(size * size);
    this.nData = new Uint8Array(size * size * 4);
    this.sData = new Uint8Array(size * size * 4);
    this.normalMap = new THREE.DataTexture(this.nData, size, size);
    this.shadeMap = new THREE.DataTexture(this.sData, size, size);
    for (const t of [this.normalMap, this.shadeMap]) {
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearFilter;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.needsUpdate = true;
    }
  }

  /** Grid cell for a point in local units (centered grid). */
  cellOf(x: number, y: number): [number, number] {
    return [(x / this.span + 0.5) * this.size - 0.5, (y / this.span + 0.5) * this.size - 0.5];
  }

  /** Bilinear height at a point in local units. */
  sample(x: number, y: number) {
    const [cx, cy] = this.cellOf(x, y);
    const n = this.size;
    const i = Math.max(0, Math.min(n - 2, Math.floor(cx)));
    const j = Math.max(0, Math.min(n - 2, Math.floor(cy)));
    const fx = Math.max(0, Math.min(1, cx - i));
    const fy = Math.max(0, Math.min(1, cy - j));
    const h = this.h;
    const a = h[j * n + i] * (1 - fx) + h[j * n + i + 1] * fx;
    const b = h[(j + 1) * n + i] * (1 - fx) + h[(j + 1) * n + i + 1] * fx;
    return a * (1 - fy) + b * fy;
  }

  /**
   * Apply `fn` to every cell within `radius` (local units) of (x, y).
   * `fn(height, d)` gets the distance as a fraction of the radius (0 center .. 1 edge).
   */
  stamp(x: number, y: number, radius: number, fn: (h: number, d: number) => number) {
    const n = this.size;
    const [cx, cy] = this.cellOf(x, y);
    const rc = (radius / this.span) * n;
    const i0 = Math.max(0, Math.floor(cx - rc));
    const i1 = Math.min(n - 1, Math.ceil(cx + rc));
    const j0 = Math.max(0, Math.floor(cy - rc));
    const j1 = Math.min(n - 1, Math.ceil(cy + rc));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(i - cx, j - cy) / rc;
        if (d >= 1) continue;
        const k = j * n + i;
        this.h[k] = fn(this.h[k], d);
      }
    }
    this.dirty = true;
  }

  /**
   * Drag a profile along a segment, like a rake or a finger through sand. `fn(height, s)` gets
   * the cell's signed sideways offset `s` from the segment (local units, positive to the left
   * of travel); cells within `half` of the segment (sideways) and alongside it are affected.
   */
  sweep(x0: number, y0: number, x1: number, y1: number, half: number, fn: (h: number, s: number) => number) {
    const n = this.size;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return;
    const ux = dx / len;
    const uy = dy / len;
    const cell = this.span / n;
    const [ca, cb] = this.cellOf(Math.min(x0, x1) - half, Math.min(y0, y1) - half);
    const [cc, cd] = this.cellOf(Math.max(x0, x1) + half, Math.max(y0, y1) + half);
    const i0 = Math.max(0, Math.floor(ca));
    const j0 = Math.max(0, Math.floor(cb));
    const i1 = Math.min(n - 1, Math.ceil(cc));
    const j1 = Math.min(n - 1, Math.ceil(cd));
    for (let j = j0; j <= j1; j++) {
      const y = ((j + 0.5) / n - 0.5) * this.span;
      for (let i = i0; i <= i1; i++) {
        const x = ((i + 0.5) / n - 0.5) * this.span;
        const along = (x - x0) * ux + (y - y0) * uy;
        if (along < -cell || along > len + cell) continue;
        const side = -(x - x0) * uy + (y - y0) * ux;
        if (Math.abs(side) > half) continue;
        const k = j * n + i;
        this.h[k] = fn(this.h[k], side);
      }
    }
    this.dirty = true;
  }

  /** Blend every cell toward the average of its neighbours by `k` (0..1). Smooths things out. */
  relax(k: number) {
    const n = this.size;
    const h = this.h;
    const t = this.tmp;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const c = j * n + i;
        const l = i > 0 ? h[c - 1] : h[c];
        const r = i < n - 1 ? h[c + 1] : h[c];
        const d = j > 0 ? h[c - n] : h[c];
        const u = j < n - 1 ? h[c + n] : h[c];
        t[c] = h[c] + ((l + r + d + u) * 0.25 - h[c]) * k;
      }
    }
    h.set(t);
    this.dirty = true;
  }

  /**
   * Rebuild the textures. `bump` scales normals (bigger = steeper-looking),
   * `shade` scales how much height darkens or brightens.
   */
  upload(bump = 1, shade = 4) {
    if (!this.dirty) return;
    this.dirty = false;
    const n = this.size;
    const h = this.h;
    const cell = this.span / n;
    const nd = this.nData;
    const sd = this.sData;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const c = j * n + i;
        const l = h[i > 0 ? c - 1 : c];
        const r = h[i < n - 1 ? c + 1 : c];
        const d = h[j > 0 ? c - n : c];
        const u = h[j < n - 1 ? c + n : c];
        let nx = ((l - r) / (2 * cell)) * bump;
        let ny = ((d - u) / (2 * cell)) * bump;
        let nz = 1;
        const len = Math.hypot(nx, ny, nz);
        nx /= len;
        ny /= len;
        nz /= len;
        const o = c * 4;
        nd[o] = (nx * 0.5 + 0.5) * 255;
        nd[o + 1] = (ny * 0.5 + 0.5) * 255;
        nd[o + 2] = (nz * 0.5 + 0.5) * 255;
        nd[o + 3] = 255;
        const s = Math.max(0, Math.min(1, 1 + h[c] * shade));
        sd[o] = sd[o + 1] = sd[o + 2] = s * 255;
        sd[o + 3] = 255;
      }
    }
    this.normalMap.needsUpdate = true;
    this.shadeMap.needsUpdate = true;
  }
}
