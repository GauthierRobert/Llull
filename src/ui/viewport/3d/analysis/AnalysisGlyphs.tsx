// Glyphs of the Analysis set-up in the 3D view, one drawing-office symbol per kind so the set-up reads without the list:
// supports stand on the surface (fixed = hatched ground plate, pinned = cone on a plate, symmetry = mirror disc, imposed displacement =
// diamond + arrow), forces are slim arrows whose tip lands on the point, a pressure is a field of short arrows pushing on the face, a
// moment is a ring about its axis; thermal BCs, probes and result extremes are markers / pins. Constant size on screen, drawn over the
// model (depthTest off) with a rim in the background colour.

import React from 'react';
import type { Vec3 } from '@core/model/types';
import type { SetupItem } from '@ui/viewModel/analysis/analysisItems';
import { Arrow, Dot, arrowDimensions } from '../arrows/Arrow';
import { useGlyphMaterial, HALO_OPACITY } from '../arrows/materials';
import { MomentRing } from '../arrows/MomentRing';
import { useOrientation } from '../arrows/orientation';
import { useHandlePalette } from '../arrows/palette';
import { ScreenSized } from '../arrows/ScreenSized';
import { ProjectedLabel } from '../ProjectedLabel';

const RENDER_ORDER = 998;
const OUT: Vec3 = [0, 0, 1];
/** Glyph sizes, pixels: they are annotations, so they keep their size on screen. */
const FORCE_LENGTH = 84;
const PRESSURE_LENGTH = 44;
const PRESSURE_PITCH = 17;
const SUPPORT_SIZE = 15;
const DISPLACEMENT_LENGTH = 40;
const RING_RADIUS = 22;
const PIN_LENGTH = 24;

interface GlyphProps {
  item: SetupItem;
  point: Vec3;
  /** Outward direction of the surface at the point. */
  normal: Vec3;
  opacity: number;
  /** The label pill, drawn in the glyph's pixel frame. */
  children?: React.ReactNode;
}

const reversed = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
const noRaycast = (): void => undefined;

/** Force / gravity arrow: the tip lands on the point (gravity: it starts there and points down). */
function ForceGlyph({ item, point, opacity, children }: GlyphProps): React.ReactElement {
  const quaternion = useOrientation(item.direction ?? [0, 0, -1]);
  return (
    <ScreenSized position={point} quaternion={quaternion}>
      <group position={[0, item.glyph === 'gravity' ? 0 : -FORCE_LENGTH, 0]}>
        <Arrow {...arrowDimensions(FORCE_LENGTH, 1.6)} color={item.color} opacity={opacity} renderOrder={RENDER_ORDER} />
      </group>
      {children}
    </ScreenSized>
  );
}

const FIELD: readonly (readonly [number, number])[] = [
  [0, 0],
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
];

/** Pressure: five short arrows pushing on the face from a shared tail plate. */
function PressureField({ item, point, normal, opacity, children }: GlyphProps): React.ReactElement {
  const plate = useGlyphMaterial(item.color, opacity * 0.22);
  const quaternion = useOrientation(item.direction ?? reversed(normal));
  const side = PRESSURE_PITCH * 2.8;
  return (
    <ScreenSized position={point} quaternion={quaternion}>
      <mesh material={plate} position={[0, -PRESSURE_LENGTH, 0]} renderOrder={RENDER_ORDER - 2} raycast={noRaycast}>
        <boxGeometry args={[side, 1, side]} />
      </mesh>
      {FIELD.map(([x, z]) => (
        <group key={`${x}:${z}`} position={[x * PRESSURE_PITCH, -PRESSURE_LENGTH, z * PRESSURE_PITCH]}>
          <Arrow {...arrowDimensions(PRESSURE_LENGTH, 1.1)} color={item.color} opacity={opacity} renderOrder={RENDER_ORDER} />
        </group>
      ))}
      {children}
    </ScreenSized>
  );
}

/** Moment: three-quarter ring about the moment axis with an arrow head. */
function Ring({ item, point, opacity, children }: GlyphProps): React.ReactElement {
  const quaternion = useOrientation(item.direction ?? OUT);
  return (
    <ScreenSized position={point} quaternion={quaternion}>
      <MomentRing ring={RING_RADIUS} color={item.color} opacity={opacity} renderOrder={RENDER_ORDER} />
      {children}
    </ScreenSized>
  );
}

