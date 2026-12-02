import * as THREE from 'three';

export type SDF2 = (x: number, y: number) => number;

export const sdCircle =
  (cx: number, cy: number, r: number): SDF2 =>
  (x, y) =>
    Math.hypot(x - cx, y - cy) - r;

/** Smooth union of several 2D distance fields (k = fillet size). */
export function smoothUnion(k: number, ...fields: SDF2[]): SDF2 {
  return (x, y) => {
    let d = fields[0](x, y);
    for (let i = 1; i < fields.length; i++) {
      const b = fields[i](x, y);
      const h = Math.max(k - Math.abs(d - b), 0) / k;
      d = Math.min(d, b) - h * h * k * 0.25;
    }
    return d;
  };
}

/**
 * Trace a star-shaped SDF (every ray from the origin crosses the edge once)
 * into a smooth closed outline.
 */
export function outlineFromSDF(sdf: SDF2, segments = 256, maxR = 3): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    let lo = 0;
    let hi = maxR;
    for (let j = 0; j < 30; j++) {
      const m = (lo + hi) / 2;
      if (sdf(c * m, s * m) < 0) lo = m;
      else hi = m;
    }
    pts.push(new THREE.Vector2(c * lo, s * lo));
  }
  return pts;
}

/** Outline from a polar radius function r(θ). */
export function outlinePolar(r: (a: number) => number, segments = 256): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const rr = r(a);
    pts.push(new THREE.Vector2(Math.cos(a) * rr, Math.sin(a) * rr));
  }
  return pts;
}

export function circlePath(cx: number, cy: number, r: number, segments = 64) {
  const p = new THREE.Path();
  // Holes should wind opposite to the outer shape.
  for (let i = 0; i <= segments; i++) {
    const a = -(i / segments) * Math.PI * 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) p.moveTo(x, y);
    else p.lineTo(x, y);
  }
  return p;
}

export interface SlabOptions {
  depth: number;
  bevel?: number;
  bevelSegments?: number;
  holes?: THREE.Path[];
}

/** Extrude an outline into a soft-edged slab centered on z = 0. */
export function slab(outline: THREE.Vector2[], o: SlabOptions) {
  const shape = new THREE.Shape(outline);
  if (o.holes) shape.holes.push(...o.holes);
  const bevel = o.bevel ?? 0.04;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.001, o.depth - bevel * 2),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: o.bevelSegments ?? 5,
    curveSegments: 48,
  });
  geo.translate(0, 0, -(o.depth - bevel * 2) / 2);
  geo.computeVertexNormals();
  return geo;
}

/** A bevelled ring (annulus), centered on z = 0. */
export function ring(inner: number, outer: number, depth: number, bevel = 0.02) {
  return slab(
    outlinePolar(() => outer - bevel, 96),
    { depth, bevel, bevelSegments: 4, holes: [circlePath(0, 0, inner + bevel, 96)] },
  );
}

/** A soft radial gradient texture, handy for glows and motion blur. */
export function radialTexture(stops: [number, string][], size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => grad.addColorStop(o, col));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
