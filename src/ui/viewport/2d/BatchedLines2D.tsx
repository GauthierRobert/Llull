// Unselected visible `line` entities, batched by resolved style: plain lines are ONE LineSegments; each styled group (linetype, lineweight)
// is one dash-cut LineSegments2 under a shared dash budget. Many styled lines therefore cost a handful of objects, not one per line.

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { LineEntity } from '@core/model/types';
import { useStore, useViewportStore } from '@ui/store';
import { positionsGeometry } from '../lineGeometry';
import { buildLineBatch } from './batchLines';
import { DASH_BUDGET, type LineGroup, buildStyledBatch, groupByStyle } from './batchStyled';

function PlainLines({ lines }: { lines: ReadonlyArray<LineEntity> }): React.ReactElement | null {
  const batch = useMemo(() => {
    const built = buildLineBatch(lines);
    const geometry = positionsGeometry(built.positions);
    geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(built.colors), 3));
    return { geometry, anchor: built.anchor };
  }, [lines]);
  const material = useMemo(() => new THREE.LineBasicMaterial({ vertexColors: true }), []);
  useEffect(() => () => batch.geometry.dispose(), [batch]);
  useEffect(() => () => material.dispose(), [material]);

  if (lines.length === 0) return null;
  return <lineSegments geometry={batch.geometry} material={material} position={batch.anchor} />;
}

/** One style group: dashes cut (or solid), drawn as fat lines when the weight is above 1 px, else as plain GL segments. */
function StyledLines({ group, budget }: { group: LineGroup; budget: { remaining: number } }): React.ReactElement {
  const size = useThree((state) => state.size);
  const built = useMemo(() => {
    const batch = buildStyledBatch(group.lines, group.pattern, budget);
    if (group.widthPx > 1) {
      const geometry = new LineSegmentsGeometry();
      if (batch.positions.length >= 6) {
        geometry.setPositions(batch.positions);
        geometry.setColors(batch.colors);
      }
      return {
        anchor: batch.anchor,
        object: new LineSegments2(geometry, new LineMaterial({ vertexColors: true, linewidth: group.widthPx })),
      };
    }
    const geometry = positionsGeometry(batch.positions);
    geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(batch.colors), 3));
    return { anchor: batch.anchor, object: new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true })) };
  }, [group, budget]);
  useEffect(() => {
    if (built.object instanceof LineSegments2) built.object.material.resolution.set(size.width, size.height);
  }, [built, size]);
  useEffect(
    () => () => {
      built.object.geometry.dispose();
      (built.object.material as THREE.Material).dispose();
    },
    [built],
  );
  return <primitive object={built.object} position={built.anchor} />;
}

export function BatchedLines2D({ lines }: { lines: ReadonlyArray<LineEntity> }): React.ReactElement | null {
  const layers = useStore((s) => s.document.layers);
  const units = useStore((s) => s.document.units);
  const showLineweight = useViewportStore((s) => s.showLineweight);
  // One dash budget per grouping of the drawing: its groups consume it in order.
  const { groups, budget } = useMemo(
    () => ({ groups: groupByStyle(lines, layers, units, showLineweight), budget: { remaining: DASH_BUDGET } }),
    [lines, layers, units, showLineweight],
  );
  return (
    <>
      {groups.map((group) =>
        group.pattern.length === 0 && group.widthPx === 1 ? (
          <PlainLines key={group.key} lines={group.lines} />
        ) : (
          <StyledLines key={group.key} group={group} budget={budget} />
        ),
      )}
    </>
  );
}