/** A flat-coloured part with the contrast rim: the same geometry grown by `rim` pixels and drawn first. */
function Rimmed({
  color,
  opacity,
  position,
  rotation,
  children,
}: {
  color: string;
  opacity: number;
  position: [number, number, number];
  rotation?: [number, number, number];
  children: (grow: number) => React.ReactElement;
}): React.ReactElement {
  const palette = useHandlePalette();
  const fill = useGlyphMaterial(color, opacity);
  const halo = useGlyphMaterial(palette.halo, opacity * HALO_OPACITY);
  return (
    <>
      <mesh material={halo} position={position} {...(rotation ? { rotation } : {})} renderOrder={RENDER_ORDER - 1} raycast={noRaycast}>
        {children(1.4)}
      </mesh>
      <mesh material={fill} position={position} {...(rotation ? { rotation } : {})} renderOrder={RENDER_ORDER} raycast={noRaycast}>
        {children(0)}
      </mesh>
    </>
  );
}

const HATCHES = [-0.6, 0, 0.6] as const;

/** Fixed: a ground plate on the surface with slanted hatch fins behind it (the drafting symbol for "built in"). */
function FixedShape({ color, opacity, s }: { color: string; opacity: number; s: number }): React.ReactElement {
  return (
    <>
      <Rimmed color={color} opacity={opacity} position={[0, s * 0.09, 0]}>
        {(grow) => <boxGeometry args={[s * 1.9 + 2 * grow, s * 0.22 + 2 * grow, s * 1.9 + 2 * grow]} />}
      </Rimmed>
      {HATCHES.map((x) => (
        <Rimmed key={x} color={color} opacity={opacity} position={[x * s + s * 0.2, s * 0.55, 0]} rotation={[0, 0, -0.7]}>
          {(grow) => <boxGeometry args={[s * 0.12 + grow, s * 0.8 + grow, s * 1.9 + grow]} />}
        </Rimmed>
      ))}
    </>
  );
}

/** Pinned: a cone whose apex touches the point, standing on a plate (translations held, rotation free). */
function PinnedShape({ color, opacity, s }: { color: string; opacity: number; s: number }): React.ReactElement {
  const height = s * 1.4;
  return (
    <>
      <Rimmed color={color} opacity={opacity} position={[0, height / 2, 0]} rotation={[Math.PI, 0, 0]}>
        {(grow) => <coneGeometry args={[s * 0.8 + grow, height + 2 * grow, 32]} />}
      </Rimmed>
      <Rimmed color={color} opacity={opacity} position={[0, height + s * 0.1, 0]}>
        {(grow) => <boxGeometry args={[s * 2 + 2 * grow, s * 0.2 + 2 * grow, s * 2 + 2 * grow]} />}
      </Rimmed>
    </>
  );
}

/** Symmetry: a translucent mirror disc on the face, edged by a ring. */
function SymmetryShape({ color, opacity, s }: { color: string; opacity: number; s: number }): React.ReactElement {
  const glass = useGlyphMaterial(color, opacity * 0.25);
  return (
    <>
      <mesh material={glass} renderOrder={RENDER_ORDER - 1} raycast={noRaycast}>
        <cylinderGeometry args={[s * 1.5, s * 1.5, 0.5, 40]} />
      </mesh>
      <Rimmed color={color} opacity={opacity} position={[0, 0, 0]} rotation={[Math.PI / 2, 0, 0]}>
        {(grow) => <torusGeometry args={[s * 1.5, 1.2 + grow, 10, 48]} />}
      </Rimmed>
      <Dot radius={3} color={color} opacity={opacity} renderOrder={RENDER_ORDER} />
    </>
  );
}

/** Support symbol standing on the surface (its +Y is the outward normal). */
function Support({ item, point, normal, opacity, children }: GlyphProps): React.ReactElement {
  const quaternion = useOrientation(normal);
  const shape = { color: item.color, opacity, s: SUPPORT_SIZE };
  return (
    <ScreenSized position={point} quaternion={quaternion}>
      {item.glyph === 'fixed' && <FixedShape {...shape} />}
      {item.glyph === 'pinned' && <PinnedShape {...shape} />}
      {item.glyph === 'symmetry' && <SymmetryShape {...shape} />}
      {children}
    </ScreenSized>
  );
}

