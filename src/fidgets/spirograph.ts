import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { circleOutline, gearOutline, internalGearOutline, twistedSlab } from '../core/gears';
import { Trail } from '../core/trails';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

/** Ring and wheel teeth: 96:60 = 8:5, so a pattern closes after 5 laps with 8 lobes. */
const RING_TEETH = 96;
const WHEEL_TEETH = 60;
const MODULE = 1.8 / RING_TEETH;
const R_RING = (MODULE * RING_TEETH) / 2;
const R_WHEEL = (MODULE * WHEEL_TEETH) / 2;
/** Pen holes, as distance from the wheel's center. */
const HOLES = [0.42, 0.33, 0.24, 0.47, 0.15];
const HOLE_ANGLE = 0.9;
/** Hue start for each hole's ink. */
const INKS = [0.92, 0.55, 0.12, 0.75, 0.35];

/**
 * A spirograph: drag the toothed wheel around inside the ring and a glowing pen traces a
 * looping curve that fades slowly. Let go mid-swing and it keeps rolling. Tap the wheel to move
 * the pen to another hole (and another ink). 1 lap = 1 spin.
 */
export const spirograph: FidgetDefinition = {
  id: 'spirograph',
  name: 'Spirograph',
  position: place('flow', 3),
  unlock: mainUnlock('sand-garden', 3),
  palette: { bgTop: '#2c3352', bgBottom: '#151a2e', ink: '#e3e6f6' },

  create(ctx) {
    const root = new THREE.Group();

    // The ring: pastel, opaque, internal teeth.
    const ringGeo = twistedSlab(circleOutline(R_RING + 0.13, 160), [internalGearOutline(RING_TEETH, MODULE, 0.003)], 0.08, undefined, 1);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshPhysicalMaterial({ color: '#f4c6d6', roughness: 0.4, clearcoat: 0.6, envMap: ctx.envMap, envMapIntensity: 0.5 }));
    ring.castShadow = ring.receiveShadow = true;
    root.add(ring);

    // The wheel: translucent pastel acrylic with pen holes, so the line shows through.
    const holes = HOLES.map((d, i) => circleOutline(0.022, 20, true).map((p) => p.add(new THREE.Vector2(Math.cos(HOLE_ANGLE + i * 1.25) * d, Math.sin(HOLE_ANGLE + i * 1.25) * d))));
    holes.push(circleOutline(0.05, 24, true));
    const wheelGeo = twistedSlab(gearOutline(WHEEL_TEETH, MODULE), holes, 0.05, undefined, 1);
    const wheelMat = new THREE.MeshPhysicalMaterial({
      color: '#b9e6dc',
      roughness: 0.25,
      clearcoat: 1,
      transparent: true,
      opacity: 0.62,
      envMap: ctx.envMap,
      envMapIntensity: 0.6,
      depthWrite: false,
    });
    const wheel = new THREE.Mesh(wheelGeo, wheelMat);
    wheel.renderOrder = 3;
    wheel.castShadow = true;
    root.add(wheel);
    // Pen tip: a small glowing dot in the active hole.
    const tipMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2, 2, 2) });
    const tip = new THREE.Mesh(new THREE.CircleGeometry(0.02, 20), tipMat);
    tip.renderOrder = 4;
    root.add(tip);

    // The line. Two pens' worth: changing holes starts a fresh line while the old one fades.
    let hole = 0;
    const lines = [0, 1].map(() => {
      const line = { hue: INKS[0], trail: null as unknown as Trail };
      line.trail = new Trail({
        length: 7000,
        fade: 32,
        width: 0.02,
        taper: 1,
        ramp: (t, out) => out.setHSL((line.hue + t * 0.45) % 1, 0.85, 0.66 - 0.12 * t),
        additive: true,
        intensity: 1.35,
        spacing: 0.01,
      });
      line.trail.mesh.position.z = -0.03;
      root.add(line.trail.mesh);
      return line;
    });
    let current = 0;
    let trail = lines[0].trail;

    const rotor = new Rotor({ friction: 0.35, drag: 0.05, grip: 600, slip: 0.5, maxSpeed: 22, deadRadius: 0.25 });
    let theta = 0;
    let hold: { id: number; x: number; y: number; t: number; moved: number } | null = null;
    let toothAcc = 0;
    const hum = ctx.sound.hum(240);

    const pen = new THREE.Vector2();
    function penAt(th: number, out: THREE.Vector2) {
      const cx = Math.cos(th) * (R_RING - R_WHEEL);
      const cy = Math.sin(th) * (R_RING - R_WHEEL);
      const phi = (-th * (R_RING - R_WHEEL)) / R_WHEEL;
      const a = phi + HOLE_ANGLE + hole * 1.25;
      return out.set(cx + Math.cos(a) * HOLES[hole], cy + Math.sin(a) * HOLES[hole]);
    }

    function place_(th: number) {
      wheel.position.set(Math.cos(th) * (R_RING - R_WHEEL), Math.sin(th) * (R_RING - R_WHEEL), 0);
      // Rolling without slipping, phased so the teeth mesh.
      wheel.rotation.z = (-th * (R_RING - R_WHEEL)) / R_WHEEL - Math.PI / WHEEL_TEETH;
      penAt(th, pen);
      tip.position.set(pen.x, pen.y, 0.035);
    }

    // Start with a whole rosette drawn (5 laps closes the 8:5 pattern) so it's clear what it does.
    for (let k = 0; k <= 4000; k++) {
      theta = (k / 4000) * Math.PI * 2 * 5;
      penAt(theta, pen);
      trail.push(pen.x, pen.y);
    }
    rotor.angle = theta;
    place_(theta);

    return {
      object: root,
      radius: 1.05,
      energy: () => smoothstep(0, 12, rotor.speed),
      glow: () => 0.4 + 0.3 * smoothstep(0, 10, rotor.speed),
      update(dt) {
        const before = rotor.angle;
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        const after = rotor.angle;
        // Draw the pen path in small steps so fast laps stay smooth curves.
        const steps = Math.min(400, Math.ceil(Math.abs(after - before) / 0.006));
        for (let s = 1; s <= steps; s++) {
          penAt(before + ((after - before) * s) / steps, pen);
          trail.push(pen.x, pen.y);
        }
        theta = after;
        place_(theta);
        for (const l of lines) l.trail.update(dt);
        // Gear chatter: a soft tick every few teeth, and a pen whisper.
        toothAcc += (Math.abs(after - before) * RING_TEETH) / (Math.PI * 2);
        if (toothAcc > 6) {
          toothAcc = 0;
          ctx.sound.tick(0.08 + 0.1 * smoothstep(0, 10, rotor.speed), 1.6);
        }
        hum.set(smoothstep(0.3, 10, rotor.speed) * 0.35, smoothstep(0, 14, rotor.speed));
      },
      pointerDown(p: FidgetPointer) {
        const r = Math.hypot(p.x, p.y);
        if (r > R_RING + 0.15) return false;
        const onWheel = Math.hypot(p.x - wheel.position.x, p.y - wheel.position.y) < R_WHEEL + 0.05;
        // The ring itself is fixed; grabbing anywhere inside rolls the wheel toward your finger.
        if (!rotor.grab(p)) return false;
        hold = { id: p.id, x: p.x, y: p.y, t: p.time, moved: onWheel ? 0 : 1 };
        return true;
      },
      pointerMove(p) {
        rotor.move(p);
        if (hold && hold.id === p.id) hold.moved = Math.max(hold.moved, Math.hypot(p.x - hold.x, p.y - hold.y));
      },
      pointerUp(p) {
        rotor.release(p);
        if (hold && hold.id === p.id && hold.moved < 0.04 && p.time - hold.t < 0.3) {
          // Tap on the wheel: next hole, new ink. The line so far stays and fades.
          hole = (hole + 1) % HOLES.length;
          current = 1 - current;
          lines[current].hue = INKS[hole];
          trail = lines[current].trail;
          trail.clear();
          ctx.sound.pop(0.35, 1.4);
          ctx.haptic(5);
        }
        hold = null;
      },
    };
  },
};
