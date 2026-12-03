import type { CadDocument } from '@core/model/types';
import type { BuildingElement } from '@aec/building/types';
import { distance, polygonArea } from '@lib/polygon';
import { distance3, hypot3 } from '@lib/vec3';
import { toMetres } from '@core/model/units';
import { elementsOf, getBuilding } from '../model';
import { findProfile } from '../../steel/profiles';
import { polygonNormal, boltSize } from '../../industrial/evaluate';
import { trayLength } from '../../industrial/piping/trays';
import { plateMass } from '../../industrial/connections/plates';
import { connectionMass, connectionWelds, isWeldRefusal } from '../../industrial/connections/connections';
import {
  TakeoffAccumulator,
  type TakeoffLine,
  columnSectionArea,
  footingRebarMass,
  scaleFor,
  slabNetArea,
  stairVolume,
  wallQuantities,
} from './takeoffBasics';
import { netConcreteVolumes } from './netConcrete';
import { routeLength } from '../../industrial/piping/routeSupport';
import { addAccessTakeoff } from '../../plant/structures/quantities/accessTakeoff';
import { addConnectionTakeoff } from '../../industrial/connections/assembly/takeoff';
import { addFireproofingTakeoff } from '../../plant/structures/fireproofing/takeoff';
import { addFoundationTakeoff } from '../../systems/foundations/takeoff';
import { addMaterialHandlingTakeoff } from '../../plant/materialHandling/takeoff';
import { getElectrical } from '../../systems/electrical/model';
import { addRegisteredTakeoff } from './takeoffSources';

/**
 * Bill of quantities grouped by category × material × unit. `net` (default) measures concrete columns and beams once where they
 * overlap: slab > column > beam (columns to the slab soffit, beams below the slab soffit and between column faces); `gross` is the
 * raw modelled prism volume.
 */
