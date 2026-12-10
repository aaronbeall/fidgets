import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { place, mainUnlock } from '../core/layout';
import { outlinePolar, ring, slab } from '../core/shapes';
import { addGrating, rainbowHalo } from '../core/holo';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

/**
 * A holographic coin. Spin it, and lean it toward your pointer: a diffraction rainbow sweeps
 * across its face, wedges flash as they turn, and a halo of spilled colour slides over the
 * canvas around it. 1 turn = 1 spin.
 */
export const holoDisc: FidgetDefinition = {
  id: 'holo-disc',
  name: 'Holo Disc',
  position: place('turn', 3),
  unlock: mainUnlock('gyro-top', 3),
  palette: { bgTop: '#e9e8f0', bgBottom: '#cbc9da', ink: '#45435e' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    const spin = new THREE.Group();
    root.add(tiltGroup);
    tiltGroup.add(spin);

    const foil = new THREE.MeshPhysicalMaterial({ color: '#a7aab6', metalness: 1, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08, envMap: ctx.envMap, envMapIntensity: 0.9 });
    const holo = addGrating(foil, { wedges: 14, density: 2.1, strength: 1.5 });
    const face = new THREE.Mesh(slab(outlinePolar(() => 0.86, 160), { depth: 0.06, bevel: 0.02 }), foil);
    face.castShadow = face.receiveShadow = true;
    spin.add(face);
    // A plain CD-style inner ring and a center hub.
    const cdMat = new THREE.MeshPhysicalMaterial({ color: '#dfe2ea', metalness: 1, roughness: 0.15, envMap: ctx.envMap });
    addGrating(cdMat, { wedges: 0, density: 2.6, strength: 1.2 });
    const cd = new THREE.Mesh(ring(0.18, 0.34, 0.066, 0.01), cdMat);
    spin.add(cd);
    const rim = new THREE.Mesh(ring(0.84, 0.9, 0.09, 0.02), new THREE.MeshStandardMaterial({ color: '#e8e9ee', metalness: 1, roughness: 0.3, envMap: ctx.envMap }));
    rim.castShadow = true;
    spin.add(rim);
    const hub = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.16, 0.1, 48).rotateX(Math.PI / 2),
      new THREE.MeshPhysicalMaterial({ color: '#f1f0f5', roughness: 0.3, clearcoat: 1, envMap: ctx.envMap, envMapIntensity: 0.6 }),
    );
    tiltGroup.add(hub);

    // Spilled light: a rainbow halo on the canvas that slides with the disc's lean and turns with it.
    const spillMat = new THREE.MeshBasicMaterial({ map: rainbowHalo(), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const spill = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.4), spillMat);
    spill.position.z = -0.31;
    root.add(spill);

    const rotor = new Rotor({ friction: 0.5, drag: 0.04, grip: 900, slip: 0.4, maxSpeed: 55 });
    // A big lean toward the pointer so the rainbow is yours to steer.
    const tilt = new Tilt(0.9, { hover: 0.34, press: 0.22, stiffness: 90, damping: 9 });
    const hum = ctx.sound.hum(380);
    let shimmer = 0;

    return {
      object: root,
      radius: 0.95,
      energy: () => smoothstep(0, 35, rotor.speed),
      glow: () => 0.35 + 0.45 * smoothstep(3, 35, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        spin.rotation.z = rotor.angle;
        tilt.update(dt, 0.02 * smoothstep(5, 40, rotor.speed), rotor.angle * 0.15);
        tilt.apply(tiltGroup);
        holo.value = 1.2 + 0.8 * smoothstep(0, 30, rotor.speed);
        // Spill follows the lean (light bounces the way it tips) and brightens with speed.
        const lean = Math.hypot(tilt.x, tilt.y);
        spill.position.x = tilt.y * 3.2;
        spill.position.y = -tilt.x * 3.2;
        spill.rotation.z = rotor.angle * 0.5;
        const want = ctx.isFocused() ? 0.12 + 0.5 * smoothstep(0.03, 0.3, lean) + 0.25 * smoothstep(5, 30, rotor.speed) : 0.08;
        spillMat.opacity += (want - spillMat.opacity) * Math.min(1, dt * 3);
        // A glassy shimmer sound that rises with speed.
        shimmer += rotor.speed * dt;
        if (shimmer > 2.2) {
          shimmer = 0;
          ctx.sound.ring({ level: 0.05 + 0.1 * smoothstep(5, 40, rotor.speed), freq: 2600 + Math.random() * 1600, decay: 0.2, name: 'holo', gap: 0.05 });
        }
        hum.set(smoothstep(3, 45, rotor.speed) * 0.5, smoothstep(3, 50, rotor.speed));
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > 1.0 || !rotor.grab(p)) return false;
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
