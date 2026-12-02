/** `place_supports` (FR-S3P-11, TR-S3P-05): support assemblies on a line by spacing or at given points, fixed template or selected by rule, attached to steel in reach. */

import { own } from '../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { nextFreeId, nextId } from '@lib/id';
import { proposeTag } from '../naming/rules';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { refuse } from './codes';
import { getSupports, withSupports, type PlacedSupport } from './model';
import { referenceSchema } from './reference';
import { pipeAt, runStations, runsOf } from './pipeData';
import { resolveSupport, type ResolvedSupport } from './resolve';
import { withSupportEntities } from './entities';

/** Two supports closer than this on one run are the same point, mm (a numerical tolerance). */
const SAME_POINT_MM = 1;

interface Candidate {
  readonly runId: string;
  readonly alongMm: number;
}

/** Points every `spacing` along each run (from its start), on horizontal legs and at least one pipe OD from a corner. */
function spacedCandidates(
  doc: CadDocument,
  runIds: readonly string[],
  spacing: number,
): { candidates: Candidate[]; skipped: Record<string, unknown>[] } {
  const candidates: Candidate[] = [];
  const skipped: Record<string, unknown>[] = [];
  for (const runId of runIds) {
    const run = runsOf(doc, runId)[0];
    if (run === undefined) continue;
    const { starts, lengthMm } = runStations(run);
    const corners = starts.slice(1, -1);
    for (let k = 1; k * spacing < lengthMm - SAME_POINT_MM; k++) {
      const along = k * spacing;
      const pipe = pipeAt(doc, run, along);
      if (typeof pipe === 'string') {
        skipped.push({ runId, alongMm: along, code: 'HSP_LINE_UNKNOWN', reason: pipe });
        continue;
      }
      if (!pipe.horizontal || corners.some((corner) => Math.abs(corner - along) < pipe.odMm)) {
        skipped.push({
          runId,
          alongMm: along,
          code: 'HSP_POSITION_INVALID',
          reason: pipe.horizontal ? 'too close to an elbow' : 'on a vertical or sloped leg',
        });
        continue;
      }
      candidates.push({ runId, alongMm: along });
    }
  }
  return { candidates, skipped };
}

const rowOf = (resolved: ResolvedSupport): Record<string, unknown> => ({
  id: resolved.support.id,
  mark: resolved.support.mark,
  runId: resolved.support.runId,
  alongMm: resolved.support.alongMm,
  point: resolved.pipe.point,
  assemblyId: resolved.assembly.id,
  restraint: resolved.assembly.restraint,
  ...(resolved.bearing.memberId === undefined ? {} : { memberId: resolved.bearing.memberId }),
  bearsOn: resolved.bearing.label,
  steelLevelMm: resolved.bearing.steelLevelMm,
  ...(resolved.assembly.restraint === 'hanger' ? { rodLengthMm: resolved.connectorLengthMm } : { legLengthMm: resolved.connectorLengthMm }),
});

/**
 * @affects systems.supports.supports[new ids] + their derived read-only bodies
 * @invariant the assembly (byRule), the steel (unless memberId or reference) and the rod / leg length are re-derived whenever the pipe or the steel changes; points without steel in reach are skipped and reported
 * @failure unknown line / run -> HSP_LINE_UNKNOWN; unknown template -> HSP_ASSEMBLY_UNKNOWN; neither spacing nor at, bad points -> HSP_POSITION_INVALID; memberId with reference -> HSP_REFERENCE_INVALID; unknown / wrong-side / not-over-slab reference -> HSP_REFERENCE_UNKNOWN / HSP_REFERENCE_SIDE; no point could be supported -> the first skip code (HSP_NO_STEEL, HSP_NO_COMPONENT_FOR_SIZE, HSP_NO_RULE_MATCH); non-mm document -> HSP_UNITS_UNSUPPORTED
 */
