/** compute_view_factors: diffuse view-factor matrix between planar polygon surfaces by contour integration (PHY-03 TR-THM-20, V1-a/b). */

import { planarFacets } from './planarFacets';
import { convertValue, isUnitFailure } from '@lib/quantity';
import { meshBvhEngine, resolveGeometryQueries } from '@core/geometry/geometryQueries';
import type { Facet } from './viewFactorContour';
import { viewFactorExchangeReference } from './viewFactorExchange';
import {
  canObstruct,
  checkFacetSize,
  settledFacetSize,
  type Level,
  type ObstructionCheck,
  type ObstructionScene,
} from './viewFactorObstruction';
import type { Vec3 } from '@core/model/vectors';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, vec3, z } from '@core/commands/schema';
import { codedRejection, report } from '@core/commands/noop';
import { toSi } from './thermalUnits';
import { appendAll } from '@lib/appendAll';
import { maxOf } from '@lib/arrayExtrema';

const RECIPROCITY_WARNING = 1e-3;
const ROW_SUM_TOLERANCE = 1e-3;
const PLANARITY_RELATIVE = 1e-6;
const TS_REFERENCE_FACETS = meshBvhEngine.limits.maxViewFactorFacets;
const RECIPROCAL_METHOD = '; reciprocal: one integral per unordered facet pair, a single panel for well-separated facets';

interface Finding {
  readonly code: string;
  readonly severity: 'warning';
  readonly message: string;
  readonly remediation: string;
}

const polygon = z.object({
  name: z.string().min(1).describe('Unique surface name, echoed in the result.'),
  vertices: z
    .array(vec3('Vertex [x, y, z] in lengthUnit.'))
    .min(3)
    .max(256)
    .describe(
      'Closed planar polygon, vertices in order, not repeating the first. The right-hand rule gives the EMITTING side: counter-clockwise seen from the side that radiates.',
    ),
  flip: z.boolean().optional().describe('Reverse the vertex order, i.e. emit from the other side. Default false.'),
});

const refuse = (doc: CadDocument, code: string, why: string, remediation: string, paths: readonly string[]): CommandResult =>
  codedRejection(doc, 'compute_view_factors', code, why, remediation, [], paths);

const REMEDIATION_SURFACE = 'Give each surface a unique name and 3 or more coplanar vertices with non-zero area.';

const scaled = (vertices: readonly Vec3[], factor: number): Vec3[] =>
  vertices.map((v): Vec3 => [v[0] * factor, v[1] * factor, v[2] * factor]);

/** `maxFacetSize` in metres (undefined when not given), or why it is refused. */
function facetSizeOf(
  size: Parameters<typeof toSi>[1] | undefined,
):
  | number
  | undefined
  | { readonly code: 'THM_UNITS_MISMATCH' | 'THM_SURFACE_INVALID'; readonly message: string; readonly remediation: string } {
  if (size === undefined) return undefined;
  const si = toSi('length', size);
  if (!si.ok)
    return {
      code: 'THM_UNITS_MISMATCH',
      message: `maxFacetSize: ${si.reason}`,
      remediation: 'Give maxFacetSize as { value, unit } with a length unit.',
    };
  if (!(si.value > 0))
    return { code: 'THM_SURFACE_INVALID', message: 'maxFacetSize must be > 0', remediation: 'Give a positive maxFacetSize.' };
  return si.value;
}

/** The facets of the blockers, or the index of the first one that cannot be triangulated. */
function facetsOfBlockers(
  blockers: readonly { readonly vertices: readonly Vec3[] }[],
  toMetres: number,
  maxFacets: number,
): Facet[] | number {
  const facets: Facet[] = [];
  for (const [index, blocker] of blockers.entries()) {
    const built = planarFacets(scaled(blocker.vertices, toMetres), false, undefined, maxFacets);
    if (built === undefined) return index;
    appendAll(facets, built.facets);
  }
  return facets;
}

/** Largest relative difference between A_i F_ij and A_j F_ji, with its finding above the tolerance. */
function reciprocityOf(exchange: readonly (readonly number[])[], names: readonly string[]): { maxError: number; findings: Finding[] } {
  let maxError = 0;
  const offenders: string[] = [];
  for (let i = 0; i < exchange.length; i += 1) {
    for (let j = i + 1; j < exchange.length; j += 1) {
      const forward = exchange[i]?.[j] ?? 0;
      const backward = exchange[j]?.[i] ?? 0;
      const scale = Math.max(Math.abs(forward), Math.abs(backward));
      if (scale === 0) continue;
      const error = Math.abs(forward - backward) / scale;
      maxError = Math.max(maxError, error);
      if (error > RECIPROCITY_WARNING) offenders.push(`${names[i]}/${names[j]}`);
    }
  }
  if (maxError <= RECIPROCITY_WARNING) return { maxError, findings: [] };
  return {
    maxError,
    findings: [
      {
        code: 'THM_VIEW_FACTOR_RECIPROCITY',
        severity: 'warning',
        message: `reciprocity error ${maxError.toPrecision(3)} > ${RECIPROCITY_WARNING} for ${offenders.join(', ')}`,
        remediation: 'refine maxFacetSize',
      },
    ],
  };
}

