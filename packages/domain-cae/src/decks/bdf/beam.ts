/**
 * BDF cards of B31 beam parts (05 §13.x): one `CBAR` per element with the section 1-axis as orientation vector, one `PBAR` per part. Not validated against a Nastran
 * solver (none on this machine): see `pbarOf` for the definitions the numbers rest on.
 */

import type { BeamSection } from '@core/model/analysis';
import { powInt } from '@lib/powInt';
import type { DeckContext, DeckRefusal } from '../context';
import { meshAxisOf, sectionAxisOf } from '../../beam/axis';
import { beamFrameOf } from '../../beam/geometry';
import { cardLines } from './fields';
import { failed, integer, real, refusal, type Rounding } from './model';
import { appendAll } from '@lib/appendAll';

/** Shear-area factor of a solid rectangle (Timoshenko k = 5/6, the value `hand_check cantilever` and the beam tests use). */
const RECT_SHEAR_FACTOR = 5 / 6;
/** Odd terms n = 1 ... 31 of the torsion series of a rectangle (the n-th falls like 1 / n^5: sixteen terms leave 2e-7 relative for a square; three left 9e-5, seven 5e-6). */
const TORSION_TERMS = Array.from({ length: 16 }, (_, index) => 2 * index + 1);

export interface PbarValues {
  readonly area: number;
  /** Nastran I1: moment of inertia of plane 1 (the element x-y plane, y = the section 1-axis) = integral of y^2 dA. */
  readonly i1: number;
  /** Nastran I2: moment of inertia of plane 2 (x-z plane, z = the section 2-axis) = integral of z^2 dA. */
  readonly i2: number;
  /** St Venant torsion constant. */
  readonly torsion: number;
  /** Stress recovery points C, D, E, F as (y, z) = (along the 1-axis, along the 2-axis). */
  readonly recovery: readonly (readonly [number, number])[];
  readonly shear: number;
}

/**
 * Section constants of a rectangular beam section (analysis units): the width `w` is along the 1-axis (element y of the CBAR), the height `h` along the 2-axis (element z).
 * A = w h, I1 = h w^3 / 12 (the plane-1 bending uses the width: a load along the 1-axis), I2 = w h^3 / 12, J = w t^3 / 3 - 64 t^4 / pi^5 sum tanh(n pi w / 2 t) / n^5
 * over odd n (w >= t the longer / shorter side), K1 = K2 = 5/6. PBAR (computed constants) is used instead of PBARL because the A / I / J follow from definitions that
 * need no knowledge of which PBARL dimension Nastran lays along the element y axis; circ and pipe sections are meshed B32 and refused before this.
 */
export function pbarOf(section: Extract<BeamSection, { kind: 'rect' }>): PbarValues {
  const { width: w, height: h } = section;
  const [long, short] = [Math.max(w, h), Math.min(w, h)];
  const series = TORSION_TERMS.reduce((sum, n) => sum + Math.tanh((n * Math.PI * long) / (2 * short)) / powInt(n, 5), 0);
  return {
    area: w * h,
    i1: (h * powInt(w, 3)) / 12,
    i2: (w * powInt(h, 3)) / 12,
    torsion: (long * powInt(short, 3)) / 3 - (64 * powInt(short, 4) * series) / powInt(Math.PI, 5),
    recovery: [
      [w / 2, h / 2],
      [w / 2, -h / 2],
      [-w / 2, -h / 2],
      [-w / 2, h / 2],
    ],
    shear: RECT_SHEAR_FACTOR,
  };
}

/** The B31 / B32 blocks of beam parts. */
const beamBlocks = (ctx: DeckContext): DeckContext['mesh']['blocks'] =>
  ctx.mesh.blocks.filter((block) => ctx.analysis.parts[block.entityId]?.kind === 'beam');

/**
 * Refusal of a beam analysis the BDF has no form for: any B32 block (its mid node has no CBAR form), which is every circ and pipe section and every mesh of order 2.
 * @failure a B32 beam part -> FEA_BDF_UNSUPPORTED naming CBAR / PBAR
 */
