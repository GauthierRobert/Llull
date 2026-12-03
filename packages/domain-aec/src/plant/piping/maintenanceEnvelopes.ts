/**
 * Maintenance and operational envelopes of piping parts (S3P-REF-06, FR-S3P-32 / FR-SVC-21), registered with the interference check through `systems/interference/aspectSources` (NOT with `check_clashes`).
 * Each envelope is an oriented box that must stay free of other objects; the first rule that applies gives it, a catalogue dimension of the part row always wins over the class rule:
 *
 * - valve `operatorAccess` (operational): the operator disc / cylinder grown laterally by `operatingClearanceMm` (row dim, else `DEFAULT_OPERATING_CLEARANCE_MM`) and that far above its top; needs the stem direction and `stemHeight`;
 * - valve `stemWithdrawal` (maintenance): from the operator top along the stem, `stemWithdrawalMm` (row dim) or, for a rising-stem class (`RISING_STEM_CLASSES`: gate, globe), the `stemHeight`; the operator radius wide;
 * - flange `boltRemoval` (maintenance): a disc of radius bolt circle / 2 + bolt diameter centred on the joint face, `boltRemovalClearanceMm` (row dim) or the stud length 2 x flange thickness + 2 x bolt diameter on each side of it;
 * - `maintenanceClearanceMm` (row dim) on a valve or an inline part (instrument): the part body grown by it on every side (`bodyClearance`, maintenance);
 * - removable spool `spoolRemoval` (maintenance): a pipe piece between two flanged joints, grown to the flange outside diameter all round, so it can be dropped out.
 * Nothing is guessed when the data is missing: no stem direction, no flange dims or no bolt circle gives no envelope. The class rules are named defaults for a reviewer to confirm against the vendor drawing.
 * @invariant pure; none in a non-mm document or for a run that does not derive; the owner is the run, the envelope is connected to what the run is connected to
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { RoutedPart } from '@aec/plant/types';
import { maxOf } from '@lib/arrayExtrema';
import { add3, len3, scale3, sub3 } from '@lib/vec3';
import type { AspectBody } from '../../systems/interference/aspectSources';
import { connectionsOf, pieceBox } from './clashBodies';
import { getPiping } from './model';
import { operatorBodies } from './operator';
import { deriveRun } from './routeParts';
import { supportsByRun } from './runSupports';

/** Free space around an operator for the hand, mm, when the row gives no `operatingClearanceMm` (named default). */
export const DEFAULT_OPERATING_CLEARANCE_MM = 300;
/** Valve classes (takeoff key prefixes) whose stem rises through the bonnet when the valve opens: withdrawal = stem height. */
export const RISING_STEM_CLASSES: readonly string[] = ['valveGate', 'valveGlobe'];

const positive = (value: number | undefined): value is number => value !== undefined && value > 0;

/** The catalogue row value when it is a positive length, else the class rule `rule`. */
const rowOrRule = (row: number | undefined, rule: number): number => (positive(row) ? row : rule);

const dimOf = (part: RoutedPart, key: string): number => rowOrRule(part.dims[key], 0);

/** Envelope of a cylinder from `from` along unit `axis` for `length` with `radius`. */
function cylinder(from: Vec3, axis: Vec3, length: number, radius: number): AspectBody['box'] | null {
  return pieceBox(from, add3(from, scale3(axis, length)), radius);
}

function valveEnvelopes(part: RoutedPart): Array<{ rule: string; aspect: AspectBody['aspect']; box: AspectBody['box'] | null }> {
  const { centre, stemDirection: axis, dims } = part;
  const [first, second] = part.ports;
  const out: Array<{ rule: string; aspect: AspectBody['aspect']; box: AspectBody['box'] | null }> = [];
  const body = positive(dims['maintenanceClearanceMm']) && first !== undefined && second !== undefined;
  if (body) {
    const box = pieceBox(
      first.position,
      second.position,
      Math.max(dimOf(part, 'bodyDiameter'), dimOf(part, 'outsideDiameter')) / 2 + (dims['maintenanceClearanceMm'] as number),
    );
    out.push({ rule: 'bodyClearance', aspect: 'maintenance', box });
  }
  const top = dims['stemHeight'];
  if (centre === undefined || axis === undefined || !(len3(axis) > 0) || !positive(top)) return out;
  const operator = operatorBodies(part);
  const radius = maxOf([0, ...operator.map((entry) => entry.radiusMm)]);
  const height = maxOf([0, ...operator.map((entry) => entry.lengthMm)]);
  const clearance = rowOrRule(dims['operatingClearanceMm'], DEFAULT_OPERATING_CLEARANCE_MM);
  if (radius > 0)
    out.push({
      rule: 'operatorAccess',
      aspect: 'operational',
      box: cylinder(add3(centre, scale3(axis, top - height)), axis, height + clearance, radius + clearance),
    });
  const rising = RISING_STEM_CLASSES.some((prefix) => part.typeKey.startsWith(prefix));
  const withdrawal = rowOrRule(dims['stemWithdrawalMm'], rising ? top : 0);
  if (radius > 0 && withdrawal > 0)
    out.push({ rule: 'stemWithdrawal', aspect: 'maintenance', box: cylinder(add3(centre, scale3(axis, top)), axis, withdrawal, radius) });
  return out;
}

