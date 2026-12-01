/**
 * The answer of the native `register_bundle` as a command result (TECHNICAL_SPEC §13.15 / §13.16): one RegistrationRecord per non-gauge station,
 * the named quality gates, the per-edge and per-loop numbers, and the discovery report when the edges were found automatically.
 */

import type { CloudReference, RegistrationRecord } from '@aec/scan/types';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { Mat4 } from '@core/model/pointCloud';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { report } from '@core/commands/noop';
import { refuseScan } from './codes';
import { recordOf } from './registrationPhases';
import { fromM } from './model';

const COMMAND = 'compute_bundle_registration';
/** Named quality gate (AF-31): a station's bundle RMS above 2 x its point spacing marks its record unverified. */
const RMS_SPACING_FACTOR = 2;
/** An edge whose matched fraction falls below this is "not converged" (the ICP rule of compute_registration). */
const MIN_OVERLAP = 0.1;

export interface EdgeResult {
  readonly a: number;
  readonly b: number;
  readonly pairs: number;
  readonly overlap: number;
  readonly rmsBefore: number;
  readonly rmsAfter: number;
}

export interface CycleResult {
  readonly stations: readonly number[];
  readonly closingEdge: number;
  readonly rotationDegBefore: number;
  readonly translationMBefore: number;
  readonly closingRmsBefore: number;
  readonly closingRmsAfter: number;
}

export interface BundleGraph {
  readonly ids: readonly string[];
}

export interface BundleProvenance {
  readonly device: 'cpu' | 'gpu';
  readonly deterministic: boolean;
  readonly binary: string;
}

/** What the automatic discovery adds to the answer: its report (`data.discovery`), warnings and the summary clause. */
export interface DiscoveryNote {
  readonly data: Readonly<Record<string, unknown>>;
  /** Stations whose edges include a tie-broken (unproven) choice: their records are unverified. */
  readonly unverified: readonly number[];
  /** What the poses depend on besides the clouds: the RANSAC seed and the discovery thresholds (recorded in each record's provenance). */
  readonly seed: number;
  readonly thresholds: Readonly<Record<string, number>>;
  readonly warnings: readonly { code: string; message: string }[];
  readonly summary: string;
}

/** One record per non-gauge station, its numbers from the edges it sits on. */
function recordsOf(
  graph: BundleGraph,
  gauge: number,
  clouds: ReadonlyMap<string, CloudReference>,
  result: Readonly<Record<string, unknown>>,
  provenance: BundleProvenance,
  discovery: DiscoveryNote | null,
): { id: string; record: Omit<RegistrationRecord, 'id'>; exceeded: string | null }[] {
  const poses = result['poses'] as readonly Mat4[];
  const measured = result['edges'] as readonly EdgeResult[];
  const spacing = result['stationSpacing'] as readonly number[];
  const weakStations = result['weakStations'] as readonly number[];
  const fixedCloud = clouds.get(graph.ids[gauge] ?? '');
  return graph.ids.flatMap((id, station) => {
    const moving = clouds.get(id);
    const pose = poses[station];
    if (station === gauge || fixedCloud === undefined || moving === undefined || pose === undefined) return [];
    const incident = measured.filter((edge) => edge.a === station || edge.b === station);
    const rms = Math.sqrt(incident.reduce((sum, edge) => sum + edge.rmsAfter ** 2, 0) / incident.length);
    const overlap = minOf(incident.map((edge) => edge.overlap));
    const limit = RMS_SPACING_FACTOR * (spacing[station] ?? Number.POSITIVE_INFINITY);
    const weak = weakStations.includes(station);
    const reason =
      rms > limit
        ? 'bundle RMS above 2 x the raw point spacing'
        : weak
          ? 'weakly constrained (a planar-only link leaves a direction free)'
          : discovery?.unverified.includes(station) === true
            ? 'an automatically discovered edge was chosen by tie-break among equally inconsistent pairs (unresolved triangle)'
            : null;
    const record: Omit<RegistrationRecord, 'id'> = {
      fixed: fixedCloud.id,
      moving: id,
      method: 'bundle',
      transform: recordOf(fixedCloud, moving, pose),
      quality: {
        rms,
        overlap,
        iterations: result['iterations'] as number,
        converged: result['converged'] === true && overlap >= MIN_OVERLAP,
      },
      status: reason === null ? 'computed' : 'unverified',
      provenance: {
        method: 'bundle',
        algorithmVersion: `${provenance.binary || 'llull-compute'}/${discovery === null ? 'bundle-1' : 'bundle-auto-1'}`,
        ...(discovery === null ? {} : { seed: discovery.seed, thresholds: discovery.thresholds }),
        device: provenance.device,
        deterministic: provenance.deterministic,
      },
    };
    return [{ id, record, exceeded: reason === null ? null : `${id}: ${reason}` }];
  });
}

