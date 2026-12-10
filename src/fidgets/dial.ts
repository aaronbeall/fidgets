import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { outlinePolar, ring, slab } from '../core/shapes';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition } from '../core/types';

const NOTCHES = 12;
const TAU = Math.PI * 2;

/**
 * A chunky detented knob. Turn it slowly and it clicks into each notch;
 * flick it and it whirs through the notches before settling with a snap.
 */
export const dial: FidgetDefinition = {
  id: 'dial',
  name: 'Dial',
  position: place('turn', 1),
  unlock: mainUnlock('classic', 1),
  palette: { bgTop: '#f1e9e1', bgBottom: '#e2d0c3', ink: '#6b4c3f' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    const knobGroup = new THREE.Group();
    root.add(tiltGroup);

    const plateMat = new THREE.MeshPhysicalMaterial({
      color: '#f7f1eb',
      roughness: 0.55,
      clearcoat: 0.3,
      envMap: ctx.envMap,
      envMapIntensity: 0.5,
    });
    const plate = new THREE.Mesh(slab(outlinePolar(() => 1.08, 160), { depth: 0.08, bevel: 0.03 }), plateMat);
    plate.position.z = -0.12;
    plate.receiveShadow = true;
    plate.castShadow = true;
    tiltGroup.add(plate);

    // Notch lights around the plate.
    const dotGeo = new THREE.CircleGeometry(0.035, 24);
    const dots = Array.from({ length: NOTCHES }, (_, i) => {
      const a = Math.PI / 2 - (i / NOTCHES) * TAU;
      const m = new THREE.MeshBasicMaterial({ color: '#d8c6b8', transparent: true });
      const d = new THREE.Mesh(dotGeo, m);
      d.position.set(Math.cos(a) * 0.97, Math.sin(a) * 0.97, -0.075);
      tiltGroup.add(d);
      return { mat: m, glow: 0 };
    });
    const dotIdle = new THREE.Color('#d8c6b8');
    const dotLit = new THREE.Color('#e8825c');

    const knobMat = new THREE.MeshPhysicalMaterial({
      color: '#e59a7b',
      roughness: 0.5,
      clearcoat: 0.5,
      clearcoatRoughness: 0.4,
      envMap: ctx.envMap,
      envMapIntensity: 0.55,
    });
    const knobOutline = outlinePolar((a) => 0.8 - 0.035 * Math.pow(0.5 + 0.5 * Math.cos(24 * a), 3), 384);
    const knob = new THREE.Mesh(slab(knobOutline, { depth: 0.3, bevel: 0.08, bevelSegments: 8 }), knobMat);
    knob.position.z = 0.08;
    knob.castShadow = true;
    knob.receiveShadow = true;
    knobGroup.add(knob);

    // A soft inset top face and the indicator pip.
    const topMat = new THREE.MeshPhysicalMaterial({ color: '#eaa88b', roughness: 0.6, envMap: ctx.envMap, envMapIntensity: 0.4 });
    const top = new THREE.Mesh(new THREE.CircleGeometry(0.56, 96), topMat);
    top.position.z = 0.08 + 0.15 + 0.0015;
    knobGroup.add(top);
    const lip = new THREE.Mesh(ring(0.55, 0.6, 0.02, 0.008), knobMat);
    lip.position.z = top.position.z;
    knobGroup.add(lip);
    const pipMat = new THREE.MeshStandardMaterial({ color: '#fdf7f2', roughness: 0.3, envMap: ctx.envMap });
    const pip = new THREE.Mesh(new THREE.SphereGeometry(0.06, 32, 16), pipMat);
    pip.scale.z = 0.5;
    pip.position.set(0, 0.66, 0.08 + 0.15 + 0.01);
    knobGroup.add(pip);
    tiltGroup.add(knobGroup);

    const step = TAU / NOTCHES;
    const rotor = new Rotor({
      friction: 1.2,
      drag: 0.16,
      grip: 700,
      slip: 0.5,
      maxSpeed: 55,
      torque: (angle, v) => {
        // Detents: a gentle sine potential pulling toward each notch,
        // plus extra damping when slow so it settles crisply.
        const t = -38 * Math.sin(NOTCHES * angle);
        const settle = Math.abs(v) < 5 ? -6 * v : 0;
        return t + settle;
      },
    });
    const tilt = new Tilt(1.05, { hover: 0.1, press: 0.16, stiffness: 160, damping: 13 });

    let lastNotch = 0;

    return {
      object: root,
      radius: 1.1,
      energy: () => smoothstep(0, 30, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        knobGroup.rotation.z = rotor.angle;

        const notch = Math.round(rotor.angle / step);
        if (notch !== lastNotch) {
          const dir = Math.sign(notch - lastNotch);
          const speed = rotor.speed;
          ctx.sound.tick(0.35 + 0.4 * smoothstep(0, 25, speed), 0.9 + Math.min(speed, 30) * 0.006);
          if (speed < 10) ctx.haptic(6);
          // Light the dot under the pip (pip starts at 12 o'clock, clockwise = negative angle).
          const idx = (((-notch % NOTCHES) + NOTCHES) % NOTCHES);
          dots[idx].glow = 1;
          tilt.kick(0, dir * -0.15 * smoothstep(0, 6, speed));
          lastNotch = notch;
        }
        for (const d of dots) {
          d.glow *= Math.exp(-dt * 3.2);
          d.mat.color.copy(dotIdle).lerp(dotLit, d.glow);
        }
        tilt.update(dt, 0.008 * smoothstep(5, 40, rotor.speed), rotor.angle * 0.1);
        tilt.apply(tiltGroup);
      },
      pointerDown(p) {
        if (!rotor.grab(p)) return false;
        tilt.press(p);
        return true;
      },
      pointerMove(p) {
        rotor.move(p);
        if (rotor.held) tilt.press(p);
      },
      pointerUp(p) {
        rotor.release(p);
        tilt.press(null);
      },
      hover(p) {
        tilt.hover(p);
      },
    };
  },
};
