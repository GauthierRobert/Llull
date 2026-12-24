// Animated turn of the camera about its target to look from a direction, keeping the distance.

import type { Vec3 } from '@core/model/types';
import { getCameraSnapshot, placeCamera } from '../cameraBridge';
import { sphericalToCartesian } from '../CameraRig';
import { orbitOf, turnAt } from './viewCubeMath';

const DURATION_MS = 280;

let running = 0;

export function turnCameraTo(direction: Vec3): void {
  const start = getCameraSnapshot();
  if (start === null) return;
  const { position, target } = start;
  const offset: Vec3 = [position[0] - target[0], position[1] - target[1], position[2] - target[2]];
  const distance = Math.hypot(...offset);
  if (!(distance > 0)) return;
  const from = orbitOf(offset);
  const to = orbitOf(direction);
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.cancelAnimationFrame(running);
  let began: number | null = null;
  const step = (now: number): void => {
    began ??= now;
    const t = reduced ? 1 : Math.min(1, (now - began) / DURATION_MS);
    const { azimuth, polar } = turnAt(from, to, t);
    placeCamera(sphericalToCartesian(target, azimuth, polar, distance), target);
    if (t < 1) running = window.requestAnimationFrame(step);
  };
  running = window.requestAnimationFrame(step);
}
