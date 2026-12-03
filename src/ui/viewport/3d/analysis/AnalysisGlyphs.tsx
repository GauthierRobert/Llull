// Glyphs of the Analysis set-up in the 3D view, one drawing-office symbol per kind so the set-up reads without the list:
// supports stand on the surface (fixed = hatched ground plate, pinned = cone on a plate, symmetry = mirror disc, imposed displacement =
// diamond + arrow), forces are slim arrows whose tip lands on the point, a pressure is a field of short arrows pushing on the face, a
// moment is a ring about its axis; thermal BCs, probes and result extremes are markers / pins. Sized from the analysed parts, drawn over
// the model (depthTest off) with a dark rim.

import React, { useMemo } from 'react';
import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import type { SetupItem } from '@ui/panels/analysis/analysisItems';
import { useDisposable } from '../../useDisposable';
import { ArrowShape, useRimMaterial } from '../ArrowShape';
import { MomentRingShape } from '../MomentRingShape';
import { ProjectedLabel } from '../ProjectedLabel';

const RENDER_ORDER = 998;
const UP = new THREE.Vector3(0, 1, 0);
const OUT: Vec3 = [0, 0, 1];
/** Arrow length / support size as a fraction of the analysed parts' extent. */
const FORCE_LENGTH = 0.2;
const PRESSURE_LENGTH = 0.085;
const PRESSURE_PITCH = 0.03;
const SUPPORT_SIZE = 0.034;

interface GlyphProps {
  item: SetupItem;
  point: Vec3;
  /** Outward direction of the surface at the point. */
  normal: Vec3;
  /** Extent of the analysed parts. */
  size: number;
  opacity: number;
}

function useGlyphMaterial(color: string, opacity: number): THREE.MeshBasicMaterial {
  return useDisposable(
    () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, toneMapped: false }),
    [color, opacity],
  );
}

/** Rotation taking the glyph's +Y onto `direction`. */
function useOrientation(direction: Vec3): THREE.Quaternion {
  return useMemo(() => new THREE.Quaternion().setFromUnitVectors(UP, new THREE.Vector3(...direction).normalize()), [direction]);
}

const along = (point: Vec3, direction: Vec3, distance: number): Vec3 => [
  point[0] + direction[0] * distance,
  point[1] + direction[1] * distance,
  point[2] + direction[2] * distance,
];
const reversed = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];

