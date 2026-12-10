import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { place, sideUnlock } from '../core/layout';
import { slab } from '../core/shapes';
import { spectrum } from '../core/holo';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

/** Prism size (circumradius) and the beam's height above the prism's center. */
const RP = 0.6;
const BEAM_Y = 0.07;
/** Number of wavelengths traced through the glass. */
const WAVES = 16;
/** Refractive index for violet (x = 0) and red (x = 1): exaggerated so the fan is wide. */
const N_VIOLET = 1.67;
const N_RED = 1.46;
const MAX_BOUNCES = 8;
/** Brightness of the white beam (over 1 blooms). */
const BEAM = 1.15;

export interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Colour times brightness. */
  r: number;
  g: number;
  b: number;
  /** Width at a and b. */
  wa: number;
  wb: number;
  /** Fades out toward b (a ray leaving into the distance). */
  open: boolean;
}

/** Triangle corners for a prism turned by `angle` (counter-clockwise order). */
function corners(angle: number) {
  const v: [number, number][] = [];
  for (let k = 0; k < 3; k++) {
    const a = angle + Math.PI / 2 + (k * Math.PI * 2) / 3;
    v.push([Math.cos(a) * RP, Math.sin(a) * RP]);
  }
  return v;
}

/** Nearest edge hit of ray p + t d (t > eps). Returns t and the edge's outward normal. */
function hit(v: [number, number][], px: number, py: number, dx: number, dy: number) {
  let best = Infinity;
  let nx = 0;
  let ny = 0;
  for (let k = 0; k < 3; k++) {
    const [ax, ay] = v[k];
    const [bx, by] = v[(k + 1) % 3];
    const ex = bx - ax;
    const ey = by - ay;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((ax - px) * ey - (ay - py) * ex) / den;
    const s = ((ax - px) * dy - (ay - py) * dx) / den;
    if (t > 1e-5 && s >= 0 && s <= 1 && t < best) {
      best = t;
      // CCW corners: outward normal is the edge direction turned clockwise.
      const len = Math.hypot(ex, ey);
      nx = ey / len;
      ny = -ex / len;
    }
  }
  return { t: best, nx, ny };
}

function schlick(cos: number, n1: number, n2: number) {
  const r0 = ((n1 - n2) / (n1 + n2)) ** 2;
  return r0 + (1 - r0) * Math.pow(1 - cos, 5);
}

/**
 * Trace the white beam (coming from the far left at y = BEAM_Y) through the prism and collect
 * beam segments. `reach` is how far rays leaving the prism are drawn. Exported for tests.
 */
export function traceBeam(angle: number, reach: number, out: Seg[], colors: THREE.Color[]) {
  out.length = 0;
  const v = corners(angle);
  const sx = -reach;
  const first = hit(v, sx, BEAM_Y, 1, 0);
  if (!Number.isFinite(first.t)) {
    out.push({ ax: sx, ay: BEAM_Y, bx: reach, by: BEAM_Y, r: BEAM, g: BEAM, b: BEAM, wa: 0.04, wb: 0.04, open: true });
    return 0;
  }
  const qx = sx + first.t;
  const qy = BEAM_Y;
  out.push({ ax: sx, ay: BEAM_Y, bx: qx, by: qy, r: BEAM, g: BEAM, b: BEAM, wa: 0.04, wb: 0.04, open: false });
  // A faint glint reflected off the first face.
  const cosi = -first.nx;
  const R = schlick(Math.abs(cosi), 1, (N_VIOLET + N_RED) / 2);
  const rx = 1 + 2 * cosi * first.nx;
  const ry = 2 * cosi * first.ny;
  const rr = BEAM * Math.min(0.6, R * 1.5);
  out.push({ ax: qx, ay: qy, bx: qx + rx * reach, by: qy + ry * reach, r: rr, g: rr, b: rr, wa: 0.035, wb: 0.035 + reach * 0.015, open: true });
  let spread = 0;
  let firstExit: number | null = null;
  let lastExit: number | null = null;
  for (let w = 0; w < WAVES; w++) {
    const x = (w + 0.5) / WAVES;
    const n = N_VIOLET + (N_RED - N_VIOLET) * x;
    const col = colors[w];
    let px = qx;
    let py = qy;
    let dx = 1;
    let dy = 0;
    let nx = first.nx;
    let ny = first.ny;
    let inside = false;
    let I = 1 - R;
    for (let b = 0; b <= MAX_BOUNCES; b++) {
      // Refract or reflect at (px, py) with outward normal (nx, ny).
      const Nx = inside ? -nx : nx;
      const Ny = inside ? -ny : ny;
      const ci = -(dx * Nx + dy * Ny);
      const eta = inside ? n : 1 / n;
      const k = 1 - eta * eta * (1 - ci * ci);
      if (k < 0) {
        dx += 2 * ci * Nx;
        dy += 2 * ci * Ny;
      } else {
        const ct = Math.sqrt(k);
        dx = eta * dx + (eta * ci - ct) * Nx;
        dy = eta * dy + (eta * ci - ct) * Ny;
        if (b > 0) I *= 1 - schlick(inside ? ct : ci, 1, n);
        inside = !inside;
      }
      const l = Math.hypot(dx, dy);
      dx /= l;
      dy /= l;
      const h = inside ? hit(v, px, py, dx, dy) : { t: Infinity, nx: 0, ny: 0 };
      if (!Number.isFinite(h.t)) {
        // Leaving for good.
        const s = I * BEAM * 2.2;
        out.push({ ax: px, ay: py, bx: px + dx * reach, by: py + dy * reach, r: col.r * s, g: col.g * s, b: col.b * s, wa: 0.035, wb: 0.035 + reach * 0.028, open: true });
        const a = Math.atan2(dy, dx);
        if (firstExit === null) firstExit = a;
        lastExit = a;
        break;
      }
      const s = I * BEAM;
      out.push({ ax: px, ay: py, bx: px + dx * h.t, by: py + dy * h.t, r: col.r * s, g: col.g * s, b: col.b * s, wa: 0.035, wb: 0.035, open: false });
      px += dx * h.t;
      py += dy * h.t;
      nx = h.nx;
      ny = h.ny;
    }
  }
  if (firstExit !== null && lastExit !== null) {
    spread = Math.abs(Math.atan2(Math.sin(lastExit - firstExit), Math.cos(lastExit - firstExit)));
  }
  return spread;
}

