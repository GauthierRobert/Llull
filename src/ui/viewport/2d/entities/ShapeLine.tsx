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

/** Fat line (screen-width): the only body that needs the canvas size, so plain lines do not subscribe to it. */
function FatLine({ flat, stroke, widthPx, anchor }: { flat: number[]; stroke: string; widthPx: number; anchor: Vec3 }): React.ReactElement {
  const size = useThree((state) => state.size);
  const object = useMemo(() => {
    const geometry = new LineSegmentsGeometry();
    if (flat.length >= 6) geometry.setPositions(flat);
    return new LineSegments2(geometry, new LineMaterial({ color: new THREE.Color(stroke).getHex(), linewidth: widthPx }));
  }, [flat, stroke, widthPx]);
  useEffect(() => {
    object.material.resolution.set(size.width, size.height);
  }, [object, size]);
  useEffect(
    () => () => {
      object.geometry.dispose();
      object.material.dispose();
    },
    [object],
  );
  return <primitive object={object} position={anchor} />;
}

function PlainLine({
  local,
  asSegments,
  stroke,
  linewidth,
  anchor,
}: {
  local: number[];
  asSegments: boolean;
  stroke: string;
  linewidth: number;
  anchor: Vec3;
}): React.ReactElement {
  const geometry = useMemo(() => positionsGeometry(local), [local]);
  const material = useMemo(() => new THREE.LineBasicMaterial({ color: stroke, linewidth }), [stroke, linewidth]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  // Wrapper only: geometry and material are owned and disposed above.
  const object = useMemo(
    () => (asSegments ? new THREE.LineSegments(geometry, material) : new THREE.Line(geometry, material)),
    [geometry, material, asSegments],
  );
  return <primitive object={object} position={anchor} />;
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
  // Float32-safe: vertices relative to an anchor, re-added by the (float64) object transform.
  const rebased = useMemo(() => rebaseToAnchor(positions), [positions]);
  const dashed = style.pattern.length > 0;
  const local = useMemo(
    () => (dashed ? dashPositions(rebased.local, segments, style.pattern) : rebased.local),
    [rebased, segments, style.pattern, dashed],
  );
  const asSegments = segments || dashed;
  const stroke = selected ? SELECTION_COLOR : color;
  // A fat line draws independent pairs: a strip becomes pairs (solid cut with no pattern).
  const flat = useMemo(
    () => (style.widthPx > 1 ? (asSegments ? local : dashPositions(local, false, [])) : local),
    [style.widthPx, asSegments, local],
  );

  return (
    <group position={position} rotation={[0, 0, rotation?.[2] ?? 0]}>
      {style.widthPx > 1 ? (
        <FatLine flat={flat} stroke={stroke} widthPx={style.widthPx} anchor={rebased.anchor} />
      ) : (
        <PlainLine local={local} asSegments={asSegments} stroke={stroke} linewidth={linewidth} anchor={rebased.anchor} />
      )}
    </group>
  );
}
