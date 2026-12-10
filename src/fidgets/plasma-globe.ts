import * as THREE from 'three';
import { glowTexture } from '../core/glow';
import { place, mainUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer, ScreenEffect } from '../core/types';

const R = 0.62;
/** Arcs end just inside the glass. */
const R_IN = R - 0.025;
const N_ARCS = 7;
const PTS = 28;
/** Seconds of fingertip contact per spin (per finger). */
const CONTACT_PER_SPIN = 1.5;

/** Cheap smooth noise: a few sines with fixed random rates and phases. */
function wobble(seed: number, t: number) {
  return (
    Math.sin(t * (1.3 + (seed % 0.7)) + seed * 7.1) * 0.5 +
    Math.sin(t * (2.9 + (seed % 1.1)) + seed * 3.7) * 0.3 +
    Math.sin(t * (6.1 + (seed % 1.7)) + seed * 1.3) * 0.2
  );
}

/**
 * Thin camera-facing ribbons through lists of 3D points, all in one mesh. The camera looks
 * down -z, so each segment is widened along its perpendicular in the xy plane.
 */
class Ribbons {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private col: Float32Array;
  private geo: THREE.BufferGeometry;
  private used = 0;
  constructor(
    private maxStrips: number,
    private pts: number,
    material: THREE.Material,
  ) {
    const verts = maxStrips * pts * 2;
    this.pos = new Float32Array(verts * 3);
    this.col = new Float32Array(verts * 3);
    const idx: number[] = [];
    for (let s = 0; s < maxStrips; s++) {
      const b = s * pts * 2;
      for (let i = 0; i < pts - 1; i++) {
        const a = b + i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setIndex(idx);
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
  }
  begin() {
    this.used = 0;
  }
  /** xs/ys/zs: PTS points; width(s) and colour per strip. */
  strip(xs: Float32Array, ys: Float32Array, zs: Float32Array, width: (s: number) => number, color: THREE.Color) {
    if (this.used >= this.maxStrips) return;
    const n = this.pts;
    const base = this.used * n * 2;
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1);
      const i1 = Math.min(n - 1, i + 1);
      let dx = xs[i1] - xs[i0];
      let dy = ys[i1] - ys[i0];
      const d = Math.hypot(dx, dy) || 1;
      dx /= d;
      dy /= d;
      const w = width(i / (n - 1)) / 2;
      const v = (base + i * 2) * 3;
      this.pos[v] = xs[i] - dy * w;
      this.pos[v + 1] = ys[i] + dx * w;
      this.pos[v + 2] = zs[i];
      this.pos[v + 3] = xs[i] + dy * w;
      this.pos[v + 4] = ys[i] - dx * w;
      this.pos[v + 5] = zs[i];
      // Ends fade out so the ribbons start and stop softly.
      const s = i / (n - 1);
      const f = Math.min(1, s * 8) * Math.min(1, (1 - s) * 14 + 0.35);
      for (let k = 0; k < 6; k += 3) {
        this.col[v + k] = color.r * f;
        this.col[v + k + 1] = color.g * f;
        this.col[v + k + 2] = color.b * f;
      }
    }
    this.used++;
  }
  end() {
    // Unused strips collapse to nothing.
    const from = this.used * this.pts * 2 * 3;
    this.pos.fill(0, from);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }
}

interface Arc {
  seed: number;
  /** Where it ends on the glass, as a unit direction that wanders. */
  dir: THREE.Vector3;
  wander: THREE.Vector3;
  /** Which finger has it (-1: free). */
  finger: number;
  /** 0..1 how strongly it is drawn to its finger (eases in and out). */
  hold: number;
  bright: number;
}

/**
 * A plasma globe. Violet arcs crawl from the electrode to the glass; touch the glass and the
 * nearest arc leaps to your fingertip and the rest lean after it. Two fingers, two arcs. The canvas
 * dims and flickers softly with the glow. 1 spin = 1.5 s of fingertip contact.
 */
