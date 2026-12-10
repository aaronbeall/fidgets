import * as THREE from 'three';

/**
 * Lots of little things: sparks, glitter, embers, shavings of light.
 * Simulated on the CPU in fixed substeps (so they behave the same at any frame rate) and drawn
 * as one THREE.Points call with soft round sprites. Each particle can twinkle (glitter flakes
 * catching the light as they tumble). The count is capped per device: phones get fewer.
 */
const STEP = 1 / 120;

export interface ParticleLook {
  /** Sprite size in world units at full life. */
  size?: number;
  /** Additive (light) or normal (matter) blending. */
  additive?: boolean;
  /** How much brightness can exceed 1 (feeds bloom). */
  intensity?: number;
  /** Fraction of brightness that flickers with the particle's twinkle phase. */
  twinkle?: number;
  /** Shrink with age (1) or keep size (0). */
  shrink?: number;
  /** Hard-edged flakes (0) or soft glows (1). */
  softness?: number;
  /** Extra brightness at the peak of the twinkle phase (glitter catching the light), without fading out between. */
  glint?: number;
}

export interface Emit {
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
  life?: number;
  size?: number;
  color?: THREE.Color;
  /** How fast it twinkles, rad/s. */
  spin?: number;
}

/** A rough device budget multiplier: small touch screens get fewer particles. */
export function particleBudget() {
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  return coarse || cores <= 4 ? 0.5 : 1;
}

export class ParticleSystem {
  readonly max: number;
  readonly points: THREE.Points;
  count = 0;
  /** Acceleration applied every substep. */
  gravity = new THREE.Vector3();
  /** Velocity damping, 1/s. */
  drag = 0;
  /** Optional per-substep hook to bounce, swirl or contain particles. Index, then a substep length. */
  onStep: ((i: number, h: number) => void) | null = null;

  pos: Float32Array;
  vel: Float32Array;
  life: Float32Array;
  maxLife: Float32Array;
  private sizeBase: Float32Array;
  private phase: Float32Array;
  private spin: Float32Array;
  private col: Float32Array;
  private aSize: Float32Array;
  private aAlpha: Float32Array;
  private aGlint: Float32Array;
  private acc = 0;
  private mat: THREE.ShaderMaterial;

  constructor(max: number, look: ParticleLook = {}) {
    this.max = Math.max(16, Math.floor(max * particleBudget()));
    const n = this.max;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.sizeBase = new Float32Array(n);
    this.phase = new Float32Array(n);
    this.spin = new Float32Array(n);
    this.col = new Float32Array(n * 3);
    this.aSize = new Float32Array(n);
    this.aAlpha = new Float32Array(n);
    this.aGlint = new Float32Array(n);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.aSize, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.aAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aGlint', new THREE.BufferAttribute(this.aGlint, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: look.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        uScale: { value: 400 },
        uIntensity: { value: look.intensity ?? 1 },
        uSoft: { value: look.softness ?? 1 },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        attribute float aGlint;
        attribute vec3 color;
        uniform float uScale;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color * (1.0 + aGlint);
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = max(1.0, aSize * uScale / -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uIntensity;
        uniform float uSoft;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = mix(1.0 - smoothstep(0.75, 1.0, d), pow(max(0.0, 1.0 - d), 1.6), uSoft);
          if (a <= 0.0) discard;
          gl_FragColor = vec4(vColor * uIntensity, a * vAlpha);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    // Sprite sizes are in world units: scale by the drawing buffer height and the camera's fov.
    const buf = new THREE.Vector2();
    this.points.onBeforeRender = (renderer, _scene, camera) => {
      renderer.getDrawingBufferSize(buf);
      const fov = (camera as THREE.PerspectiveCamera).fov ?? 30;
      this.mat.uniforms.uScale.value = buf.y / (2 * Math.tan((fov * Math.PI) / 360));
    };
    this.look = { size: 0.05, twinkle: 0, shrink: 1, glint: 0, ...look };
  }

  private look: ParticleLook;

  emit(e: Emit) {
    let i: number;
    if (this.count < this.max) i = this.count++;
    else {
      // Full: recycle the oldest-looking (lowest life) particle.
      i = 0;
      let low = Infinity;
      for (let k = 0; k < this.count; k += 7) {
        if (this.life[k] < low) {
          low = this.life[k];
          i = k;
        }
      }
    }
    const k = i * 3;
    this.pos[k] = e.x;
    this.pos[k + 1] = e.y;
    this.pos[k + 2] = e.z;
    this.vel[k] = e.vx ?? 0;
    this.vel[k + 1] = e.vy ?? 0;
    this.vel[k + 2] = e.vz ?? 0;
    this.life[i] = this.maxLife[i] = e.life ?? 1;
    this.sizeBase[i] = e.size ?? this.look.size!;
    this.phase[i] = Math.random() * Math.PI * 2;
    this.spin[i] = e.spin ?? 0;
    const c = e.color ?? WHITE;
    this.col[k] = c.r;
    this.col[k + 1] = c.g;
    this.col[k + 2] = c.b;
    return i;
  }

  /** Remove particle i (swap with the last). */
  kill(i: number) {
    const last = --this.count;
    if (i === last) return;
    this.pos.copyWithin(i * 3, last * 3, last * 3 + 3);
    this.vel.copyWithin(i * 3, last * 3, last * 3 + 3);
    this.col.copyWithin(i * 3, last * 3, last * 3 + 3);
    this.life[i] = this.life[last];
    this.maxLife[i] = this.maxLife[last];
    this.sizeBase[i] = this.sizeBase[last];
    this.phase[i] = this.phase[last];
    this.spin[i] = this.spin[last];
  }

  clear() {
    this.count = 0;
  }

  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    const g = this.gravity;
    while (this.acc >= STEP) {
      this.acc -= STEP;
      const h = STEP;
      const damp = Math.exp(-this.drag * h);
      for (let i = this.count - 1; i >= 0; i--) {
        this.life[i] -= h;
        if (this.life[i] <= 0) {
          this.kill(i);
          continue;
        }
        const k = i * 3;
        this.vel[k] = (this.vel[k] + g.x * h) * damp;
        this.vel[k + 1] = (this.vel[k + 1] + g.y * h) * damp;
        this.vel[k + 2] = (this.vel[k + 2] + g.z * h) * damp;
        this.onStep?.(i, h);
        this.pos[k] += this.vel[k] * h;
        this.pos[k + 1] += this.vel[k + 1] * h;
        this.pos[k + 2] += this.vel[k + 2] * h;
        this.phase[i] += this.spin[i] * h;
      }
    }
    // Per-frame looks.
    const tw = this.look.twinkle!;
    const shrink = this.look.shrink!;
    const glint = this.look.glint!;
    for (let i = 0; i < this.count; i++) {
      const t = this.life[i] / this.maxLife[i];
      this.aSize[i] = this.sizeBase[i] * (1 - shrink + shrink * Math.sqrt(t));
      const flick = 1 - tw + tw * Math.pow(0.5 + 0.5 * Math.sin(this.phase[i]), 6);
      this.aAlpha[i] = Math.min(1, t * 4) * flick;
      if (glint > 0) this.aGlint[i] = glint * Math.pow(0.5 + 0.5 * Math.sin(this.phase[i] * 1.37 + 1), 12);
    }
    const geo = this.points.geometry;
    geo.setDrawRange(0, this.count);
    for (const name of ['position', 'color', 'aSize', 'aAlpha', 'aGlint']) (geo.attributes[name] as THREE.BufferAttribute).needsUpdate = true;
  }
}

const WHITE = new THREE.Color(1, 1, 1);
