// Draws the Aerodynamics panel's results over the model (inside the floating-origin group, 3D and 2D): light-blue wind arrows upstream of
// the body, the frontal-area plane behind it, a red drag arrow at its centroid; for an analysed airfoil, the outline coloured by Cp and
// a lift arrow at the quarter chord. Data comes from useAeroViewStore (published by the panel); the toggle lives in the panel.

import React, { useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import type { Vec3 } from '@core/model/types';
import { boundsExtent } from '@core/geometry/bounds';
import { useAeroViewStore, type AeroAirfoilView, type AeroBodyView } from '@ui/store/aeroViewStore';
import { Arrow, arrowDimensions } from '../arrows/Arrow';
import { useOrientation } from '../arrows/orientation';
import { ScreenSized } from '../arrows/ScreenSized';
import { ProjectedLabel } from '../ProjectedLabel';
import { formatArea } from '@ui/panels/aero/aeroData';
import { formatSi } from '@lib/siText';
import { AERO_COLORS, cpColor, flowFrame, silhouetteLoop, windArrows } from './aeroGeometry';

const RENDER_ORDER = 998;

/** Screen lengths, pixels: these arrows are annotations and keep their size while zooming. */
const WIND_PX = 46;
const DRAG_PX = 86;
const LIFT_PX = { min: 40, range: 56 } as const;

interface ArrowProps {
  /** Where the arrow starts - or, with `ending`, where its tip is. */
  at: Vec3;
  direction: Vec3;
  lengthPx: number;
  color: string;
  opacity?: number;
  weight?: number;
  ending?: boolean;
  children?: React.ReactNode;
}

function AeroArrow({ at, direction, lengthPx, color, opacity = 1, weight = 1, ending = false, children }: ArrowProps): React.ReactElement {
  const quaternion = useOrientation(direction);
  return (
    <ScreenSized position={at} quaternion={quaternion}>
      <group position={[0, ending ? -lengthPx : 0, 0]}>
        <Arrow {...arrowDimensions(lengthPx, weight)} color={color} opacity={opacity} renderOrder={RENDER_ORDER} />
        {children}
      </group>
    </ScreenSized>
  );
}

const label = (text: string, position: Vec3, color: string, id: string): React.ReactElement => (
  <ProjectedLabel position={position} text={text} className="load-label" borderColor={color} opacity={1} testId={`aero-label-${id}`} />
);

function BodyGlyphs({ body }: { body: AeroBodyView }): React.ReactElement {
  const size = boundsExtent(body.bounds) || 1;
  const frame = useMemo(() => flowFrame(body.bounds, body.flow), [body]);
  const gap = size * 0.08;
  const winds = useMemo(() => windArrows(frame, body.flow, size * 0.3, gap), [frame, body.flow, size, gap]);
  const loop = useMemo(() => silhouetteLoop(frame, body.flow, gap), [frame, body.flow, gap]);
  return (
    <group name="aero-body">
      {winds.map((arrow, index) => (
        <AeroArrow
          key={index}
          at={[
            arrow.origin[0] + body.flow[0] * arrow.length,
            arrow.origin[1] + body.flow[1] * arrow.length,
            arrow.origin[2] + body.flow[2] * arrow.length,
          ]}
          direction={body.flow}
          lengthPx={WIND_PX}
          color={AERO_COLORS.wind}
          opacity={0.85}
          ending
        />
      ))}
      <Line
        points={loop}
        color={AERO_COLORS.area}
        lineWidth={1.5}
        dashed
        dashSize={size * 0.03}
        gapSize={size * 0.02}
        depthTest={false}
        renderOrder={RENDER_ORDER}
      />
      {label(`A = ${formatArea(body.frontalAreaM2)}`, loop[2] as Vec3, AERO_COLORS.area, 'area')}
      {body.dragN !== null && (
        <AeroArrow at={frame.center} direction={body.flow} lengthPx={DRAG_PX} color={AERO_COLORS.drag} weight={1.5}>
          {label(`Drag ${formatSi(body.dragN, 'N')}`, [0, DRAG_PX + 4, 0], AERO_COLORS.drag, 'drag')}
        </AeroArrow>
      )}
    </group>
  );
}

function AirfoilGlyphs({ airfoil }: { airfoil: AeroAirfoilView }): React.ReactElement {
  const outline = useMemo(() => {
    const points = [...airfoil.points, airfoil.points[0] ?? [0, 0]].map(([x, y]): Vec3 => [x, y, 0]);
    const pressures = [...airfoil.pressures, airfoil.pressures[0] ?? 0];
    return { points, colors: pressures.map((cp) => [...cpColor(cp, airfoil.cpMin, airfoil.cpMax)] as [number, number, number]) };
  }, [airfoil]);
  const leading = useMemo(
    () => airfoil.points.reduce((best, point) => (point[0] < best[0] ? point : best), airfoil.points[0] ?? [0, 0]),
    [airfoil],
  );
  const quarter: Vec3 = [leading[0] + airfoil.chord * 0.25, leading[1], 0];
  const up: Vec3 = [0, airfoil.cl < 0 ? -1 : 1, 0];
  const liftLength = LIFT_PX.min + LIFT_PX.range * Math.min(1, Math.abs(airfoil.cl) / 1.5);
  return (
    <group name="aero-airfoil" position={airfoil.position} rotation={airfoil.rotation}>
      <Line points={outline.points} vertexColors={outline.colors} lineWidth={3.5} depthTest={false} renderOrder={RENDER_ORDER} />
      <AeroArrow at={quarter} direction={up} lengthPx={liftLength} color={AERO_COLORS.lift} weight={1.4}>
        {label(`Cl = ${airfoil.cl.toFixed(2)} @ ${airfoil.alphaDeg}°`, [0, liftLength + 4, 0], AERO_COLORS.lift, 'lift')}
      </AeroArrow>
    </group>
  );
}

export function AeroOverlay(): React.ReactElement | null {
  const shown = useAeroViewStore((s) => s.shown);
  const body = useAeroViewStore((s) => s.body);
  const airfoil = useAeroViewStore((s) => s.airfoil);
  const invalidate = useThree((state) => state.invalidate);
  React.useEffect(() => useAeroViewStore.subscribe(() => invalidate()), [invalidate]);
  if (!shown || (body === null && airfoil === null)) return null;
  return (
    <group name="aero">
      {body !== null && <BodyGlyphs body={body} />}
      {airfoil !== null && <AirfoilGlyphs airfoil={airfoil} />}
    </group>
  );
}