export const wellFormed = (result: Readonly<Record<string, unknown>>, stations: number): boolean =>
  Array.isArray(result['poses']) &&
  result['poses'].length === stations &&
  Array.isArray(result['edges']) &&
  Array.isArray(result['cycles']) &&
  Array.isArray(result['stationSpacing']) &&
  Array.isArray(result['weakStations']);

export function bundleReport(
  doc: CadDocument,
  graph: BundleGraph,
  gauge: number,
  clouds: ReadonlyMap<string, CloudReference>,
  ran: { result: Readonly<Record<string, unknown>>; provenance: BundleProvenance },
  discovery: DiscoveryNote | null,
): CommandResult {
  const { result } = ran;
  const stations = recordsOf(graph, gauge, clouds, result, ran.provenance, discovery);
  const measured = result['edges'] as readonly EdgeResult[];
  const cycles = result['cycles'] as readonly CycleResult[];
  const name = (station: number): string => graph.ids[station] ?? '';
  const exceeded = stations.flatMap((entry) => (entry.exceeded === null ? [] : [entry.exceeded]));
  const unconverged = stations.filter((entry) => entry.record.quality?.converged !== true).map((entry) => entry.id);
  const data = {
    records: stations.map((entry) => entry.record),
    fixed: name(gauge),
    stations: graph.ids,
    edges: measured.map((edge) => ({
      fixed: name(edge.a),
      moving: name(edge.b),
      pairs: edge.pairs,
      overlap: edge.overlap,
      rmsBefore: fromM(doc, edge.rmsBefore),
      rmsAfter: fromM(doc, edge.rmsAfter),
    })),
    cycles: cycles.map((cycle) => ({
      stations: cycle.stations.map(name),
      closingEdge: cycle.closingEdge,
      misclosureRotationDeg: cycle.rotationDegBefore,
      misclosureTranslation: fromM(doc, cycle.translationMBefore),
      closingEdgeRmsBefore: fromM(doc, cycle.closingRmsBefore),
      closingEdgeRmsAfter: fromM(doc, cycle.closingRmsAfter),
    })),
    rms: { before: fromM(doc, result['rmsBefore'] as number), after: fromM(doc, result['rmsAfter'] as number) },
    iterations: result['iterations'],
    converged: result['converged'],
    voxel: fromM(doc, result['voxel'] as number),
    unit: doc.units,
    warnings: [...exceeded.map((message) => ({ code: 'SCN_REGISTRATION_UNVERIFIED', message })), ...(discovery?.warnings ?? [])],
    ...(discovery === null ? {} : { discovery: discovery.data }),
  };
  if (unconverged.length > 0)
    return {
      ...refuseScan(
        doc,
        COMMAND,
        'SCN_REG_NOT_CONVERGED',
        `the bundle did not converge or an edge overlaps under ${MIN_OVERLAP * 100} % (stations ${unconverged.join(', ')})`,
        unconverged,
      ),
      data,
    };
  const worst = maxOf([0, ...cycles.map((cycle) => cycle.translationMBefore)]);
  return report(
    doc,
    `Bundle of ${graph.ids.length} stations over ${measured.length} edges${discovery === null ? '' : ` (${discovery.summary})`}, fixed ${name(gauge)}: RMS ${fromM(doc, result['rmsBefore'] as number).toPrecision(4)} -> ${fromM(doc, result['rmsAfter'] as number).toPrecision(4)} ${doc.units}` +
      `, ${cycles.length} loop(s)${cycles.length > 0 ? ` (supplied misclosure up to ${fromM(doc, worst).toPrecision(4)} ${doc.units})` : ''}, ${stations.length} record(s)` +
      `${exceeded.length > 0 ? ` (${exceeded.join('; ')})` : ''}. Apply each with apply_registration record=<data.records[i]>.`,
    data,
  );
}