export function computeTakeoff(doc: CadDocument, measure: 'net' | 'gross' = 'net', withSources = true): TakeoffLine[] {
  const building = getBuilding(doc);
  const net = measure === 'net' ? netConcreteVolumes(building) : null;
  const scale = scaleFor(doc);
  const takeoff = new TakeoffAccumulator();
  const addWall = (material: string, rows: Parameters<TakeoffAccumulator['add']>[3]): void =>
    takeoff.add('wall', material, `Walls, ${material}`, rows);
  const lengthRow = (length: number): ['m', string, number] => ['m', 'length', scale.length(length)];
  const faceRows = (netArea: number, volume: number): Parameters<TakeoffAccumulator['add']>[3] => [
    ['m2', 'net face area', scale.area(netArea)],
    ['m3', 'volume', scale.volume(volume)],
  ];
  for (const wall of elementsOf(building, 'wall')) {
    const quantities = wallQuantities(building, wall);
    addWall(wall.material, [lengthRow(quantities.length)]);
    for (const layer of wall.layers ?? [{ material: wall.material, thickness: wall.thickness, function: 'structure' }]) {
      addWall(layer.material, faceRows(quantities.netArea, (quantities.volume * layer.thickness) / wall.thickness));
    }
  }
  for (const wall of elementsOf(building, 'curvedWall')) {
    const quantities = wallQuantities(building, wall);
    addWall(wall.material, [lengthRow(quantities.length), ...faceRows(quantities.netArea, quantities.volume)]);
  }
  for (const category of ['door', 'window'] as const) {
    for (const opening of elementsOf(building, category)) {
      const label = `${category === 'door' ? 'Doors' : 'Windows'}, ${opening.material}`;
      takeoff.add(category, opening.material, label, [
        ['ea', 'count', 1],
        ['m2', 'area', scale.area(opening.width * opening.height)],
      ]);
    }
  }
  for (const slab of elementsOf(building, 'slab')) {
    const area = slabNetArea(slab);
    const label = `Slabs (${slab.role}), ${slab.material}`;
    takeoff.add(
      'slab',
      slab.material,
      label,
      [
        ['m2', 'area', scale.area(area)],
        ['m3', 'volume', scale.volume(area * slab.thickness)],
      ],
      `slab-${slab.role}`,
    );
  }
  for (const column of elementsOf(building, 'column')) {
    takeoff.add('column', column.material, `Columns, ${column.material}`, [
      ['ea', 'count', 1],
      ['m3', 'volume', scale.volume(net?.column.get(column.id) ?? columnSectionArea(column) * column.height)],
    ]);
  }
  for (const beam of elementsOf(building, 'beam')) {
    const span = distance(beam.start, beam.end);
    takeoff.add('beam', beam.material, `Beams, ${beam.material}`, [
      ['m', 'length', scale.length(span)],
      ['m3', 'volume', scale.volume(net?.beam.get(beam.id) ?? span * beam.width * beam.depth)],
    ]);
  }
  for (const stair of elementsOf(building, 'stair')) {
    takeoff.add('stair', stair.material, `Stairs, ${stair.material}`, [
      ['ea', 'count', 1],
      ['m3', 'volume', scale.volume(stairVolume(stair))],
    ]);
  }
  for (const room of elementsOf(building, 'room')) {
    takeoff.add('room', 'floor', 'Rooms', [['m2', 'net floor area', scale.area(polygonArea(room.boundary))]]);
  }
  for (const member of elementsOf(building, 'member')) {
    const profile = findProfile(member.profile);
    if (!profile) continue;
    const metres = scale.length(memberLength(member));
    takeoff.add('member', profile.name, `Steel ${profile.name}`, [
      ['kg', 'mass', metres * profile.massPerMetre],
      ['m', 'length', metres],
    ]);
    takeoff.add('member', 'paint', 'Steel', [['m2', 'paint / coating surface', metres * profile.perimeter * 0.001]]);
  }
  for (const footing of elementsOf(building, 'footing')) {
    takeoff.add('footing', footing.material, `Pad footings, ${footing.material}`, [
      ['ea', 'count', 1],
      ['m3', 'volume', scale.volume(footing.width * footing.length * footing.thickness)],
    ]);
    const rebar = footingRebarMass(footing, scale);
    if (rebar > 0) takeoff.add('footing', 'rebar', 'Pad footing reinforcement B500', [['kg', 'mass (both ways, 10% laps)', rebar]]);
  }
  for (const panel of elementsOf(building, 'panel')) {
    takeoff.add(
      'panel',
      panel.material,
      `Cladding (${panel.role}), ${panel.material}`,
      [['m2', 'area', scale.area(panelArea(panel))]],
      `panel-${panel.role}`,
    );
  }
  for (const equipment of elementsOf(building, 'equipment')) {
    takeoff.add('equipment', equipment.name, `Equipment ${equipment.name}`, [['ea', 'count', 1]]);
  }
  for (const pipe of elementsOf(building, 'pipe')) {
    const size = `${pipe.service} Ø${pipe.diameter}`;
    takeoff.add('pipe', size, `Pipe ${size}`, [['m', 'length', scale.length(routeLength(pipe.points))]]);
  }
  const converted = getElectrical(doc).converted;
  for (const tray of elementsOf(building, 'tray')) {
    if (Object.hasOwn(converted, tray.id)) continue; // measured as its raceway run (`racewayCarrier` lines)
    const size = `${tray.system} ${tray.width}×${tray.height}`;
    takeoff.add('tray', size, `Cable tray ${size}`, [['m', 'length', scale.length(trayLength(tray))]]);
  }
  for (const plate of elementsOf(building, 'plate')) {
    const bolt = boltSize(doc, plate.boltDiameter);
    takeoff.add('plate', plate.material, `Base plates ${plate.material}`, [
      ['kg', 'mass', plateMass(doc, plate)],
      ['ea', 'count', 1],
    ]);
    takeoff.add('plate', `anchor ${bolt}`, `Anchor bolts ${bolt}`, [['ea', 'count', plate.boltCount]]);
  }
  for (const support of elementsOf(building, 'pipeSupport')) {
    takeoff.add('pipeSupport', support.type, `Pipe supports (${support.type})`, [['ea', 'count', 1]], 'pipe-support');
    if (support.type === 'hanger') {
      takeoff.add('pipeSupport', 'hanger-rod', 'Pipe hanger rods', [['m', 'length', scale.length(support.rodLength)]], 'pipe-support');
    }
  }
  for (const connection of elementsOf(building, 'connection')) {
    const bolt = boltSize(doc, connection.boltDiameter);
    takeoff.add('connection', connection.material, `Moment connections ${connection.material}`, [
      ['kg', 'plates and haunches', connectionMass(doc, building, connection)],
    ]);
    takeoff.add('connection', connection.kind, `Moment connections, ${connection.kind}`, [['ea', 'count', 1]]);
    takeoff.add('connection', `bolt ${bolt}`, `Bolts ${bolt} 8.8`, [['ea', 'count', 2 * connection.boltRows]]);
    const welds = connectionWelds(doc, building, connection);
    if (welds && isWeldRefusal(welds)) {
      takeoff.add('connection', `welds ${welds.refusal.code}`, `Fillet welds not quantified — ${welds.refusal.code}`, [
        ['ea', 'connections', 1],
      ]);
    } else if (welds) {
      takeoff.add('connection', 'weld', 'Fillet welds', [['m', 'length', welds.length / 1000]]);
      takeoff.add('connection', 'weld metal', 'Fillet welds', [['kg', 'weld metal', welds.metal]]);
    }
  }
  addAccessTakeoff(doc, building, takeoff);
  addFireproofingTakeoff(doc, takeoff);
  addConnectionTakeoff(doc, takeoff);
  addFoundationTakeoff(doc, takeoff);
  addMaterialHandlingTakeoff(doc, takeoff);
  if (withSources) addRegisteredTakeoff(doc, takeoff);
  return takeoff.result();
}

export function memberLength(member: Extract<BuildingElement, { category: 'member' }>): number {
  return distance3(member.end, member.start);
}

/** Steel mass of a member in kg. */
export function memberMass(doc: CadDocument, member: Extract<BuildingElement, { category: 'member' }>): number {
  const profile = findProfile(member.profile);
  return profile ? toMetres(doc, memberLength(member)) * profile.massPerMetre : 0;
}

/** True area of a planar 3D panel (half the Newell normal length). */
export function panelArea(panel: Extract<BuildingElement, { category: 'panel' }>): number {
  return hypot3(polygonNormal(panel.corners)) / 2;
}
