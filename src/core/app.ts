import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Sound } from './audio';
import { Store } from './store';
import { Post } from './post';
import { radialTexture } from './shapes';
import type { FidgetDefinition, FidgetInstance, FidgetPointer } from './types';
import { Hud } from '../ui/hud';

/** World units between tree slots. */
const SPACING = 2.6;
/** World units visible across the short side of the screen at zoom 1. */
const VIEW_SPAN = 3.5;
const FOV = 30;

interface Entry {
  def: FidgetDefinition;
  pos: THREE.Vector3;
  holder: THREE.Group;
  inst: FidgetInstance | null;
  appear: number;
  seed: Seed | null;
  /** Fractional spins not yet counted (fidgets may report e.g. 1/12 per bubble). */
  partial: number;
  /** Displacement by another fidget (tier 6 world disturbances), springing back to rest. */
  warp: Warp;
}

interface Warp {
  off: THREE.Vector2;
  vel: THREE.Vector2;
  target: THREE.Vector2;
  ang: number;
  angVel: number;
  spin: number;
  /** 0..1 how far it has been pulled toward the source, for shrinking it as it goes. */
  sink: number;
}

/** A fidget's unlock parents (one, or several for the finale). */
export function parentsOf(u: { after: string | string[] }) {
  return Array.isArray(u.after) ? u.after : [u.after];
}

interface Seed {
  group: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  dotMat: THREE.MeshBasicMaterial;
  ring: THREE.Mesh;
  progress: number;
  fade: number;
}

type Grip =
  | { kind: 'fidget'; entry: Entry }
  | { kind: 'pan'; lastX: number; lastY: number; lastT: number };

export class App {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
  private sun: THREE.DirectionalLight;
  private envMap: THREE.Texture;
  private store: Store;
  private panel: { refresh: () => void } | null = null;
  private sound = new Sound();
  private hud: Hud;
  private entries: Entry[];
  private focus: Entry;
  private clock = performance.now() / 1000;
  private post: Post;
  private reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Camera rig
  private camPos = new THREE.Vector2();
  private pan = new THREE.Vector2();
  private panVel = new THREE.Vector2();
  private zoom = 1;
  private zoomTarget = 1;

  private grips = new Map<number, Grip>();
  private pinchDist = 0;
  private raycaster = new THREE.Raycaster();
  private plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

