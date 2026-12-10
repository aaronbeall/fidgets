import * as THREE from 'three';
import { Rotor, smoothstep } from '../core/rotor';
import { Tilt } from '../core/tilt';
import { place, sideUnlock } from '../core/layout';
import type { FidgetDefinition, FidgetPointer } from '../core/types';

const R = 0.58;

/** Random soft light spots, tiling, for the flecks thrown on the canvas and the spot light's map. */
function fleckTexture(size: number, count: number, warm: boolean) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < count; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = size * (0.008 + Math.random() * 0.012);
    const hue = warm ? 30 + Math.random() * 30 : Math.random() * 360;
    for (const [ox, oy] of [
      [0, 0],
      [size, 0],
      [-size, 0],
      [0, size],
      [0, -size],
    ]) {
      const grad = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      grad.addColorStop(0, `hsla(${hue},80%,92%,1)`);
      grad.addColorStop(0.6, `hsla(${hue},80%,80%,0.6)`);
      grad.addColorStop(1, `hsla(${hue},80%,70%,0)`);
      g.fillStyle = grad;
      g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/**
 * A mirror ball hanging on a short chain. Swipe sideways to spin it: flecks of light sweep over
 * the canvas and over every fidget nearby. 1 turn = 1 spin.
 */
export const discoBall: FidgetDefinition = {
  id: 'disco-ball',
  name: 'Disco Ball',
  position: place('turn', 3, 1),
  unlock: sideUnlock('holo-disc', 3),
  palette: { bgTop: '#e6e3ee', bgBottom: '#c5c0d8', ink: '#433d5c' },

  create(ctx) {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    const ball = new THREE.Group();
    root.add(tiltGroup);
    tiltGroup.add(ball);

    const core = new THREE.Mesh(new THREE.SphereGeometry(R * 0.985, 48, 32), new THREE.MeshStandardMaterial({ color: '#2b2b33', roughness: 0.7 }));
    core.castShadow = true;
    ball.add(core);

    // Mirror tiles in latitude rows, each tile slightly off-true so they don't all flash at once.
    const tileSize = 0.062;
    const placements: THREE.Matrix4[] = [];
    const rows = Math.round((Math.PI * R) / tileSize);
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    for (let r = 0; r < rows; r++) {
      const lat = -Math.PI / 2 + ((r + 0.5) / rows) * Math.PI;
      const n = Math.max(1, Math.round((Math.PI * 2 * R * Math.cos(lat)) / tileSize));
      for (let k = 0; k < n; k++) {
        const lon = (k / n) * Math.PI * 2 + (r % 2) * (Math.PI / n);
        // Spin axis is y: latitude measured from the xz plane.
        const pos = new THREE.Vector3(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)).multiplyScalar(R);
        e.set(-lat + (Math.random() - 0.5) * 0.08, lon + (Math.random() - 0.5) * 0.08, 0, 'YXZ');
        q.setFromEuler(e);
        placements.push(new THREE.Matrix4().compose(pos, q, new THREE.Vector3(1, 1, 1)));
      }
    }
    const tiles = new THREE.InstancedMesh(
      new THREE.BoxGeometry(tileSize * 0.9, tileSize * 0.9, 0.008),
      new THREE.MeshStandardMaterial({ color: '#f4f4f8', metalness: 1, roughness: 0.06, envMap: ctx.envMap, envMapIntensity: 1.6 }),
      placements.length,
    );
    placements.forEach((m, i) => tiles.setMatrixAt(i, m));
    tiles.castShadow = true;
    ball.add(tiles);

    // Short chain and cap up top.
    const capMat = new THREE.MeshStandardMaterial({ color: '#c9ccd4', metalness: 1, roughness: 0.3, envMap: ctx.envMap });
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.06, 24), capMat);
    cap.position.y = R + 0.02;
    tiltGroup.add(cap);
    const linkGeo = new THREE.TorusGeometry(0.03, 0.008, 6, 14);
    for (let i = 0; i < 5; i++) {
      const link = new THREE.Mesh(linkGeo, capMat);
      link.position.y = R + 0.08 + i * 0.05;
      link.rotation.y = (i % 2) * (Math.PI / 2);
      tiltGroup.add(link);
    }

    // Flecks on the canvas: a big plane of drifting light spots, faded out away from the ball.
    const fleckMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uMap: { value: fleckTexture(512, 70, false) }, uShift: { value: 0 }, uAmount: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uShift;
        uniform float uAmount;
        varying vec2 vP;
        void main() {
          float r = length(vP);
          // Spots wrap around the ball like a projection: farther out, they sweep faster and grow.
          vec2 uv = vec2(vP.x / (1.0 + r * 0.25) * 0.18 + uShift, vP.y * 0.18);
          vec3 c = texture2D(uMap, uv).rgb;
          float mask = smoothstep(0.75, 1.2, r) * (1.0 - smoothstep(2.5, 5.5, r));
          gl_FragColor = vec4(c * uAmount * mask, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const flecks = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), fleckMat);
    flecks.position.z = -0.31;
    flecks.frustumCulled = false;
    root.add(flecks);

    // Flecks on nearby fidgets: a spot light from above projecting the same kind of spots.
    // Its shadow does no darkening (intensity 0); it only exists so the light can carry a map.
    const spotMap = fleckTexture(512, 110, true);
    spotMap.center.set(0.5, 0.5);
    const spot = new THREE.SpotLight('#fff4e6', 0, 14, 1.05, 0.35, 0.6);
    spot.position.set(0, 0, 5);
    spot.map = spotMap;
    spot.castShadow = true;
    spot.shadow.intensity = 0;
    spot.shadow.mapSize.set(256, 256);
    spot.shadow.autoUpdate = false;
    spot.target.position.set(0, 0, 0);
    root.add(spot, spot.target);

    const rotor = new Rotor({ friction: 0.6, drag: 0.05, grip: 800, slip: 0.5, maxSpeed: 30 });
    const tilt = new Tilt(0.8, { hover: 0.08, press: 0.12, stiffness: 120, damping: 10 });
    let hold: { id: number; x: number } | null = null;
    let sparkle = 0;

    return {
      object: root,
      radius: 0.85,
      energy: () => smoothstep(0, 20, rotor.speed),
      glow: () => 0.25 + 0.4 * smoothstep(2, 20, rotor.speed),
      update(dt) {
        const turns = rotor.update(dt);
        if (turns > 0) ctx.addSpins(turns);
        ball.rotation.y = rotor.angle;
        tilt.update(dt, 0.01 * smoothstep(3, 20, rotor.speed), rotor.angle);
        tilt.apply(tiltGroup);
        const s = smoothstep(0.5, 12, rotor.speed);
        const focused = ctx.isFocused();
        const amount = (focused ? 0.18 + 0.82 * s : 0.3 * s) * (ctx.reducedMotion ? 0.5 : 1);
        fleckMat.uniforms.uShift.value = rotor.angle / (Math.PI * 2);
        fleckMat.uniforms.uAmount.value += (amount * 0.55 - fleckMat.uniforms.uAmount.value) * Math.min(1, dt * 4);
        spotMap.rotation = -rotor.angle;
        spot.intensity += ((focused ? 45 * (0.25 + 0.75 * s) : 0) - spot.intensity) * Math.min(1, dt * 4);
        // The spot's depth map only matters for its map; refresh it now and then.
        if (spot.intensity > 0.1 && Math.random() < dt * 2) spot.shadow.needsUpdate = true;
        sparkle += rotor.speed * dt;
        if (sparkle > 1.4) {
          sparkle = 0;
          ctx.sound.ring({ level: 0.06 + 0.12 * s, freq: 3000 + Math.random() * 2500, decay: 0.3, overtone: 2.01, name: 'disco', gap: 0.06 });
        }
      },
      pointerDown(p: FidgetPointer) {
        if (hold || Math.hypot(p.x, p.y) > R + 0.3) return false;
        hold = { id: p.id, x: p.x };
        rotor.grabBy(p.id, p.time, 1);
        tilt.press(p);
        return true;
      },
      pointerMove(p) {
        if (!hold || p.id !== hold.id) return;
        // The front of the ball moves with the finger.
        rotor.moveBy(p.id, (p.x - hold.x) / R, p.time, 1);
        hold.x = p.x;
        tilt.press(p);
      },
      pointerUp(p) {
        if (!hold || p.id !== hold.id) return;
        rotor.releaseBy(p.id, p.time);
        hold = null;
        tilt.press(null);
      },
      hover(p) {
        tilt.hover(p);
      },
    };
  },
};