/** Imposed displacement: a diamond on the point, with an arrow along the imposed translation when there is one. */
function Displacement({ item, point, opacity, children }: GlyphProps): React.ReactElement {
  const quaternion = useOrientation(item.direction ?? OUT);
  return (
    <ScreenSized position={point} quaternion={quaternion}>
      <Rimmed color={item.color} opacity={opacity} position={[0, 0, 0]}>
        {(grow) => <octahedronGeometry args={[SUPPORT_SIZE * 0.75 + grow * 1.5]} />}
      </Rimmed>
      {item.direction !== null && (
        <Arrow {...arrowDimensions(DISPLACEMENT_LENGTH)} from={8} color={item.color} opacity={opacity} renderOrder={RENDER_ORDER} />
      )}
      {children}
    </ScreenSized>
  );
}

/** Thermal BC marker: a ball with a faint halo. */
function Ball({ item, point, opacity, children }: GlyphProps): React.ReactElement {
  return (
    <ScreenSized position={point}>
      <Dot radius={11} rim={0} color={item.color} opacity={opacity * 0.22} renderOrder={RENDER_ORDER} />
      <Dot radius={5} color={item.color} opacity={opacity} renderOrder={RENDER_ORDER + 2} />
      {children}
    </ScreenSized>
  );
}

/** Pin: head ball on a needle whose tip sits on the point (probes, result extremes). */
function Pin({ item, point, opacity, children }: GlyphProps): React.ReactElement {
  return (
    <ScreenSized position={point}>
      <Rimmed color={item.color} opacity={opacity} position={[0, 0, PIN_LENGTH / 2]} rotation={[Math.PI / 2, 0, 0]}>
        {(grow) => <cylinderGeometry args={[1 + grow, 0.4 + grow, PIN_LENGTH, 8]} />}
      </Rimmed>
      <group position={[0, 0, PIN_LENGTH]}>
        <Dot radius={5} color={item.color} opacity={opacity} renderOrder={RENDER_ORDER + 1} />
      </group>
      {children}
    </ScreenSized>
  );
}

const GLYPHS: Readonly<Record<SetupItem['glyph'], (props: GlyphProps) => React.ReactElement>> = {
  fixed: Support,
  pinned: Support,
  symmetry: Support,
  displacement: Displacement,
  force: ForceGlyph,
  gravity: ForceGlyph,
  moment: Ring,
  pressure: PressureField,
  thermal: Ball,
  probe: Pin,
  'peak-high': Pin,
  'peak-low': Pin,
};

/** Where the pill sits, in the glyph's pixel frame: clear of the point it marks (the tail of an arrow, the head of a pin, a support's back). */
function labelAnchor(glyph: SetupItem['glyph']): Vec3 {
  switch (glyph) {
    case 'probe':
    case 'peak-high':
    case 'peak-low':
      return [0, 0, PIN_LENGTH + 6];
    case 'force':
      return [0, -FORCE_LENGTH - 16, 0];
    case 'pressure':
      return [0, -PRESSURE_LENGTH - 26, 0];
    case 'fixed':
    case 'pinned':
      return [0, SUPPORT_SIZE * 2.4, 0];
    default:
      return [0, 0, 0];
  }
}

/** The pill's text: the value first, the name behind it in a quieter tone. */
function labelParts(item: SetupItem): { text: string; detail?: string } {
  if (item.group === 'constraint') {
    const split = item.label.lastIndexOf(': ');
    return split < 0 ? { text: item.label } : { text: item.label.slice(split + 2), detail: item.label.slice(0, split) };
  }
  if ((item.group === 'load' || item.group === 'thermal') && item.label !== item.name) return { text: item.label, detail: item.name };
  return { text: item.label };
}

export function ItemGlyphs({
  item,
  opacity,
  labelled,
}: {
  item: SetupItem;
  /** Extent of the analysed parts (the glyphs keep their screen size whatever it is). */
  size: number;
  opacity: number;
  labelled: boolean;
}): React.ReactElement {
  const Glyph = GLYPHS[item.glyph];
  const label = labelParts(item);
  return (
    <>
      {item.points.map((point, index) => (
        <Glyph key={`${item.key}:${index}`} item={item} point={point} normal={item.normals?.[index] ?? OUT} opacity={opacity}>
          {labelled && index === 0 && (
            <ProjectedLabel
              position={labelAnchor(item.glyph)}
              {...label}
              className="load-label analysis-label"
              borderColor={item.color}
              opacity={opacity}
              testId={`analysis-label-${item.key}`}
            />
          )}
        </Glyph>
      ))}
    </>
  );
}
