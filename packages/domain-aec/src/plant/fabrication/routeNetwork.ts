/**
 * `PipingNetwork` of a routed line (plant 05 ISO §3, §5.2; the 02 RTE writer of §13.10 evolved into the 05 reader port): the derived parts of the runs of
 * a pipe line, in run order then route order, as PCF components. A SKEY is set from the part kind and end condition (05 `skey_catalogue.json`:
 * ELBW, ELSW, TEBW, FLWN, REBW; a valve is `V` + its pattern letter + the end, an instrument `IR` + the end); a component of a kind or end the table
 * does not cover has none and is listed in `missingSkey` (llull never invents a key).
 * A stub-in has no PCF component (the branch pipe is welded to the header) and is listed in `skipped`.
 */

import { exclusionNote } from '../piping/insulation';
import type { Vec3 } from '@core/model/vectors';
import type { PartPort, PipeLine, RoutedPart } from '@aec/plant/types';
import type { RunDerivation } from '../piping/deriveTypes';
import { mitrePolygon } from '../piping/mitreGeometry';
import type { IsoIssue, NetworkComponent, NetworkPoint, PcfComponentType, PipingNetwork } from './model';

export interface RouteRun {
  readonly runId: string;
  readonly derivation: RunDerivation;
}

export interface RouteLineInput {
  readonly line: PipeLine;
  /** The runs of the line in run order. */
  readonly runs: readonly RouteRun[];
  /** Project name for PROJECT-IDENTIFIER (absent = llull). */
  readonly project?: string | undefined;
}

export interface RouteNetwork {
  readonly network: PipingNetwork;
  /** Parts that have no PCF component (stub-ins, generic inline parts) with the reason. */
  readonly skipped: ReadonlyArray<{ readonly partId: string; readonly reason: string }>;
  /** Bolt sets (a BOLT record has no coordinates): joint centre, stud count and diameter, for the hand-off. */
  readonly bolts: ReadonlyArray<{
    readonly partId: string;
    readonly centre: Vec3 | null;
    readonly studs: number;
    readonly diameterMm: number | null;
  }>;
}

/** Two-character PCF end-connection code of an llull end type (wafer and lug ends are flanged-type ends). */
const endCode = (type: PartPort['endType']): string => (type === 'WAF' || type === 'LUG' ? 'FL' : type);

const portPoint = (port: PartPort): NetworkPoint => ({ xyz: port.position, boreMm: port.dn, endType: endCode(port.endType) });

const bore = (dn: number): string => String(Math.round(dn * 100) / 100);

/** ISOGEN valve family letter by catalogue pattern (VT gate, VG globe, VC check, VB ball, VY butterfly, VP plug) and the end condition of the PCF. */
const VALVE_FAMILY: Readonly<Record<string, string>> = {
  valveGate: 'T',
  valveGlobe: 'G',
  valveCheck: 'C',
  valveBall: 'B',
  valveButterfly: 'Y',
  valvePlug: 'P',
};
const SKEY_END: Readonly<Partial<Record<PartPort['endType'], string>>> = { FL: 'FL', WAF: 'FL', LUG: 'FL', BW: 'BW', SW: 'SW', SC: 'SC' };

/** The ISOGEN symbol key of a part, or undefined when its kind or end condition has none in the table. */
function skeyOf(part: RoutedPart): string | undefined {
  const end = part.ports[0]?.endType;
  const endKey = end === undefined ? undefined : SKEY_END[end];
  if (part.kind === 'valve') {
    const family = Object.hasOwn(VALVE_FAMILY, part.typeKey) ? VALVE_FAMILY[part.typeKey] : undefined;
    return family === undefined || endKey === undefined ? undefined : `V${family}${endKey}`;
  }
  if (part.kind === 'inline' && part.typeKey === 'instrument') return endKey === undefined ? undefined : `IR${endKey}`;
  if (part.kind === 'elbow' && part.typeKey.startsWith('elbow')) return end === 'BW' ? 'ELBW' : end === 'SW' ? 'ELSW' : undefined;
  if (part.kind === 'tee' && end === 'BW') return 'TEBW';
  if (part.kind === 'flange' && part.typeKey === 'flangeWeldNeck') return 'FLWN';
  if (part.kind === 'reducer' && part.typeKey === 'reducerEccentric' && end === 'BW') return 'REBW';
  return undefined;
}

/** Compass word of an axis-aligned spindle direction (Z up), undefined for any other direction. */
function spindle(direction: Vec3 | undefined): string | undefined {
  if (direction === undefined) return undefined;
  const words: ReadonlyArray<[Vec3, string]> = [
    [[0, 0, 1], 'UP'],
    [[0, 0, -1], 'DOWN'],
    [[0, 1, 0], 'NORTH'],
    [[0, -1, 0], 'SOUTH'],
    [[1, 0, 0], 'EAST'],
    [[-1, 0, 0], 'WEST'],
  ];
  return words.find(([axis]) => Math.hypot(direction[0] - axis[0], direction[1] - axis[1], direction[2] - axis[2]) < 1e-6)?.[1];
}