export function beamRefusal(ctx: DeckContext): DeckRefusal | null {
  const quadratic = beamBlocks(ctx).find((block) => block.type !== 'B31');
  return quadratic === undefined
    ? null
    : refusal(
        'FEA_BDF_UNSUPPORTED',
        `part '${quadratic.entityId}' is a ${quadratic.type} beam: the BDF writer has no CBAR / PBAR for the mid node of a quadratic beam, and circ and pipe sections are always meshed that way; mesh a rect section with set_mesh_controls order 1 (B31 -> CBAR + PBAR) or export format inp for CalculiX`,
        [quadratic.entityId],
      );
}

/**
 * `CBAR` per B31 element (`CBAR eid pid ga gb x1 x2 x3`: v = the section 1-axis of the part in the global frame, so the element y axis is the 1-axis and z the 2-axis)
 * and `PBAR` per beam part (`PBAR pid mid A I1 I2 J` + recovery points + K1 K2).
 * @failure a part that no longer fits its beam (moved off its axis) -> the @cae beam code; a non-rect section -> FEA_BDF_UNSUPPORTED
 */
export function beamCards(
  ctx: DeckContext,
  property: ReadonlyMap<string, number>,
  material: ReadonlyMap<string, number>,
  track: Rounding,
): { readonly elements: string[]; readonly properties: string[] } | DeckRefusal {
  const elements: string[] = [];
  const properties: string[] = [];
  for (const block of beamBlocks(ctx)) {
    const idealization = ctx.analysis.parts[block.entityId];
    const entity = Object.hasOwn(ctx.doc.entities, block.entityId) ? ctx.doc.entities[block.entityId] : undefined;
    const frame = entity === undefined || idealization?.kind !== 'beam' ? null : beamFrameOf(entity, idealization);
    if (frame === null) return refusal('FEA_PART_INVALID', `beam part '${block.entityId}' has no entity`, [block.entityId]);
    if ('code' in frame) return refusal(frame.code, frame.message, [block.entityId]);
    if (frame.section.kind !== 'rect')
      return refusal(
        'FEA_BDF_UNSUPPORTED',
        `beam part '${block.entityId}' has a ${frame.section.kind} section: only rect has a B31 / CBAR form`,
        [block.entityId],
      );
    const axis = meshAxisOf(ctx.mesh, block);
    const orientation = axis === null ? frame.orientation : sectionAxisOf(axis, frame.orientation);
    const pid = property.get(block.entityId) ?? 0;
    const vector = orientation.map((component) => real(component, `orientation of ${block.entityId}`, track));
    const bad = vector.find(failed);
    if (bad !== undefined) return bad as DeckRefusal;
    for (const row of block.elements) {
      const [id, ga, gb] = row;
      if (id === undefined || ga === undefined || gb === undefined)
        return refusal('FEA_PART_INVALID', `a beam element of '${block.entityId}' has no two end nodes`, [block.entityId]);
      const fields = [integer(id, 'element id'), String(pid), integer(ga, 'node id'), integer(gb, 'node id'), ...(vector as string[])];
      const badField = fields.find(failed);
      if (badField !== undefined) return badField as DeckRefusal;
      appendAll(elements, cardLines('CBAR', fields as string[]));
    }
    const scale = ctx.lengthToAnalysis;
    const values = pbarOf({ kind: 'rect', width: frame.section.width * scale, height: frame.section.height * scale });
    const texts = [values.area, values.i1, values.i2, values.torsion, ...values.recovery.flat(), values.shear, values.shear].map((value) =>
      real(value, `section constant of ${block.entityId}`, track),
    );
    const badText = texts.find(failed);
    if (badText !== undefined) return badText as DeckRefusal;
    const [area = '', i1 = '', i2 = '', torsion = '', ...rest] = texts as string[];
    const mid = material.get(ctx.materialName(block.entityId));
    if (mid === undefined) return refusal('FEA_MATERIAL_MISSING', `beam part '${block.entityId}' has no material`, [block.entityId]);
    // line 1: PID MID A I1 I2 J NSM (blank); line 2: the 8 recovery coordinates C1 C2 D1 D2 E1 E2 F1 F2; line 3: K1 K2
    appendAll(properties, cardLines('PBAR', [String(pid), String(mid), area, i1, i2, torsion, '', '', ...rest]));
  }
  return { elements, properties };
}