/** Whether every row sum of a closed enclosure is 1 within the tolerance. */
function closureOf(rowSums: readonly number[]): { readonly ok: boolean; readonly maxDeviation: number } {
  const maxDeviation = maxOf(rowSums.map((sum) => Math.abs(sum - 1)));
  return { ok: maxDeviation <= ROW_SUM_TOLERANCE, maxDeviation };
}

const rowSumFinding = (maxDeviation: number): Finding => ({
  code: 'THM_VIEW_FACTOR_ROWSUM',
  severity: 'warning',
  message: `closed enclosure but a row sum deviates from 1 by ${maxDeviation.toPrecision(3)}`,
  remediation: 'close the gaps between the surfaces, check vertex order (emitting side) or refine maxFacetSize',
});

const checkGivenSize = (
  scene: ObstructionScene,
  size: number | undefined,
  maxFacets: number,
  solved: Level | null,
): ObstructionCheck | null => (size === undefined ? null : checkFacetSize(scene, size, maxFacets, solved));

/** The warning of an obstructed run whose shadowing still depends on the facet size (`check` null: it could not be compared). */
function obstructionFindings(check: ObstructionCheck | null, names: readonly string[]): Finding[] {
  if (check?.resolved === true) return [];
  return [
    {
      code: 'THM_VIEW_FACTOR_OBSTRUCTION',
      severity: 'warning',
      message:
        check === null
          ? 'the facet size of the obstructed run could not be checked against another size'
          : `shadowing is not resolved: F ${names[check.from]} -> ${names[check.to]} is ${check.factors[0].toPrecision(3)} with ${check.facets[0]} facets and ${check.factors[1].toPrecision(3)} with ${check.facets[1]}`,
      remediation: 'give a smaller maxFacetSize until the factors no longer change',
    },
  ];
}

/**
 * @affects nothing — read-only; data { surfaces[], matrix[][], rowSums[], method, integration, facetCounts[], reciprocityMaxError, findings[], closedCavity?, obstruction, obstructionCheck?, geometryQueries? (engine provenance, obstruction only) }
 * @invariant F[I][J] = sum_i sum_j A_i F_ij / A_I over facets that face each other (centroid test); the diagonal of planar surfaces is 0; no document change
 * @invariant integration 'full' (default) is the reference; 'reciprocal' is only ever run when asked, by the TS reference and the native engine alike (same bits), and data.integration + the summary name it
 * @failure bad length unit / maxFacetSize -> THM_UNITS_MISMATCH; < 2 surfaces, duplicate names, non-planar or degenerate polygons -> THM_SURFACE_INVALID;
 *   more than the engine's facet limit (400 on TS; surfaces + blockers), or a failed native run above the TS limit -> THM_FACET_LIMIT (rejections, document unchanged); reciprocity error > 1e-3 -> warning THM_VIEW_FACTOR_RECIPROCITY;
 *   an obstructed run whose factors still move by > 2 % (and 0.002) between two facet sizes -> warning THM_VIEW_FACTOR_OBSTRUCTION
 */
