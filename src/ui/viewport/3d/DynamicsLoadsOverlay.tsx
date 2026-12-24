// Draws the rigid-body loads of `dynamicsLoads` over the model (inside the floating-origin group): weight and thrust arrows sized by their
// newtons, motor torque rings, joint axes and gear links, each with its value label. During playback the arrows ride the bodies and the
// values follow the run. Visibility, labels and the emphasised load come from useLoadOverlayStore (Mechanisms › Loads & forces).

import React, { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import type { CadDocument, Vec3 } from '@core/model/types';
import type { SimulationData, LoadItem } from '@dynamics/index';
import { boundsExtent, entityBoundsInDoc, mergeBounds, type Bounds } from '@core/geometry/bounds';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { useDynamicsPlaybackStore } from '@ui/store/dynamicsPlaybackStore';
import { isLoadDrawn, useLoadOverlayStore } from '@ui/store/loadOverlayStore';
import { LOAD_COLORS } from '@ui/dynamicsLoads';
import { useDynamicsLoads } from '@ui/hooks/useDynamicsLoads';
import { Arrow, Dot, arrowDimensions } from './arrows/Arrow';
import { MomentRing } from './arrows/MomentRing';
import { useOrientation } from './arrows/orientation';
import { ScreenSized } from './arrows/ScreenSized';
import { ProjectedLabel } from './ProjectedLabel';

const RENDER_ORDER = 999;

/** Size of the moving model (document units): joint axis lines are drawn relative to it. */
function modelSize(doc: CadDocument): number {
  let bounds: Bounds | null = null;
  for (const body of Object.values(doc.dynamics?.bodies ?? {}))
    for (const id of body.entityIds) {
      const entity = doc.entities[id];
      if (entity === undefined) continue;
      const next = entityBoundsInDoc(doc, entity);
      bounds = bounds === null ? next : mergeBounds(bounds, next);
    }
  const extent = bounds === null ? 0 : boundsExtent(bounds);
  return extent > 0 ? extent : 1;
}

const peak = (values: Readonly<Record<string, number[]>> | undefined): number =>
  Math.max(0, ...Object.values(values ?? {}).flatMap((series) => series.map(Math.abs)));

/** Largest force / torque the glyphs must fit: the design values and, after a run, the run's peaks (so lengths do not jump per frame). */
function scaleReference(design: readonly LoadItem[], result: SimulationData | null): { force: number; torque: number } {
  const largest = (shape: LoadItem['shape']): number =>
    Math.max(0, ...design.filter((item) => item.shape === shape).map((item) => item.magnitude ?? 0));
  return {
    force: Math.max(largest('force'), peak(result?.series?.propellerThrust)) || 1,
    torque: Math.max(largest('torque'), peak(result?.series?.motorTorque)) || 1,
  };
}

interface GlyphProps {
  item: LoadItem;
  size: number;
  reference: { force: number; torque: number };
  opacity: number;
  label: boolean;
}

/** Screen-space value pill (DOM): always legible, never hidden by the model, coloured like its glyph. */
function ValueLabel({ item, position, opacity }: { item: LoadItem; position: Vec3; opacity: number }): React.ReactElement {
  return (
    <ProjectedLabel
      position={position}
      text={item.value}
      className="load-label"
      borderColor={LOAD_COLORS[item.layer]}
      opacity={opacity}
      testId={`load-label-${item.id}`}
    />
  );
}

/** Screen lengths (pixels): the arrow of the largest force and the shortest one; ring radii likewise. */
const FORCE_PX = { min: 40, range: 62, unknown: 56 } as const;
const RING_PX = { min: 20, range: 16 } as const;

function ForceArrow({ item, reference, opacity, label }: GlyphProps): React.ReactElement {
  const color = LOAD_COLORS[item.layer];
  const faded = item.magnitude === null || item.magnitude === 0 ? opacity * 0.4 : opacity;
  const length = item.magnitude === null ? FORCE_PX.unknown : FORCE_PX.min + FORCE_PX.range * Math.min(1, item.magnitude / reference.force);
  const quaternion = useOrientation(item.direction);
  return (
    <ScreenSized position={item.origin} quaternion={quaternion}>
      <Arrow {...arrowDimensions(length, 1.25)} color={color} opacity={faded} renderOrder={RENDER_ORDER} />
      <Dot radius={3.5} color={color} opacity={faded} renderOrder={RENDER_ORDER} />
      {label && <ValueLabel item={item} position={[0, length + 4, 0]} opacity={opacity} />}
    </ScreenSized>
  );
}

function TorqueRing({ item, reference, opacity, label }: GlyphProps): React.ReactElement {
  const ring = RING_PX.min + RING_PX.range * Math.min(1, (item.magnitude ?? 0) / reference.torque);
  const quaternion = useOrientation(item.direction);
  return (
    <ScreenSized position={item.origin} quaternion={quaternion}>
      <MomentRing ring={ring} color={LOAD_COLORS[item.layer]} opacity={opacity} renderOrder={RENDER_ORDER} />
      {label && <ValueLabel item={item} position={[ring, 0, ring * 0.3]} opacity={opacity} />}
    </ScreenSized>
  );
}

/** A joint's value before a run is just its kind, already said by the list: label the axis only with a live speed. */
const NAMES_ONLY_THE_KIND = new Set(['revolute', 'prismatic']);

const midpoint = ([a, b]: [Vec3, Vec3]): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

function AxisLine({ item, size, opacity, label }: GlyphProps): React.ReactElement {
  const half = size * 0.3;
  const [x, y, z] = item.origin;
  const [dx, dy, dz] = item.direction;
  const ends: [Vec3, Vec3] =
    item.shape === 'link' && item.end !== undefined
      ? [item.origin, item.end]
      : [
          [x - dx * half, y - dy * half, z - dz * half],
          [x + dx * half, y + dy * half, z + dz * half],
        ];
  return (
    <>
      <Line
        points={ends}
        color={LOAD_COLORS[item.layer]}
        lineWidth={2}
        dashed={item.shape === 'link'}
        dashSize={size * 0.02}
        gapSize={size * 0.015}
        transparent
        opacity={opacity}
        depthTest={false}
        renderOrder={RENDER_ORDER}
      />
      {item.shape === 'axis' && (
        <ScreenSized position={item.origin}>
          <Dot radius={4} color={LOAD_COLORS[item.layer]} opacity={opacity} renderOrder={RENDER_ORDER} />
        </ScreenSized>
      )}
      {label && !NAMES_ONLY_THE_KIND.has(item.value) && (
        <ValueLabel item={item} position={item.shape === 'link' ? midpoint(ends) : ends[0]} opacity={opacity} />
      )}
    </>
  );
}

const GLYPHS: Readonly<Record<LoadItem['shape'], (props: GlyphProps) => React.ReactElement>> = {
  force: ForceArrow,
  torque: TorqueRing,
  axis: AxisLine,
  link: AxisLine,
};

export function DynamicsLoadsOverlay(): React.ReactElement | null {
  const document = useDocumentWithoutSelection();
  const result = useDynamicsPlaybackStore((s) => s.result);
  const overlay = useLoadOverlayStore();
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => useLoadOverlayStore.subscribe(() => invalidate()), [invalidate]);
  const { design, current: items } = useDynamicsLoads();
  const size = useMemo(() => (document.dynamics === undefined ? 1 : modelSize(document)), [document]);
  const reference = useMemo(() => scaleReference(design, result), [design, result]);

  if (!overlay.shown || items.length === 0) return null;
  return (
    <group name="dynamics-loads">
      {items
        .filter((item) => isLoadDrawn(overlay, item))
        .map((item) => {
          const Glyph = GLYPHS[item.shape];
          const dimmed = overlay.focusedId !== null && overlay.focusedId !== item.id;
          return (
            <Glyph
              key={item.id}
              item={item}
              size={size}
              reference={reference}
              opacity={dimmed ? 0.2 : 0.95}
              label={overlay.labels && !dimmed}
            />
          );
        })}
    </group>
  );
}
