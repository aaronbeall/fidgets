import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';
import type { ScreenEffect } from './types';

/**
 * The calm canvas and everything drawn after the scene.
 *
 * The background gradient is drawn in WebGL (not only CSS) so later effects can bend and tint
 * the whole screen. When nothing on screen wants a glow, frames render straight to the canvas;
 * when something does, they go through a composer with soft HDR bloom. If frames get slow while
 * blooming, bloom drops to a lower resolution and then switches off, so low-power devices stay smooth.
 */
export class Post {
  readonly background: THREE.Mesh;
  private bgTop = new THREE.Color();
  private bgBottom = new THREE.Color();
  private wantTop = new THREE.Color();
  private wantBottom = new THREE.Color();
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private bloomAmount = 0;
  private slowTime = 0;
  /** 2 = full, 1 = reduced, 0 = off (device can't keep up). */
  private quality = 2;
  private size = new THREE.Vector2(1, 1);
  private screenPasses = new Map<ScreenEffect, ShaderPass | FeedbackPass>();
  private activePass: ShaderPass | FeedbackPass | null = null;
  private time = 0;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.Camera,
  ) {
    const mat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uTop: { value: this.bgTop },
        uBottom: { value: this.bgBottom },
        uAspect: { value: 1 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = position.xy * 0.5 + 0.5;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop;
        uniform vec3 uBottom;
        varying vec2 vUv;
        void main() {
          // Same shape as the CSS: an ellipse 120% wide, 90% tall, centered 35% from the top.
          float d = length((vUv - vec2(0.5, 0.65)) / vec2(1.2, 0.9));
          gl_FragColor = vec4(mix(uTop, uBottom, clamp(d, 0.0, 1.0)), 1.0);
          #include <colorspace_fragment>
        }`,
    });
    // Tone mapped like everything else, so the canvas looks the same with or without bloom.
    this.background = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    this.background.frustumCulled = false;
    this.background.renderOrder = -1e9;
    scene.add(this.background);

    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    // (Screen effects are inserted here, between the scene and bloom.)
    // Threshold above 1: only things deliberately brighter than white (emissive, additive light) glow.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0, 0.55, 0.92);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  /** Colors the canvas drifts to (sRGB hex, as in the fidget palettes). */
  setPalette(top: string, bottom: string, instant: boolean) {
    this.wantTop.set(top);
    this.wantBottom.set(bottom);
    if (instant) {
      this.bgTop.copy(this.wantTop);
      this.bgBottom.copy(this.wantBottom);
    }
  }

  setSize(w: number, h: number) {
    this.size.set(w, h);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.applyQuality();
  }

  private applyQuality() {
    // Bloom works at half resolution normally, a quarter when the device is struggling.
    const k = this.quality === 2 ? 0.5 : 0.25;
    this.bloom.resolution.set(this.size.x * k, this.size.y * k);
    this.bloom.setSize(this.size.x * k, this.size.y * k);
  }

  /**
   * Set (or clear) the screen effect for this frame. `center` is the fidget's center in uv,
   * `scale` one world unit in uv-y there, `amount` its strength.
   */
  setScreen(effect: ScreenEffect | null, center: THREE.Vector2, scale: number, amount: number) {
    let pass: ShaderPass | FeedbackPass | null = null;
    if (effect && amount > 0.001) {
      pass = this.screenPasses.get(effect) ?? null;
      if (!pass) {
        pass = effect.feedback ? new FeedbackPass(screenShader(effect)) : new ShaderPass(screenShader(effect));
        pass.setSize(this.size.x * this.renderer.getPixelRatio(), this.size.y * this.renderer.getPixelRatio());
        this.screenPasses.set(effect, pass);
        this.composer.insertPass(pass, 1);
      }
      const u = pass.uniforms;
      // ShaderPass cloned the uniforms; copy the effect's live values across.
      if (effect.uniforms) for (const k in effect.uniforms) u[k].value = effect.uniforms[k].value;
      u.uAmount.value = amount;
      (u.uCenter.value as THREE.Vector2).copy(center);
      u.uAspect.value = this.size.x / Math.max(1, this.size.y);
      u.uScale.value = scale;
      u.uTime.value = this.time;
    }
    for (const p of this.screenPasses.values()) {
      const on = p === pass;
      // A feedback pass starts from a clean slate each time it comes back on.
      if (on && !p.enabled && p instanceof FeedbackPass) p.reset();
      p.enabled = on;
    }
    this.activePass = pass;
  }

  /** Forget a fidget's screen effect (when it is removed). */
  dropScreen(effect: ScreenEffect) {
    const pass = this.screenPasses.get(effect);
    if (!pass) return;
    this.composer.removePass(pass);
    pass.dispose();
    this.screenPasses.delete(effect);
  }

  /**
   * Draw a frame. `glow` 0..1 is how much bloom the focused/visible fidgets want right now.
   * `frameDt` is the real frame time, used to back off on slow devices.
   */
  render(dt: number, glow: number, frameDt: number) {
    this.time += dt;
    const k = 1 - Math.exp(-dt / 0.45);
    this.bgTop.lerp(this.wantTop, k);
    this.bgBottom.lerp(this.wantBottom, k);

    this.bloomAmount += (glow - this.bloomAmount) * Math.min(1, dt * 4);
    const blooming = this.quality > 0 && this.bloomAmount > 0.01;
    this.bloom.enabled = blooming;
    if (blooming || this.activePass) {
      // Back off if we're consistently slower than ~40 fps while blooming.
      if (blooming) this.slowTime = frameDt > 1 / 40 ? this.slowTime + frameDt : Math.max(0, this.slowTime - frameDt * 0.5);
      if (this.slowTime > 2) {
        this.slowTime = 0;
        this.quality--;
        this.applyQuality();
      }
      if (blooming) this.bloom.strength = this.bloomAmount * 0.9;
      this.composer.render(dt);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }
}

/**
 * A screen pass that can read its own previous output (`tPrev`), for video-feedback effects.
 * It renders into one of two targets, copies that to the next pass, and swaps.
 */
class FeedbackPass extends Pass {
  uniforms: Record<string, THREE.IUniform>;
  private mat: THREE.ShaderMaterial;
  private copy: THREE.ShaderMaterial;
  private quad: FullScreenQuad;
  private copyQuad: FullScreenQuad;
  private a: THREE.WebGLRenderTarget;
  private b: THREE.WebGLRenderTarget;

  constructor(shader: { uniforms: Record<string, THREE.IUniform>; vertexShader: string; fragmentShader: string }) {
    super();
    this.uniforms = THREE.UniformsUtils.clone(shader.uniforms);
    this.uniforms.tPrev = { value: null };
    this.uniforms.uPrevValid = { value: 0 };
    this.mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: shader.vertexShader,
      fragmentShader: shader.fragmentShader.replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse;\nuniform sampler2D tPrev;\nuniform float uPrevValid;'),
    });
    this.copy = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
      vertexShader: CopyShader.vertexShader,
      fragmentShader: CopyShader.fragmentShader,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    const opts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.a = new THREE.WebGLRenderTarget(1, 1, opts);
    this.b = new THREE.WebGLRenderTarget(1, 1, opts);
    this.quad = new FullScreenQuad(this.mat);
    this.copyQuad = new FullScreenQuad(this.copy);
  }

  reset() {
    this.uniforms.uPrevValid.value = 0;
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    this.uniforms.tPrev.value = this.b.texture;
    renderer.setRenderTarget(this.a);
    this.quad.render(renderer);
    this.uniforms.uPrevValid.value = 1;
    this.copy.uniforms.tDiffuse.value = this.a.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.copyQuad.render(renderer);
    const t = this.a;
    this.a = this.b;
    this.b = t;
  }

  setSize(w: number, h: number) {
    this.a.setSize(w, h);
    this.b.setSize(w, h);
    this.uniforms.uPrevValid.value = 0;
  }

  dispose() {
    this.a.dispose();
    this.b.dispose();
    this.mat.dispose();
    this.copy.dispose();
    this.quad.dispose();
    this.copyQuad.dispose();
  }
}

function screenShader(e: ScreenEffect) {
  return {
    uniforms: {
      tDiffuse: { value: null },
      uAmount: { value: 0 },
      uCenter: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: 1 },
      uScale: { value: 0.1 },
      uTime: { value: 0 },
      ...(e.uniforms ?? {}),
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uAmount;
      uniform vec2 uCenter;
      uniform float uAspect;
      uniform float uScale;
      uniform float uTime;
      varying vec2 vUv;
      vec2 toLocal(vec2 uv) { return vec2((uv.x - uCenter.x) * uAspect, uv.y - uCenter.y) / uScale; }
      vec2 toUv(vec2 l) { return vec2(l.x * uScale / uAspect, l.y * uScale) + uCenter; }
      ${e.head ?? ''}
      void main() {
        vec4 color = vec4(0.0);
        ${e.main}
        gl_FragColor = color;
      }`,
  };
}
