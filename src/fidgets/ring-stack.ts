import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { place, sideUnlock } from '../core/layout';
import { pick } from '../core/pick';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const RADII = [0.98, 0.78, 0.58];
const BAND = 0.07; // radial thickness
const WIDTH = 0.12; // band height along its axis
/** Virtual trackball radius: drags roll rings as if rolling the surface of this sphere. */
const BALL = 1.45;

/** A ring band: rounded-rectangle profile lathed around z. */
function bandGeometry(r: number) {
  const ri = r - BAND / 2;
  const ro = r + BAND / 2;
  const hw = WIDTH / 2;
  const c = 0.018;
  const pts: THREE.Vector2[] = [];
  const corner = (cx: number, cy: number, a0: number) => {
    for (let i = 0; i <= 4; i++) {
      const a = a0 + (i / 4) * (Math.PI / 2);
      pts.push(new THREE.Vector2(cx + Math.cos(a) * c, cy + Math.sin(a) * c));
    }
  };
  // Counter-clockwise in (radius, height) so the lathe faces outward.
  corner(ro - c, -hw + c, -Math.PI / 2);
  corner(ro - c, hw - c, 0);
  corner(ri + c, hw - c, Math.PI / 2);
  corner(ri + c, -hw + c, Math.PI);
  pts.push(pts[0].clone());
  const g = new THREE.LatheGeometry(pts, 160);
  g.rotateX(Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

/**
 * Three nested gimbal rings. Drag a ring to turn it on its own hinge: the outer one turns flat
 * like a dial, the inner two flip over. Fast rings drag their neighbours along through the
 * pins, so a hard flick sets the whole stack tumbling. Any ring's full turn = 1 spin.
 */
export const ringStack: FidgetDefinition = {
  id: 'ring-stack',
  name: 'Ring Stack',
  position: place('turn', 1, 1),
  unlock: sideUnlock('dial', 1),
  palette: { bgTop: '#e8ecf3', bgBottom: '#cdd5e4', ink: '#44506b' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    root.add(tiltGroup);

    const tones = ['#7f97c2', '#9db1d6', '#bccbe7'];
    const ceramic = tones.map(
      (c) =>
        new THREE.MeshPhysicalMaterial({
          color: c,
          roughness: 0.62,
          clearcoat: 0.25,
          clearcoatRoughness: 0.6,
          envMap: ctx.envMap,
          envMapIntensity: 0.5,
        }),
    );
    const gold = new THREE.MeshStandardMaterial({ color: '#d8b26a', metalness: 1, roughness: 0.28, envMap: ctx.envMap });
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });

    const pivots = [new THREE.Group(), new THREE.Group(), new THREE.Group()];
    tiltGroup.add(pivots[0]);
    pivots[0].add(pivots[1]);
    pivots[1].add(pivots[2]);

    const hits: THREE.Mesh[] = [];
    RADII.forEach((r, i) => {
      const band = new THREE.Mesh(bandGeometry(r), ceramic[i]);
      band.castShadow = band.receiveShadow = true;
      pivots[i].add(band);
      // Thin gold lines on both rims.
      for (const s of [-1, 1]) {
        const edge = new THREE.Mesh(new THREE.TorusGeometry(r + BAND / 2 - 0.006, 0.0055, 6, 160), gold);
        edge.position.z = s * (WIDTH / 2 - 0.006);
        pivots[i].add(edge);
      }
      // A fatter invisible torus makes rings easy to catch with a thumb.
      const hit = new THREE.Mesh(new THREE.TorusGeometry(r, 0.11, 6, 64), hitMat);
      hit.userData.ring = i;
      pivots[i].add(hit);
      hits.push(hit);
    });

    // Gold pins: outer→middle on x, middle→inner on y.
    const pinGeo = new THREE.CylinderGeometry(0.022, 0.022, RADII[0] - RADII[1] + 0.02, 16);
    for (const s of [-1, 1]) {
      const pin = new THREE.Mesh(pinGeo, gold);
      pin.rotation.z = Math.PI / 2;
      pin.position.x = (s * (RADII[0] + RADII[1])) / 2;
      pivots[0].add(pin);
      const pin2 = new THREE.Mesh(pinGeo, gold);
      pin2.position.y = (s * (RADII[1] + RADII[2])) / 2;
      pivots[1].add(pin2);
    }
    // A little gold ball on an axle at the heart, carried by the inner ring.
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, RADII[2] * 2, 12), gold);
    axle.rotation.z = Math.PI / 2;
    const heart = new THREE.Mesh(new THREE.SphereGeometry(0.12, 40, 24), gold);
    heart.castShadow = true;
    pivots[2].add(axle, heart);

    const rotors = [0, 1, 2].map(
      (i) =>
        new Rotor({
          friction: 0.35,
          drag: 0.05,
          grip: 800,
          slip: 0.5,
          maxSpeed: 40,
          deadRadius: 0.15,
          // The flipping rings settle flat (face up) when slow, like a weighted gimbal.
          torque: i === 0 ? () => 0 : (a, v) => (Math.abs(v) < 2.5 ? -2.2 * Math.sin(2 * a) : 0),
        }),
    );
    const inertia = [1.6, 1.0, 0.6];
    const tilt = new Tilt(1.0, { hover: 0.1, press: 0.1, stiffness: 140, damping: 11 });
    const hum = ctx.sound.hum(260);

    /** World-ish (tilt group) axis each ring turns about right now. */
    const axisOf = (i: number, out: THREE.Vector3) => {
      const ao = rotors[0].angle;
      if (i === 0) return out.set(0, 0, 1);
      if (i === 1) return out.set(Math.cos(ao), Math.sin(ao), 0);
      const am = rotors[1].angle;
      return out.set(-Math.sin(ao) * Math.cos(am), Math.cos(ao) * Math.cos(am), Math.sin(am));
    };

    const holds = new Map<number, { ring: number; x: number; y: number }>();
    const axis = new THREE.Vector3();
    const q = new THREE.Vector3();
    const tangent = new THREE.Vector3();
    const lastEdge = [0, 0, 0];

    return {
      object: root,
      radius: 1.08,
      energy: () => smoothstep(0, 25, Math.max(...rotors.map((r) => r.speed))),
      update(dt) {
        let turns = 0;
        rotors.forEach((r) => (turns += r.update(dt)));
        if (turns > 0) ctx.addSpins(turns);

        // Friction through the pins: big speed differences leak across, small ones don't.
        for (const [a, b] of [
          [0, 1],
          [1, 2],
        ]) {
          const dv = rotors[b].velocity - rotors[a].velocity;
          const k = 1.4 * smoothstep(5, 22, Math.abs(dv)) * dt;
          const share = dv * k;
          if (!rotors[a].held) rotors[a].push(share / inertia[a]);
          if (!rotors[b].held) rotors[b].push(-share / inertia[b]);
        }

        pivots[0].rotation.z = rotors[0].angle;
        pivots[1].rotation.x = rotors[1].angle;
        pivots[2].rotation.y = rotors[2].angle;

        // A soft tick each time a flipping ring passes edge-on.
        for (const i of [1, 2]) {
          const edge = Math.round(rotors[i].angle / Math.PI - 0.5);
          if (edge !== lastEdge[i]) {
            lastEdge[i] = edge;
            ctx.sound.noiseHit({ level: 0.12 + 0.2 * smoothstep(0, 15, rotors[i].speed), freq: 1900 - i * 300, q: 5, decay: 0.03, name: 'gimbal' + i });
          }
        }
        const s = Math.max(...rotors.map((r) => r.speed));
        hum.set(smoothstep(4, 35, s) * 0.7, smoothstep(4, 35, s));
        tilt.update(dt, 0.006 * smoothstep(5, 30, rotors[0].speed), rotors[0].angle * 0.1);
        tilt.apply(tiltGroup);
      },
      pointerDown(p: FidgetPointer) {
        let ring = -1;
        const hit = pick(p, root, hits);
        if (hit) ring = hit.object.userData.ring as number;
        else {
          const r = Math.hypot(p.x, p.y);
          let best = Infinity;
          RADII.forEach((R, i) => {
            if (Math.abs(r - R) < best && Math.abs(r - R) < 0.16) {
              best = Math.abs(r - R);
              ring = i;
            }
          });
        }
        if (ring < 0 || rotors[ring].held) return false;
        if (ring === 0) rotors[0].grab(p);
        else rotors[ring].grabBy(p.id, p.time, 1);
        holds.set(p.id, { ring, x: p.x, y: p.y });
        tilt.press(p);
        ctx.haptic(4);
        return true;
      },
      pointerMove(p) {
        const h = holds.get(p.id);
        if (!h) return;
        if (h.ring === 0) rotors[0].move(p);
        else {
          // Roll the ring like the surface of a trackball under the finger.
          axisOf(h.ring, axis);
          const r2 = p.x * p.x + p.y * p.y;
          q.set(p.x, p.y, Math.sqrt(Math.max(0.05, BALL * BALL - r2)));
          tangent.crossVectors(axis, q);
          const tx = tangent.x;
          const ty = tangent.y;
          const t2 = tx * tx + ty * ty;
          const d = ((p.x - h.x) * tx + (p.y - h.y) * ty) / (t2 + 0.04);
          rotors[h.ring].moveBy(p.id, d, p.time, 1);
        }
        h.x = p.x;
        h.y = p.y;
        tilt.press(p);
      },
      pointerUp(p) {
        const h = holds.get(p.id);
        if (!h) return;
        holds.delete(p.id);
        rotors[h.ring].release(p);
        if (!holds.size) tilt.press(null);
      },
      hover(p) {
        tilt.hover(p);
      },
    };
  },
};
