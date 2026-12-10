import * as THREE from 'three';
import { glowTexture } from '../core/glow';
import { smoothstep } from '../core/rotor';
import { place, mainUnlock } from '../core/layout';
import { rayOnPlane } from '../core/pick';
import { ParticleSystem } from '../core/particles';
import type { FidgetDefinition } from '../core/types';

/** Print bed (local x/y, z up off the bed). */
const BED_W = 1.4;
const BED_H = 1.0;
/** Bead of filament: width, height. */
const BEAD_W = 0.03;
const BEAD_H = 0.016;
/** Distance between stored path points. */
const SPACING = 0.01;
/** Fastest the head moves (units/s), so lines stay smooth whatever the finger does. */
const FEED = 2.6;
const MAX_PTS = 6000;
const RING = 6;
const GRID = 96;
const MAX_TOP = 0.22;
/** Units of extruded path per spin. */
const PATH_PER_SPIN = 1.0;

const HEAT_GLSL = /* glsl */ `
  vec3 hue2rgb(float h) {
    vec3 k = clamp(abs(fract(h + vec3(0.0, 2.0, 1.0) / 3.0) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
    return k;
  }
  vec3 filamentColor(float h) {
    // Silk rainbow PLA: saturated but not neon, in linear light.
    vec3 c = hue2rgb(h);
    return pow(mix(vec3(0.55), c, 0.82), vec3(2.2)) * 0.9;
  }
  vec3 heatGlow(float heat) {
    // Yellow-white when fresh from the nozzle, through orange to a dull red, then nothing.
    // Kept saturated: tone mapping turns very bright orange into pale peach.
    vec3 c = mix(vec3(0.9, 0.1, 0.0), vec3(2.2, 0.75, 0.1), smoothstep(0.3, 1.0, heat));
    return c * smoothstep(0.0, 0.25, heat);
  }`;