/** Spectrum colours for the traced wavelengths, scaled so together they add up to white. */
function waveColors() {
  const cols: THREE.Color[] = [];
  const sum = new THREE.Color(0, 0, 0);
  for (let w = 0; w < WAVES; w++) {
    const c = spectrum((w + 0.5) / WAVES);
    cols.push(c);
    sum.add(c);
  }
  for (const c of cols) c.setRGB(c.r / sum.r, c.g / sum.g, c.b / sum.b);
  return cols;
}

/**
 * A glass prism in a beam of white light. Turn it and the beam bends, splits into a rainbow
 * fan that sweeps across the whole canvas, and now and then bounces around inside.
 * 1 turn = 1 spin.
 */
export const prism: FidgetDefinition = {
  id: 'prism',
  name: 'Prism',
  position: place('touch', 3, 1),
  unlock: sideUnlock('glitter-globe', 3),
  palette: { bgTop: '#3b3e58', bgBottom: '#1b1d2e', ink: '#dfe2f4' },

  create(ctx) {
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);

    // Glass: clear in the middle, bright at the edges.
    const outline = corners(0).map(([x, y]) => new THREE.Vector2(x, y));
    const geo = slab(outline, { depth: 0.6, bevel: 0.03, bevelSegments: 3 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: '#283044',
      roughness: 0.04,
      clearcoat: 1,
      envMap: ctx.envMap,
      envMapIntensity: 1.4,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    glassMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          float facing = abs(dot(normalize(normal), normalize(vViewPosition)));
          float rim = 1.0 - facing;
          float edge = rim * rim;
          diffuseColor.a = 0.1 + 0.5 * edge;
          outgoingLight = outgoingLight * (0.12 + 0.88 * edge) + reflectedLight.directSpecular;
          outgoingLight += vec3(0.7, 0.85, 1.0) * 0.06;
        }
        #include <opaque_fragment>`,
      );
    };
    glassMat.customProgramCacheKey = () => 'prism-glass';
    const glass = new THREE.Mesh(geo, glassMat);
    glass.renderOrder = 3;
    body.add(glass);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo, 25),
      new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.55, depthWrite: false }),
    );
    edges.renderOrder = 4;
    body.add(edges);
    // A soft shadow-catching ghost so it sits on the canvas.
    const shadowCaster = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    shadowCaster.castShadow = true;
    body.add(shadowCaster);

    // Beams: quads rebuilt each frame, additive, drawn over everything.
    const maxSegs = 2 + WAVES * (MAX_BOUNCES + 1);
    const pos = new Float32Array(maxSegs * 4 * 3);
    const col = new Float32Array(maxSegs * 4 * 3);
    const uv = new Float32Array(maxSegs * 4 * 2);
    const idx = new Uint16Array(maxSegs * 6);
    for (let i = 0; i < maxSegs; i++) {
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    }
    const beamGeo = new THREE.BufferGeometry();
    beamGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    beamGeo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    beamGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2).setUsage(THREE.DynamicDrawUsage));
    beamGeo.setIndex(new THREE.BufferAttribute(idx, 1));
    const beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uOpacity: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 color;
        varying vec3 vColor;
        varying vec2 vUv;
        void main() {
          vColor = color;
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec3 vColor;
        varying vec2 vUv;
        void main() {
          float across = exp(-vUv.x * vUv.x * 3.5);
          float core = exp(-vUv.x * vUv.x * 30.0);
          float along = 1.0 - smoothstep(0.55, 1.0, vUv.y);
          gl_FragColor = vec4(vColor * (across * 0.6 + core * 0.5) * along * uOpacity, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const beams = new THREE.Mesh(beamGeo, beamMat);
    beams.frustumCulled = false;
    beams.renderOrder = 6;
    root.add(beams);

    const colors = waveColors();
    const segs: Seg[] = [];
    function writeBeams() {
      let n = 0;
      for (const s of segs) {
        if (n >= maxSegs) break;
        const dx = s.bx - s.ax;
        const dy = s.by - s.ay;
        const l = Math.hypot(dx, dy) || 1;
        const px = -dy / l;
        const py = dx / l;
        const p = n * 12;
        pos.set([s.ax + px * s.wa, s.ay + py * s.wa, 0, s.ax - px * s.wa, s.ay - py * s.wa, 0, s.bx + px * s.wb, s.by + py * s.wb, 0, s.bx - px * s.wb, s.by - py * s.wb, 0], p);
        col.set([s.r, s.g, s.b, s.r, s.g, s.b, s.r, s.g, s.b, s.r, s.g, s.b], p);
        const e = s.open ? 1 : 0;
        uv.set([1, 0, -1, 0, 1, e, -1, e], n * 8);
        n++;
      }
      beamGeo.setDrawRange(0, n * 6);
      for (const name of ['position', 'color', 'uv']) (beamGeo.attributes[name] as THREE.BufferAttribute).needsUpdate = true;
    }

    const rotor = new Rotor({ friction: 0.9, drag: 0.08, grip: 700, slip: 0.5, maxSpeed: 30, deadRadius: 0.25 });
    rotor.angle = 1.62;
    let reach = 1.6;
    let faces = Math.floor((rotor.angle * 3) / (Math.PI * 2));
    let fan = 0;
    let lastAngle = NaN;
    let lastReach = NaN;
    const NOTES = [0, 2, 4, 7, 9, 12, 14, 16];

    return {
      object: root,
      radius: 0.85,
      energy: () => Math.max(smoothstep(0, 18, rotor.speed), fan * 0.5),
      glow: () => 0.55 + 0.35 * smoothstep(0, 12, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        body.rotation.z = rotor.angle;
        // A slight 3D turn so the glass shows a side face.
        body.rotation.y = 0.12;
        // Beams reach across the whole canvas only while this fidget is focused.
        const want = ctx.isFocused() ? 9 : 1.3;
        reach += (want - reach) * Math.min(1, dt * (want > reach ? 1.6 : 4));
        if (rotor.angle !== lastAngle || Math.abs(reach - lastReach) > 1e-3) {
          fan = traceBeam(rotor.angle, reach, segs, colors) / 0.6;
          writeBeams();
          lastAngle = rotor.angle;
          lastReach = reach;
        }
        beamMat.uniforms.uOpacity.value = ctx.reducedMotion ? 0.7 : 1;
        // A glassy note each time a face crosses the beam.
        const f = Math.floor((rotor.angle * 3) / (Math.PI * 2));
        if (f !== faces) {
          const step = ((f % NOTES.length) + NOTES.length) % NOTES.length;
          faces = f;
          const s = smoothstep(0.5, 14, rotor.speed);
          ctx.sound.ring({ level: 0.08 + 0.12 * (1 - s * 0.5), freq: 880 * Math.pow(2, NOTES[step] / 12), decay: 0.9 - 0.5 * s, overtone: 3.01, name: 'prism', gap: 0.07 });
        }
      },
      pointerDown(p: FidgetPointer) {
        if (Math.hypot(p.x, p.y) > 0.85 || !rotor.grab(p)) return false;
        return true;
      },
      pointerMove(p) {
        rotor.move(p);
      },
      pointerUp(p) {
        rotor.release(p);
      },
    };
  },
};
