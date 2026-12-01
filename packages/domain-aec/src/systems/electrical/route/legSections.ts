/** The cross-section of every leg of a run: the run's width / size, changed from a leg on by that leg's own `widthMm` / `size` (carried by the legs after it). */

import type { ContainmentRun } from '../model';

export interface LegSection {
  readonly widthMm?: number;
  readonly size?: string;
}

export function legSections(run: Pick<ContainmentRun, 'widthMm' | 'size' | 'legs'>): LegSection[] {
  let widthMm = run.widthMm;
  let size = run.size;
  return run.legs.map((leg) => {
    if (leg.widthMm !== undefined) widthMm = leg.widthMm;
    if (leg.size !== undefined) size = leg.size;
    return { ...(widthMm === undefined ? {} : { widthMm }), ...(size === undefined ? {} : { size }) };
  });
}

export const sameSection = (a: LegSection | undefined, b: LegSection | undefined): boolean =>
  a?.widthMm === b?.widthMm && a?.size === b?.size;

export const sectionLabel = (section: LegSection | undefined): string =>
  section === undefined ? '' : section.size !== undefined ? section.size : `${section.widthMm ?? ''} mm`;