/** PCF type of a part, or the reason it has none. */
function typeOf(part: RoutedPart): PcfComponentType | { readonly skip: string } {
  switch (part.kind) {
    case 'pipe':
      return 'PIPE';
    case 'elbow':
      return part.typeKey === 'pipeBend' || part.typeKey === 'pipeMitre' ? 'BEND' : 'ELBOW';
    case 'tee':
      return 'TEE';
    case 'olet':
      return 'OLET';
    case 'reducer':
      return part.typeKey === 'reducerEccentric' ? 'REDUCER-ECCENTRIC' : 'REDUCER-CONCENTRIC';
    case 'flange':
      return part.typeKey === 'flangeBlind' ? 'FLANGE-BLIND' : 'FLANGE';
    case 'gasket':
      return 'GASKET';
    case 'boltSet':
      return 'BOLT';
    case 'valve':
      return 'VALVE';
    case 'cap':
      return 'CAP';
    case 'sleeve':
      return {
        skip: 'a penetration sleeve is not piping material: it encloses the pipe at a wall or deck, has no PCF component and is listed in piping_takeoff / the MTO only',
      };
    case 'stubIn':
      return { skip: 'a stub-in has no PCF component: the branch pipe is welded to the header' };
    case 'inline':
      if (part.typeKey === 'spectacleBlind' && part.ports.length === 1 && part.state !== 'open') return 'FLANGE-BLIND';
      if (part.typeKey === 'spectacleBlind')
        return {
          skip: `a spectacle blind (${part.state ?? 'closed'}${part.ports.length === 1 ? ', run end' : ', between flanges'}) has no PCF component: the keyword list (docs/plant/05 validation pcf_keywords.json) has no spectacle blind; only a closed run-end one is written, as FLANGE-BLIND; the part is left out, the flanges and gaskets around it are written`,
        };
      return part.typeKey === 'instrument' ? 'INSTRUMENT' : { skip: 'a generic inline part has no PCF component' };
  }
}

/** A mitred bend is made from the pipe row but is not the pipe: its item code carries the cuts, so the material list describes it apart from the pipe. */
const itemCode = (part: RoutedPart): string =>
  `${part.catalogueKey.replaceAll('/', '-')}${part.dims['mitreJoints'] === undefined ? '' : `-MITRE${part.dims['mitreJoints']}`}`;

/** The mitre note of a part's description: the cuts, radius, segment lengths and developed length, or nothing for a part that is not a mitred bend. */
function mitreText(part: RoutedPart): string {
  const { mitreJoints: joints, segmentEnd: end, segmentInterior: interior, developedLength: developed } = part.dims;
  if (joints === undefined || end === undefined || interior === undefined || developed === undefined || part.radius === undefined)
    return '';
  return `, mitred bend: ${joints} cut(s) (shop welds), R ${+part.radius.toFixed(3)} mm, segments ${end.toFixed(3)} / ${interior.toFixed(3)} mm, developed ${developed.toFixed(3)} mm`;
}

function description(part: RoutedPart): string {
  const size = part.dn2 === undefined ? `DN${bore(part.dn)}` : `DN${bore(part.dn)} x DN${bore(part.dn2)}`;
  const od = part.dims['outsideDiameter'];
  const wall = part.dims['wall'];
  const pipe = part.kind === 'pipe' && od !== undefined && wall !== undefined ? `, OD ${od} x ${wall} wall` : '';
  const mitre = mitreText(part);
  const studs =
    part.kind === 'boltSet' ? `, ${part.studs ?? part.dims['boltCount'] ?? '?'} x ${part.dims['boltDiameter'] ?? '?'} mm studs` : '';
  return `${part.typeKey} ${size}${pipe}${studs}${mitre} (llull catalogue row ${part.catalogueKey})`;
}

/**
 * A mitred bend as the straight pipe pieces it is made of (PCF PIPE records, item code of the mitre): the cuts are then ordinary shop-weld joints of the network, so weld_list
 * numbers them and the cut list, spool and isometric outputs carry them. Null for any other part.
 */
function mitreSegmentComponents(part: RoutedPart): NetworkComponent[] | null {
  const polygon = mitrePolygon(part);
  if (polygon === null) return null;
  return polygon.directions.map((_, j) => ({
    id: `${part.id}/seg-${j}`,
    type: 'PIPE' as const,
    ends: [
      { xyz: polygon.vertices[j] as Vec3, boreMm: part.dn, endType: 'BW' },
      { xyz: polygon.vertices[j + 1] as Vec3, boreMm: part.dn, endType: 'BW' },
    ],
    itemCode: itemCode(part),
    description: description(part),
    ...(part.unverified ? { unverified: true as const } : {}),
  }));
}

