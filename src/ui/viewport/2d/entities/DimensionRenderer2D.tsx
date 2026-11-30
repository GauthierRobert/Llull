// 2D `kind:'dimension'` (linear / aligned / radial / angular, dimensionGeometry): lines memoized on the referenced
// entities (disposed by PlacedLineObject), value as drei <Text> = label ?? computed at precision ?? displayPrecision.
// Bad references render nothing. Lives inside Viewport2D's -renderOrigin group.

import { useMemo, useRef } from 'react';
import type * as THREE from 'three';
import { Text } from '@react-three/drei';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@ui/store';
import type { DimensionEntity } from '@core/model/types';
import type { DimensionStyleSettings } from '@core/model/dimensionStyle';
import { ORIGIN } from '@lib/vec3';
import { TEXT_FONT_URL } from '@ui/viewport/textFont';
import { SELECTION_COLOR } from '@ui/viewport/viewportPalette';
import { useMinScreenSize } from '../useMinScreenSize';
import { PlacedLineObject } from './PlacedLineObject';
import { dimensionText } from '@core/geometry/dimensionAnnotation';
import { resolveDimensionTargets } from '@core/geometry/dimensionRefs';
import { DEFAULT_OFFSET, dimensionDrawing } from './dimensionGeometry';

const DIM_LINE_COLOR = '#333333';
const TEXT_HEIGHT = 0.5;
const NO_STYLE: DimensionStyleSettings = {};

export function DimensionRenderer2D({ entity, selected }: { entity: DimensionEntity; selected: boolean }): React.ReactElement | null {
  const { dimensionKind, entityIds, offset: rawOffset, color, position, styleId } = entity;
  const offset = rawOffset ?? DEFAULT_OFFSET;
  const style = useStore((s) => (styleId === undefined ? undefined : s.document.dimensionStyles?.[styleId])) ?? NO_STYLE;
  const textHeight = style.textHeight ?? TEXT_HEIGHT;
  const textRef = useRef<THREE.Group>(null);
  useMinScreenSize(textRef, textHeight);
  const dimColor = selected ? SELECTION_COLOR : style.color || color || DIM_LINE_COLOR;

  // Only the referenced entities (shallow): unrelated edits do not rebuild.
  const referenced = useStore(useShallow((s) => entityIds.map((id) => s.document.entities[id])));
  const displayPrecision = useStore((s) => s.document.displayPrecision);

  const targets = useMemo(() => resolveDimensionTargets(referenced, entity), [referenced, entity]);
  const drawing = useMemo(
    () => dimensionDrawing(dimensionKind, targets, offset, dimColor, style),
    [dimensionKind, targets, offset, dimColor, style],
  );
  if (!drawing) return null;

  const displayText = dimensionText(entity, drawing.value, displayPrecision, style);

  return (
    <group position={[position[0], position[1], position[2]]}>
      {drawing.lines && <PlacedLineObject object={drawing.lines} position={ORIGIN} />}
      <group ref={textRef} position={[drawing.textX, drawing.textY, 0.01]}>
        <Text font={TEXT_FONT_URL} fontSize={textHeight} color={dimColor} anchorX="center" anchorY="middle">
          {displayText}
        </Text>
      </group>
    </group>
  );
}