export const plasmaGlobe: FidgetDefinition = {
  id: 'plasma-globe',
  name: 'Plasma Globe',
  position: place('touch', 5),
  unlock: mainUnlock('ripple-pond', 5),
  palette: { bgTop: '#2a2535', bgBottom: '#121019', ink: '#eadff5' },

  create(ctx) {
    const root = new THREE.Group();
    const globe = new THREE.Group();
    globe.position.y = 0.1;
    root.add(globe);

    // Base: a dark turned plinth with a thin chrome ring under the glass.
    const plinthMat = new THREE.MeshStandardMaterial({ color: '#16141a', metalness: 0.6, roughness: 0.4, envMap: ctx.envMap, envMapIntensity: 0.6 });
    const plinthPts = [
      [0, -0.95],
      [0.42, -0.95],
      [0.44, -0.92],
      [0.4, -0.78],
      [0.3, -0.66],
      [0.24, -0.6],
      [0, -0.6],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const plinth = new THREE.Mesh(new THREE.LatheGeometry(plinthPts, 64), plinthMat);
    plinth.castShadow = true;
    globe.add(plinth);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.245, 0.012, 10, 64).rotateX(Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#c9c6d2', metalness: 1, roughness: 0.2, envMap: ctx.envMap }),
    );
    ring.position.y = -0.6;
    globe.add(ring);

    // The electrode: a small dark ball on a stalk, glowing from inside.
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.03, R, 12), new THREE.MeshStandardMaterial({ color: '#2b2733', roughness: 0.5 }));
    stalk.position.y = -R / 2 - 0.05;
    globe.add(stalk);
    const coreMat = new THREE.MeshStandardMaterial({ color: '#1c1424', roughness: 0.6, emissive: new THREE.Color(0.9, 0.45, 1.2), emissiveIntensity: 0.7 });
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.085, 32, 24), coreMat);
    globe.add(core);
    const coreGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.2, 0.5, 1.6), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    coreGlow.scale.setScalar(0.5);
    coreGlow.position.z = 0.1;
    globe.add(coreGlow);

    // Arcs: a wide soft violet glow under a thin hot core.
    const arcMat = (opacity: number) =>
      new THREE.MeshBasicMaterial({ vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });
    const glowRib = new Ribbons(N_ARCS * 2, PTS, arcMat(0.55));
    const coreRib = new Ribbons(N_ARCS * 2, PTS, arcMat(1));
    glowRib.mesh.renderOrder = 2;
    coreRib.mesh.renderOrder = 2;
    globe.add(glowRib.mesh, coreRib.mesh);

    // Glass: clear with fresnel reflections, as on the glitter globe, plus a faint violet fill.
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: '#1a1622',
      roughness: 0.03,
      clearcoat: 1,
      envMap: ctx.envMap,
      envMapIntensity: 1.4,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const glassGlow = { value: 0 };
    glassMat.onBeforeCompile = (shader) => {
      shader.uniforms.uGlassGlow = glassGlow;
      shader.fragmentShader = shader.fragmentShader.replace('void main() {', 'uniform float uGlassGlow;\nvoid main() {').replace(
        '#include <opaque_fragment>',
        `{
          float facing = abs(dot(normalize(normal), normalize(vViewPosition)));
          float rim = 1.0 - facing;
          float edge = rim * rim * rim;
          diffuseColor.a = 0.03 + 0.4 * edge;
          outgoingLight = outgoingLight * (0.05 + 0.95 * edge) + reflectedLight.directSpecular * 0.9;
          outgoingLight += vec3(0.75, 0.7, 0.95) * pow(rim, 4.0) * 0.2;
          // The gas glows faintly, most where you look through the most of it.
          outgoingLight += vec3(0.35, 0.12, 0.5) * facing * uGlassGlow;
        }
        #include <opaque_fragment>`,
      );
    };
    glassMat.customProgramCacheKey = () => 'plasma-glass';
    const glass = new THREE.Mesh(new THREE.SphereGeometry(R, 64, 48), glassMat);
    glass.renderOrder = 3;
    globe.add(glass);

    // Where a fingertip touches the glass: a bright pink bloom.
    const touchGlows = [0, 1].map(() => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.8, 0.7, 1.6), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
      s.renderOrder = 4;
      s.scale.setScalar(0.3);
      globe.add(s);
      return s;
    });

    const arcs: Arc[] = [];
    for (let i = 0; i < N_ARCS; i++) {
      const a = (i / N_ARCS) * Math.PI * 2;
      const dir = new THREE.Vector3(Math.cos(a), Math.sin(a), (Math.random() - 0.5) * 1.2).normalize();
      arcs.push({ seed: Math.random() * 100, dir, wander: new THREE.Vector3(), finger: -1, hold: 0, bright: 0 });
    }

    interface Finger {
      id: number;
      slot: number;
      p: THREE.Vector3;
      on: boolean;
    }
    let fingers: Finger[] = [];
    const hum = ctx.sound.hum(110);
    let energy = 0;
    let focus = 0;
    let flick = 0;
    let flickTarget = 0;
    let flickTimer = 0;
    let crackle = 0;
    let spinAcc = 0;

    const xs = new Float32Array(PTS);
    const ys = new Float32Array(PTS);
    const zs = new Float32Array(PTS);
    const fx = new Float32Array(PTS);
    const fy = new Float32Array(PTS);
    const fz = new Float32Array(PTS);
    const tmp = new THREE.Vector3();
    const forkAt = new THREE.Vector3();
    const side1 = new THREE.Vector3();
    const side2 = new THREE.Vector3();
    const glowCol = new THREE.Color();
    const coreCol = new THREE.Color();

    /** Build an arc's points from the electrode to end, crawling with time. */
    function buildArc(seed: number, end: THREE.Vector3, t: number, amp: number, outX: Float32Array, outY: Float32Array, outZ: Float32Array) {
      const len = end.length() || 1;
      tmp.copy(end).divideScalar(len);
      side1.set(-tmp.y, tmp.x, 0);
      if (side1.lengthSq() < 1e-4) side1.set(1, 0, 0);
      side1.normalize();
      side2.crossVectors(tmp, side1);
      for (let i = 0; i < PTS; i++) {
        const s = i / (PTS - 1);
        const env = Math.sin(Math.PI * Math.min(1, s * 1.05)) * amp;
        // A slow sway, a faster crawl, and a fine crackle that steps every few hundredths of a second.
        const step = Math.floor(t * 24);
        const jag = (Math.sin(seed * 31 + i * 12.9898 + step * 78.233) * 43758.5453) % 1;
        const a = wobble(seed, t * 1.4 - s * 3.5) * 0.1 + wobble(seed * 2.3, t * 3 - s * 7) * 0.03 + jag * 0.007;
        const b = wobble(seed * 1.7, t * 1.2 + s * 3) * 0.1 + wobble(seed * 3.1, t * 2.7 + s * 6) * 0.03 + jag * 0.004;
        const r0 = 0.07 + s * (len - 0.07);
        outX[i] = tmp.x * r0 + (side1.x * a + side2.x * b) * env;
        outY[i] = tmp.y * r0 + (side1.y * a + side2.y * b) * env;
        outZ[i] = tmp.z * r0 + (side1.z * a + side2.z * b) * env;
      }
    }

    function contactPoint(p: FidgetPointer, out: THREE.Vector3) {
      const x = p.x;
      const y = p.y - globe.position.y;
      const r = Math.hypot(x, y);
      const on = r < R * 0.995;
      const k = on ? 1 : (R * 0.99) / r;
      out.set(x * k, y * k, Math.sqrt(Math.max(0, R * R - (x * k) ** 2 - (y * k) ** 2)));
      return on || r < R + 0.06;
    }

    function claim(f: Finger) {
      // The nearest free arc leaps to the finger.
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < arcs.length; i++) {
        if (arcs[i].finger >= 0) continue;
        const d = arcs[i].dir.distanceToSquared(tmp.copy(f.p).normalize());
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best >= 0) arcs[best].finger = f.id;
      ctx.sound.noiseHit({ level: 0.12, freq: 2400, q: 0.8, decay: 0.07, name: 'zap' });
      ctx.haptic(8);
    }

    const uniforms = { uFlick: { value: 0 }, uGlow: { value: new THREE.Color(0.55, 0.22, 0.85) } };
    const screen: ScreenEffect = {
      uniforms,
      head: /* glsl */ `
        uniform float uFlick;
        uniform vec3 uGlow;`,
      main: /* glsl */ `
        vec2 l = toLocal(vUv) - vec2(0.0, ${globe.position.y.toFixed(3)});
        float r = length(l);
        vec4 base = texture2D(tDiffuse, vUv);
        vec3 col = base.rgb;
        // The room goes dark around the globe, lit violet by it, flickering with the arcs.
        float out_ = smoothstep(${(R - 0.05).toFixed(3)}, ${(R + 0.05).toFixed(3)}, r);
        col *= 1.0 - uAmount * 0.5 * smoothstep(${R.toFixed(3)}, ${(R + 1.4).toFixed(3)}, r);
        float lit = exp(-max(r - ${R.toFixed(3)}, 0.0) * 2.2);
        col += uGlow * lit * out_ * uAmount * (0.08 + 0.14 * uFlick);
        color = vec4(col, base.a);`,
      amount: () => focus * (0.35 + 0.65 * energy),
    };

    return {
      object: root,
      radius: 0.95,
      screen,
      energy: () => energy,
      glow: () => 0.55 + 0.35 * energy,
      update(dt, time) {
        const touching = fingers.filter((f) => f.on);
        // Fingers hold their arcs; arcs whose finger has gone drift back to wandering.
        for (const a of arcs) {
          if (a.finger >= 0 && !fingers.some((f) => f.id === a.finger)) a.finger = -1;
        }
        for (const f of touching) if (!arcs.some((a) => a.finger === f.id)) claim(f);

        for (let i = 0; i < arcs.length; i++) {
          const a = arcs[i];
          const f = a.finger >= 0 ? fingers.find((q) => q.id === a.finger && q.on) : undefined;
          a.hold += ((f ? 1 : 0) - a.hold) * Math.min(1, dt * (f ? 18 : 3));
          a.bright += ((f ? 1 : 0) - a.bright) * Math.min(1, dt * (f ? 12 : 2));
          // Free arcs wander, lean toward any touching finger, and push apart a little.
          a.wander.set(wobble(a.seed, time * 0.35), wobble(a.seed + 5, time * 0.3), wobble(a.seed + 9, time * 0.27) * 0.8);
          a.dir.addScaledVector(a.wander, dt * 0.5);
          for (const g of touching) {
            tmp.copy(g.p).normalize();
            a.dir.lerp(tmp, Math.min(1, dt * (f === g ? 14 : 0.5)));
          }
          for (let j = 0; j < arcs.length; j++) {
            if (j === i) continue;
            const d = a.dir.distanceTo(arcs[j].dir);
            if (d < 0.6 && d > 1e-4) a.dir.addScaledVector(tmp.subVectors(a.dir, arcs[j].dir), ((0.6 - d) / d) * dt * (a.hold > 0.5 ? 0 : 0.8));
          }
          // Arcs climb up from the stalk side; keep them off the plinth.
          if (a.dir.y < -0.55) a.dir.y += (-0.55 - a.dir.y) * Math.min(1, dt * 4);
          a.dir.normalize();
        }

        // Draw.
        glowRib.begin();
        coreRib.begin();
        const end = new THREE.Vector3();
        for (const a of arcs) {
          const f = a.finger >= 0 ? fingers.find((q) => q.id === a.finger) : undefined;
          end.copy(a.dir).multiplyScalar(R_IN);
          if (f) end.lerp(f.p, a.hold);
          const amp = 1 - 0.55 * a.hold;
          buildArc(a.seed, end, time, amp, xs, ys, zs);
          const b = a.bright;
          const flickA = 0.85 + 0.15 * wobble(a.seed + 2, time * 11);
          glowCol.setRGB(0.45 + 0.5 * b, 0.13 + 0.15 * b, 0.75 + 0.2 * b).multiplyScalar(flickA);
          coreCol.setRGB(1.0 + 1.2 * b, 0.55 + 0.6 * b, 1.25 + 0.8 * b).multiplyScalar(flickA);
          glowRib.strip(xs, ys, zs, (s) => (0.06 + 0.05 * b) * (1 - 0.5 * s), glowCol);
          coreRib.strip(xs, ys, zs, (s) => (0.012 + 0.012 * b) * (1 - 0.4 * s), coreCol);
          // Held arcs throw a fork or two off their middle.
          if (b > 0.2) {
            const from = Math.floor(PTS * 0.45);
            forkAt.set(xs[from], ys[from], zs[from]);
            const fe = new THREE.Vector3().copy(end).applyAxisAngle(side1.set(0.3, 1, 0.2).normalize(), 0.5 * Math.sin(a.seed + time * 0.7));
            fe.setLength(R_IN);
            buildArc(a.seed + 13, fe.sub(forkAt), time * 1.3, 0.8, fx, fy, fz);
            for (let i = 0; i < PTS; i++) {
              fx[i] += forkAt.x;
              fy[i] += forkAt.y;
              fz[i] += forkAt.z;
            }
            glowCol.multiplyScalar(0.6 * b);
            coreCol.multiplyScalar(0.55 * b);
            glowRib.strip(fx, fy, fz, (s) => 0.05 * (1 - 0.6 * s), glowCol);
            coreRib.strip(fx, fy, fz, (s) => 0.01 * (1 - 0.5 * s), coreCol);
          }
        }
        glowRib.end();
        coreRib.end();

        for (let k = 0; k < 2; k++) {
          const f = fingers[k];
          const target = f && f.on ? 1 : 0;
          const s = touchGlows[k];
          s.material.opacity += (target - s.material.opacity) * Math.min(1, dt * 14);
          if (f) s.position.copy(f.p);
          s.scale.setScalar(0.26 + 0.05 * wobble(k * 7, time * 9));
        }

        // Contact earns spins and makes the hum buzz and the canvas flicker.
        const n = touching.length;
        if (n > 0) {
          spinAcc += (dt * n) / CONTACT_PER_SPIN;
          if (spinAcc > 0.05) {
            ctx.addSpins(spinAcc);
            spinAcc = 0;
          }
          crackle -= dt;
          if (crackle < 0) {
            crackle = 0.05 + Math.random() * 0.25;
            ctx.sound.noiseHit({ level: 0.03 + Math.random() * 0.05, freq: 1800 + Math.random() * 2400, q: 1.2, decay: 0.03, name: 'crackle', gap: 0.03 });
          }
        }
        energy += (Math.min(1, n * 0.8) - energy) * Math.min(1, dt * (n ? 6 : 1.5));
        // The flicker eases between random levels ~10 times a second: lively, never a strobe.
        flickTimer -= dt;
        if (flickTimer < 0) {
          flickTimer = 0.07 + Math.random() * 0.08;
          flickTarget = Math.random();
        }
        flick += (flickTarget - flick) * Math.min(1, dt * 18);
        uniforms.uFlick.value = flick * (0.4 + 0.6 * energy) * (ctx.reducedMotion ? 0.3 : 1);
        focus += ((ctx.isFocused() ? 1 : 0) - focus) * Math.min(1, dt * 2.5);
        coreMat.emissiveIntensity = 0.7 + 0.5 * energy + 0.15 * flick;
        coreGlow.scale.setScalar(0.45 + 0.15 * energy + 0.04 * flick);
        glassGlow.value = 0.25 + 0.35 * energy + 0.1 * flick;
        hum.set(ctx.isFocused() ? 0.08 + 0.55 * energy : 0, 0.15 + 0.5 * energy);
      },
      pointerDown(p) {
        if (fingers.length >= 2) return false;
        const y = p.y - globe.position.y;
        const r = Math.hypot(p.x, y);
        if (r > R + 0.08 && !(Math.abs(p.x) < 0.45 && y < -R && y > -1.05)) return false;
        const f: Finger = { id: p.id, slot: fingers.length, p: new THREE.Vector3(), on: false };
        f.on = r < R + 0.06 && contactPoint(p, f.p);
        fingers.push(f);
        return true;
      },
      pointerMove(p) {
        const f = fingers.find((q) => q.id === p.id);
        if (f) f.on = contactPoint(p, f.p);
      },
      pointerUp(p) {
        fingers = fingers.filter((q) => q.id !== p.id);
      },
      dispose() {
        hum.set(0, 0);
      },
    };
  },
};
