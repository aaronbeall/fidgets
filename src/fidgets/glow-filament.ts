import * as THREE from 'three';
import { glowTexture } from '../core/glow';
import { Rotor, smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { printMaterial } from '../core/print';
import { circlePath, outlineFromSDF, ring, sdCircle, slab, smoothUnion } from '../core/shapes';
import { Trail } from '../core/trails';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const LOBE_D = 0.62;
const LOBE_R = 0.3;
const HUB_R = 0.36;
const DEPTH = 0.16;
/** Seconds of holding still to charge fully. */
const CHARGE_TIME = 2.2;
/** How long the glow takes to fade to about a third. */
const AFTERGLOW = 22;
const GREEN = new THREE.Color(0.15, 1.0, 0.3);
const Z = new THREE.Vector3(0, 0, 1);
const PALE = new THREE.Color('#e4e9d6');
const DIM = new THREE.Color('#1c2019');

/**
 * A spinner printed in glow-in-the-dark filament. Hold a finger on it to charge it (a little UV
 * torch lights it up), then spin it: the room goes dark, the pale plastic glows green and the
 * lobes leave phosphor trails. The glow fades slowly; charge it again any time.
 * 1 turn = 1 spin.
 */
export const glowFilament: FidgetDefinition = {
  id: 'glow-filament',
  name: 'Glow Filament',
  position: place('print', 5, 1),
  unlock: sideUnlock('hot-end', 5),
  palette: { bgTop: '#d9dcd2', bgBottom: '#b7bcae', ink: '#3b4236' },

  create(ctx) {
    const root = new THREE.Group();
    const spin = new THREE.Group();
    root.add(spin);

    const lobes = [0, 1, 2].map((i) => {
      const a = Math.PI / 2 + (i * Math.PI * 2) / 3;
      return new THREE.Vector2(Math.cos(a) * LOBE_D, Math.sin(a) * LOBE_D);
    });
    // A chunky printed tri-spinner: lobes with a ring of small holes, like a light-weighted print.
    const sdf = smoothUnion(0.3, sdCircle(0, 0, HUB_R), ...lobes.map((l) => sdCircle(l.x, l.y, LOBE_R)));
    const holes = [circlePath(0, 0, 0.2)];
    for (const l of lobes) {
      holes.push(circlePath(l.x, l.y, 0.1));
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + Math.atan2(l.y, l.x);
        holes.push(circlePath(l.x + Math.cos(a) * 0.19, l.y + Math.sin(a) * 0.19, 0.045, 24));
      }
    }
    const bodyGeo = slab(outlineFromSDF(sdf, 300), { depth: DEPTH, bevel: 0.025, holes });
    const bodyMat = printMaterial({ color: '#e4e9d6', layer: 0.02, envMap: ctx.envMap, roughness: 0.6 });
    bodyMat.emissive = GREEN.clone();
    bodyMat.emissiveIntensity = 0;
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.castShadow = body.receiveShadow = true;
    spin.add(body);

    // A steel bearing in the hub and a printed cap on top that stays still under the finger.
    const metal = new THREE.MeshStandardMaterial({ color: '#d9dde2', metalness: 1, roughness: 0.25, envMap: ctx.envMap });
    spin.add(new THREE.Mesh(ring(0.13, 0.2, DEPTH * 0.92, 0.015), metal));
    const capMat = printMaterial({ color: '#e4e9d6', layer: 0.02, envMap: ctx.envMap, roughness: 0.6 });
    capMat.emissive = GREEN.clone();
    capMat.emissiveIntensity = 0;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.16, 0.08, 48).rotateX(Math.PI / 2), capMat);
    cap.position.z = DEPTH / 2 + 0.03;
    cap.castShadow = true;
    root.add(cap);

    // The UV torch: a violet glow where the finger rests while charging.
    const torch = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(0.7, 0.35, 1.6), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
    torch.scale.setScalar(0.5);
    torch.position.z = DEPTH;
    root.add(torch);

    const phosphor = (t: number, out: THREE.Color) => out.setRGB(0.08 * (1 - t), 0.9 * (1 - t * 0.6), 0.25 * (1 - t * 0.7));
    const trails = lobes.map(() => {
      const tr = new Trail({ length: 120, fade: 0.7, width: 0.12, taper: 0.3, ramp: phosphor, additive: true, intensity: 0, spacing: 0.015 });
      tr.mesh.position.z = -0.02;
      root.add(tr.mesh);
      return tr;
    });

    const rotor = new Rotor({ friction: 0.26, drag: 0.045, grip: 1000, slip: 0.4, maxSpeed: 75 });
    const hum = ctx.sound.hum(140);
    const buzz = ctx.sound.hum(900);
    let charge = 0;
    let charging = 0;
    let focus = 0;
    let press: { id: number; x: number; y: number; t: number; moved: number } | null = null;
    const tip = new THREE.Vector3();

    const uniforms = { uDark: { value: 0 } };
    const screen: ScreenEffect = {
      uniforms,
      head: 'uniform float uDark;',
      main: /* glsl */ `
        vec4 base = texture2D(tDiffuse, vUv);
        vec3 col = base.rgb;
        // The room goes dark; only green glow keeps its light.
        float glowy = clamp((col.g - max(col.r, col.b)) * 3.0, 0.0, 1.0);
        float k = uAmount * uDark * (1.0 - glowy);
        col = mix(col, col * vec3(0.015, 0.018, 0.02), k);
        color = vec4(col, base.a);`,
      amount: () => focus,
    };

    return {
      object: root,
      radius: 1.0,
      screen,
      energy: () => Math.max(smoothstep(0, 40, rotor.speed), charging * 0.6),
      glow: () => 0.3 + 0.6 * charge,
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        spin.rotation.z = rotor.angle;

        // A finger resting still on it charges it.
        const still = press && press.moved < 0.05 && rotor.speed < 1.5;
        charging += ((still ? 1 : 0) - charging) * Math.min(1, dt * 6);
        if (still) charge = Math.min(1, charge + dt / CHARGE_TIME);
        else charge *= Math.exp(-dt / AFTERGLOW);
        if (press) torch.position.set(press.x, press.y, DEPTH);
        torch.material.opacity = charging;
        torch.scale.setScalar(0.42 + 0.06 * Math.sin(performance.now() / 90));

        // Phosphor: bright when fresh, with a long dim tail.
        const lum = Math.pow(charge, 1.3);
        bodyMat.emissiveIntensity = capMat.emissiveIntensity = lum * 1.5;
        // In the dark the pale plastic itself goes unseen; only its glow shows.
        const dark = smoothstep(0.03, 0.5, charge) * focus;
        bodyMat.color.copy(PALE).lerp(DIM, dark);
        capMat.color.copy(bodyMat.color);
        for (let k = 0; k < 3; k++) {
          tip.set(lobes[k].x, lobes[k].y, 0).applyAxisAngle(Z, rotor.angle).multiplyScalar(1 + (LOBE_R - 0.02) / LOBE_D);
          trails[k].push(tip.x, tip.y, -0.02);
          trails[k].update(dt);
          trails[k].mesh.visible = lum > 0.01;
          trails[k].setIntensity(lum * 1.2 * smoothstep(2, 15, rotor.speed));
        }
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2);
        uniforms.uDark.value = smoothstep(0.03, 0.5, charge) * (ctx.reducedMotion ? 0.6 : 1);
        const focused = ctx.isFocused();
        hum.set(focused ? smoothstep(2, 50, rotor.speed) : 0, smoothstep(5, 70, rotor.speed));
        buzz.set(focused ? charging * 0.25 : 0, 0.2 + 0.6 * charge);
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > LOBE_D + LOBE_R + 0.08) return false;
        if (!rotor.grab(p)) return false;
        press = { id: p.id, x: p.x, y: p.y, t: p.time, moved: 0 };
        return true;
      },
      pointerMove(p) {
        rotor.move(p);
        if (press && p.id === press.id) {
          press.moved += Math.hypot(p.x - press.x, p.y - press.y);
          press.x = p.x;
          press.y = p.y;
        }
      },
      pointerUp(p) {
        rotor.release(p);
        if (press && p.id === press.id) press = null;
      },
      dispose() {
        hum.set(0, 0);
        buzz.set(0, 0);
      },
    };
  },
};