/** Force / gravity arrow: the tip lands on the point (gravity: it starts there and points down). */
function Arrow({ item, point, size, opacity }: GlyphProps): React.ReactElement {
  const material = useGlyphMaterial(item.color, opacity);
  const direction = useMemo((): Vec3 => item.direction ?? [0, 0, -1], [item.direction]);
  const length = size * FORCE_LENGTH;
  const quaternion = useOrientation(direction);
  const tail = item.glyph === 'gravity' ? point : along(point, direction, -length);
  return (
    <group position={tail} quaternion={quaternion}>
      <ArrowShape material={material} length={length} head={length * 0.2} radius={size * 0.004} renderOrder={RENDER_ORDER} />
    </group>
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
function PressureField({ item, point, normal, size, opacity }: GlyphProps): React.ReactElement {
  const material = useGlyphMaterial(item.color, opacity);
  const plate = useGlyphMaterial(item.color, opacity * 0.22);
  const inward = useMemo((): Vec3 => item.direction ?? reversed(normal), [item.direction, normal]);
  const quaternion = useOrientation(inward);
  const length = size * PRESSURE_LENGTH;
  const pitch = size * PRESSURE_PITCH;
  const side = pitch * 2.7;
  return (
    <group position={along(point, inward, -length)} quaternion={quaternion}>
      <mesh material={plate} renderOrder={RENDER_ORDER - 2}>
        <boxGeometry args={[side, size * 0.002, side]} />
      </mesh>
      {FIELD.map(([x, z]) => (
        <group key={`${x}:${z}`} position={[x * pitch, 0, z * pitch]}>
          <ArrowShape material={material} length={length} head={length * 0.36} radius={size * 0.0028} renderOrder={RENDER_ORDER} />
        </group>
      ))}
    </group>
  );
}

/** Moment: three-quarter ring about the moment axis with an arrow head. */
function Ring({ item, point, size, opacity }: GlyphProps): React.ReactElement {
  const material = useGlyphMaterial(item.color, opacity);
  const quaternion = useOrientation(item.direction ?? OUT);
  return (
    <group position={point} quaternion={quaternion}>
      <MomentRingShape material={material} ring={size * 0.06} tube={size * 0.0042} head={size * 0.035} renderOrder={RENDER_ORDER} />
    </group>
  );
}

const HATCHES = [-0.6, 0, 0.6] as const;

/** Fixed: a ground plate on the surface with slanted hatch fins behind it (the drafting symbol for "built in"). */
function FixedShape({ material, s }: { material: THREE.Material; s: number }): React.ReactElement {
  const rim = useRimMaterial(material);
  return (
    <>
      <mesh material={rim} position={[0, s * 0.09, 0]} renderOrder={RENDER_ORDER - 1}>
        <boxGeometry args={[s * 2.1, s * 0.3, s * 2.1]} />
      </mesh>
      <mesh material={material} position={[0, s * 0.09, 0]} renderOrder={RENDER_ORDER}>
        <boxGeometry args={[s * 1.9, s * 0.18, s * 1.9]} />
      </mesh>
      {HATCHES.map((x) => (
        <mesh key={x} material={material} position={[x * s + s * 0.2, s * 0.5, 0]} rotation={[0, 0, -0.7]} renderOrder={RENDER_ORDER}>
          <boxGeometry args={[s * 0.1, s * 0.8, s * 1.9]} />
        </mesh>
      ))}
    </>
  );
}

/** Pinned: a cone whose apex touches the point, standing on a plate (translations held, rotation free). */
function PinnedShape({ material, s }: { material: THREE.Material; s: number }): React.ReactElement {
  const rim = useRimMaterial(material);
  const height = s * 1.4;
  return (
    <>
      <mesh material={rim} position={[0, height / 2, 0]} rotation={[Math.PI, 0, 0]} renderOrder={RENDER_ORDER - 1}>
        <coneGeometry args={[s * 0.95, height + s * 0.25, 24]} />
      </mesh>
      <mesh material={material} position={[0, height / 2, 0]} rotation={[Math.PI, 0, 0]} renderOrder={RENDER_ORDER}>
        <coneGeometry args={[s * 0.8, height, 24]} />
      </mesh>
      <mesh material={material} position={[0, height + s * 0.08, 0]} renderOrder={RENDER_ORDER}>
        <boxGeometry args={[s * 2, s * 0.16, s * 2]} />
      </mesh>
    </>
  );
}

/** Symmetry: a translucent mirror disc on the face, edged by a ring. */
function SymmetryShape({
  material,
  color,
  opacity,
  s,
}: {
  material: THREE.Material;
  color: string;
  opacity: number;
  s: number;
}): React.ReactElement {
  const glass = useGlyphMaterial(color, opacity * 0.25);
  return (
    <>
      <mesh material={glass} renderOrder={RENDER_ORDER - 1}>
        <cylinderGeometry args={[s * 1.5, s * 1.5, s * 0.04, 40]} />
      </mesh>
      <mesh material={material} rotation={[Math.PI / 2, 0, 0]} renderOrder={RENDER_ORDER}>
        <torusGeometry args={[s * 1.5, s * 0.07, 8, 48]} />
      </mesh>
      <mesh material={material} renderOrder={RENDER_ORDER}>
        <sphereGeometry args={[s * 0.22, 12, 8]} />
      </mesh>
    </>
  );
}

/** Support symbol standing on the surface (its +Y is the outward normal). */
function Support({ item, point, normal, size, opacity }: GlyphProps): React.ReactElement {
  const material = useGlyphMaterial(item.color, opacity);
  const quaternion = useOrientation(normal);
  const s = size * SUPPORT_SIZE;
  return (
    <group position={point} quaternion={quaternion}>
      {item.glyph === 'fixed' && <FixedShape material={material} s={s} />}
      {item.glyph === 'pinned' && <PinnedShape material={material} s={s} />}
      {item.glyph === 'symmetry' && <SymmetryShape material={material} color={item.color} opacity={opacity} s={s} />}
    </group>
  );
}

/** Imposed displacement: a diamond on the point, with an arrow along the imposed translation when there is one. */
function Displacement({ item, point, size, opacity }: GlyphProps): React.ReactElement {
  const material = useGlyphMaterial(item.color, opacity);
  const quaternion = useOrientation(item.direction ?? OUT);
  const s = size * SUPPORT_SIZE;
  const length = size * FORCE_LENGTH * 0.6;
  return (
    <group position={point} quaternion={quaternion}>
      <mesh material={material} renderOrder={RENDER_ORDER}>
        <octahedronGeometry args={[s * 0.7]} />
      </mesh>
      {item.direction !== null && (
        <ArrowShape material={material} length={length} head={length * 0.3} radius={size * 0.0036} renderOrder={RENDER_ORDER} />
      )}
    </group>
  );
}

/** Thermal BC marker: a ball with a faint halo. */
function Ball({ item, point, size, opacity }: GlyphProps): React.ReactElement {
  const material = useGlyphMaterial(item.color, opacity);
  const halo = useGlyphMaterial(item.color, opacity * 0.22);
  const r = size * 0.012;
  return (
    <group position={point}>
      <mesh material={halo} renderOrder={RENDER_ORDER}>
        <sphereGeometry args={[r * 2.4, 20, 14]} />
      </mesh>
      <mesh material={material} renderOrder={RENDER_ORDER + 1}>
        <sphereGeometry args={[r, 20, 14]} />
      </mesh>
    </group>
  );
}

/** Pin: head ball on a needle whose tip sits on the point (probes, result extremes). */
function Pin({ item, point, size, opacity }: GlyphProps): React.ReactElement {
  const material = useGlyphMaterial(item.color, opacity);
  const needle = size * 0.05;
  const r = size * 0.011;
  return (
    <group position={point}>
      <mesh material={material} position={[0, 0, needle / 2]} rotation={[Math.PI / 2, 0, 0]} renderOrder={RENDER_ORDER}>
        <cylinderGeometry args={[r * 0.18, r * 0.18, needle, 6]} />
      </mesh>
      <mesh material={material} position={[0, 0, needle]} renderOrder={RENDER_ORDER}>
        <sphereGeometry args={[r, 16, 12]} />
      </mesh>
    </group>
  );
}

const GLYPHS: Readonly<Record<SetupItem['glyph'], (props: GlyphProps) => React.ReactElement>> = {
  fixed: Support,
  pinned: Support,
  symmetry: Support,
  displacement: Displacement,
  force: Arrow,
  gravity: Arrow,
  moment: Ring,
  pressure: PressureField,
  thermal: Ball,
  probe: Pin,
  'peak-high': Pin,
  'peak-low': Pin,
};

/** Where the pill sits: clear of the point the glyph marks (the tail of an arrow, the head of a pin, the back of a support). */
function labelAnchor(item: SetupItem, point: Vec3, normal: Vec3, size: number): Vec3 {
  switch (item.glyph) {
    case 'probe':
    case 'peak-high':
    case 'peak-low':
      return [point[0], point[1], point[2] + size * 0.05];
    case 'force':
      return along(point, item.direction ?? [0, 0, -1], -size * FORCE_LENGTH);
    case 'pressure':
      return along(point, item.direction ?? reversed(normal), -size * PRESSURE_LENGTH);
    case 'fixed':
    case 'pinned':
      return along(point, normal, size * SUPPORT_SIZE * 1.5);
    default:
      return point;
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
  size,
  opacity,
  labelled,
}: {
  item: SetupItem;
  size: number;
  opacity: number;
  labelled: boolean;
}): React.ReactElement {
  const Glyph = GLYPHS[item.glyph];
  const label = labelParts(item);
  return (
    <>
      {item.points.map((point, index) => {
        const normal = item.normals?.[index] ?? OUT;
        return (
          <React.Fragment key={`${item.key}:${index}`}>
            <Glyph item={item} point={point} normal={normal} size={size} opacity={opacity} />
            {labelled && index === 0 && (
              <ProjectedLabel
                position={labelAnchor(item, point, normal, size)}
                {...label}
                className="load-label analysis-label"
                borderColor={item.color}
                opacity={opacity}
                testId={`analysis-label-${item.key}`}
              />
            )}
          </React.Fragment>
        );
      })}
    </>
  );
}
