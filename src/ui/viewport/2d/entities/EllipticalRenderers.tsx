import type { ArcEntity, CircleEntity, EllipseEntity } from '@core/model/types';
import { EllipticalCurve } from './EllipticalCurve';

type Branch<E> = { entity: E; selected: boolean };

const FULL_TURN = { startAngle: 0, endAngle: Math.PI * 2 };

export function CircleRenderer({ entity, selected }: Branch<CircleEntity>): React.ReactElement {
  const { center, radius, position, rotation, color } = entity;
  const shared = { center, position, rotation, color, selected, styledBy: entity };
  return <EllipticalCurve {...shared} {...FULL_TURN} radiusX={radius} radiusY={radius} />;
}

export function ArcRenderer({ entity, selected }: Branch<ArcEntity>): React.ReactElement {
  const { center, radius, startAngle, endAngle, position, rotation, color } = entity;
  const shared = { center, position, rotation, color, selected, styledBy: entity };
  return <EllipticalCurve {...shared} startAngle={startAngle} endAngle={endAngle} radiusX={radius} radiusY={radius} />;
}

export function EllipseRenderer({ entity, selected }: Branch<EllipseEntity>): React.ReactElement {
  const { center, radiusX, radiusY, position, rotation, color } = entity;
  const shared = { center, position, rotation, color, selected, styledBy: entity };
  return <EllipticalCurve {...shared} {...FULL_TURN} radiusX={radiusX} radiusY={radiusY} />;
}
