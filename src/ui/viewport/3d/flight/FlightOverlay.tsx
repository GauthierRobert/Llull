// Draws the Flight panel's flown run over the model (inside the floating-origin group): the centre-of-mass path as a line and a marker at
// the replay cursor. Data comes from useFlightViewStore (published by the panel); the toggle lives in the panel.

import React, { useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import { useFlightViewStore } from '@ui/store/flightViewStore';
import { useDisposable } from '../../useDisposable';
import { markerRadius } from './flightPath';

const PATH_COLOR = '#4ad8ff';
const MARKER_COLOR = '#ffd24a';
const RENDER_ORDER = 998;
/** Marker radius floor, document units. */
const MARKER_FLOOR = 0.5;

export function FlightOverlay(): React.ReactElement | null {
  const shown = useFlightViewStore((s) => s.shown);
  const path = useFlightViewStore((s) => s.path);
  const cursor = useFlightViewStore((s) => s.cursor);
  const radius = useMemo(() => markerRadius(path, MARKER_FLOOR), [path]);
  const geometry = useDisposable(() => new THREE.SphereGeometry(radius, 16, 12), [radius]);
  const material = useDisposable(() => new THREE.MeshBasicMaterial({ color: MARKER_COLOR, depthTest: false }), []);
  if (!shown || path.length === 0) return null;
  const here: Vec3 = path[Math.min(cursor, path.length - 1)] ?? path[0] ?? [0, 0, 0];
  return (
    <group name="flight-path">
      {path.length > 1 && <Line points={[...path]} color={PATH_COLOR} lineWidth={2} depthTest={false} renderOrder={RENDER_ORDER} />}
      <mesh position={here} geometry={geometry} material={material} renderOrder={RENDER_ORDER + 1} />
    </group>
  );
}
