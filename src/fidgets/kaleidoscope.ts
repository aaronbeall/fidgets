import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { outlinePolar, slab } from '../core/shapes';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const STEP = 1 / 240;
/** Object cell radius (sim units) and gravity. */
const CELL = 1;
const GRAVITY = 3.2;
const PIECES = 34;
/** Eyepiece radius in world units. */
const VIEW_R = 0.8;
const JEWELS = ['#e0245e', '#2f6fe0', '#18a67a', '#f2a516', '#9b4fd6', '#2cc3d6', '#ff7aa8', '#7bd389'].map((c) => new THREE.Color(c));

export interface Piece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  a: number;
  w: number;
}

/**
 * The loose pieces in the object cell: circles bouncing under gravity in a round cell that turns
 * at `omega`; the wall drags pieces with it by friction, so they tumble (and, fast enough, ride
 * around the rim). Exported for tests. Returns the hardest impact this step (for clinks).
 */
export function stepPieces(ps: Piece[], omega: number, h: number) {
  let impact = 0;
  const damp = Math.exp(-0.25 * h);
  for (const p of ps) {
    p.vy -= GRAVITY * h;
    p.vx *= damp;
    p.vy *= damp;
    p.x += p.vx * h;
    p.y += p.vy * h;
    p.a += p.w * h;
    p.w *= Math.exp(-0.8 * h);
  }
  for (let i = 0; i < ps.length; i++) {
    const a = ps[i];
    for (let j = i + 1; j < ps.length; j++) {
      const b = ps[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const rr = a.r + b.r;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rr * rr || d2 < 1e-12) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d;
      const ny = dy / d;
      const ma = a.r * a.r;
      const mb = b.r * b.r;
      const wa = mb / (ma + mb);
      const wb = ma / (ma + mb);
      const pen = rr - d;
      a.x -= nx * pen * wa;
      a.y -= ny * pen * wa;
      b.x += nx * pen * wb;
      b.y += ny * pen * wb;
      const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (vn < 0) {
        const j = -1.3 * vn;
        a.vx -= nx * j * wa;
        a.vy -= ny * j * wa;
        b.vx += nx * j * wb;
        b.vy += ny * j * wb;
        // Glancing hits set pieces spinning.
        const vt = (b.vx - a.vx) * -ny + (b.vy - a.vy) * nx;
        a.w += (vt / a.r) * 0.15;
        b.w -= (vt / b.r) * 0.15;
        impact = Math.max(impact, -vn);
      }
    }
  }
  for (const p of ps) {
    const d = Math.hypot(p.x, p.y);
    const lim = CELL - p.r;
    if (d <= lim) continue;
    const nx = p.x / d;
    const ny = p.y / d;
    p.x = nx * lim;
    p.y = ny * lim;
    const vn = p.vx * nx + p.vy * ny;
    if (vn > 0) {
      p.vx -= nx * vn * 1.25;
      p.vy -= ny * vn * 1.25;
      impact = Math.max(impact, vn * 0.6);
    }
    // Wall friction: drag toward the wall's own speed.
    const tx = -ny;
    const ty = nx;
    const vt = p.vx * tx + p.vy * ty;
    const wall = omega * d;
    const k = Math.min(1, 14 * h);
    p.vx += tx * (wall - vt) * k;
    p.vy += ty * (wall - vt) * k;
    p.w += ((vt - wall) / p.r - p.w) * k * 0.5;
  }
  return impact;
}

