import type * as THREE from 'three';
import type { Sound } from './audio';

/**
 * A pointer event already translated into a fidget's local plane.
 * `x`/`y` are world units relative to the fidget's center (y up).
 */
export interface FidgetPointer {
  id: number;
  x: number;
  y: number;
  /** seconds, monotonic */
  time: number;
  type: 'mouse' | 'touch' | 'pen';
  /** Right mouse button (or pen barrel button): fidgets can treat it as a second hand. */
  secondary: boolean;
  /**
   * The camera ray through the pointer, in the same local frame (origin, then direction).
   * Use it to pick parts of a 3D fidget precisely; `x`/`y` is where it meets the z = 0 plane.
   */
  ray: { origin: [number, number, number]; dir: [number, number, number] };
}

/** Everything the app hands to a fidget when it is created. */
export interface FidgetContext {
  /** Environment map for shiny materials. */
  envMap: THREE.Texture;
  /** The renderer, for fidgets that render to textures. */
  renderer: THREE.WebGLRenderer;
  /**
   * Report rotations (or the fidget's equivalent unit of "spin"). Fractions are fine:
   * a fidget where 12 pops make a spin can call addSpins(1 / 12) per pop.
   */
  addSpins(count: number): void;
  sound: Sound;
  /** Short vibration on devices that support it. */
  haptic(ms: number): void;
  /** True while this fidget is the focused one. Screen-wide effects should only run then. */
  isFocused(): boolean;
  /** The visitor asked for less motion: soften screen effects. */
  reducedMotion: boolean;
}

/** A live fidget in the scene. */
export interface FidgetInstance {
  /** Root object; the app positions it in the world. Build around (0,0,0) facing +z. */
  object: THREE.Object3D;
  /** Approximate radius in world units, used for hit testing and framing. */
  radius: number;
  /** 0..1 "how excited is it right now", used for ambient effects. */
  energy(): number;
  /** 0..1 how much soft bloom it wants right now (only things brighter than white glow). */
  glow?(): number;
  update(dt: number, time: number): void;
  /** Return true to capture this pointer until pointerUp. */
  pointerDown(p: FidgetPointer): boolean;
  pointerMove(p: FidgetPointer): void;
  pointerUp(p: FidgetPointer): void;
  /**
   * A full-screen effect this fidget drives while it is focused (tier 4 on): a warp, a tint,
   * a refraction. See core/post.ts for what the shader gets. Created once, read every frame.
   */
  screen?: ScreenEffect;
  /** Hover position (mouse only) or null when the pointer leaves. */
  hover?(p: FidgetPointer | null): void;
  dispose?(): void;
}

export interface FidgetDefinition {
  id: string;
  name: string;
  /** Position in the world, in "slots" (multiplied by the app's tree spacing). */
  position: [number, number];
  /** Unlock rule. Omit for the starting fidget. */
  unlock?: { after: string; spins: number };
  /** Calm background colors (top, bottom) the canvas drifts to when this fidget is focused. */
  palette: { bgTop: string; bgBottom: string; ink: string };
  create(ctx: FidgetContext): FidgetInstance;
}

/**
 * A full-screen pass written as a GLSL snippet. It runs after the scene renders (and before
 * bloom), only while its fidget is focused and `amount()` is above zero.
 *
 * The snippet sees: `tDiffuse` (the rendered screen), `vUv` (0..1), and uniforms
 * `uAmount` (0..1, already softened for reduced motion), `uCenter` (the fidget's center in uv),
 * `uAspect` (width / height), `uScale` (one world unit in uv-y at the fidget), `uTime` (seconds).
 * Helpers: `vec2 toLocal(vec2 uv)` gives world units from the fidget center (y up, aspect
 * corrected) and `vec2 toUv(vec2 local)` maps back.
 * `main` must set `vec4 color`.
 */
export interface ScreenEffect {
  /** Uniform and function declarations. */
  head?: string;
  /** Body of main(): read `vUv`, write `color`. */
  main: string;
  uniforms?: Record<string, { value: unknown }>;
  /** How strong right now, 0..1. At 0 the pass is skipped. */
  amount(): number;
}