  constructor(
    private canvas: HTMLCanvasElement,
    hudRoot: HTMLElement,
    defs: FidgetDefinition[],
  ) {
    const params = new URLSearchParams(location.search);
    // Test mode plays on a throwaway copy of progress that is never saved.
    const test = params.has('test');
    this.store = new Store(!test);
    if (params.has('reset') || (test && params.has('fresh'))) {
      const muted = this.store.data.muted;
      this.store.reset();
      this.store.data.muted = muted;
    }

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    this.scene.add(new THREE.HemisphereLight('#ffffff', '#c8d4d0', 1.4));
    this.sun = new THREE.DirectionalLight('#fffaf2', 1.9);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.radius = 6;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -3.5;
    sc.right = sc.top = 3.5;
    sc.near = 1;
    sc.far = 30;
    this.scene.add(this.sun, this.sun.target);

    this.post = new Post(this.renderer, this.scene, this.camera);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.13 }));
    ground.position.z = -0.32;
    ground.receiveShadow = true;
    this.scene.add(ground);

    this.hud = new Hud(hudRoot, {
      muted: this.store.data.muted,
      onMute: (m) => {
        this.store.set('muted', m);
        this.sound.setMuted(m);
      },
    });
    this.sound.muted = this.store.data.muted;

    // Build entries; make sure the root fidget is always unlocked.
    this.entries = defs.map((def) => ({
      def,
      pos: new THREE.Vector3(def.position[0] * SPACING, def.position[1] * SPACING, 0),
      holder: new THREE.Group(),
      inst: null,
      appear: 0,
      seed: null,
      partial: 0,
      warp: { off: new THREE.Vector2(), vel: new THREE.Vector2(), target: new THREE.Vector2(), ang: 0, angVel: 0, spin: 0, sink: 0 },
    }));
    for (const e of this.entries) {
      e.holder.position.copy(e.pos);
      this.scene.add(e.holder);
      if (!e.def.unlock) this.store.unlock(e.def.id);
    }
    // Catch up on unlocks earned in a previous version of the tree.
    for (const e of this.entries) this.checkUnlock(e, true);
    if (test && !params.has('fresh')) for (const e of this.entries) this.store.unlock(e.def.id);
    for (const e of this.entries) if (this.store.isUnlocked(e.def.id)) this.spawn(e, true);

    const want = (test && params.get('test')) || this.store.data.focus;
    this.focus = this.entries.find((e) => e.def.id === want && e.inst) ?? this.entries.find((e) => e.inst)!;
    this.camPos.set(this.focus.pos.x, this.focus.pos.y);
    this.applyPalette(true);
    this.hud.setCount(this.store.data.total, true);
    this.refreshSeeds();

    this.bindInput();
    if (test || params.has('debug')) this.debugPanel(test);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(canvas);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  // ---------- fidgets & unlocks ----------

  private spawn(e: Entry, instant: boolean) {
    if (e.inst) return;
    e.inst = e.def.create({
      envMap: this.envMap,
      renderer: this.renderer,
      sound: this.sound,
      haptic: (ms) => {
        if ('vibrate' in navigator) navigator.vibrate?.(ms);
      },
      isFocused: () => this.focus === e,
      reducedMotion: this.reducedMotion,
      world: {
        disturb: (o) => this.disturbs.push({ from: e, pull: o.pull ?? 0, spin: o.spin ?? 0, reach: o.reach ?? 8 }),
        neighbors: () =>
          this.entries.filter((q) => q !== e && q.inst).map((q) => ({ x: q.pos.x + q.warp.off.x - e.pos.x, y: q.pos.y + q.warp.off.y - e.pos.y, r: q.inst!.radius })),
      },
      addSpins: (n) => {
        // Whole spins go to the counter; fractions wait until they add up.
        e.partial += n;
        const whole = Math.floor(e.partial + 1e-6);
        if (whole <= 0) return;
        e.partial -= whole;
        this.onSpins(e, whole);
      },
    });
    e.holder.add(e.inst.object);
    e.appear = instant ? 1 : 0;
    e.holder.scale.setScalar(instant ? 1 : 0.001);
  }

  private onSpins(e: Entry, n: number) {
    this.store.addSpins(e.def.id, n);
    this.hud.setCount(this.store.data.total);
    const fresh: Entry[] = [];
    for (const other of this.entries) {
      if (other.def.unlock && parentsOf(other.def.unlock).includes(e.def.id) && this.checkUnlock(other, false)) fresh.push(other);
    }
    this.refreshSeeds();
    if (!fresh.length) return;
    // Several can open at once (Classic opens four branches): grow them in one by one.
    fresh.forEach((f, i) =>
      setTimeout(() => {
        this.spawn(f, false);
        this.sound.chime();
      }, i * 420),
    );
    if (fresh.length === 1) {
      this.hud.toast(`${fresh[0].def.name} unlocked`);
      setTimeout(() => this.setFocus(fresh[0]), 900);
    } else {
      this.hud.toast(fresh.length === 2 ? `${fresh[0].def.name} and ${fresh[1].def.name} unlocked` : `${fresh.length} new fidgets unlocked`);
      // Pull back so the new ones are in view around this one.
      this.zoomTarget = Math.min(this.zoomTarget, 0.6);
    }
  }

  /** Unlock if its rule is met. Returns true if it just unlocked. */
  private checkUnlock(e: Entry, silent: boolean) {
    const u = e.def.unlock;
    if (!u || this.store.isUnlocked(e.def.id)) return false;
    for (const p of parentsOf(u)) if (!this.store.isUnlocked(p) || this.store.spinsOf(p) < u.spins) return false;
    this.store.unlock(e.def.id);
    return !silent;
  }

  private setFocus(e: Entry) {
    if (!e.inst || this.focus === e) return;
    this.focus = e;
    this.pan.set(0, 0);
    this.panVel.set(0, 0);
    this.store.set('focus', e.def.id);
    this.applyPalette(false);
    this.panel?.refresh();
  }

  /** Test helper: unlock a fidget if needed and fly to it. */
  private jumpTo(e: Entry) {
    if (!e.inst) {
      this.store.unlock(e.def.id);
      this.spawn(e, false);
      this.refreshSeeds();
    }
    this.zoomTarget = 1;
    this.setFocus(e);
    this.applyPalette(false);
    this.panel?.refresh();
  }

  private applyPalette(instant: boolean) {
    const p = this.focus.def.palette;
    const s = document.documentElement.style;
    if (instant) document.documentElement.classList.add('no-transition');
    s.setProperty('--bg-top', p.bgTop);
    s.setProperty('--bg-bottom', p.bgBottom);
    s.setProperty('--ink', p.ink);
    this.post.setPalette(p.bgTop, p.bgBottom, instant);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', p.bgTop);
    this.hud.setName(this.unlockedCount() > 1 ? this.focus.def.name : '');
    if (instant) requestAnimationFrame(() => document.documentElement.classList.remove('no-transition'));
  }

  private unlockedCount() {
    return this.entries.filter((e) => e.inst).length;
  }

  /** Faint seeds mark the next fidgets, quietly filling as you get closer. */
  private refreshSeeds() {
    for (const e of this.entries) {
      const u = e.def.unlock;
      const visible = !!u && !e.inst && parentsOf(u).every((p) => this.store.isUnlocked(p));
      if (visible && !e.seed) e.seed = this.makeSeed(e);
      if (e.seed) {
        // Several parents: the seed fills with their average progress.
        const ps = u ? parentsOf(u) : [];
        const progress = u ? ps.reduce((a, p) => a + Math.min(1, this.store.spinsOf(p) / u.spins), 0) / ps.length : 1;
        if (visible && Math.abs(progress - e.seed.progress) > 0.002) {
          e.seed.progress = progress;
          e.seed.ring.geometry.dispose();
          e.seed.ring.geometry = seedRing(progress);
        }
      }
    }
  }

  private makeSeed(e: Entry): Seed {
    const group = new THREE.Group();
    const dotMat = new THREE.MeshBasicMaterial({
      map: radialTexture([
        [0, 'rgba(255,255,255,0.9)'],
        [0.35, 'rgba(255,255,255,0.35)'],
        [1, 'rgba(255,255,255,0)'],
      ]),
      transparent: true,
      depthWrite: false,
    });
    const dot = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.7), dotMat);
    const ringMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(seedRing(0), ringMat);
    group.add(dot, ring);
    group.position.copy(e.pos);
    this.scene.add(group);
    return { group, ringMat, dotMat, ring, progress: 0, fade: 0 };
  }

  // ---------- input ----------

  private toWorld(clientX: number, clientY: number) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.plane, hit) ? hit : null;
  }

  private localPointer(e: Entry, ev: PointerEvent, world: THREE.Vector3): FidgetPointer {
    const s = Math.max(0.001, e.holder.scale.x);
    // toWorld() just aimed the raycaster through this pointer.
    const r = this.raycaster.ray;
    return {
      id: ev.pointerId,
      x: (world.x - e.pos.x) / s,
      y: (world.y - e.pos.y) / s,
      time: ev.timeStamp / 1000,
      type: (ev.pointerType as FidgetPointer['type']) || 'mouse',
      secondary: ev.button === 2 || (ev.buttons & 2) !== 0,
      ray: {
        origin: [(r.origin.x - e.pos.x) / s, (r.origin.y - e.pos.y) / s, (r.origin.z - e.pos.z) / s],
        dir: [r.direction.x, r.direction.y, r.direction.z],
      },
    };
  }

  private nearest(world: THREE.Vector3, reach: number) {
    let best: Entry | null = null;
    let bestD = Infinity;
    for (const e of this.entries) {
      if (!e.inst || e.appear < 0.5) continue;
      const d = Math.hypot(world.x - e.pos.x, world.y - e.pos.y) / e.inst.radius;
      if (d < reach && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  private bindInput() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (ev) => {
      this.sound.wake();
      const w = this.toWorld(ev.clientX, ev.clientY);
      if (!w) return;
      c.setPointerCapture(ev.pointerId);
      // Generous reach so a quick swipe starting just outside still catches it.
      const f = this.focus;
      const s = Math.max(0.001, f.holder.scale.x);
      const claimed = f.inst?.claims?.((w.x - f.pos.x) / s, (w.y - f.pos.y) / s) ? f : null;
      const e = claimed ?? this.nearest(w, 1.3);
      if (e?.inst?.pointerDown(this.localPointer(e, ev, w))) {
        this.grips.set(ev.pointerId, { kind: 'fidget', entry: e });
        this.setFocus(e);
        return;
      }
      if (this.unlockedCount() > 1) {
        this.grips.set(ev.pointerId, { kind: 'pan', lastX: ev.clientX, lastY: ev.clientY, lastT: ev.timeStamp });
        this.panVel.set(0, 0);
        this.pinchDist = this.pinchSpan();
      }
    });

    c.addEventListener('pointermove', (ev) => {
      const g = this.grips.get(ev.pointerId);
      const events = ev.getCoalescedEvents?.() ?? [ev];
      if (g?.kind === 'fidget') {
        for (const ce of events.length ? events : [ev]) {
          const w = this.toWorld(ce.clientX, ce.clientY);
          if (w) g.entry.inst?.pointerMove(this.localPointer(g.entry, ce, w));
        }
        return;
      }
      if (g?.kind === 'pan') {
        const pans = [...this.grips.values()].filter((x) => x.kind === 'pan');
        if (pans.length >= 2) {
          g.lastX = ev.clientX;
          g.lastY = ev.clientY;
          const span = this.pinchSpan();
          if (this.pinchDist > 0 && span > 0) {
            this.zoomTarget = clamp(this.zoomTarget * (span / this.pinchDist), 0.45, 1.6);
            this.zoom = this.zoomTarget;
          }
          this.pinchDist = span;
          return;
        }
        const k = this.worldPerPixel();
        const dx = (ev.clientX - g.lastX) * k;
        const dy = (ev.clientY - g.lastY) * k;
        const dt = Math.max(1, ev.timeStamp - g.lastT) / 1000;
        this.pan.x -= dx;
        this.pan.y += dy;
        this.panVel.set(-dx / dt, dy / dt);
        g.lastX = ev.clientX;
        g.lastY = ev.clientY;
        g.lastT = ev.timeStamp;
        return;
      }
      if (ev.pointerType === 'mouse') {
        const w = this.toWorld(ev.clientX, ev.clientY);
        const near = w ? this.nearest(w, 2.4) : null;
        for (const e of this.entries) {
          if (!e.inst?.hover) continue;
          e.inst.hover(e === near && w ? this.localPointer(e, ev, w) : null);
        }
      }
    });

    const end = (ev: PointerEvent) => {
      const g = this.grips.get(ev.pointerId);
      this.grips.delete(ev.pointerId);
      if (g?.kind === 'fidget') {
        const w = this.toWorld(ev.clientX, ev.clientY) ?? g.entry.pos;
        g.entry.inst?.pointerUp(this.localPointer(g.entry, ev, w));
        if (ev.pointerType !== 'mouse') g.entry.inst?.hover?.(null);
      }
      if (g?.kind === 'pan' && ev.timeStamp - g.lastT > 60) this.panVel.set(0, 0);
      this.pinchDist = this.pinchSpan();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', (ev) => {
      if (ev.pointerType === 'mouse') this.entries.forEach((e) => e.inst?.hover?.(null));
    });
    c.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        if (this.unlockedCount() < 2) return;
        this.zoomTarget = clamp(this.zoomTarget * Math.exp(-ev.deltaY * 0.0015), 0.45, 1.6);
      },
      { passive: false },
    );
    // Suppress the long-press menu on touch devices.
    c.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  private pinchSpan() {
    const pans = [...this.grips.values()].filter((x) => x.kind === 'pan') as Extract<Grip, { kind: 'pan' }>[];
    if (pans.length < 2) return 0;
    return Math.hypot(pans[0].lastX - pans[1].lastX, pans[0].lastY - pans[1].lastY);
  }

  private worldPerPixel() {
    const h = 2 * this.camera.position.z * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    return h / this.canvas.clientHeight;
  }

  // ---------- frame ----------

  private resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    this.post.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private frame() {
    const now = performance.now() / 1000;
    const frameDt = now - this.clock;
    const dt = Math.min(1 / 20, frameDt);
    this.clock = now;

    for (const e of this.entries) {
      if (!e.inst) continue;
      if (e.appear < 1) e.appear = Math.min(1, e.appear + dt / 0.9);
      e.inst.update(dt, now);
    }
    this.applyWarps(dt);
    for (const e of this.entries) {
      const s = e.seed;
      if (!s) continue;
      const target = e.inst ? 0 : 1;
      s.fade += (target - s.fade) * Math.min(1, dt * (e.inst ? 6 : 1.5));
      const breathe = 1 + Math.sin(now * 1.4) * 0.04 + s.progress * 0.25;
      s.group.scale.setScalar(breathe * (e.inst ? 1 + (1 - s.fade) * 0.8 : 1));
      s.dotMat.opacity = s.fade * (0.45 + s.progress * 0.4);
      s.ringMat.opacity = s.fade * 0.6;
      if (e.inst && s.fade < 0.01) {
        this.scene.remove(s.group);
        e.seed = null;
      }
    }

    this.updateCamera(dt);
    this.hud.update(dt);
    // Bloom follows whatever glowing fidget is in view (the focused one counts double).
    let glow = 0;
    for (const e of this.entries) {
      if (!e.inst?.glow) continue;
      const d = Math.hypot(e.pos.x - this.camPos.x, e.pos.y - this.camPos.y);
      glow = Math.max(glow, e.inst.glow() * (e === this.focus ? 1 : 0.6) * Math.max(0, 1 - d / 6));
    }
    this.applyScreen();
    this.post.render(dt, glow, frameDt);
  }

  private disturbs: { from: Entry; pull: number; spin: number; reach: number }[] = [];

  /** Move fidgets that other fidgets are disturbing this frame, and let the rest spring home. */
  private applyWarps(dt: number) {
    for (const e of this.entries) {
      e.warp.target.set(0, 0);
      e.warp.spin = 0;
    }
    for (const d of this.disturbs) {
      for (const e of this.entries) {
        if (e === d.from || !e.inst) continue;
        const dx = d.from.pos.x - e.pos.x;
        const dy = d.from.pos.y - e.pos.y;
        const dist = Math.hypot(dx, dy);
        const f = Math.max(0, 1 - dist / d.reach);
        if (f <= 0) continue;
        const k = Math.max(-1, Math.min(1, d.pull)) * f * f;
        // Pulled in, but never right on top of the source.
        const stop = Math.max(0, 1 - (d.from.inst!.radius + e.inst.radius * 0.3) / Math.max(dist, 1e-3));
        e.warp.target.x += dx * k * stop;
        e.warp.target.y += dy * k * stop;
        e.warp.spin += d.spin * f;
      }
    }
    this.disturbs.length = 0;
    // Springs: a little underdamped, so things thrown back overshoot and settle.
    const h = Math.min(dt, 1 / 30);
    for (const e of this.entries) {
      const w = e.warp;
      if (!e.inst) continue;
      const kx = 40;
      const c = 2 * Math.sqrt(kx) * 0.45;
      w.vel.x += ((w.target.x - w.off.x) * kx - w.vel.x * c) * h;
      w.vel.y += ((w.target.y - w.off.y) * kx - w.vel.y * c) * h;
      w.off.addScaledVector(w.vel, h);
      if (w.spin !== 0) {
        w.angVel += (w.spin - w.angVel) * Math.min(1, h * 3);
      } else {
        // Wind down to the nearest whole turn.
        const home = Math.round(w.ang / (Math.PI * 2)) * Math.PI * 2;
        w.angVel += ((home - w.ang) * 12 - w.angVel * 4.5) * h;
      }
      w.ang += w.angVel * h;
      const dist = Math.hypot(e.pos.x - this.focus.pos.x, e.pos.y - this.focus.pos.y) || 1;
      w.sink = Math.min(0.85, w.off.length() / dist);
      e.holder.position.set(e.pos.x + w.off.x, e.pos.y + w.off.y, e.pos.z);
      e.holder.rotation.z = w.ang;
      e.holder.scale.setScalar(Math.max(0.001, easeOutBack(e.appear)) * (1 - w.sink * 0.8));
    }
  }

  private screenCenter = new THREE.Vector2();
  private screenProbe = new THREE.Vector3();

  /** Hand the strongest nearby screen effect (normally the focused fidget's) to the post stack. */
  private applyScreen() {
    let best: Entry | null = null;
    let bestAmount = 0;
    for (const e of this.entries) {
      const fx = e.inst?.screen;
      if (!fx) continue;
      const d = Math.hypot(e.pos.x - this.camPos.x, e.pos.y - this.camPos.y);
      const near = Math.max(0, 1 - d / 3);
      const a = Math.min(1, Math.max(0, fx.amount())) * near * (this.reducedMotion ? 0.35 : 1);
      if (a > bestAmount) {
        bestAmount = a;
        best = e;
      }
    }
    if (!best) {
      this.post.setScreen(null, this.screenCenter, 0, 0);
      return;
    }
    this.camera.updateMatrixWorld();
    const p = this.screenProbe.copy(best.pos).project(this.camera);
    this.screenCenter.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5);
    const up = this.screenProbe.copy(best.pos).add(new THREE.Vector3(0, 1, 0)).project(this.camera);
    const scale = Math.abs(up.y * 0.5 + 0.5 - this.screenCenter.y);
    this.post.setScreen(best.inst!.screen!, this.screenCenter, scale, bestAmount);
  }

  private updateCamera(dt: number) {
    // Inertial pan, gently pulled back toward the tree.
    if (![...this.grips.values()].some((g) => g.kind === 'pan')) {
      this.pan.addScaledVector(this.panVel, dt);
      this.panVel.multiplyScalar(Math.exp(-dt * 4));
      const limit = this.treeExtent();
      const px = this.focus.pos.x + this.pan.x;
      const py = this.focus.pos.y + this.pan.y;
      const cx = clamp(px, limit.min.x, limit.max.x);
      const cy = clamp(py, limit.min.y, limit.max.y);
      this.pan.x += (cx - px) * Math.min(1, dt * 5);
      this.pan.y += (cy - py) * Math.min(1, dt * 5);
    }
    const tx = this.focus.pos.x + this.pan.x;
    const ty = this.focus.pos.y + this.pan.y;
    const follow = 1 - Math.exp(-dt * 3.2);
    this.camPos.x += (tx - this.camPos.x) * follow;
    this.camPos.y += (ty - this.camPos.y) * follow;
    this.zoom += (this.zoomTarget - this.zoom) * (1 - Math.exp(-dt * 8));

    const aspect = this.camera.aspect;
    const span = VIEW_SPAN / this.zoom;
    const visH = aspect >= 1 ? span : span / aspect;
    const dist = visH / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));
    // Nudge the view down a little so the counter has room on top.
    const yNudge = visH * 0.03;
    this.camera.position.set(this.camPos.x, this.camPos.y + yNudge, dist);
    this.camera.lookAt(this.camPos.x, this.camPos.y + yNudge, 0);

    this.sun.position.set(this.camPos.x - 3, this.camPos.y + 4, 9);
    this.sun.target.position.set(this.camPos.x, this.camPos.y, 0);
    const sc = this.sun.shadow.camera;
    const half = Math.max(3.5, visH * Math.max(1, aspect) * 0.6);
    if (sc.right !== half) {
      sc.left = sc.bottom = -half;
      sc.right = sc.top = half;
      sc.updateProjectionMatrix();
    }
  }

  private treeExtent() {
    const box = new THREE.Box2();
    for (const e of this.entries) if (e.inst || e.seed) box.expandByPoint(new THREE.Vector2(e.pos.x, e.pos.y));
    return box;
  }

  /**
   * Shown with ?test (throwaway progress, everything unlocked) or ?debug (acts on the real save).
   * Lists every fidget so any one is a tap away; arrow keys step through them.
   */
  private debugPanel(test: boolean) {
    const el = document.createElement('div');
    el.className = 'debug';
    const title = document.createElement('span');
    title.className = 'debug-title';
    title.textContent = test ? 'Test mode' : 'Debug (saving)';
    title.title = test ? 'Progress here is not saved' : 'Changes here affect your real progress';
    const chips = document.createElement('div');
    chips.className = 'debug-row';
    const tools = document.createElement('div');
    tools.className = 'debug-row';
    el.append(title, chips, tools);

    const btn = (row: HTMLElement, label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.onclick = fn;
      // Keep taps on the panel from reaching the canvas underneath.
      b.onpointerdown = (ev) => ev.stopPropagation();
      row.appendChild(b);
      return b;
    };

    // Prev / a picker of every fidget / next: compact enough for a phone with 50 fidgets.
    const step = (d: number) => {
      const i = this.entries.indexOf(this.focus);
      const n = this.entries.length;
      this.jumpTo(this.entries[(i + d + n) % n]);
    };
    btn(chips, '‹', () => step(-1)).setAttribute('aria-label', 'Previous fidget');
    const picker = document.createElement('select');
    picker.className = 'debug-pick';
    picker.onpointerdown = (ev) => ev.stopPropagation();
    this.entries.forEach((e, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = `${i + 1}. ${e.def.name}`;
      picker.appendChild(o);
    });
    picker.onchange = () => {
      this.jumpTo(this.entries[Number(picker.value)]);
      picker.blur();
    };
    chips.appendChild(picker);
    btn(chips, '›', () => step(1)).setAttribute('aria-label', 'Next fidget');
    this.panel = {
      refresh: () => {
        picker.value = String(this.entries.indexOf(this.focus));
        this.entries.forEach((e, i) => {
          const o = picker.options[i];
          o.textContent = `${i + 1}. ${e.def.name}${e.inst ? '' : ' (locked)'}`;
        });
      },
    };

    btn(tools, '+50 spins', () => this.onSpins(this.focus, 50));
    btn(tools, 'Unlock all', () => {
      for (const e of this.entries) {
        if (this.store.isUnlocked(e.def.id)) continue;
        this.store.unlock(e.def.id);
        this.spawn(e, false);
      }
      this.refreshSeeds();
      this.applyPalette(false);
      this.panel?.refresh();
    });
    if (test) {
      btn(tools, 'Relock', () => (location.search = '?test&fresh'));
      btn(tools, 'Exit', () => (location.search = ''));
    } else {
      btn(tools, 'Reset', () => {
        this.store.reset();
        location.search = '';
      });
    }

    addEventListener('keydown', (ev) => {
      if (ev.target instanceof HTMLSelectElement) return;
      if (ev.key === 'ArrowLeft') step(-1);
      if (ev.key === 'ArrowRight') step(1);
    });

    document.body.appendChild(el);
    this.panel.refresh();
  }
}

function seedRing(progress: number) {
  const p = Math.max(0.0001, progress);
  return new THREE.RingGeometry(0.3, 0.318, 96, 1, Math.PI / 2, -p * Math.PI * 2);
}

function clamp(v: number, a: number, b: number) {
  return Math.max(a, Math.min(b, v));
}

function easeOutBack(t: number) {
  const c1 = 1.5;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}
