import * as THREE from 'three';
import type { FidgetPointer } from './types';

const caster = new THREE.Raycaster();
const o = new THREE.Vector3();
const d = new THREE.Vector3();

/**
 * Cast the pointer's camera ray at parts of a fidget. `root` is the fidget's root object
 * (the pointer is in its parent's frame). Returns the nearest hit, in world space, or null.
 */
export function pick(p: FidgetPointer, root: THREE.Object3D, targets: THREE.Object3D[], recursive = false) {
  const frame = root.parent ?? root;
  frame.updateWorldMatrix(true, true);
  root.updateMatrixWorld(true);
  o.set(...p.ray.origin).applyMatrix4(frame.matrixWorld);
  d.set(...p.ray.dir).transformDirection(frame.matrixWorld);
  caster.set(o, d);
  return caster.intersectObjects(targets, recursive)[0] ?? null;
}

/** Where the pointer's ray crosses the plane z = `z` in the fidget's frame. */
export function rayAtZ(p: FidgetPointer, z: number): [number, number] {
  const [ox, oy, oz] = p.ray.origin;
  const [dx, dy, dz] = p.ray.dir;
  if (Math.abs(dz) < 1e-6) return [p.x, p.y];
  const t = (z - oz) / dz;
  return [ox + dx * t, oy + dy * t];
}

const inv = new THREE.Matrix4();
/**
 * Where the pointer's ray meets the local z = 0 plane of `obj` (a part of the fidget under `root`),
 * in `obj`'s own coordinates. Handy for fidgets that stand tilted toward the camera.
 */
export function rayOnPlane(p: FidgetPointer, root: THREE.Object3D, obj: THREE.Object3D): [number, number] {
  const frame = root.parent ?? root;
  frame.updateWorldMatrix(true, true);
  obj.updateWorldMatrix(true, false);
  o.set(...p.ray.origin).applyMatrix4(frame.matrixWorld);
  d.set(...p.ray.dir).transformDirection(frame.matrixWorld);
  inv.copy(obj.matrixWorld).invert();
  o.applyMatrix4(inv);
  d.transformDirection(inv);
  if (Math.abs(d.z) < 1e-6) return [o.x, o.y];
  const t = -o.z / d.z;
  return [o.x + d.x * t, o.y + d.y * t];
}