export const computeViewFactors = defineCommand({
  name: 'compute_view_factors',
  annotations: { readOnly: true },
  description:
    'Diffuse (Lambertian) view factors between planar polygon surfaces for radiation enclosures. Each surface is triangulated, refined until ' +
    'every facet edge is <= maxFacetSize, and the factors are the contour integral F_ij = 1/(2 pi A_i) ∮∮ ln r dl_i·dl_j (8-point Gauss-Legendre, ' +
    'exact along touching / collinear edges); facets that do not face each other contribute 0. Vertex order sets the emitting side ' +
    '(counter-clockwise seen from it; flip reverses). Returns data { surfaces[{name, areaM2, facets, normal}], matrix[I][J] = F from surface I to ' +
    'J, rowSums, reciprocityMaxError (max |A_I F_IJ − A_J F_JI| / max), facetCounts, method, findings[] }. With obstruction=true a facet pair is ' +
    'skipped when the segment between centroids crosses another facet (of any surface or blockers); the facets are then refined until the factors settle ' +
    '(or compared with a second size when maxFacetSize is given): data.obstructionCheck, warning THM_VIEW_FACTOR_OBSTRUCTION when they do not. closed=true checks that every row sums to ' +
    '1 ± 1e-3. Warns THM_VIEW_FACTOR_RECIPROCITY above 1e-3 (refine maxFacetSize). Read-only; surfaces are given explicitly (entity faces are not read). ' +
    "integration='reciprocal' is a faster rule with slightly different numbers (see the parameter); data.integration and the summary record which rule ran. " +
    'Next: use the matrix for a radiation network, or compare with thermal_analytic_check view_factor.',
  params: z.object({
    lengthUnit: z.string().describe("Length unit of every vertex and of maxFacetSize, e.g. 'm' or 'mm'."),
    surfaces: z.array(polygon).min(2).max(64).describe('The radiating surfaces (at least 2), each a planar polygon.'),
    maxFacetSize: z
      .object({
        value: z.number().describe('Largest facet edge length.'),
        unit: z.string().describe('Length unit of the edge, e.g. "mm".'),
      })
      .optional()
      .describe(
        'Refinement target { value, unit }: triangles are split in four until their longest edge is <= this. Omit for no refinement (exact for fully visible planar pairs); with obstruction, omitted = refined automatically (at most 400 facets).',
      ),
    obstruction: z
      .boolean()
      .optional()
      .describe('Account for shadowing by other facets and blockers (ray test between facet centroids). Default false.'),
    blockers: z
      .array(
        z.object({
          vertices: z
            .array(vec3('Vertex [x, y, z] in lengthUnit.'))
            .min(3)
            .max(256)
            .describe('Planar polygon that blocks rays but does not radiate.'),
        }),
      )
      .max(16)
      .optional()
      .describe('Extra opaque polygons (at most 16) used only when obstruction is true.'),
    integration: z
      .enum(['full', 'reciprocal'])
      .optional()
      .describe(
        "How facet pairs are integrated. 'full' (default): every ordered pair by the adaptive contour rule, the reference numbers. " +
          "'reciprocal': one integral per unordered pair, used for both directions (A_i F_ij = A_j F_ji), and a single 8-point panel when the " +
          'facet centroids are at least 5 x (r_i + r_j) apart (r = largest centroid-to-corner distance): about 5x less CPU on large meshed ' +
          'cavities (2.5x with obstruction); on meshed enclosures matrix entries within 1e-12 relative of full, row sums within 2e-13 (measured 7e-14 and 2e-14 at 3 072 ' +
          'facets); tiny entries between small, distant surfaces agree only to about 1e-9 relative (rounding of the contour sum, both rules). ' +
          'Without obstruction F is then reciprocal by construction, so reciprocityMaxError is 0 and no longer checks the quadrature; ' +
          'obstruction is still tested in both directions.',
      ),
    closed: z
      .boolean()
      .optional()
      .describe('The surfaces form a closed enclosure: report whether every row sum is 1 within 1e-3. Default false.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const engine = resolveGeometryQueries(ctx?.geometryQueries);
    const maxFacets = engine.limits.maxViewFactorFacets;
    const factor = convertValue(1, params.lengthUnit, 'm');
    if (isUnitFailure(factor)) {
      return refuse(
        doc,
        'THM_UNITS_MISMATCH',
        `lengthUnit '${params.lengthUnit}': ${factor.message}`,
        "Use a length unit such as 'm' or 'mm'.",
        ['lengthUnit'],
      );
    }
    const given = facetSizeOf(params.maxFacetSize);
    if (typeof given === 'object') return refuse(doc, given.code, given.message, given.remediation, ['maxFacetSize']);
    let maxSize = given;
    const names = params.surfaces.map((s) => s.name);
    if (new Set(names).size !== names.length) {
      return refuse(doc, 'THM_SURFACE_INVALID', 'surface names must be unique', REMEDIATION_SURFACE, ['surfaces']);
    }
    const blockerFacets = facetsOfBlockers(params.obstruction === true ? (params.blockers ?? []) : [], factor.value, maxFacets);
    if (typeof blockerFacets === 'number')
      return refuse(doc, 'THM_SURFACE_INVALID', `blockers[${blockerFacets}] is degenerate`, REMEDIATION_SURFACE, [
        `blockers[${blockerFacets}]`,
      ]);
    const scene: ObstructionScene = {
      engine,
      surfaces: params.surfaces.map((surface) => ({ vertices: scaled(surface.vertices, factor.value), flip: surface.flip === true })),
      blockers: blockerFacets,
    };
    const shadowed = params.obstruction === true && canObstruct(scene);
    const settled = shadowed && maxSize === undefined ? settledFacetSize(scene, maxFacets) : null;
    maxSize ??= settled?.size;
    const prepared = [];
    for (const [index, surface] of params.surfaces.entries()) {
      const built = planarFacets(scaled(surface.vertices, factor.value), surface.flip === true, maxSize, maxFacets);
      if (built === undefined) {
        return refuse(
          doc,
          'THM_SURFACE_INVALID',
          `surfaces[${index}] '${surface.name}' is degenerate or cannot be triangulated`,
          REMEDIATION_SURFACE,
          [`surfaces[${index}]`],
        );
      }
      if (built.planarityError > PLANARITY_RELATIVE * Math.sqrt(built.area)) {
        return refuse(
          doc,
          'THM_SURFACE_INVALID',
          `surfaces[${index}] '${surface.name}' is not planar (off-plane ${built.planarityError.toPrecision(3)} m)`,
          REMEDIATION_SURFACE,
          [`surfaces[${index}]`],
        );
      }
      if (built.overBudget) {
        return refuse(
          doc,
          'THM_FACET_LIMIT',
          `surfaces[${index}] '${surface.name}' would exceed ${maxFacets} facets`,
          'Increase maxFacetSize or simplify the surfaces.',
          ['maxFacetSize'],
        );
      }
      prepared.push(built);
    }
    const facetCounts = prepared.map((p) => p.facets.length);
    const total = facetCounts.reduce((a, b) => a + b, 0);
    if (total > maxFacets) {
      return refuse(
        doc,
        'THM_FACET_LIMIT',
        `${total} facets exceed the limit of ${maxFacets}`,
        'Increase maxFacetSize or simplify the surfaces.',
        ['maxFacetSize'],
      );
    }

    if (total + blockerFacets.length > maxFacets) {
      return refuse(
        doc,
        'THM_FACET_LIMIT',
        `${total + blockerFacets.length} facets (surfaces + blockers) exceed the limit of ${maxFacets}`,
        'Increase maxFacetSize, drop blockers or simplify the surfaces.',
        ['maxFacetSize'],
      );
    }
    const count = prepared.length;
    const groups = prepared.map((p) => p.facets);
    const blockers = params.obstruction === true ? blockerFacets : null;
    const integration = params.integration ?? 'full';
    const native = engine.viewFactorExchange?.(groups, blockers, { integration }) ?? null;
    // a native engine that could not answer: its TS reference only runs within the TS cap (above it, hours of brute force)
    if (native === null && total + blockerFacets.length > TS_REFERENCE_FACETS)
      return refuse(
        doc,
        'THM_FACET_LIMIT',
        `the native view-factor run failed and ${total + blockerFacets.length} facets exceed the TypeScript limit of ${TS_REFERENCE_FACETS}`,
        'Retry (see the llull-compute warning; a binary that does not know integration: reciprocal must be rebuilt), or increase maxFacetSize to stay within the TypeScript limit.',
        ['maxFacetSize'],
      );
    const exchange = native ?? viewFactorExchangeReference(engine, groups, blockers, { integration });
    const areas = prepared.map((p) => p.area);
    const matrix = exchange.map((row, i) => row.map((value) => value / (areas[i] ?? 1)));
    const rowSums = matrix.map((row) => row.reduce((a, b) => a + b, 0));

    const reciprocity = reciprocityOf(exchange, names);
    const reciprocityMaxError = reciprocity.maxError;
    const findings: Finding[] = [...reciprocity.findings];
    const level = integration === 'reciprocal' ? { matrix, facets: total + blockerFacets.length } : null;
    const obstructionCheck = shadowed ? (settled?.check ?? checkGivenSize(scene, maxSize, maxFacets, level)) : null;
    if (shadowed) appendAll(findings, obstructionFindings(obstructionCheck, names));
    const closedCavity = params.closed === true ? closureOf(rowSums) : undefined;
    if (closedCavity?.ok === false) findings.push(rowSumFinding(closedCavity.maxDeviation));
    const data = {
      surfaces: prepared.map((p, i) => ({ name: names[i], areaM2: p.area, facets: p.facets.length, normal: p.normal })),
      matrix,
      rowSums,
      method: `contour-integral, 8-point Gauss-Legendre, adaptive along edges, closed-form antiderivative of ln r${integration === 'reciprocal' ? RECIPROCAL_METHOD : ''}`,
      integration,
      facetCounts,
      reciprocityMaxError,
      obstruction: params.obstruction === true,
      ...(params.obstruction === true ? { geometryQueries: engine.provenance } : {}),
      ...(obstructionCheck !== null ? { obstructionCheck } : {}),
      findings,
      ...(closedCavity !== undefined ? { closedCavity } : {}),
    };
    const warned = findings.length > 0 ? ` WARNING ${findings.map((f) => f.code).join(', ')}.` : '';
    return report(
      doc,
      `compute_view_factors: ${count} surfaces, ${total} facets; row sums ${rowSums.map((s) => s.toPrecision(5)).join(', ')}; reciprocity error ${reciprocityMaxError.toExponential(2)}${integration === 'reciprocal' ? '; integration reciprocal (one integral per facet pair)' : ''}.${warned}`,
      data,
    );
  },
});
