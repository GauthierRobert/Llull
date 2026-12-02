/** Resolution of a beam idealization at `set_part_idealization` time: axis, length, section and orientation read from the part and fixed. */

import type { BeamSection, Idealization } from '@core/model/analysis';
import type { Entity } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { significantNumber } from '@lib/compactNumber';
import { beamPrismOf, isBeamRefusal, normalToAxis, type BeamRefusal } from './geometry';
import { sectionDepth, sectionOfRequest, sectionText, type BeamSectionRequest } from './section';

export interface BeamRequest {
  readonly section?: BeamSectionRequest | undefined;
  readonly axis?: Vec3 | undefined;
  readonly orientation?: Vec3 | undefined;
}

/** A beam shorter than this many section depths is a block, not a beam: refused. */
const MIN_SLENDERNESS = 2;
/** Below this length / depth the shear deformation of the section is no longer small (a warning). */
const SLENDER_WARNING = 10;
/** An explicit section differing from the geometry-derived one by more than this (relative, any dimension) is reported. */
const SECTION_OVERRIDE_REL = 0.01;

const text = (value: number): string => significantNumber(value, 6);
const vector = (value: Vec3): string => `(${value.map((component) => text(component)).join(', ')})`;

/** The dimensions of a section as a list (for comparing two sections of the same kind). */
function dimensions(s: BeamSection): readonly number[] {
  if (s.kind === 'rect') return [s.width, s.height];
  return s.kind === 'circ' ? [s.diameter] : [s.outerDiameter, s.wallThickness];
}

/**
 * Beam idealization of `entity`: the axis, length and (unless `request.section` is given) the section come from its geometry; the orientation is the
 * `request.orientation` made normal to the axis, else the larger cross side of a box.
 * @failure not a box / cylinder -> FEA_BEAM_NOT_PRISM; ambiguous or mismatched axis / orientation -> FEA_BEAM_AXIS_AMBIGUOUS / FEA_BEAM_AXIS_INVALID /
 *   FEA_BEAM_ORIENTATION_INVALID; bad explicit section -> FEA_BEAM_SECTION_INVALID; length < 2 section depths -> FEA_BEAM_NOT_SLENDER
 */
export function resolveBeam(
  entity: Entity,
  request: BeamRequest,
): { readonly idealization: Idealization; readonly note: string } | BeamRefusal {
  const explicit = request.section === undefined ? null : sectionOfRequest(request.section);
  if (explicit !== null && 'code' in explicit) return explicit;
  const prism = beamPrismOf(entity, request.axis, explicit === null ? request.orientation : undefined);
  if (isBeamRefusal(prism)) return prism;
  const orientation =
    explicit !== null && request.orientation !== undefined ? normalToAxis(prism.axis, request.orientation) : prism.orientation;
  if (orientation === null)
    return { code: 'FEA_BEAM_ORIENTATION_INVALID', message: `beamOrientation is parallel to the beam axis ${vector(prism.axis)}` };
  const section = explicit ?? prism.section;
  const depth = sectionDepth(section);
  if (!(prism.length >= MIN_SLENDERNESS * depth))
    return {
      code: 'FEA_BEAM_NOT_SLENDER',
      message: `'${entity.id}': length ${text(prism.length)} is under ${MIN_SLENDERNESS} section depths (${text(depth)}): not a beam, keep it solid`,
    };
  const idealization: Idealization = { kind: 'beam', section, axis: prism.axis, orientation };
  const notes: string[] = [];
  if (prism.length < SLENDER_WARNING * depth)
    notes.push(
      `WARNING length / depth = ${text(prism.length / depth)} < ${SLENDER_WARNING}: beam theory is questionable (shear deformation is not small)`,
    );
  if (explicit !== null && explicit.kind === prism.section.kind) {
    const geometry = dimensions(prism.section);
    const given = dimensions(explicit);
    if (given.some((value, index) => Math.abs(value - (geometry[index] ?? value)) > SECTION_OVERRIDE_REL * (geometry[index] ?? value)))
      notes.push(`WARNING the explicit section differs from the part's own (${sectionText(prism.section)})`);
  }
  return {
    idealization,
    note: `beam along ${vector(prism.axis)}, length ${text(prism.length)}, ${sectionText(section)}${explicit === null ? ' (from the geometry)' : ''}, section 1-axis ${vector(orientation)}${notes.length > 0 ? `; ${notes.join('; ')}` : ''}`,
  };
}
