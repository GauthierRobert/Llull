/** Beam sections: the explicit section of `set_part_idealization`, its checks, its size text and the largest distance of its corners from the axis. */

import type { BeamSection } from '@core/model/analysis';
import { significantNumber } from '@lib/compactNumber';
import { hypotOf } from '@lib/hypotOf';

export interface BeamRefusal {
  readonly code: string;
  readonly message: string;
}

/** The flat section parameters of `set_part_idealization` (each optional; which are needed depends on `kind`). */
export interface BeamSectionRequest {
  readonly kind: 'rect' | 'circ' | 'pipe';
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly diameter?: number | undefined;
  readonly outerDiameter?: number | undefined;
  readonly wallThickness?: number | undefined;
}

/** Named default (AF-31, llull's choice, reported in the refusal and §13.x): a beam shorter than this many section depths is a block, not a beam: refused (the St Venant end regions, about one depth each, would cover it). */
export const MIN_SLENDERNESS = 2;

const text = (value: number): string => significantNumber(value, 6);

/**
 * The stored section of an explicit request.
 * @failure missing / non-positive dimensions of the kind, a stray dimension of another kind, a pipe wall >= its radius -> FEA_BEAM_SECTION_INVALID
 */
export function sectionOfRequest(request: BeamSectionRequest): BeamSection | BeamRefusal {
  const invalid = (message: string): BeamRefusal => ({ code: 'FEA_BEAM_SECTION_INVALID', message });
  const given = (['width', 'height', 'diameter', 'outerDiameter', 'wallThickness'] as const).filter((key) => request[key] !== undefined);
  const needed: Readonly<Record<BeamSectionRequest['kind'], readonly (typeof given)[number][]>> = {
    rect: ['width', 'height'],
    circ: ['diameter'],
    pipe: ['outerDiameter', 'wallThickness'],
  };
  const wanted = needed[request.kind];
  const missing = wanted.filter((key) => !(typeof request[key] === 'number' && request[key] > 0));
  if (missing.length > 0) return invalid(`a ${request.kind} beam section needs ${missing.join(', ')} > 0 (document units)`);
  const stray = given.filter((key) => !wanted.includes(key));
  if (stray.length > 0) return invalid(`a ${request.kind} beam section takes ${wanted.join(' and ')}, not ${stray.join(', ')}`);
  const { width, height, diameter, outerDiameter, wallThickness } = request;
  if (request.kind === 'rect' && width !== undefined && height !== undefined) return { kind: 'rect', width, height };
  if (request.kind === 'circ' && diameter !== undefined) return { kind: 'circ', diameter };
  if (outerDiameter === undefined || wallThickness === undefined) return invalid('the section dimensions are missing');
  if (!(wallThickness < outerDiameter / 2))
    return invalid(`pipe wallThickness ${text(wallThickness)} must be below the outer radius ${text(outerDiameter / 2)}`);
  return { kind: 'pipe', outerDiameter, wallThickness };
}

/** Largest dimension of the section (the depth a slenderness ratio is taken against). */
export function sectionDepth(section: BeamSection): number {
  if (section.kind === 'rect') return Math.max(section.width, section.height);
  return section.kind === 'circ' ? section.diameter : section.outerDiameter;
}

/**
 * Largest distance from the beam axis of a point the section covers or CalculiX expands it to: the half-diagonal of a rectangle, the radius of a
 * circle, and for a pipe sqrt(2) outer radii (CalculiX 2.21 expands a pipe to a square section of its outer diameter, measured).
 */
export function sectionReach(section: BeamSection): number {
  if (section.kind === 'rect') return hypotOf([section.width / 2, section.height / 2]);
  return section.kind === 'circ' ? section.diameter / 2 : (section.outerDiameter / 2) * Math.SQRT2;
}

/** `rect 20 x 10`, `circ diameter 12`, `pipe outer diameter 30, wall 2` (document units, no unit text). */
export function sectionText(section: BeamSection): string {
  if (section.kind === 'rect') return `rect ${text(section.width)} x ${text(section.height)}`;
  if (section.kind === 'circ') return `circ diameter ${text(section.diameter)}`;
  return `pipe outer diameter ${text(section.outerDiameter)}, wall ${text(section.wallThickness)}`;
}

/**
 * The `*BEAM SECTION` section name and the dimension values of its data line (analysis units: scaled by `scale`). CalculiX 2.21 (measured): RECT takes
 * width, height; CIRC takes the DIAMETER (not the radius the manual implies) and needs a quadratic element; PIPE takes the outer RADIUS and the wall and
 * needs B32R.
 */
export function sectionCard(
  section: BeamSection,
  scale: number,
): { readonly name: 'RECT' | 'CIRC' | 'PIPE'; readonly values: readonly number[] } {
  if (section.kind === 'rect') return { name: 'RECT', values: [section.width * scale, section.height * scale] };
  if (section.kind === 'circ') return { name: 'CIRC', values: [section.diameter * scale] };
  return { name: 'PIPE', values: [(section.outerDiameter / 2) * scale, section.wallThickness * scale] };
}
