import * as THREE from 'three';

let cached: THREE.Texture | null = null;

/** A soft round falloff for additive glow sprites (flames, flashes, halos). Shared and cached. */
export function glowTexture(): THREE.Texture {
  if (cached) return cached;
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.2, 'rgba(255,255,255,0.6)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.15)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  cached = new THREE.CanvasTexture(c);
  return cached;
}
