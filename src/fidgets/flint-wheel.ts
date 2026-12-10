import * as THREE from 'three';
import { glowTexture } from '../core/glow';
import { Rotor, smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { outlinePolar, slab } from '../core/shapes';
import { ParticleSystem } from '../core/particles';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const R = 0.34;
const WIDTH = 0.42;
/** Where the flint touches the wheel (front-bottom), in the fidget's plane. */
const CONTACT = new THREE.Vector3(0, -R, 0.12);
/** Sparks bounce off this floor (near the bottom of the screen). */
const FLOOR = -1.45;
const MAX_SPARKS = 900;

/**
 * A lighter's flint wheel, big. Flick the knurled steel wheel downward (drag down across it)
 * and it rasps against the flint, throwing showers of hot sparks that streak, bounce off the
 * floor and die out. Faster flicks, bigger showers. 1 turn = 1 spin.
 */
export const flintWheel: FidgetDefinition = {
  id: 'flint-wheel',
  name: 'Flint Wheel',
  position: place('turn', 5),
  unlock: mainUnlock('hue-wheel', 5),
  palette: { bgTop: '#34303a', bgBottom: '#17151b', ink: '#efe2d6' },

  create(ctx) {
    const root = new THREE.Group();
    const wheelGroup = new THREE.Group();
    wheelGroup.position.y = 0.12;
    root.add(wheelGroup);

    // The wheel: a knurled steel cylinder turning about the x axis.
    const knurl = outlinePolar((a) => R + 0.018 * Math.pow(Math.abs(Math.sin(a * 21)), 0.6), 420);
    const wheelGeo = slab(knurl, { depth: WIDTH, bevel: 0.01, bevelSegments: 2 }).rotateY(Math.PI / 2);
    const steel = new THREE.MeshStandardMaterial({ color: '#7b7f86', metalness: 1, roughness: 0.32, envMap: ctx.envMap });
    const wheel = new THREE.Mesh(wheelGeo, steel);
    wheel.castShadow = true;
    wheelGroup.add(wheel);
    // Cross-hatch knurl lines on the face read as diagonal grooves when it turns.
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, WIDTH + 0.12, 24).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#c9b27a', metalness: 1, roughness: 0.25, envMap: ctx.envMap }));
    wheelGroup.add(hub);
    // Side cheeks of the housing.
    const cheekMat = new THREE.MeshStandardMaterial({ color: '#c9b27a', metalness: 1, roughness: 0.3, envMap: ctx.envMap });
    for (const s of [-1, 1]) {
      const cheek = new THREE.Mesh(slab(outlinePolar(() => R * 0.75, 48), { depth: 0.05, bevel: 0.015 }).rotateY(Math.PI / 2), cheekMat);
      cheek.position.x = s * (WIDTH / 2 + 0.05);
      cheek.castShadow = true;
      wheelGroup.add(cheek);
    }
    // The flint, pressed up from below in a tube.
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.5, 24), cheekMat);
    tube.position.set(0, -R - 0.27, 0.02);
    tube.castShadow = true;
    root.add(tube);
    const flint = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.08, 16), new THREE.MeshStandardMaterial({ color: '#4a4a4e', roughness: 0.9 }));
    flint.position.set(0, -R + 0.08, 0.02);
    root.add(flint);

    // Sparks: glowing heads plus streak lines.
    const sparks = new ParticleSystem(MAX_SPARKS, { size: 0.028, additive: true, intensity: 1.5, shrink: 0.8, softness: 0.6 });
    sparks.gravity.set(0, -5.5, 0);
    sparks.drag = 0.7;
    root.add(sparks.points);
    sparks.onStep = (i, h) => {
      const k = i * 3;
      if (sparks.pos[k + 1] < FLOOR && sparks.vel[k + 1] < 0) {
        sparks.vel[k + 1] *= -0.45;
        sparks.vel[k] *= 0.7;
        sparks.life[i] *= 0.6;
      }
      void h;
    };
    const streakPos = new Float32Array(MAX_SPARKS * 2 * 3);
    const streakCol = new Float32Array(MAX_SPARKS * 2 * 3);
    const streakGeo = new THREE.BufferGeometry();
    streakGeo.setAttribute('position', new THREE.BufferAttribute(streakPos, 3).setUsage(THREE.DynamicDrawUsage));
    streakGeo.setAttribute('color', new THREE.BufferAttribute(streakCol, 3).setUsage(THREE.DynamicDrawUsage));
    const streaks = new THREE.LineSegments(streakGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    streaks.frustumCulled = false;
    root.add(streaks);
    const hot = new THREE.Color(1.9, 1.0, 0.3);
    const warm = new THREE.Color(1.5, 0.45, 0.08);

    // A warm flash at the contact while sparking.
    const flashMat = new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(2, 1.1, 0.4), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const flash = new THREE.Sprite(flashMat);
    flash.scale.setScalar(0.35);
    flash.position.copy(CONTACT).add(new THREE.Vector3(0, 0.12, 0));
    root.add(flash);

    const rotor = new Rotor({ friction: 2.2, drag: 0.2, grip: 900, slip: 0.4, maxSpeed: 60 });
    let hold: { id: number; y: number } | null = null;
    let emitAcc = 0;
    let rasp = 0;
    let lastAngle = 0;

    return {
      object: root,
      radius: 0.75,
      energy: () => Math.max(smoothstep(0, 30, rotor.speed), Math.min(1, sparks.count / 300)),
      glow: () => 0.35 + 0.55 * Math.min(1, sparks.count / 200),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        wheel.rotation.x = rotor.angle;
        // Only downward (toward the flint) turning strikes sparks.
        const strike = Math.max(0, rotor.velocity);
        const rate = strike > 2 ? (strike - 2) * 45 : 0;
        emitAcc += rate * dt * (ctx.reducedMotion ? 0.5 : 1);
        while (emitAcc >= 1) {
          emitAcc -= 1;
          const sp = 1.5 + strike * 0.09 * (0.5 + Math.random());
          // Thrown forward-down off the wheel's surface, fanned out.
          const a = -Math.PI * 0.5 - 0.9 + (Math.random() - 0.5) * 1.4;
          const side = (Math.random() - 0.5) * WIDTH;
          sparks.emit({
            x: CONTACT.x + side,
            y: CONTACT.y + 0.12,
            z: CONTACT.z + 0.08,
            vx: Math.cos(a) * sp * (Math.random() < 0.5 ? -1 : 1) * 0.6 + side * 2,
            vy: Math.sin(a) * sp * 0.4 + Math.random() * 1.2,
            vz: Math.random() * 0.6,
            life: 0.5 + Math.random() * 0.9,
            color: Math.random() < 0.5 ? hot : warm,
            size: 0.03 + Math.random() * 0.03,
          });
        }
        sparks.update(dt);
        // Streaks behind each spark, a few frames long.
        const n = sparks.count;
        for (let i = 0; i < n; i++) {
          const k = i * 3;
          const t = sparks.life[i] / sparks.maxLife[i];
          const v = i * 6;
          streakPos[v] = sparks.pos[k];
          streakPos[v + 1] = sparks.pos[k + 1];
          streakPos[v + 2] = sparks.pos[k + 2];
          streakPos[v + 3] = sparks.pos[k] - sparks.vel[k] * 0.05;
          streakPos[v + 4] = sparks.pos[k + 1] - sparks.vel[k + 1] * 0.05;
          streakPos[v + 5] = sparks.pos[k + 2] - sparks.vel[k + 2] * 0.05;
          const b = Math.min(1, t * 2);
          streakCol.set([2.2 * b, 1.1 * b, 0.35 * b, 0, 0, 0], v);
        }
        streakGeo.setDrawRange(0, n * 2);
        streakGeo.attributes.position.needsUpdate = true;
        streakGeo.attributes.color.needsUpdate = true;
        flashMat.opacity += ((rate > 0 ? Math.min(0.9, rate / 400) : 0) - flashMat.opacity) * Math.min(1, dt * 20);
        // Rasp of the knurl on flint.
        rasp += Math.abs(rotor.angle - lastAngle) * 21 / (Math.PI * 2);
        lastAngle = rotor.angle;
        if (rasp > 2) {
          rasp = 0;
          if (strike > 1) ctx.sound.noiseHit({ level: 0.06 + 0.16 * smoothstep(2, 40, strike), freq: 4200, q: 0.8, decay: 0.03, type: 'highpass', name: 'rasp', gap: 0.012 });
        }
        if (rate > 0 && Math.random() < dt * rate * 0.05) ctx.sound.noiseHit({ level: 0.08, freq: 6500, q: 3, decay: 0.015, name: 'crackle', gap: 0.02 });
      },
      pointerDown(p: FidgetPointer) {
        if (hold || Math.abs(p.x) > WIDTH / 2 + 0.25 || Math.abs(p.y - wheelGroup.position.y) > R + 0.25) return false;
        hold = { id: p.id, y: p.y };
        rotor.grabBy(p.id, p.time, 1);
        return true;
      },
      pointerMove(p) {
        if (!hold || hold.id !== p.id) return;
        // The front surface follows the finger: dragging down turns it toward the flint.
        rotor.moveBy(p.id, -(p.y - hold.y) / R, p.time, 1);
        hold.y = p.y;
      },
      pointerUp(p) {
        if (!hold || hold.id !== p.id) return;
        rotor.releaseBy(p.id, p.time);
        hold = null;
      },
    };
  },
};
