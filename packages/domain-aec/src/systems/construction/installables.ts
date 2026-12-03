/**
 * The installable objects of a document and their quantities (FR-S3P-42): what a construction crew installs, each with the quantities a package adds up.
 * Derived afresh from the document on every call (nothing is stored), from the same sources as the takeoff commands, so the quantities of a partition of
 * the objects add up to the document takeoff: pipe length and welds as piping_takeoff (cut lengths; butt, branch, socket and mitre welds), steel mass of
 * members as quantity_takeoff (kg), concrete volume as quantity_takeoff (net m3 of concrete slabs, walls, columns, beams and footings), cable length as the
 * routed length of electrical_takeoff, duct sheet area as hvac_takeoff.
 */

import type { CadDocument } from '@core/model/types';
import { toMetres } from '@core/model/units';
import type { BuildingElement } from '@aec/building/types';
import { getBuilding } from '../../building/model';
import { netConcreteVolumes } from '../../building/quantities/netConcrete';
import { memberMass } from '../../building/quantities/takeoffCompute';
import { scaleFor, slabNetArea, wallQuantities, columnSectionArea } from '../../building/quantities/takeoffBasics';
import { routeLength } from '../../industrial/piping/routeSupport';
import { distance } from '@lib/polygon';
import { getPiping } from '../../plant/piping/model';
import { isFailure } from '../../plant/piping/deriveTypes';
import { deriveRun } from '../../plant/piping/routeParts';
import { takeoffOf } from '../../plant/piping/takeoff';
import { sheetAreaM2 } from '../hvac/commands/takeoff';
import { getHvac } from '../hvac/model';
import { buildNetwork } from '../hvac/network/network';
import { getElectrical } from '../electrical/model';

export const QUANTITY_KEYS = ['pipeLengthM', 'welds', 'steelMassKg', 'concreteM3', 'cableLengthM', 'ductAreaM2'] as const;
export type QuantityKey = (typeof QUANTITY_KEYS)[number];
export type Quantities = Readonly<Record<QuantityKey, number>>;

export const ZERO_QUANTITIES: Quantities = { pipeLengthM: 0, welds: 0, steelMassKg: 0, concreteM3: 0, cableLengthM: 0, ductAreaM2: 0 };

export const addQuantities = (a: Quantities, b: Quantities): Quantities => ({
  pipeLengthM: a.pipeLengthM + b.pipeLengthM,
  welds: a.welds + b.welds,
  steelMassKg: a.steelMassKg + b.steelMassKg,
  concreteM3: a.concreteM3 + b.concreteM3,
  cableLengthM: a.cableLengthM + b.cableLengthM,
  ductAreaM2: a.ductAreaM2 + b.ductAreaM2,
});

/** Building categories a crew installs; doors, windows, rooms, grids, panels and connections are parts of other objects or not installed on their own. */
export const INSTALLABLE_CATEGORIES: ReadonlySet<string> = new Set([
  'member',
  'beam',
  'column',
  'slab',
  'wall',
  'curvedWall',
  'footing',
  'equipment',
  'pipe',
  'tray',
  'stair',
  'steelStair',
  'radialStair',
  'ladder',
  'railing',
  'grating',
  'plate',
  'pipeSupport',
]);

export type InstallableKind = 'pipeRun' | 'ductRun' | 'containmentRun' | 'cable' | (string & {});

export interface Installable {
  /** Building element id, run id (pipe, duct, containment) or cable id. */
  readonly id: string;
  readonly kind: InstallableKind;
  readonly label: string;
  readonly quantities: Quantities;
  /** The reason the quantities could not be derived (a run that no longer derives), else absent. */
  readonly stale?: string;
}

const quantity = (partial: Partial<Record<QuantityKey, number>>): Quantities => ({ ...ZERO_QUANTITIES, ...partial });
const isConcrete = (material: string): boolean => material.toLowerCase().includes('concrete');

function concreteOf(doc: CadDocument, element: BuildingElement, net: ReturnType<typeof netConcreteVolumes>): number {
  const scale = scaleFor(doc);
  const building = getBuilding(doc);
  switch (element.category) {
    case 'slab':
      return isConcrete(element.material) ? scale.volume(slabNetArea(element) * element.thickness) : 0;
    case 'wall':
    case 'curvedWall':
      return isConcrete(element.material) ? scale.volume(wallQuantities(building, element).volume) : 0;
    case 'column':
      return isConcrete(element.material) ? scale.volume(net.column.get(element.id) ?? columnSectionArea(element) * element.height) : 0;
    case 'beam':
      return isConcrete(element.material)
        ? scale.volume(net.beam.get(element.id) ?? distance(element.start, element.end) * element.width * element.depth)
        : 0;
    case 'footing':
      return isConcrete(element.material) ? scale.volume(element.width * element.length * element.thickness) : 0;
    default:
      return 0;
  }
}