export const placeSupports = defineCommand({
  name: 'place_supports',
  description:
    'Place support assemblies on a pipeline (line number, line id or run id): every `spacing` mm along each run (horizontal legs, one OD clear of elbows) or at [{ runId?, leg, distance }]. ' +
    'assemblyId = a template (define_support_assembly) or "byRule": the first template whose rule matches the pipe DN, insulation, design temperature and distance to steel and whose components exist at the size (re-selected when those change). ' +
    'Hangers hang from the nearest member above (rod length = steel underside - beam clamp - (CL + OD/2 + insulation + clamp)); rests / guides / anchors bear on the nearest member below; memberId forces one. ' +
    'reference replaces the steel with a plane (elevation, coordinates plane, building level or slab; see its schema): the rod / leg length is re-derived from the pipe and the plane, a plane on the wrong side is refused (HSP_REFERENCE_SIDE, HSP_REFERENCE_UNKNOWN). ' +
    'data.supports[] = { id, mark, alongMm, assemblyId, memberId, rodLengthMm | legLengthMm }, data.skipped[] = points without steel / component / rule. Next: support_loads, check_supports, support_bom, export_support_drawing.',
  params: z.object({
    line: z.string().describe('Pipeline line number (100-P-1001-CS150), line id or pipe run id.'),
    assemblyId: z.string().describe('Support assembly template id, or "byRule".'),
    spacing: z.number().describe('Distance between supports along each run, mm (> 0).').optional(),
    at: z
      .array(
        z.object({
          runId: z.string().describe('Run of the line (default: its first run).').optional(),
          leg: z.number().describe('Leg index of the run.'),
          distance: z.number().describe('Distance from the start corner of the leg, mm.'),
        }),
      )
      .describe('Explicit support points.')
      .optional(),
    memberId: z.string().describe('Steel member (id or mark) every support bears on, instead of the nearest in reach.').optional(),
    reference: referenceSchema.optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'place_supports', code, reason, [], paths);
    if (doc.units !== 'mm') return fail('HSP_UNITS_UNSUPPORTED', 'the document is not in mm');
    const runs = runsOf(doc, params.line);
    if (runs.length === 0) return fail('HSP_LINE_UNKNOWN', `no pipeline or run ${params.line}`, ['line']);
    const supports = getSupports(doc);
    const byRule = params.assemblyId === 'byRule';
    if (!byRule && own(supports.assemblies, params.assemblyId) === undefined)
      return fail('HSP_ASSEMBLY_UNKNOWN', `no assembly ${params.assemblyId}`, ['assemblyId']);
    if (params.reference !== undefined && params.memberId !== undefined)
      return fail('HSP_REFERENCE_INVALID', 'give memberId or reference, not both', ['reference']);
    if ((params.spacing === undefined) === (params.at === undefined))
      return fail('HSP_POSITION_INVALID', 'give spacing or at (one of them)', ['spacing']);
    if (params.spacing !== undefined && !(params.spacing > 0)) return fail('HSP_POSITION_INVALID', 'spacing must be > 0', ['spacing']);
    const picked =
      params.spacing !== undefined
        ? spacedCandidates(
            doc,
            runs.map((run) => run.id),
            params.spacing,
          )
        : explicitCandidates(doc, runs, params.at ?? []);
    if (typeof picked === 'string') return fail('HSP_POSITION_INVALID', picked, ['at']);
    const bars = collectSteelBars(doc);
    const placed: PlacedSupport[] = [];
    const resolved: ResolvedSupport[] = [];
    const skipped = [...picked.skipped];
    const marks = new Set(Object.values(supports.supports).map((support) => support.mark));
    const namingNotes = new Set<string>();
    for (const candidate of picked.candidates) {
      const taken = Object.values(supports.supports).some(
        (support) => support.runId === candidate.runId && Math.abs(support.alongMm - candidate.alongMm) < SAME_POINT_MM,
      );
      if (taken) {
        skipped.push({ ...candidate, code: 'HSP_POSITION_INVALID', reason: 'a support is already there' });
        continue;
      }
      const proposal = proposeTag(doc, 'support', {}, [...marks]);
      if (proposal?.ok === false) namingNotes.add(proposal.reason);
      const mark = proposal?.ok === true ? proposal.tag : nextFreeId('HS', (id) => marks.has(id), { pad: 4 });
      const support: PlacedSupport = {
        id: nextId('hsup'),
        mark,
        runId: candidate.runId,
        alongMm: candidate.alongMm,
        byRule,
        ...(byRule ? {} : { assemblyId: params.assemblyId }),
        ...(params.memberId === undefined ? {} : { memberId: params.memberId }),
        ...(params.reference === undefined ? {} : { reference: params.reference }),
      };
      const outcome = resolveSupport(doc, support, bars);
      if (!outcome.ok) {
        skipped.push({ ...candidate, code: outcome.code, reason: outcome.reason });
        continue;
      }
      marks.add(mark);
      placed.push(support);
      resolved.push(outcome);
    }
    if (placed.length === 0) {
      const first = skipped[0] as { code?: string; reason?: string } | undefined;
      return fail(
        first?.code ?? 'HSP_POSITION_INVALID',
        `no support could be placed (${first?.reason ?? 'no point on a horizontal leg'})`,
        ['line'],
      );
    }
    const next = withSupportEntities(
      withSupports(doc, {
        ...supports,
        supports: { ...supports.supports, ...Object.fromEntries(placed.map((support) => [support.id, support])) },
        supportOrder: [...supports.supportOrder, ...placed.map((support) => support.id)],
      }),
    );
    return {
      document: next,
      summary: `Placed ${placed.length} support(s) on ${params.line} (${byRule ? 'by rule' : params.assemblyId}): ${resolved.map((item) => `${item.support.mark} ${item.assembly.id} on ${item.bearing.memberMark ?? item.bearing.label}, ${item.assembly.restraint === 'hanger' ? 'rod' : 'leg'} ${+item.connectorLengthMm.toFixed(3)} mm`).join('; ')}${skipped.length === 0 ? '' : `; skipped ${skipped.length} point(s)`}${[...namingNotes].map((note) => `; ${note} (default marks used)`).join('')}.`,
      affected: [
        ...placed.map((support) => support.id),
        ...placed.map((support) => `${support.id}/body`).filter((id) => next.entities[id] !== undefined),
      ],
      data: { supports: resolved.map(rowOf), skipped },
    };
  },
});

function explicitCandidates(
  doc: CadDocument,
  runs: readonly { readonly id: string }[],
  points: readonly { runId?: string | undefined; leg: number; distance: number }[],
): { candidates: Candidate[]; skipped: Record<string, unknown>[] } | string {
  const candidates: Candidate[] = [];
  for (const [index, point] of points.entries()) {
    const runId = point.runId ?? (runs[0] as { id: string }).id;
    const run = runs.find((candidate) => candidate.id === runId) === undefined ? undefined : runsOf(doc, runId)[0];
    if (run === undefined) return `at[${index}]: run ${runId} is not a run of the line`;
    const { starts } = runStations(run);
    const start = starts[point.leg];
    const end = starts[point.leg + 1];
    if (start === undefined || end === undefined || !(point.distance >= 0) || start + point.distance > end)
      return `at[${index}]: leg ${point.leg} distance ${point.distance} is not on run ${runId}`;
    const pipe = pipeAt(doc, run, start + point.distance);
    if (typeof pipe === 'string' || !pipe.horizontal) return `at[${index}]: not on a horizontal leg`;
    candidates.push({ runId, alongMm: start + point.distance });
  }
  return { candidates, skipped: [] };
}
