import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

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
   * Draw a frame. `glow` 0..1 is how much bloom the focused/visible fidgets want right now.
   * `frameDt` is the real frame time, used to back off on slow devices.
   */
  render(dt: number, glow: number, frameDt: number) {
    const k = 1 - Math.exp(-dt / 0.45);
    this.bgTop.lerp(this.wantTop, k);
    this.bgBottom.lerp(this.wantBottom, k);

    this.bloomAmount += (glow - this.bloomAmount) * Math.min(1, dt * 4);
    const blooming = this.quality > 0 && this.bloomAmount > 0.01;
    if (blooming) {
      // Back off if we're consistently slower than ~40 fps while blooming.
      this.slowTime = frameDt > 1 / 40 ? this.slowTime + frameDt : Math.max(0, this.slowTime - frameDt * 0.5);
      if (this.slowTime > 2) {
        this.slowTime = 0;
        this.quality--;
        this.applyQuality();
      }
      this.bloom.strength = this.bloomAmount * 0.9;
      this.composer.render(dt);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }
}
