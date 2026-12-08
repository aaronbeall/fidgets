import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { circleOutline, gearOutline, internalGearOutline, polygonOutline, twistedSlab } from '../core/gears';
import { place, mainUnlock } from '../core/layout';
import { PLA, printMaterial, squishFirstLayer } from '../core/print';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const TAU = Math.PI * 2;
const SUN = 15;
const PLANET = 9;
const RING = SUN + 2 * PLANET; // 33
const MODULE = 0.044;
const DEPTH = 0.22;
/** Herringbone: teeth lean this many radians per unit of height, mirrored about the middle. */
const HELIX = 1.1;

function wrap(a: number) {
  return a - TAU * Math.round(a / TAU);
}

/**
 * A print-in-place planetary gear. Turn the knurled outer ring and the sun spins the other way
 * at 2.2x while three planets turn in place. You can also grab the sun or a planet directly.
 */
export const gearRing: FidgetDefinition = {
  id: 'gear-ring',
  name: 'Gear Ring',
  position: place('print', 1),
  unlock: mainUnlock('classic', 1),
  palette: { bgTop: '#e6ecef', bgBottom: '#c7d3da', ink: '#3f5561' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    root.add(tiltGroup);

    const ringMat = printMaterial({ color: PLA.teal, envMap: ctx.envMap });
    const gearMat = printMaterial({ color: PLA.cream, envMap: ctx.envMap });

    const rpRing = (MODULE * RING) / 2;
    const rpSun = (MODULE * SUN) / 2;
    const orbit = rpSun + (MODULE * PLANET) / 2;
    // Herringbone twist: the ring's teeth lean the opposite way to the sun's, planets match the ring.
    const herring = (k: number) => (z: number) => k * Math.abs(z);

    // Outer ring: internal teeth, knurled grip outside.
    const knurl = 72;
    const outer = Array.from({ length: knurl * 6 }, (_, i) => {
      const a = (i / (knurl * 6)) * TAU;
      const bump = Math.pow(0.5 + 0.5 * Math.cos(a * knurl), 2);
      const r = 1.02 + 0.022 * bump;
      return new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r);
    });
    const ringGeo = twistedSlab(outer, [internalGearOutline(RING, MODULE, 0.006)], DEPTH, herring((HELIX * rpSun) / rpRing), 10);
    squishFirstLayer(ringGeo, -DEPTH / 2, 0.012, 0.035);
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.castShadow = ringMesh.receiveShadow = true;
    tiltGroup.add(ringMesh);

    // Sun: hex socket in the middle, like the classic printed gear bearing.
    const sunGeo = twistedSlab(gearOutline(SUN, MODULE), [polygonOutline(6, 0.11, true, Math.PI / 6)], DEPTH, herring(-HELIX), 10);
    squishFirstLayer(sunGeo, -DEPTH / 2);
    const sun = new THREE.Mesh(sunGeo, gearMat);
    sun.castShadow = sun.receiveShadow = true;
    tiltGroup.add(sun);

    // Planets carry a round hole and spin in place on the (hidden) carrier.
    const planetGeo = twistedSlab(gearOutline(PLANET, MODULE), [circleOutline(0.05, 32, true)], DEPTH, herring((HELIX * rpSun) / ((MODULE * PLANET) / 2)), 10);
    squishFirstLayer(planetGeo, -DEPTH / 2);
    const planetAngles = [0, 1, 2].map((k) => Math.PI / 2 + (k * TAU) / 3);
    const planets = planetAngles.map((a) => {
      const m = new THREE.Mesh(planetGeo, gearMat);
      m.position.set(Math.cos(a) * orbit, Math.sin(a) * orbit, 0);
      m.castShadow = m.receiveShadow = true;
      tiltGroup.add(m);
      return m;
    });

    // A darker backing disc so the gaps between gears read as depth.
    const back = new THREE.Mesh(
      new THREE.CircleGeometry(rpRing + 0.05, 96),
      new THREE.MeshStandardMaterial({ color: '#2f4a52', roughness: 0.9 }),
    );
    back.position.z = -DEPTH / 2 - 0.004;
    back.receiveShadow = true;
    tiltGroup.add(back);

    const rotor = new Rotor({
      friction: 0.8,
      drag: 0.1,
      grip: 800,
      slip: 0.45,
      maxSpeed: 32,
      deadRadius: 0.2,
      // Faint cogging as ring teeth pass the planets.
      torque: (angle) => -1.6 * Math.sin(RING * angle),
    });
    const tilt = new Tilt(1.05, { hover: 0.1, press: 0.14, stiffness: 150, damping: 12 });
    const hum = ctx.sound.hum(220);

    /** Which part a finger turned: ring, sun, or planet k (turning around that planet's center). */
    interface Hold {
      id: number;
      cx: number;
      cy: number;
      ratio: number;
      last: number;
    }
    let hold: Hold | null = null;
    let lastTooth = 0;

    /** Gear angles from the ring's, phased so the teeth interlock. */
    const planetAngle = (k: number, tr: number) => {
      const phi = planetAngles[k];
      return phi - (TAU / PLANET) * (((phi - tr) * RING) / TAU - 0.5);
    };
    const sunAngle = (tp0: number) => {
      const phi = planetAngles[0];
      const fpSun = ((phi + Math.PI - tp0) * PLANET) / TAU;
      return phi - (TAU / SUN) * (0.5 - fpSun);
    };

    return {
      object: root,
      radius: 1.08,
      energy: () => smoothstep(0, 25, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        const tr = rotor.angle;
        ringMesh.rotation.z = tr;
        planets.forEach((m, k) => (m.rotation.z = planetAngle(k, tr)));
        sun.rotation.z = sunAngle(planetAngle(0, tr));

        const tooth = Math.round((tr * RING) / TAU);
        if (tooth !== lastTooth) {
          lastTooth = tooth;
          const sp = rotor.speed;
          ctx.sound.noiseHit({ level: 0.12 + 0.18 * smoothstep(0, 8, sp), freq: 1400 + sp * 25, q: 3, decay: 0.025, name: 'gear' });
          if (sp < 4 && rotor.held) ctx.haptic(3);
        }
        hum.set(smoothstep(3, 30, rotor.speed) * 0.6, smoothstep(3, 30, rotor.speed));
        tilt.update(dt, 0.006 * smoothstep(5, 30, rotor.speed), tr * 0.2);
        tilt.apply(tiltGroup);
      },
      pointerDown(p: FidgetPointer) {
        const r = Math.hypot(p.x, p.y);
        if (r > 1.25 || rotor.held) return false;
        if (r > rpRing - 0.02) {
          hold = { id: p.id, cx: 0, cy: 0, ratio: 1, last: Math.atan2(p.y, p.x) };
        } else if (r < rpSun + MODULE) {
          hold = { id: p.id, cx: 0, cy: 0, ratio: -SUN / RING, last: Math.atan2(p.y, p.x) };
        } else {
          // Nearest planet: turning it turns the ring by PLANET / RING.
          let best = 0;
          let bestD = Infinity;
          planets.forEach((m, k) => {
            const d = Math.hypot(p.x - m.position.x, p.y - m.position.y);
            if (d < bestD) {
              bestD = d;
              best = k;
            }
          });
          const c = planets[best].position;
          hold = { id: p.id, cx: c.x, cy: c.y, ratio: PLANET / RING, last: Math.atan2(p.y - c.y, p.x - c.x) };
        }
        rotor.grabBy(p.id, p.time, 1);
        tilt.press(p);
        return true;
      },
      pointerMove(p) {
        if (!hold || p.id !== hold.id) return;
        const a = Math.atan2(p.y - hold.cy, p.x - hold.cx);
        const r = Math.hypot(p.x - hold.cx, p.y - hold.cy);
        const d = wrap(a - hold.last);
        hold.last = a;
        // Little leverage right over the center of whatever you're turning.
        const lev = smoothstep(0.02, 0.12, r);
        rotor.moveBy(p.id, d * hold.ratio * lev, p.time, lev);
        tilt.press(p);
      },
      pointerUp(p) {
        if (!hold || p.id !== hold.id) return;
        rotor.releaseBy(p.id, p.time);
        hold = null;
        tilt.press(null);
      },
      hover(p) {
        tilt.hover(p);
      },
    };
  },
};
