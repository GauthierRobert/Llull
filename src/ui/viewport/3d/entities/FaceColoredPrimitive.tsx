// Render branch of a parametric primitive that carries per-face colours: its own geometry (core tessellation + colour attribute) through
// the shared shell, so selection, display modes and appearance behave as for any solid. Uncoloured primitives keep their plain branch.

import { useMemo } from 'react';
import type { BaseEntity, Entity } from '@core/model/types';
import { SolidMeshShell, type SolidMeshKindProps, type SolidSurface } from './SolidMeshShell';
import { buildPrimitiveFaceColoredGeometry, primitiveFaceColors } from './primitiveFaceColoring';
import { geometryFields } from './geometryFields';
import { useStableFields } from '../../useStableByKey';

function FaceColoredShell<E extends Entity & BaseEntity>({
  entity,
  surface,
  ...shell
}: SolidMeshKindProps<E> & { surface: SolidSurface | undefined }): React.ReactElement | null {
  const faceColors = primitiveFaceColors(entity);
  const baseColor = shell.pbrMaterial?.color ?? entity.color;
  // Re-tessellated when a dimension or a colour changes, not when only the placement does (same keying as sweep / loft).
  const shape = useStableFields(geometryFields(entity));
  const geometry = useMemo(
    () => (faceColors === undefined ? null : buildPrimitiveFaceColoredGeometry(entity, faceColors, baseColor)),
    // `shape` stands for every geometry field of `entity` (and its colours)
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [shape, baseColor],
  );
  if (geometry === null) return null;
  return <SolidMeshShell entity={entity} geometry={geometry} vertexColors {...(surface === undefined ? {} : { surface })} {...shell} />;
}

/** `Plain` for an uncoloured primitive, the per-face coloured branch otherwise. */
export function withFaceColors<E extends Entity & BaseEntity>(
  Plain: (props: SolidMeshKindProps<E>) => React.ReactElement | null,
  surface?: SolidSurface,
): (props: SolidMeshKindProps<E>) => React.ReactElement | null {
  return function FaceColorSwitch(props: SolidMeshKindProps<E>): React.ReactElement | null {
    return primitiveFaceColors(props.entity) === undefined ? <Plain {...props} /> : <FaceColoredShell {...props} surface={surface} />;
  };
}