function buildingInstallables(doc: CadDocument): Installable[] {
  const building = getBuilding(doc);
  const net = netConcreteVolumes(building);
  const found: Installable[] = [];
  for (const element of Object.values(building.elements)) {
    if (!INSTALLABLE_CATEGORIES.has(element.category)) continue;
    const label = element.mark === '' ? element.id : `${element.id} (${element.mark})`;
    const base = { id: element.id, kind: element.category, label };
    if (element.category === 'member') found.push({ ...base, quantities: quantity({ steelMassKg: memberMass(doc, element) }) });
    else if (element.category === 'pipe')
      found.push({ ...base, quantities: quantity({ pipeLengthM: toMetres(doc, routeLength(element.points)) }) });
    else found.push({ ...base, quantities: quantity({ concreteM3: concreteOf(doc, element, net) }) });
  }
  return found;
}

function pipeInstallables(doc: CadDocument): Installable[] {
  const piping = getPiping(doc);
  return piping.runOrder.flatMap((runId): Installable[] => {
    const run = piping.runs[runId];
    if (run === undefined) return [];
    const label = `${runId} (${piping.lines[run.lineId]?.lineNumber ?? run.lineId})`;
    const derivation = deriveRun(doc, run);
    if (isFailure(derivation))
      return [{ id: runId, kind: 'pipeRun', label, quantities: ZERO_QUANTITIES, stale: `${derivation.code}: ${derivation.message}` }];
    const takeoff = takeoffOf([{ runId, derivation }]);
    const count = (key: string): number => takeoff.counts[key] ?? 0;
    const welds = count('buttWelds') + count('branchWelds') + count('socketWelds') + count('mitreWelds');
    return [{ id: runId, kind: 'pipeRun', label, quantities: quantity({ pipeLengthM: takeoff.totalPipeMm / 1000, welds }) }];
  });
}

function hvacInstallables(doc: CadDocument): Installable[] {
  const hvac = getHvac(doc);
  const found: Installable[] = [];
  for (const systemId of hvac.systemOrder)
    for (const node of buildNetwork(hvac, systemId).nodes.values()) {
      const { run, geometry } = node;
      const area = run.section === 'auto' ? 0 : sheetAreaM2(run.section, geometry.lengthMm);
      found.push({
        id: run.id,
        kind: 'ductRun',
        label: `${run.id} (${hvac.systems[systemId]?.name ?? systemId})`,
        quantities: quantity({ ductAreaM2: area }),
        ...(run.section === 'auto' ? { stale: 'the run is not sized yet (auto section): its sheet area is not counted' } : {}),
      });
    }
  return found;
}

function electricalInstallables(doc: CadDocument): Installable[] {
  const electrical = getElectrical(doc);
  const runs = electrical.runOrder.map((id): Installable => ({ id, kind: 'containmentRun', label: id, quantities: ZERO_QUANTITIES }));
  const cables = electrical.cableOrder.flatMap((id): Installable[] => {
    const cable = electrical.cables[id];
    if (cable === undefined) return [];
    const path = electrical.paths[id];
    return [
      {
        id,
        kind: 'cable',
        label: `${id} (${cable.tag})`,
        quantities: quantity({ cableLengthM: (path?.routedLengthMm ?? 0) / 1000 }),
        ...(path === undefined ? { stale: 'the cable is not routed yet: its length is not counted' } : {}),
      },
    ];
  });
  return [...runs, ...cables];
}

/** Every installable object of `doc` by id, in a deterministic order (building elements, pipe runs, duct runs, containment runs, cables). */
export function installables(doc: CadDocument): Map<string, Installable> {
  const found = new Map<string, Installable>();
  for (const item of [...buildingInstallables(doc), ...pipeInstallables(doc), ...hvacInstallables(doc), ...electricalInstallables(doc)])
    if (!found.has(item.id)) found.set(item.id, item);
  return found;
}

/** Whether `id` names an installable object, without deriving any quantity. */
export function isInstallableId(doc: CadDocument, id: string): boolean {
  const building = getBuilding(doc);
  const element = Object.hasOwn(building.elements, id) ? building.elements[id] : undefined;
  if (element !== undefined) return INSTALLABLE_CATEGORIES.has(element.category);
  return (
    Object.hasOwn(getPiping(doc).runs, id) ||
    Object.hasOwn(getHvac(doc).runs, id) ||
    Object.hasOwn(getElectrical(doc).runs, id) ||
    Object.hasOwn(getElectrical(doc).cables, id)
  );
}
