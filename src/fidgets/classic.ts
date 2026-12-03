import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { circlePath, outlineFromSDF, radialTexture, ring, sdCircle, slab, smoothUnion } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

/** The classic three-lobed spinner. Grab, drag, flick. */
export const classic: FidgetDefinition = {
  id: 'classic',
  name: 'Classic',
  position: [0, 0],
  palette: { bgTop: '#e4ede9', bgBottom: '#c9dbd5', ink: '#3d5a55' },

  create(ctx) {
    const LOBE_D = 0.72;
    const LOBE_R = 0.4;
    const HUB_R = 0.46;
    const DEPTH = 0.2;

    const lobes = [0, 1, 2].map((i) => {
      const a = Math.PI / 2 + (i * Math.PI * 2) / 3;
      return new THREE.Vector2(Math.cos(a) * LOBE_D, Math.sin(a) * LOBE_D);
    });

    const sdf = smoothUnion(0.34, sdCircle(0, 0, HUB_R), ...lobes.map((l) => sdCircle(l.x, l.y, LOBE_R)));
    const bodyGeo = slab(outlineFromSDF(sdf, 300), {
      depth: DEPTH,
      bevel: 0.05,
      holes: [circlePath(0, 0, 0.27), ...lobes.map((l) => circlePath(l.x, l.y, 0.25))],
    });

    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: '#7fb0a6',
      roughness: 0.42,
      clearcoat: 0.6,
      clearcoatRoughness: 0.35,
      envMap: ctx.envMap,
      envMapIntensity: 0.6,
    });
    const metal = new THREE.MeshStandardMaterial({
      color: '#e9ecef',
      metalness: 1,
      roughness: 0.22,
      envMap: ctx.envMap,
    });
    const dark = new THREE.MeshStandardMaterial({ color: '#5d6b70', metalness: 0.8, roughness: 0.35, envMap: ctx.envMap });
    const capMat = new THREE.MeshPhysicalMaterial({
      color: '#f4f1ea',
      roughness: 0.3,
      clearcoat: 1,
      clearcoatRoughness: 0.2,
      envMap: ctx.envMap,
      envMapIntensity: 0.7,
    });

    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    const spin = new THREE.Group();
    root.add(tiltGroup);
    tiltGroup.add(spin);

    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.castShadow = true;
    body.receiveShadow = true;
    spin.add(body);

    // Weighted bearings in each lobe.
    const weightRing = ring(0.17, 0.255, DEPTH * 0.95, 0.02);
    const weightCore = new THREE.CylinderGeometry(0.17, 0.17, DEPTH * 0.7, 40).rotateX(Math.PI / 2);
    for (const l of lobes) {
      const w = new THREE.Mesh(weightRing, metal);
      w.position.set(l.x, l.y, 0);
      w.castShadow = true;
      const core = new THREE.Mesh(weightCore, dark);
      core.position.copy(w.position);
      spin.add(w, core);
    }

    // Center bearing spins with the body; the cap stays put under your finger.
    const bearing = new THREE.Mesh(ring(0.18, 0.275, DEPTH * 0.95, 0.02), metal);
    spin.add(bearing);
    // Little bearing balls for detail.
    const ballGeo = new THREE.SphereGeometry(0.032, 16, 12);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const b = new THREE.Mesh(ballGeo, metal);
      b.position.set(Math.cos(a) * 0.225, Math.sin(a) * 0.225, DEPTH * 0.5);
      spin.add(b);
    }
    const capGeo = new THREE.CylinderGeometry(0.2, 0.21, 0.1, 64).rotateX(Math.PI / 2);
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.z = DEPTH / 2 + 0.03;
    cap.castShadow = true;
    const capDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 48, 16, 0, Math.PI * 2, 0, 0.5).rotateX(Math.PI / 2),
      capMat,
    );
    capDome.position.z = cap.position.z + 0.05 - 0.2 * Math.cos(0.5);
    tiltGroup.add(cap, capDome);

    // Motion blur veil: fades in as it gets fast.
    const blurTex = radialTexture([
      [0, 'rgba(255,255,255,0)'],
      [0.25, 'rgba(255,255,255,0)'],
      [0.55, 'rgba(255,255,255,1)'],
      [0.82, 'rgba(255,255,255,0.75)'],
      [1, 'rgba(255,255,255,0)'],
    ]);
    const blurMat = new THREE.MeshBasicMaterial({
      map: blurTex,
      color: '#9cc4bb',
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const blur = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 2.5), blurMat);
    blur.position.z = DEPTH / 2 + 0.005;
    tiltGroup.add(blur);

    const rotor = new Rotor({ friction: 0.28, drag: 0.045, grip: 1000, slip: 0.4, maxSpeed: 75 });
    const tilt = new Tilt(1.1);
    const hum = ctx.sound.hum(140);

    return {
      object: root,
      radius: 1.15,
      energy: () => smoothstep(0, 40, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        spin.rotation.z = rotor.angle;
        const e = smoothstep(4, 45, rotor.speed);
        tilt.update(dt, 0.012 * e, rotor.angle * 0.08);
        tilt.apply(tiltGroup);
        blurMat.opacity = 0.55 * smoothstep(12, 55, rotor.speed);
        hum.set(smoothstep(2, 50, rotor.speed), smoothstep(5, 70, rotor.speed));
      },
      pointerDown(p: FidgetPointer) {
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