/** A filament material: colour from a per-vertex hue, glowing by how recently it was laid. */
function filamentMaterial(time: { value: number }, envMap: THREE.Texture) {
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.32, metalness: 0.2, envMap, envMapIntensity: 0.9 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aBirth;\nattribute float aHue;\nvarying float vBirth;\nvarying float vHue;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBirth = aBirth;\nvHue = aHue;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uTime;\nvarying float vBirth;\nvarying float vHue;\n${HEAT_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float heat = exp(-max(uTime - vBirth, 0.0) / 1.0);
        // Molten plastic is darker and its own light hides its colour.
        diffuseColor.rgb = filamentColor(vHue) * (1.0 - 0.85 * smoothstep(0.2, 0.8, heat));`,
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += heatGlow(heat);');
  };
  mat.customProgramCacheKey = () => 'hot-end-filament';
  return mat;
}

/**
 * A 3D printer's hot end over a print bed. Drag to draw: molten filament squeezes out along your
 * path glowing yellow-orange, then cools to silk rainbow colours. Cross an old line and the new one
 * stacks a layer on top; hold still and it oozes a glowing blob. Wisps of smoke rise from the hot
 * plastic. When the bed fills up the print pops off and a fresh bed begins.
 * 1 spin = 1 unit of extruded path (about one hand-sized loop).
 */
export const hotEnd: FidgetDefinition = {
  id: 'hot-end',
  name: 'Hot End',
  position: place('print', 5),
  unlock: mainUnlock('twist-vase', 5),
  palette: { bgTop: '#3a3432', bgBottom: '#1c1918', ink: '#f2e4d8' },

  create(ctx) {
    const root = new THREE.Group();
    const bed = new THREE.Group();
    bed.rotation.x = -0.62;
    bed.position.y = 0.15;
    root.add(bed);

    // The bed: a textured black PEI sheet on a thin aluminium plate.
    const plate = new THREE.Mesh(new THREE.BoxGeometry(BED_W + 0.08, BED_H + 0.08, 0.05), new THREE.MeshStandardMaterial({ color: '#8d9096', metalness: 0.9, roughness: 0.4, envMap: ctx.envMap }));
    plate.position.z = -0.045;
    plate.receiveShadow = plate.castShadow = true;
    bed.add(plate);
    const pei = new THREE.MeshStandardMaterial({ color: '#232224', roughness: 0.75, metalness: 0.1, envMap: ctx.envMap, envMapIntensity: 0.4 });
    pei.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vBed;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvBed = position.xy;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vBed;').replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Powder-coat texture: a fine random speckle in the roughness.
        float sp = fract(sin(dot(floor(vBed * 260.0), vec2(12.9898, 78.233))) * 43758.5453);
        roughnessFactor = clamp(roughnessFactor + (sp - 0.5) * 0.35, 0.3, 1.0);`,
      );
    };
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(BED_W, BED_H), pei);
    sheet.receiveShadow = true;
    sheet.position.z = -0.019;
    bed.add(sheet);

    // Filament: one growing mesh of flattened tubes.
    const time = { value: 0 };
    const fPos = new Float32Array(MAX_PTS * RING * 3);
    const fNrm = new Float32Array(MAX_PTS * RING * 3);
    const fBirth = new Float32Array(MAX_PTS * RING);
    const fHue = new Float32Array(MAX_PTS * RING);
    const fIdx = new Uint32Array(MAX_PTS * RING * 6);
    const fGeo = new THREE.BufferGeometry();
    fGeo.setAttribute('position', new THREE.BufferAttribute(fPos, 3).setUsage(THREE.DynamicDrawUsage));
    fGeo.setAttribute('normal', new THREE.BufferAttribute(fNrm, 3).setUsage(THREE.DynamicDrawUsage));
    fGeo.setAttribute('aBirth', new THREE.BufferAttribute(fBirth, 1).setUsage(THREE.DynamicDrawUsage));
    fGeo.setAttribute('aHue', new THREE.BufferAttribute(fHue, 1).setUsage(THREE.DynamicDrawUsage));
    fGeo.setIndex(new THREE.BufferAttribute(fIdx, 1).setUsage(THREE.DynamicDrawUsage));
    fGeo.setDrawRange(0, 0);
    const filMat = filamentMaterial(time, ctx.envMap);
    const filament = new THREE.Mesh(fGeo, filMat);
    filament.frustumCulled = false;
    filament.castShadow = true;
    filament.receiveShadow = true;
    const printGroup = new THREE.Group();
    printGroup.add(filament);
    bed.add(printGroup);
    let nPts = 0;
    let nIdx = 0;
    let strokeStart = true;
    const prev = new THREE.Vector3();
    let prevDir = new THREE.Vector2(1, 0);

    // Blobs from oozing: flattened drops, same look.
    const MAX_BLOBS = 80;
    const blobGeo = new THREE.SphereGeometry(1, 16, 10);
    const blobBirth = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BLOBS), 1);
    const blobHue = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BLOBS), 1);
    blobGeo.setAttribute('aBirth', blobBirth);
    blobGeo.setAttribute('aHue', blobHue);
    const blobs = new THREE.InstancedMesh(blobGeo, filamentMaterial(time, ctx.envMap), MAX_BLOBS);
    blobs.count = 0;
    blobs.castShadow = true;
    printGroup.add(blobs);
    const mtx = new THREE.Matrix4();

    // Where the print already stands, so new lines stack on old ones.
    const top = new Float32Array(GRID * GRID);
    const cell = (x: number, y: number) => {
      const i = Math.floor((x / BED_W + 0.5) * GRID);
      const j = Math.floor((y / BED_H + 0.5) * GRID);
      return [Math.max(0, Math.min(GRID - 1, i)), Math.max(0, Math.min(GRID - 1, j))];
    };
    const topAt = (x: number, y: number) => {
      const [i, j] = cell(x, y);
      let m = 0;
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const ii = i + di;
          const jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= GRID || jj >= GRID) continue;
          m = Math.max(m, top[jj * GRID + ii]);
        }
      return m;
    };
    const pending: [number, number, number][] = [];
    const flush = () => {
      for (const [px, py, pz] of pending) raise(px, py, pz);
      pending.length = 0;
    };
    const raise = (x: number, y: number, z: number) => {
      const [i, j] = cell(x, y);
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const ii = i + di;
          const jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= GRID || jj >= GRID) continue;
          const k = jj * GRID + ii;
          top[k] = Math.max(top[k], z);
        }
    };

    // The hot end: brass nozzle, heater block in a silicone sock, heat break and a finned sink.
    const head = new THREE.Group();
    bed.add(head);
    const brass = new THREE.MeshStandardMaterial({ color: '#c9a24c', metalness: 1, roughness: 0.28, envMap: ctx.envMap });
    const alu = new THREE.MeshStandardMaterial({ color: '#b8bcc4', metalness: 1, roughness: 0.35, envMap: ctx.envMap });
    const sockMat = new THREE.MeshStandardMaterial({ color: '#c8402f', roughness: 0.7 });
    const upZ = (g: THREE.BufferGeometry) => g.rotateX(Math.PI / 2);
    const tip = new THREE.Mesh(upZ(new THREE.CylinderGeometry(0.03, 0.009, 0.045, 24)), brass);
    tip.position.z = 0.0225;
    const hex = new THREE.Mesh(upZ(new THREE.CylinderGeometry(0.045, 0.045, 0.025, 6)), brass);
    hex.position.z = 0.055;
    const sock = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.13, 0.075), sockMat);
    sock.position.set(0.03, 0, 0.105);
    const breakTube = new THREE.Mesh(upZ(new THREE.CylinderGeometry(0.018, 0.018, 0.06, 16)), alu);
    breakTube.position.z = 0.17;
    head.add(tip, hex, sock, breakTube);
    for (let k = 0; k < 6; k++) {
      const fin = new THREE.Mesh(upZ(new THREE.CylinderGeometry(0.075, 0.075, 0.012, 32)), alu);
      fin.position.z = 0.2 + k * 0.022;
      fin.castShadow = true;
      head.add(fin);
    }
    for (const m of [tip, hex, sock, breakTube]) m.castShadow = true;
    const tipGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.6, 0.55, 0.12), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    tipGlow.scale.setScalar(0.16);
    head.add(tipGlow);
    const drop = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.1, 0.25) }));
    drop.visible = false;
    head.add(drop);

    // Smoke: soft grey wisps that rise off hot plastic and fade.
    const smoke = new ParticleSystem(260, { size: 0.08, additive: false, softness: 1, shrink: -0.8 });
    smoke.gravity.set(0, 0.1, 0.35);
    smoke.drag = 1.4;
    bed.add(smoke.points);
    const smokeCol = new THREE.Color(0.3, 0.29, 0.29);

    const PARK = new THREE.Vector3(BED_W * 0.32, BED_H * 0.3, 0.12);
    const nozzle = PARK.clone();
    const target = PARK.clone();
    let finger: { id: number } | null = null;
    /** Travelling to where the finger went down, before printing starts. */
    let travel = false;
    let still = 0;
    let ooze = 0;
    let hue = Math.random();
    let pathAcc = 0;
    let energy = 0;
    let lastHot = -10;
    let ejecting = 0;
    const hum = ctx.sound.hum(150);
    const stepper = ctx.sound.hum(600);

    function addPoint(x: number, y: number) {
      if (nPts >= MAX_PTS) return;
      const z = Math.min(MAX_TOP, topAt(x, y)) + BEAD_H / 2;
      // A line only stacks on what was laid earlier, not on the bit it just laid behind itself.
      pending.push([x, y, z + BEAD_H / 2]);
      while (pending.length > 8) {
        const [px, py, pz] = pending.shift()!;
        raise(px, py, pz);
      }
      const p = new THREE.Vector3(x, y, z);
      if (!strokeStart) {
        const dx = x - prev.x;
        const dy = y - prev.y;
        const d = Math.hypot(dx, dy);
        if (d > 1e-5) prevDir = new THREE.Vector2(dx / d, dy / d);
      }
      const nx = -prevDir.y;
      const ny = prevDir.x;
      const base = nPts * RING;
      for (let k = 0; k < RING; k++) {
        const a = (k / RING) * Math.PI * 2;
        const cx = Math.cos(a);
        const cz = Math.sin(a);
        const v = (base + k) * 3;
        fPos[v] = x + nx * cx * (BEAD_W / 2);
        fPos[v + 1] = y + ny * cx * (BEAD_W / 2);
        fPos[v + 2] = z + cz * (BEAD_H / 2);
        // Normal of the squashed ellipse.
        const nn = Math.hypot(cx / BEAD_W, cz / BEAD_H);
        fNrm[v] = (nx * cx) / BEAD_W / nn;
        fNrm[v + 1] = (ny * cx) / BEAD_W / nn;
        fNrm[v + 2] = cz / BEAD_H / nn;
        fBirth[base + k] = time.value;
        fHue[base + k] = hue;
      }
      if (!strokeStart) {
        const b0 = (nPts - 1) * RING;
        for (let k = 0; k < RING; k++) {
          const k1 = (k + 1) % RING;
          fIdx.set([b0 + k, b0 + k1, base + k, b0 + k1, base + k1, base + k], nIdx);
          nIdx += 6;
        }
        pathAcc += prev.distanceTo(p);
      }
      prev.copy(p);
      nPts++;
      strokeStart = false;
      hue = (hue + SPACING * 0.12) % 1;
      lastHot = time.value;
      fGeo.setDrawRange(0, nIdx);
      for (const name of ['position', 'normal', 'aBirth', 'aHue']) {
        const attr = fGeo.attributes[name] as THREE.BufferAttribute;
        attr.addUpdateRange(base * attr.itemSize, RING * attr.itemSize);
        attr.needsUpdate = true;
      }
      if (!strokeStart || nIdx > 0) {
        fGeo.index!.addUpdateRange(Math.max(0, nIdx - RING * 6), RING * 6);
        fGeo.index!.needsUpdate = true;
      }
      if (nPts >= MAX_PTS) eject();
    }

    function addBlob(x: number, y: number, r: number) {
      if (blobs.count >= MAX_BLOBS) return;
      const z = Math.min(MAX_TOP, topAt(x, y));
      const i = blobs.count++;
      mtx.compose(new THREE.Vector3(x, y, z + r * 0.45), new THREE.Quaternion(), new THREE.Vector3(r, r, r * 0.6));
      blobs.setMatrixAt(i, mtx);
      blobs.instanceMatrix.needsUpdate = true;
      blobBirth.setX(i, time.value);
      blobHue.setX(i, hue);
      blobBirth.needsUpdate = blobHue.needsUpdate = true;
      raise(x, y, z + r * 0.9);
      lastHot = time.value;
      ctx.sound.pop(0.25, 0.7);
    }

    function eject() {
      if (ejecting > 0) return;
      ejecting = 1e-3;
      ctx.sound.noiseHit({ level: 0.18, freq: 700, q: 0.8, decay: 0.25, name: 'eject' });
      ctx.sound.chime();
      ctx.haptic(20);
    }

    function clearBed() {
      nPts = 0;
      nIdx = 0;
      fGeo.setDrawRange(0, 0);
      blobs.count = 0;
      top.fill(0);
      pending.length = 0;
      strokeStart = true;
      printGroup.position.set(0, 0, 0);
      printGroup.scale.setScalar(1);
    }

    return {
      object: root,
      radius: 0.95,
      energy: () => energy,
      glow: () => 0.5 + 0.3 * energy,
      update(dt) {
        dt = Math.min(dt, 0.1);
        time.value += dt;
        // The print pops off the bed: it lifts, slides away and a fresh bed begins.
        if (ejecting > 0) {
          ejecting += dt;
          const k = smoothstep(0, 0.9, ejecting);
          printGroup.position.set(0, -k * 0.2, k * 0.6);
          printGroup.scale.setScalar(1 - k * 0.98);
          if (ejecting > 0.9) {
            ejecting = 0;
            clearBed();
          }
        }
        // The head moves toward the finger at its feed rate; parked it floats up and aside.
        const lift = finger ? Math.min(MAX_TOP, topAt(target.x, target.y)) + BEAD_H + 0.004 : 0.12;
        target.z = lift;
        const toX = target.x - nozzle.x;
        const toY = target.y - nozzle.y;
        const dist = Math.hypot(toX, toY);
        const maxStep = FEED * (travel ? 3 : 1) * dt;
        const moving = dist > 1e-4;
        if (moving) {
          const s = Math.min(1, maxStep / dist);
          nozzle.x += toX * s;
          nozzle.y += toY * s;
        }
        nozzle.z += (target.z - nozzle.z) * Math.min(1, dt * 14);
        head.position.copy(nozzle);
        const speed = moving ? Math.min(dist, maxStep) / Math.max(dt, 1e-4) : 0;

        if (travel && Math.hypot(target.x - nozzle.x, target.y - nozzle.y) < 0.01) travel = false;
        if (finger && ejecting === 0 && !travel) {
          // Extrude along the path.
          let gap = strokeStart ? Infinity : Math.hypot(nozzle.x - prev.x, nozzle.y - prev.y);
          if (strokeStart) addPoint(nozzle.x, nozzle.y);
          while (gap >= SPACING && nPts < MAX_PTS && ejecting === 0) {
            const t = SPACING / gap;
            addPoint(prev.x + (nozzle.x - prev.x) * t, prev.y + (nozzle.y - prev.y) * t);
            gap = Math.hypot(nozzle.x - prev.x, nozzle.y - prev.y);
          }
          // Held still, it oozes a drop that falls when heavy.
          if (speed < 0.05) still += dt;
          else still = 0;
          if (still > 0.35) {
            ooze = Math.min(1, ooze + dt * 0.8);
            if (ooze >= 1) {
              addBlob(nozzle.x, nozzle.y, 0.035);
              ooze = 0;
            }
          } else if (ooze > 0.3 && speed > 0.2) {
            addBlob(nozzle.x, nozzle.y, 0.012 + ooze * 0.02);
            ooze = 0;
          }
        } else {
          still = 0;
          ooze = Math.max(0, ooze - dt);
        }
        drop.visible = ooze > 0.05;
        const dr = 0.008 + ooze * 0.03;
        drop.scale.set(dr, dr, dr * (1 + ooze * 0.6));
        drop.position.z = -dr * (0.6 + ooze);

        if (pathAcc > 0.05) {
          ctx.addSpins(pathAcc / PATH_PER_SPIN);
          pathAcc = 0;
        }

        // Smoke from the nozzle and from fresh plastic.
        const hot = Math.exp(-(time.value - lastHot) / 1.2);
        if (Math.random() < dt * (1 + 7 * hot)) {
          const i = nPts > 0 ? Math.max(0, nPts - 1 - Math.floor(Math.random() * Math.min(nPts, 40))) * RING : -1;
          const x = i >= 0 ? fPos[i * 3] : nozzle.x;
          const y = i >= 0 ? fPos[i * 3 + 1] : nozzle.y;
          const z = i >= 0 ? fPos[i * 3 + 2] + 0.01 : nozzle.z;
          smoke.emit({ x: x + (Math.random() - 0.5) * 0.03, y, z, vx: (Math.random() - 0.5) * 0.05, vy: (Math.random() - 0.5) * 0.05, vz: 0.08 + Math.random() * 0.08, life: 1.4 + Math.random() * 1.2, color: smokeCol, size: 0.06 + Math.random() * 0.06 });
        }
        smoke.update(dt);

        tipGlow.material.opacity = 0.5 + 0.5 * hot;
        tipGlow.position.z = 0.0;
        energy += (Math.min(1, (finger ? 0.4 : 0) + speed * 0.3 + hot * 0.3) - energy) * Math.min(1, dt * 4);
        const focused = ctx.isFocused();
        hum.set(focused ? 0.12 + 0.2 * (finger ? 1 : 0) : 0, 0.2);
        stepper.set(focused ? Math.min(1, speed * 0.5) * 0.4 : 0, 0.2 + Math.min(1, speed * 0.4));
      },
      pointerDown(p) {
        if (finger) return false;
        const [x, y] = rayOnPlane(p, root, bed);
        if (Math.abs(x) > BED_W / 2 + 0.06 || Math.abs(y) > BED_H / 2 + 0.06) return false;
        finger = { id: p.id };
        target.set(THREE.MathUtils.clamp(x, -BED_W / 2 + 0.02, BED_W / 2 - 0.02), THREE.MathUtils.clamp(y, -BED_H / 2 + 0.02, BED_H / 2 - 0.02), 0);
        // The head travels to the finger before it starts to print.
        travel = true;
        strokeStart = true;
        return true;
      },
      pointerMove(p) {
        if (!finger || p.id !== finger.id) return;
        const [x, y] = rayOnPlane(p, root, bed);
        target.x = THREE.MathUtils.clamp(x, -BED_W / 2 + 0.02, BED_W / 2 - 0.02);
        target.y = THREE.MathUtils.clamp(y, -BED_H / 2 + 0.02, BED_H / 2 - 0.02);
      },
      pointerUp(p) {
        if (!finger || p.id !== finger.id) return;
        finger = null;
        strokeStart = true;
        flush();
        target.copy(nozzle);
        target.z = 0.12;
      },
      dispose() {
        hum.set(0, 0);
        stepper.set(0, 0);
      },
    };
  },
};