/** The geometry of one component: its end points, centre and branch as the PCF record of its type carries them. */
function geometry(part: RoutedPart, type: PcfComponentType): Pick<NetworkComponent, 'ends' | 'centre' | 'branch'> {
  const [first, second] = part.ports;
  switch (type) {
    case 'ELBOW':
    case 'BEND':
      return { ends: first && second ? [portPoint(first), portPoint(second)] : [], ...(part.centre ? { centre: part.centre } : {}) };
    case 'TEE': {
      const branch = part.ports[2];
      return {
        ends: first && second ? [portPoint(first), portPoint(second)] : [],
        ...(part.centre ? { centre: part.centre } : {}),
        ...(branch ? { branch: portPoint(branch) } : {}),
      };
    }
    case 'OLET': {
      const centre = part.centre ?? first?.position;
      return { ends: [], ...(centre ? { centre } : {}), ...(second ? { branch: portPoint(second) } : {}) };
    }
    case 'BOLT':
      return { ends: [] };
    default:
      return { ends: part.ports.slice(0, 2).map(portPoint) };
  }
}

/**
 * The network of one routed line.
 * @invariant components appear in run order, then route order; ids are the part ids; deterministic; the header PIPING-SPEC is the line spec, a component of a spec-break run
 *   carries its own PIPING-SPEC attribute
 */
export function routeNetwork(input: RouteLineInput): RouteNetwork {
  const { line } = input;
  const attributes: Record<string, string> = { 'PIPING-SPEC': line.spec };
  if (line.insulation) attributes['INSULATION-SPEC'] = `${line.insulation.code}${line.insulation.thicknessMm}`;
  if (line.tracing) attributes['TRACING-SPEC'] = line.tracing.type.toUpperCase();
  attributes['PROJECT-IDENTIFIER'] = (input.project ?? '').trim().replace(/\s+/g, '-') || 'llull';
  const components: NetworkComponent[] = [];
  const skipped: Array<{ partId: string; reason: string }> = [];
  const omitted: string[] = [];
  const bolts: Array<{ partId: string; centre: Vec3 | null; studs: number; diameterMm: number | null }> = [];
  for (const { derivation } of input.runs) {
    for (const part of derivation.parts) {
      const segments = mitreSegmentComponents(part);
      if (segments !== null) {
        for (const segment of segments) components.push(segment);
        continue;
      }
      const type = typeOf(part);
      const specBreak = derivation.spec.id !== line.spec;
      if (typeof type !== 'string') {
        skipped.push({ partId: part.id, reason: type.skip });
        if (part.typeKey === 'spectacleBlind') omitted.push(part.id);
        continue;
      }
      const skey = type === 'PIPE' || type === 'GASKET' || type === 'BOLT' ? undefined : skeyOf(part);
      const word = type === 'VALVE' ? spindle(part.stemDirection) : undefined;
      if (type === 'BOLT')
        bolts.push({
          partId: part.id,
          centre: part.centre ?? null,
          studs: part.studs ?? part.dims['boltCount'] ?? 0,
          diameterMm: part.dims['boltDiameter'] ?? null,
        });
      components.push({
        id: part.id,
        type,
        ...geometry(part, type),
        ...(skey === undefined ? {} : { skey }),
        itemCode: itemCode(part),
        description: description(part),
        ...(type === 'BOLT' ? { category: 'erection' as const } : {}),
        ...(part.unverified ? { unverified: true as const } : {}),
        ...(word === undefined && !specBreak
          ? {}
          : {
              extra: {
                ...(word === undefined ? {} : { 'SPINDLE-DIRECTION': word }),
                ...(specBreak ? { 'PIPING-SPEC': derivation.spec.id } : {}),
              },
            }),
      });
    }
  }
  return {
    network: {
      lineId: line.lineNumber,
      attributes,
      components,
      source: 'route',
      warnings: omittedWarnings(omitted),
      ...(exclusionNote(line.insulation) === null || line.insulation === undefined
        ? {}
        : { insulationNote: `${line.insulation.code} ${line.insulation.thicknessMm} mm; ${exclusionNote(line.insulation)}` }),
    },
    skipped,
    bolts,
  };
}

/** The bill of material and the spool weight are read from the PCF components, so a spectacle blind left out of the PCF is missing from them: say so. */
function omittedWarnings(ids: readonly string[]): IsoIssue[] {
  return ids.length === 0
    ? []
    : [
        {
          code: 'ISO_SPECTACLE_NOT_IN_PCF',
          severity: 'warning',
          message: `spectacle blind(s) ${ids.join(', ')} are not written to the PCF (no spectacle keyword): the bill of material, the spool weights and the take-off of the PCF omit them; the spool weight is a lower bound (piping_takeoff counts them)`,
          ids,
          paths: [],
          remediation:
            'Add the plate to the bill of material by hand, or read piping_takeoff (counts.spectacleBlind); the flanges and gaskets around it are in the PCF.',
        },
      ];
}
