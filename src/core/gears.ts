import * as THREE from 'three';

/**
 * Gear outlines and twisted extrusions (for herringbone teeth), shared by the geared fidgets.
 * Angles are radians; outlines are counter-clockwise point lists.
 */

/** Soft trapezoid tooth: 1 at the tip, 0 at the root, for u = tooth phase in [0, 1). */
export function toothProfile(u: number, tip = 0.11, flank = 0.2) {
  const x = Math.abs(u - Math.round(u)); // 0 at tooth center, 0.5 mid-gap
  const t = 1 - (x - tip) / flank;
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** External spur gear outline. `module` is pitch diameter per tooth. */
export function gearOutline(teeth: number, module: number, segmentsPerTooth = 16) {
  const rp = (module * teeth) / 2;
  const pts: THREE.Vector2[] = [];
  const n = teeth * segmentsPerTooth;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = rp - 1.15 * module + 2.1 * module * toothProfile((a * teeth) / (Math.PI * 2));
    pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
  }
  return pts;
}

/** Internal (ring) gear tooth boundary, teeth pointing inward. Wound clockwise for use as a hole. */
export function internalGearOutline(teeth: number, module: number, clearance = 0, segmentsPerTooth = 16) {
  const rp = (module * teeth) / 2;
  const pts: THREE.Vector2[] = [];
  const n = teeth * segmentsPerTooth;
  for (let i = 0; i < n; i++) {
    const a = -(i / n) * Math.PI * 2;
    const r = rp + 1.15 * module + clearance - 2.1 * module * toothProfile((a * teeth) / (Math.PI * 2));
    pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
  }
  return pts;
}

/** Plain circle outline; `cw` for holes. */
export function circleOutline(r: number, segments = 64, cw = false) {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = ((cw ? -i : i) / segments) * Math.PI * 2;
    pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
  }
  return pts;
}

/** Regular polygon outline (e.g. a hex socket); `cw` for holes. */
export function polygonOutline(sides: number, r: number, cw = false, rotation = 0) {
  return Array.from({ length: sides }, (_, i) => {
    const a = rotation + ((cw ? -i : i) / sides) * Math.PI * 2;
    return new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r);
  });
}

/**
 * Extrude an outline (with holes) from z = -depth/2 to +depth/2, rotating each layer by
 * `twist(z)` radians. With twist = k * |z| you get herringbone teeth. Sharp edges, like a print.
 */
export function twistedSlab(
  outer: THREE.Vector2[],
  holes: THREE.Vector2[][],
  depth: number,
  twist: (z: number) => number = () => 0,
  layers = 8,
) {
  const positions: number[] = [];
  const indices: number[] = [];
  const rings = [outer, ...holes];

  // Walls: a grid per ring, smooth around, so normals are shared along the profile.
  for (const ring of rings) {
    const base = positions.length / 3;
    const m = ring.length;
    for (let l = 0; l <= layers; l++) {
      const z = -depth / 2 + (l / layers) * depth;
      const a = twist(z);
      const c = Math.cos(a);
      const s = Math.sin(a);
      for (const p of ring) positions.push(p.x * c - p.y * s, p.x * s + p.y * c, z);
    }
    for (let l = 0; l < layers; l++) {
      for (let i = 0; i < m; i++) {
        const a = base + l * m + i;
        const b = base + l * m + ((i + 1) % m);
        const c = a + m;
        const d = b + m;
        indices.push(a, b, d, a, d, c);
      }
    }
  }
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  wallGeo.setIndex(indices);
  wallGeo.computeVertexNormals();

  // Caps.
  const tris = THREE.ShapeUtils.triangulateShape(outer, holes);
  const flat = [...outer, ...holes.flat()];
  const capPos: number[] = [];
  const capNor: number[] = [];
  for (const top of [true, false]) {
    const z = top ? depth / 2 : -depth / 2;
    const a = twist(z);
    const c = Math.cos(a);
    const s = Math.sin(a);
    for (const t of tris) {
      const order = top ? t : [t[0], t[2], t[1]];
      for (const k of order) {
        const p = flat[k];
        capPos.push(p.x * c - p.y * s, p.x * s + p.y * c, z);
        capNor.push(0, 0, top ? 1 : -1);
      }
    }
  }
  const capGeo = new THREE.BufferGeometry();
  capGeo.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
  capGeo.setAttribute('normal', new THREE.Float32BufferAttribute(capNor, 3));

  return mergeGeometries([wallGeo.toNonIndexed(), capGeo]);
}

/** Concatenate non-indexed geometries that share position + normal attributes. */
export function mergeGeometries(geos: THREE.BufferGeometry[]) {
  const pos: number[] = [];
  const nor: number[] = [];
  for (const g of geos) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}
