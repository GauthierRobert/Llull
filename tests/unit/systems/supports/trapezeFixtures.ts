/** Shared scene of the trapeze and reference-support suites: two parallel DN100 lines (z 3000, y 0 and 457.2) under an IPE300 beam, strut / rod / clamp catalogue (VC-SVC-03..07 data). */

import type { CadDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';
import { addTie, cs150Document } from '../../plant/piping/rteFixtures';

export const LB = 4.4482216152605;
export const IN = 25.4;
/** Pipe centrelines (mm): the lines sit this far apart, so on a 914.4 mm strut each is 228.6 mm from its rod. */
export const GAP_MM = 18 * IN;
export const PIPE_Z = 3000;
/** Underside of the IPE300 above the pipes, absolute mm. */
export const BEAM_UNDERSIDE = 4350;

/** Catalogue rows of the closed forms: P1000 (US, converted), MQ-41-L and a P1000 in SI (VC-SVC-05 values), rods, clamp. */
export const STRUT_CATALOG = {
  id: 'struts',
  components: [
    {
      type: 'P1000',
      heightMm: 41.3,
      ratedLoadN: 1690 * LB,
      source: 'SVC-S01',
      sectionModulusMm3: 0.202 * IN * IN * IN,
      inertiaMm4: 0.185 * IN * IN * IN * IN,
      elasticModulusMpa: (29.5e6 * LB) / (IN * IN),
      allowableStressMpa: (25100 * LB) / (IN * IN),
      weightKgPerM: 1.89 * 1.4881639,
    },
    {
      type: 'MQ-41-L',
      heightMm: 41,
      ratedLoadN: 1000,
      source: 'SVC-S02',
      sectionModulusMm3: 2090,
      allowableMomentNm: 394,
      inertiaMm4: 7.5e4,
      elasticModulusMpa: 210000,
    },
    { type: 'P1000-SI', heightMm: 41.3, ratedLoadN: 1000, source: 'SVC-S01', sectionModulusMm3: 3300, allowableStressMpa: 173.1 },
    { type: 'rod', diameter: '3/8', ratedLoadN: 730 * LB, source: 'SVC-S03', maxPipeDn: 100 },
    { type: 'rod', diameter: '1/2', ratedLoadN: 1350 * LB, source: 'SVC-S03' },
    { type: 'rod', diameter: '5/8', ratedLoadN: 2160 * LB, source: 'SVC-S03' },
    { type: 'beam_clamp', heightMm: 50, ratedLoadN: 5000, source: 'maker' },
    { type: 'post', diameter: '1/2', ratedLoadN: 20000, source: 'maker' },
    { type: 'base_plate', heightMm: 10, ratedLoadN: 20000, source: 'maker' },
  ],
};

/** `doc` with a straight DN`dn` line from x 0 to 10000 at (y, z), routed between tie-ins; returns the run id. */
export function straightLine(
  doc: CadDocument,
  sequence: string,
  y: number,
  dn = 100,
  z = PIPE_Z,
  extra: Record<string, unknown> = {},
): { doc: CadDocument; runId: string } {
  const withLine = apply(doc, 'create_pipeline', { service: 'P', sequence, spec: 'CS150', dn, ...extra });
  const lineId = withLine.plant?.piping?.lineOrder.at(-1) as string;
  const a = addTie(withLine, `TA-${sequence}`, [0, y, z], [1, 0, 0], { dn });
  const b = addTie(a.doc, `TB-${sequence}`, [10000, y, z], [-1, 0, 0], { dn });
  const routed = apply(b.doc, 'route_pipe', { lineId, from: { portId: a.id }, to: { portId: b.id } });
  return { doc: routed, runId: routed.plant?.piping?.runOrder.at(-1) as string };
}

export interface TrapezeScene {
  readonly doc: CadDocument;
  readonly runA: string;
  readonly runB: string;
}

/** Two parallel lines, the strut / rod catalogue and (unless `beam` is false) an IPE300 across both at x 5000, underside 4350. */
export function trapezeScene(beam = true): TrapezeScene {
  const first = straightLine(cs150Document(), '1001', 0);
  const second = straightLine(first.doc, '1002', GAP_MM);
  let doc = apply(second.doc, 'import_support_catalog', { catalog: STRUT_CATALOG });
  if (beam)
    doc = apply(doc, 'add_steel_member', {
      start: [5000, -1000, BEAM_UNDERSIDE + 150],
      end: [5000, 1500, BEAM_UNDERSIDE + 150],
      profile: 'IPE300',
    });
  return { doc, runA: first.runId, runB: second.runId };
}

/** The P1000 trapeze of VC-SVC-04: two recorded 300 lb pipes 9 in from each rod on a 36 in strut, hung from the beam. */
export function p1000Params(scene: TrapezeScene): Record<string, unknown> {
  return {
    strut: 'P1000',
    spanMm: 36 * IN,
    services: [
      { runId: scene.runA, alongMm: 5000, loadN: 300 * LB },
      { runId: scene.runB, alongMm: 5000, loadN: 300 * LB },
    ],
  };
}
