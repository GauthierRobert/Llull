// Grips on the sole selected polyline / spline (no tool armed): drag a square grip to move a vertex, drag (or click) a circle grip at a
// segment midpoint to insert one, double-click a vertex grip to delete it. Every gesture dispatches `edit_vertices`; nothing is built here.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useThree } from '@react-three/fiber';
import type { Vec2 } from '@core/model/types';
import { useStore } from '@ui/store';
import { useCaptureKeydown } from '@ui/hooks/useCaptureKeydown';
import { OVERLAY_ACCENT, SELECTION_COLOR } from '../viewportPalette';
import { flattenPoints, closeLoop } from '../lineGeometry';
import { ShapeLine } from './entities/ShapeLine';
import { GroundPlane, toDocumentPoint } from './GroundPlane';
import { type GripDrag, gripEditOps, gripShape, segmentMidpoints, toDocumentFrame, toLocalPoint, withVertexAt } from './vertexGrips';

const GRIP_PX = 9;

interface ControlsLike {
  enabled: boolean;
}

function Grip({
  point,
  size,
  round,
  color,
  handlers,
}: {
  point: Vec2;
  size: number;
  round: boolean;
  color: string;
  handlers: React.ComponentProps<'mesh'>;
}): React.ReactElement {
  return (
    <mesh position={[point[0], point[1], 0.01]} scale={[size, size, 1]} renderOrder={1000} {...handlers}>
      {round ? <circleGeometry args={[0.5, 16]} /> : <planeGeometry args={[1, 1]} />}
      <meshBasicMaterial color={color} depthTest={false} transparent opacity={round ? 0.6 : 1} />
    </mesh>
  );
}

export function VertexGrips2D({ zoom }: { zoom: number }): React.ReactElement | null {
  const shape = useStore((s) => gripShape(s.document));
  // Keyed by id: selecting another shape abandons any drag.
  return shape === null ? null : <ShapeGrips key={shape.id} shape={shape} zoom={zoom} />;
}

function ShapeGrips({ shape, zoom }: { shape: NonNullable<ReturnType<typeof gripShape>>; zoom: number }): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const controls = useThree((s) => s.controls) as ControlsLike | null;
  const invalidate = useThree((s) => s.invalidate);
  const [drag, setDrag] = useState<GripDrag | null>(null);
  const size = GRIP_PX / (zoom > 0 ? zoom : 1);
  const dragging = drag !== null;

  // The camera must not pan under a grip drag; Esc abandons the drag without editing.
  useEffect(() => {
    if (controls === null || !dragging) return;
    controls.enabled = false;
    return () => {
      controls.enabled = true;
    };
  }, [controls, dragging]);
  const cancelOnEscape = useCallback((e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    setDrag(null);
  }, []);
  useCaptureKeydown(dragging ? cancelOnEscape : null);

  const midpoints = useMemo(() => segmentMidpoints(shape.points, shape.closed), [shape]);

  const begin = (next: (start: Vec2) => GripDrag) => (e: { stopPropagation: () => void; point: { x: number; y: number } }) => {
    e.stopPropagation();
    setDrag(next(toDocumentPoint(e.point)));
  };
  const swallowClick = { onClick: (e: { stopPropagation: () => void }) => e.stopPropagation() };

  const finish = (end: Vec2): void => {
    if (drag === null) return;
    setDrag(null);
    const ops = gripEditOps(shape, drag, end, zoom);
    if (ops !== null) void dispatch('edit_vertices', { id: shape.id, ops });
  };

  const preview =
    drag?.kind === 'move'
      ? withVertexAt(shape.points, drag.index, toLocalPoint(shape, drag.point))
      : drag?.kind === 'insert'
        ? [...shape.points.slice(0, drag.afterIndex + 1), toLocalPoint(shape, drag.point), ...shape.points.slice(drag.afterIndex + 1)]
        : null;

  return (
    <>
      {shape.points.map((p, index) => (
        <Grip
          key={`v${index}`}
          point={toDocumentFrame(shape, drag?.kind === 'move' && drag.index === index ? toLocalPoint(shape, drag.point) : p)}
          size={size}
          round={false}
          color={SELECTION_COLOR}
          handlers={{
            ...swallowClick,
            onPointerDown: begin((start) => ({ kind: 'move', index, start, point: start })),
            onDoubleClick: (e) => {
              e.stopPropagation();
              setDrag(null);
              void dispatch('edit_vertices', { id: shape.id, ops: [{ op: 'delete', index }] });
            },
          }}
        />
      ))}
      {drag === null &&
        midpoints.map(({ afterIndex, point }) => (
          <Grip
            key={`m${afterIndex}`}
            point={toDocumentFrame(shape, point)}
            size={size * 0.75}
            round
            color={OVERLAY_ACCENT}
            handlers={{ ...swallowClick, onPointerDown: begin((start) => ({ kind: 'insert', afterIndex, start, point: start })) }}
          />
        ))}
      {drag !== null && preview !== null && (
        <>
          <ShapeLine
            positions={flattenPoints(shape.closed ? closeLoop(preview) : preview, 0.02)}
            position={shape.position}
            rotation={shape.rotation}
            color={OVERLAY_ACCENT}
            selected={false}
          />
          <GroundPlane
            z={0.02}
            onPointerMove={(e) => {
              setDrag({ ...drag, point: toDocumentPoint(e.point) });
              invalidate();
            }}
            onPointerUp={(e) => finish(toDocumentPoint(e.point))}
          />
        </>
      )}
    </>
  );
}
