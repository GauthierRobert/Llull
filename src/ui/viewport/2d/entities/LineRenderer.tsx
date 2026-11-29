import { useMemo } from 'react';
import type { LineEntity } from '@core/model/types';
import { ShapeLine } from './ShapeLine';

export function LineRenderer({ entity, selected }: { entity: LineEntity; selected: boolean }): React.ReactElement {
  const { start, end, position, rotation, color } = entity;
  const [startX, startY] = start;
  const [endX, endY] = end;
  const positions = useMemo(() => [startX, startY, 0, endX, endY, 0], [startX, startY, endX, endY]);
  return (
    <ShapeLine positions={positions} segments position={position} rotation={rotation} color={color} selected={selected} styledBy={entity} />
  );
}
