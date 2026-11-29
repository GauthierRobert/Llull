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
import { DASH_BUDGET, type LineGroup, type StyledBatch, buildStyledBatch, groupByStyle } from './batchStyled';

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

/** One finished style group (dashes already cut): fat lines when the weight is above 1 px, else plain GL segments. */
function StyledLines({ group, batch }: { group: LineGroup; batch: StyledBatch }): React.ReactElement {
  const size = useThree((state) => state.size);
  const object = useMemo(() => {
    if (group.widthPx > 1) {
      const geometry = new LineSegmentsGeometry();
      if (batch.positions.length >= 6) {
        geometry.setPositions(batch.positions);
        geometry.setColors(batch.colors);
      }
      return new LineSegments2(geometry, new LineMaterial({ vertexColors: true, linewidth: group.widthPx }));
    }
    const geometry = positionsGeometry(batch.positions);
    geometry.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(batch.colors), 3));
    return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true }));
  }, [group.widthPx, batch]);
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
  return <primitive object={object} position={batch.anchor} />;
}

export function BatchedLines2D({ lines }: { lines: ReadonlyArray<LineEntity> }): React.ReactElement | null {
  const layers = useStore((s) => s.document.layers);
  const units = useStore((s) => s.document.units);
  const showLineweight = useViewportStore((s) => s.showLineweight);
  // One pure pass: every group's dashes are cut here under one local budget (no render-time mutation in the children).
  const built = useMemo(() => {
    const budget = { remaining: DASH_BUDGET };
    return groupByStyle(lines, layers, units, showLineweight).map((group) => ({
      group,
      batch: group.pattern.length === 0 && group.widthPx === 1 ? null : buildStyledBatch(group.lines, group.pattern, budget),
    }));
  }, [lines, layers, units, showLineweight]);
  return (
    <>
      {built.map(({ group, batch }) =>
        batch === null ? <PlainLines key={group.key} lines={group.lines} /> : <StyledLines key={group.key} group={group} batch={batch} />,
      )}
    </>
  );
}
