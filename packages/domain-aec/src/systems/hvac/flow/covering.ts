/**
 * Insulation and lining of a duct run (FR-HVC-13, TR-HVC-12): a run refers to rows of its spec by id. A lining shrinks the free internal section by its
 * thickness on every side (velocity, friction, sizing and pressure drop use the free section and the lining roughness when the row has one); the sizes the
 * spec lists stay the sheet sizes. An insulation grows the outer envelope by its thickness on every side (clash envelope, IFC covering).
 * @invariant pure; mm; a lining that leaves no free section, or a row the spec does not have, is a problem string (the run does not derive)
 */

import type { DuctSection, HvacCovering, HvacSpec } from '../model';
import { sectionSize } from './section';

export interface CoveringIds {
  readonly insulationId?: string | undefined;
  readonly liningId?: string | undefined;
}

export interface RunCoverings {
  readonly insulation?: HvacCovering;
  readonly lining?: HvacCovering;
}

function rowOf(spec: HvacSpec, id: string | undefined, kind: HvacCovering['kind']): HvacCovering | string | undefined {
  if (id === undefined) return undefined;
  const row = spec.coverings?.find((covering) => covering.id === id);
  if (row === undefined) return `spec ${spec.id} has no covering row ${id}`;
  return row.kind === kind ? row : `covering ${id} of spec ${spec.id} is a ${row.kind}, not a ${kind}`;
}

/** The insulation and lining rows of `run` in `spec`, or why a reference does not resolve. */
export function coveringRows(run: CoveringIds, spec: HvacSpec): RunCoverings | string {
  const insulation = rowOf(spec, run.insulationId, 'insulation');
  const lining = rowOf(spec, run.liningId, 'lining');
  if (typeof insulation === 'string') return insulation;
  if (typeof lining === 'string') return lining;
  return { ...(insulation === undefined ? {} : { insulation }), ...(lining === undefined ? {} : { lining }) };
}

/** `section` less `liningMm` on every side, or null when nothing is left. */
export function freeSection(section: DuctSection, liningMm: number): DuctSection | null {
  if (liningMm === 0) return section;
  const cut = 2 * liningMm;
  if (section.shape === 'round') return section.diameterMm > cut ? { shape: 'round', diameterMm: section.diameterMm - cut } : null;
  if (section.shape === 'rect')
    return section.widthMm > cut && section.depthMm > cut
      ? { shape: 'rect', widthMm: section.widthMm - cut, depthMm: section.depthMm - cut }
      : null;
  return section.minorMm > cut ? { shape: 'flat_oval', majorMm: section.majorMm - cut, minorMm: section.minorMm - cut } : null;
}

/** Why the coverings of `run` cannot apply to `section` (an unresolved row, or a lining that fills the duct), or null. */
export function coveringProblem(run: CoveringIds, spec: HvacSpec, section: DuctSection | 'auto'): string | null {
  const rows = coveringRows(run, spec);
  if (typeof rows === 'string') return rows;
  if (rows.lining === undefined || section === 'auto') return null;
  return freeSection(section, rows.lining.thicknessMm) === null
    ? `lining ${rows.lining.id} (${rows.lining.thicknessMm} mm) leaves no free section in ${JSON.stringify(sectionSize(section))} mm`
    : null;
}

export interface FlowWall {
  readonly liningMm: number;
  readonly roughnessMm: number;
}

/** The lining thickness and wall roughness friction uses for `run` (the spec roughness when the lining row gives none, or the run has no lining). */
export function wallOf(run: CoveringIds, spec: HvacSpec): FlowWall {
  const rows = coveringRows(run, spec);
  const lining = typeof rows === 'string' ? undefined : rows.lining;
  if (lining === undefined) return { liningMm: 0, roughnessMm: spec.roughnessMm };
  return { liningMm: lining.thicknessMm, roughnessMm: lining.roughnessMm === undefined ? spec.roughnessMm : lining.roughnessMm };
}

/** The section air flows through in `run` (its free section) and the wall roughness; the sheet section when no lining applies. */
export function flowWall(run: CoveringIds, spec: HvacSpec, section: DuctSection): { section: DuctSection; roughnessMm: number } {
  const wall = wallOf(run, spec);
  return { section: freeSection(section, wall.liningMm) ?? section, roughnessMm: wall.roughnessMm };
}

/** Overall [across, up] size of `section` with `insulationMm` on every side. */
export const outerSize = (section: DuctSection, insulationMm: number): [number, number] => {
  const [width, height] = sectionSize(section);
  return [width + 2 * insulationMm, height + 2 * insulationMm];
};