function flangeEnvelope(part: RoutedPart): AspectBody['box'] | null {
  const face = part.ports.find((port) => port.endType === 'FL');
  const back = part.ports.find((port) => port.endType !== 'FL');
  const { boltCircle, boltDiameter, thickness } = part.dims;
  if (face === undefined || back === undefined || !positive(boltCircle) || !positive(boltDiameter) || !positive(thickness)) return null;
  const axis = sub3(back.position, face.position);
  const length = len3(axis);
  if (!(length > 0)) return null;
  const unit = scale3(axis, 1 / length);
  const stud = rowOrRule(part.dims['boltRemovalClearanceMm'], 2 * thickness + 2 * boltDiameter);
  return cylinder(add3(face.position, scale3(unit, -stud)), unit, 2 * stud, boltCircle / 2 + boltDiameter);
}

function spoolEnvelope(parts: readonly RoutedPart[], index: number): AspectBody['box'] | null {
  const part = parts[index] as RoutedPart;
  const [before, after] = [parts[index - 1], parts[index + 1]];
  const [first, second] = part.ports;
  const flange =
    before?.kind === 'flange' && after?.kind === 'flange' ? Math.max(dimOf(before, 'outsideDiameter'), dimOf(after, 'outsideDiameter')) : 0;
  return part.kind !== 'pipe' || first === undefined || second === undefined || !(flange > 0)
    ? null
    : pieceBox(first.position, second.position, flange / 2);
}

/** The aspect source of the piping plugin. */
export function pipingAspectBodies(doc: CadDocument): readonly AspectBody[] {
  const piping = getPiping(doc);
  if (doc.units !== 'mm' || piping.runOrder.length === 0) return [];
  const supports = supportsByRun(doc);
  const bodies: AspectBody[] = [];
  for (const runId of piping.runOrder) {
    const run = piping.runs[runId];
    const derived = run === undefined ? undefined : deriveRun(doc, run);
    if (run === undefined || derived === undefined || !derived.ok) continue;
    const connectedTo = connectionsOf(
      piping,
      run,
      (supports[runId] ?? []).map((support) => support.id),
    );
    const add = (id: string, aspect: AspectBody['aspect'], box: AspectBody['box'] | null): void => {
      if (box !== null) bodies.push({ id, ownerId: runId, aspect, box, connectedTo });
    };
    const parts = derived.parts.filter((part) => part.kind !== 'gasket' && part.kind !== 'boltSet');
    parts.forEach((part, index) => {
      if (part.kind === 'valve') for (const entry of valveEnvelopes(part)) add(`${part.id}/${entry.rule}`, entry.aspect, entry.box);
      else if (part.kind === 'flange') add(`${part.id}/boltRemoval`, 'maintenance', flangeEnvelope(part));
      else if (part.kind === 'inline' && positive(part.dims['maintenanceClearanceMm'])) {
        const [first, second] = part.ports;
        const half = Math.max(dimOf(part, 'bodyOd'), dimOf(part, 'outsideDiameter')) / 2 + (part.dims['maintenanceClearanceMm'] as number);
        add(
          `${part.id}/bodyClearance`,
          'maintenance',
          first === undefined || second === undefined ? null : pieceBox(first.position, second.position, half),
        );
      } else if (part.kind === 'pipe') add(`${part.id}/spoolRemoval`, 'maintenance', spoolEnvelope(parts, index));
    });
  }
  return bodies;
}
