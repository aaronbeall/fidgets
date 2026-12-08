import * as THREE from 'three';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const HALF = 0.42;
const CORNER_R = 0.09;

/**
 * A sticker on the world. Grab it anywhere and drag: the whole screen peels back from that point
 * like a sticker, folding over with its pale paper back, and underneath is the world in negative
 * with neon edges and a grid. Let go and it slaps back flat. 1 peel = 1 spin.
 */
export const realityPeel: FidgetDefinition = {
  id: 'reality-peel',
  name: 'Reality Peel',
  position: place('touch', 6),
  unlock: mainUnlock('plasma-globe', 6),
  palette: { bgTop: '#e3dde6', bgBottom: '#c7bfcd', ink: '#43384b' },

  create(ctx) {
    const root = new THREE.Group();

    // The sticker: a retro sunset in a white border with rounded corners, a hint of its bottom-right
    // corner lifting.
    const shape = new THREE.Shape();
    const h = HALF;
    const r = CORNER_R;
    shape.moveTo(-h + r, -h);
    shape.lineTo(h - r * 2.2, -h);
    shape.lineTo(h, -h + r * 2.2);
    shape.lineTo(h, h - r);
    shape.quadraticCurveTo(h, h, h - r, h);
    shape.lineTo(-h + r, h);
    shape.quadraticCurveTo(-h, h, -h, h - r);
    shape.lineTo(-h, -h + r);
    shape.quadraticCurveTo(-h, -h, -h + r, -h);
    const stickerMat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP;
        float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
        void main() {
          vec2 p = vP / ${HALF.toFixed(3)};
          vec3 col = vec3(0.97, 0.96, 0.94);
          float inner = box(p, vec2(0.84), 0.16);
          if (inner < 0.0) {
            // Sky: violet to tangerine.
            float y = p.y * 0.5 + 0.5;
            col = mix(vec3(0.98, 0.5, 0.25), vec3(0.32, 0.12, 0.45), smoothstep(0.15, 0.95, y));
            // The sun, cut by stripes toward its bottom.
            vec2 sp = p - vec2(0.0, 0.05);
            float sun = length(sp);
            float stripes = step(0.5, fract((sp.y + 0.6) * 9.0)) + step(0.0, sp.y + 0.05);
            if (sun < 0.48 && stripes > 0.5) col = mix(vec3(1.0, 0.85, 0.35), vec3(1.0, 0.4, 0.45), smoothstep(0.4, -0.45, sp.y));
            // Mountains.
            float m = -0.35 + 0.18 * abs(fract(p.x * 1.3 + 0.2) - 0.5) * 2.0 - 0.06 * sin(p.x * 7.0);
            if (p.y < m) col = vec3(0.16, 0.08, 0.26);
            // Glossy vinyl sheen.
            col += 0.08 * smoothstep(0.2, 0.0, abs(p.x + p.y - 0.5));
          }
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const sticker = new THREE.Mesh(new THREE.ShapeGeometry(shape, 12), stickerMat);
    sticker.position.z = 0.005;
    sticker.receiveShadow = true;
    root.add(sticker);
    // The lifted corner: a little triangle of paper back, curled up toward the viewer.
    const tri = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(h - r * 2.2, -h, 0),
      new THREE.Vector3(h, -h + r * 2.2, 0),
      new THREE.Vector3(h - r * 2.2 + 0.03, -h + r * 2.2 - 0.03 + 0.03, 0.05),
    ]);
    tri.computeVertexNormals();
    const corner = new THREE.Mesh(tri, new THREE.MeshStandardMaterial({ color: '#f1efe9', roughness: 0.7, side: THREE.DoubleSide }));
    corner.castShadow = true;
    root.add(corner);
    // A thin shadow under the sticker's edge, so it sits on the canvas.
    const under = new THREE.Mesh(sticker.geometry, new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.1, depthWrite: false }));
    under.scale.setScalar(1.015);
    under.position.set(0.01, -0.014, -0.001);
    root.add(under);

    // Peel state: the grab point C and where the peel has reached, F (springing back when let go).
    const C = new THREE.Vector2();
    const F = new THREE.Vector2();
    const V = new THREE.Vector2();
    let finger: { id: number; x: number; y: number } | null = null;
    let peelMax = 0;
    let focus = 0;
    let shake = 0;
    let wasOpen = false;
    const rustle = ctx.sound.hum(2400);

    const uniforms = {
      uC: { value: new THREE.Vector2() },
      uF: { value: new THREE.Vector2() },
      uShake: { value: new THREE.Vector2() },
    };
    const screen: ScreenEffect = {
      uniforms,
      head: /* glsl */ `
        uniform vec2 uC;
        uniform vec2 uF;
        uniform vec2 uShake;
        bool inScreen(vec2 uv) { return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0; }
        vec3 underworld(vec2 uv, vec2 l) {
          // The world in negative, its edges traced in neon, over a slowly moving grid.
          vec3 c = texture2D(tDiffuse, uv).rgb;
          float e = 0.0025;
          vec3 dx = texture2D(tDiffuse, uv + vec2(e, 0.0)).rgb - texture2D(tDiffuse, uv - vec2(e, 0.0)).rgb;
          vec3 dy = texture2D(tDiffuse, uv + vec2(0.0, e)).rgb - texture2D(tDiffuse, uv - vec2(0.0, e)).rgb;
          float edge = clamp(length(dx) + length(dy), 0.0, 1.0);
          vec3 neg = (1.0 - clamp(c, 0.0, 1.0)) * vec3(0.12, 0.08, 0.2);
          vec2 g = abs(fract(l * 4.0 + vec2(0.0, uTime * 0.15)) - 0.5);
          float grid = smoothstep(0.47, 0.5, max(g.x, g.y));
          vec3 col = neg + vec3(0.02, 0.0, 0.05);
          col += vec3(0.9, 0.2, 0.8) * grid * 0.35;
          col += vec3(0.2, 1.4, 1.6) * edge * 1.6;
          return col;
        }`,
      main: /* glsl */ `
        vec2 l = toLocal(vUv);
        vec4 base = texture2D(tDiffuse, vUv + uShake);
        vec2 dv = uF - uC;
        float len = length(dv);
        vec3 col = base.rgb;
        if (len > 0.002) {
          vec2 n = dv / len;
          vec2 m = (uC + uF) * 0.5;
          float d = dot(l - m, n);
          if (d < 0.0) {
            // Peeled off: the world underneath, shaded where the lifted flap hangs over it.
            col = underworld(vUv, l);
            col *= 1.0 - 0.55 * exp(d * 9.0);
          } else {
            vec2 q = l - 2.0 * d * n;
            vec2 quv = toUv(q);
            if (inScreen(quv)) {
              // The flap, folded over: plain paper back, rounder (brighter) near the fold.
              float shade = 0.78 + 0.18 * smoothstep(0.0, 0.6, d) + 0.12 * exp(-d * 30.0);
              col = vec3(0.95, 0.94, 0.91) * shade;
              // A faint ghost of what was printed on the front, showing through.
              col = mix(col, texture2D(tDiffuse, quv).rgb, 0.06);
            } else {
              // Still stuck down; a soft shadow along the flap's edge.
              vec2 o = max(-quv, quv - 1.0);
              float out_ = max(o.x, o.y);
              col *= 1.0 - 0.3 * exp(-out_ * 60.0) * smoothstep(0.0, 0.05, d);
            }
          }
        }
        color = vec4(col, base.a);`,
      amount: () => focus * (F.distanceTo(C) > 0.002 || shake > 0.001 ? 1 : 0),
    };

    return {
      object: root,
      radius: 0.7,
      screen,
      energy: () => smoothstep(0, 1, F.distanceTo(C)),
      glow: () => 0.3 * smoothstep(0.05, 0.5, F.distanceTo(C)),
      update(dt) {
        dt = Math.min(dt, 0.05);
        if (finger) {
          F.set(finger.x, finger.y);
          V.set(0, 0);
          peelMax = Math.max(peelMax, F.distanceTo(C));
        } else {
          // Let go: it snaps back flat, overshooting a touch.
          const k = 160;
          const c = 2 * Math.sqrt(k) * 0.3;
          for (let i = 0; i < 4; i++) {
            const h4 = dt / 4;
            V.x += (-(F.x - C.x) * k - V.x * c) * h4;
            V.y += (-(F.y - C.y) * k - V.y * c) * h4;
            F.addScaledVector(V, h4);
          }
          const open = F.distanceTo(C);
          if (wasOpen && open < 0.03) {
            // The slap.
            wasOpen = false;
            const hard = smoothstep(0.5, 6, V.length());
            ctx.sound.noiseHit({ level: 0.12 + 0.25 * hard, freq: 300, q: 0.7, decay: 0.12, name: 'slap' });
            ctx.haptic(18);
            shake = 0.004 + 0.008 * hard;
            if (peelMax > 0.5) ctx.addSpins(1);
            peelMax = 0;
          }
          if (open < 0.004 && V.length() < 0.05) {
            F.copy(C);
            V.set(0, 0);
          }
        }
        if (F.distanceTo(C) > 0.06) wasOpen = true;
        shake *= Math.exp(-dt * 14);
        const sx = shake * Math.sin(performance.now() / 18);
        const sy = shake * Math.cos(performance.now() / 23);
        uniforms.uShake.value.set(sx, sy);
        uniforms.uC.value.copy(C);
        uniforms.uF.value.copy(F);
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 4);
        corner.visible = F.distanceTo(C) < 0.01;
        rustle.set(finger && ctx.isFocused() ? Math.min(1, V.length() + 0.1) * 0.15 : 0, 0.4);
      },
      pointerDown(p: FidgetPointer) {
        if (finger || Math.abs(p.x) > HALF + 0.08 || Math.abs(p.y) > HALF + 0.08) return false;
        if (F.distanceTo(C) > 0.05) return false;
        finger = { id: p.id, x: p.x, y: p.y };
        // Peel from the sticker's edge nearest the finger, so it lifts like a real corner.
        C.set(p.x, p.y);
        F.copy(C);
        peelMax = 0;
        ctx.sound.noiseHit({ level: 0.05, freq: 3000, q: 0.5, decay: 0.08, name: 'lift' });
        return true;
      },
      pointerMove(p) {
        if (!finger || p.id !== finger.id) return;
        finger.x = p.x;
        finger.y = p.y;
      },
      pointerUp(p) {
        if (!finger || p.id !== finger.id) return;
        finger = null;
      },
      dispose() {
        rustle.set(0, 0);
      },
    };
  },
};