function shapeFor(i: number, r: number) {
  const kind = i % 5;
  const polar = (f: (a: number) => number, n: number) => new THREE.ShapeGeometry(new THREE.Shape(outlinePolar(f, n)));
  if (kind === 0) return polar(() => r, 32);
  if (kind === 1) return polar(() => r, 3).rotateZ(Math.random());
  if (kind === 2) return new THREE.ShapeGeometry(new THREE.Shape([new THREE.Vector2(r * 1.25, 0), new THREE.Vector2(0, r * 0.6), new THREE.Vector2(-r * 1.25, 0), new THREE.Vector2(0, -r * 0.6)]));
  if (kind === 3) return polar(() => r, 6);
  return new THREE.ShapeGeometry(new THREE.Shape([new THREE.Vector2(r * 1.3, r * 0.25), new THREE.Vector2(-r * 1.1, r * 0.4), new THREE.Vector2(-r * 1.3, -r * 0.3), new THREE.Vector2(r * 1.0, -r * 0.35)]));
}

/**
 * A kaleidoscope seen down the tube. Drag in a circle to twist the end: jewel-coloured glass
 * pieces tumble in the object cell and the mirrors fold them into a six-way pattern that never
 * repeats. 1 turn = 1 spin.
 */
export const kaleidoscope: FidgetDefinition = {
  id: 'kaleidoscope',
  name: 'Kaleidoscope',
  position: place('flow', 3, 1),
  unlock: sideUnlock('spirograph', 3),
  palette: { bgTop: '#ece4ef', bgBottom: '#cbbfd6', ink: '#4a3d5c' },

  create(ctx) {
    const root = new THREE.Group();

    // The object cell, drawn into a texture.
    const cellScene = new THREE.Scene();
    const cellCam = new THREE.OrthographicCamera(-CELL, CELL, CELL, -CELL, -1, 1);
    const lightTex = (() => {
      const data = new Uint8Array(64 * 64 * 4);
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++) {
          const r = Math.hypot(x / 31.5 - 1, y / 31.5 - 1);
          const v = 1 - 0.18 * r * r;
          const k = (y * 64 + x) * 4;
          data[k] = 255 * v;
          data[k + 1] = 246 * v;
          data[k + 2] = 232 * v;
          data[k + 3] = 255;
        }
      const t = new THREE.DataTexture(data, 64, 64);
      t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    })();
    cellScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2 * CELL, 2 * CELL), new THREE.MeshBasicMaterial({ map: lightTex })));
    const pieces: Piece[] = [];
    const meshes: THREE.Object3D[] = [];
    for (let i = 0; i < PIECES; i++) {
      const r = 0.07 + Math.random() * 0.08;
      const a = Math.random() * Math.PI * 2;
      const d = Math.random() * 0.7;
      pieces.push({ x: Math.cos(a) * d, y: Math.sin(a) * d - 0.2, vx: 0, vy: 0, r, a: Math.random() * 6, w: 0 });
      const g = new THREE.Group();
      const geo = shapeFor(i, r);
      const edge = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: JEWELS[i % JEWELS.length].clone().multiplyScalar(0.45), transparent: true, opacity: 0.85 }));
      edge.scale.setScalar(1.12);
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: JEWELS[i % JEWELS.length], transparent: true, opacity: 0.72 }));
      fill.position.z = 0.001;
      g.add(edge, fill);
      g.position.z = i * 0.002;
      meshes.push(g);
      cellScene.add(g);
    }
    // Let them settle into a pile first.
    for (let k = 0; k < 480; k++) stepPieces(pieces, 0, STEP);

    const rt = new THREE.WebGLRenderTarget(512, 512, { samples: 4 });

    // The eyepiece: six-way mirror fold of a 30-degree wedge of the cell.
    const viewMat = new THREE.ShaderMaterial({
      uniforms: { uTex: { value: rt.texture }, uRot: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy / ${VIEW_R.toFixed(3)};
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTex;
        uniform float uRot;
        varying vec2 vP;
        const float PI = 3.14159265;
        void main() {
          float r = length(vP);
          float a = atan(vP.y, vP.x) - uRot;
          float seg = PI / 3.0;
          a = mod(a, seg);
          if (a > seg * 0.5) a = seg - a;
          // The wedge hangs from just below the cell's center down into the pile.
          float s = -PI * 0.5 - PI / 12.0 + a;
          vec2 q = vec2(0.0, -0.22) + vec2(cos(s), sin(s)) * r * 0.74;
          vec3 c = texture2D(uTex, q * 0.5 + 0.5).rgb;
          // Dim toward the rim like the end of a tube, and a faint seam where mirrors meet.
          c *= 1.0 - 0.35 * smoothstep(0.75, 1.0, r);
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const view = new THREE.Mesh(new THREE.CircleGeometry(VIEW_R, 96), viewMat);
    root.add(view);
    // A thin glass cover with a sheen.
    const cover = new THREE.Mesh(
      new THREE.CircleGeometry(VIEW_R, 64),
      new THREE.MeshPhysicalMaterial({ color: '#000000', roughness: 0.05, clearcoat: 1, envMap: ctx.envMap, envMapIntensity: 0.35, transparent: true, opacity: 0.12, depthWrite: false }),
    );
    cover.position.z = 0.012;
    root.add(cover);

    // The tube end: a knurled ring you twist.
    const rim = new THREE.Group();
    const knurl = outlinePolar((a) => 1.0 + 0.018 * Math.pow(Math.abs(Math.cos(a * 24)), 0.5), 384);
    const hole = new THREE.Path(outlinePolar(() => VIEW_R, 128).reverse());
    const ringMesh = new THREE.Mesh(
      slab(knurl, { depth: 0.16, bevel: 0.025, holes: [hole] }),
      new THREE.MeshPhysicalMaterial({ color: '#c9a7e0', metalness: 0.55, roughness: 0.3, clearcoat: 0.8, envMap: ctx.envMap }),
    );
    ringMesh.castShadow = ringMesh.receiveShadow = true;
    rim.add(ringMesh);
    const dots = new THREE.Group();
    const dotMat = new THREE.MeshStandardMaterial({ color: '#f3d58a', metalness: 1, roughness: 0.25, envMap: ctx.envMap });
    for (let i = 0; i < 12; i++) {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 8), dotMat);
      const a = (i / 12) * Math.PI * 2;
      d.position.set(Math.cos(a) * 0.9, Math.sin(a) * 0.9, 0.08);
      dots.add(d);
    }
    rim.add(dots);
    root.add(rim);

    const rotor = new Rotor({ friction: 0.6, drag: 0.1, grip: 600, slip: 0.5, maxSpeed: 18, deadRadius: 0.3 });
    let acc = 0;
    let clink = 0;

    function drawCell() {
      const renderer = ctx.renderer;
      if (!renderer) return;
      for (let i = 0; i < PIECES; i++) {
        meshes[i].position.x = pieces[i].x;
        meshes[i].position.y = pieces[i].y;
        meshes[i].rotation.z = pieces[i].a;
      }
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      renderer.render(cellScene, cellCam);
      renderer.setRenderTarget(prev);
    }

    return {
      object: root,
      radius: 1.02,
      energy: () => smoothstep(0, 10, rotor.speed),
      glow: () => 0.2,
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        rim.rotation.z = rotor.angle;
        viewMat.uniforms.uRot.value = rotor.angle;
        acc += Math.min(dt, 0.1);
        let hit = 0;
        while (acc >= STEP) {
          acc -= STEP;
          hit = Math.max(hit, stepPieces(pieces, rotor.velocity, STEP));
        }
        drawCell();
        clink -= dt;
        if (hit > 0.5 && clink <= 0) {
          clink = 0.05;
          const l = smoothstep(0.5, 3, hit);
          ctx.sound.ring({ level: 0.04 + 0.12 * l, freq: 2400 + Math.random() * 2600, decay: 0.12, overtone: 2.4, name: 'clink', gap: 0.04 });
        }
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > 1.05 || !rotor.grab(p)) return false;
        return true;
      },
      pointerMove(p) {
        rotor.move(p);
      },
      pointerUp(p) {
        rotor.release(p);
      },
      dispose() {
        rt.dispose();
      },
    };
  },
};
