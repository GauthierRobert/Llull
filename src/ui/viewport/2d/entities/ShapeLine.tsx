// Shared body of every 2D curve renderer, which supplies only the flat xyz vertices. An entity's linetype becomes dashes (cut on the CPU)
// and its lineweight a screen-width line (three's fat lines); both come from the entity / layer style, never from the geometry.

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { Vec3 } from '@core/model/types';
import { dashPositions } from '@core/geometry/dashPattern';
import { SELECTION_COLOR } from '../../viewportPalette';
import { positionsGeometry, rebaseToAnchor } from '../../lineGeometry';
import { type LineStyleSource, useLineStyle } from './useLineStyle';

interface ShapeLineProps {
  /** Line strip, or independent pairs when `segments` is set. */
  positions: number[];
  segments?: boolean;
  linewidth?: number;
  position: Vec3;
  /** Only Z applies in the top-down view. */
  rotation?: Vec3;
  color: string;
  selected: boolean;
  /** The entity whose linetype / lineweight (else its layer's) this line draws with; absent = plain. */
  styledBy?: LineStyleSource;
}

export function ShapeLine({
  positions,
  segments = false,
  linewidth = 1,
  position,
  rotation,
  color,
  selected,
  styledBy,
}: ShapeLineProps): React.ReactElement {
  const style = useLineStyle(styledBy);
  const size = useThree((state) => state.size);
  // Float32-safe: vertices relative to an anchor, re-added by the (float64) object transform.
  const rebased = useMemo(() => rebaseToAnchor(positions), [positions]);
  const dashed = style.pattern.length > 0;
  const local = useMemo(
    () => (dashed ? dashPositions(rebased.local, segments, style.pattern) : rebased.local),
    [rebased, segments, style.pattern, dashed],
  );
  const asSegments = segments || dashed;
  const fat = style.widthPx > 1;
  const stroke = selected ? SELECTION_COLOR : color;

  // Wrapper only: geometry and material are owned and disposed here.
  const object = useMemo(() => {
    if (fat) {
      const geometry = new LineSegmentsGeometry();
      const flat = asSegments ? local : dashPositions(local, false, []);
      if (flat.length >= 6) geometry.setPositions(flat);
      return new LineSegments2(geometry, new LineMaterial({ color: new THREE.Color(stroke).getHex(), linewidth: style.widthPx }));
    }
    const material = new THREE.LineBasicMaterial({ color: stroke, linewidth });
    const geometry = positionsGeometry(local);
    return asSegments ? new THREE.LineSegments(geometry, material) : new THREE.Line(geometry, material);
  }, [fat, local, asSegments, stroke, style.widthPx, linewidth]);
  useEffect(() => {
    if (object instanceof LineSegments2) object.material.resolution.set(size.width, size.height);
  }, [object, size]);
  useEffect(
    () => () => {
      object.geometry.dispose();
      (object.material as THREE.Material).dispose();
    },
    [object],
  );

  return (
    <group position={position} rotation={[0, 0, rotation?.[2] ?? 0]}>
      <primitive object={object} position={rebased.anchor} />
    </group>
  );
}
