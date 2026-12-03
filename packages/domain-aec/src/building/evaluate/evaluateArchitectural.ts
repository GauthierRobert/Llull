/** Evaluators of the architectural building elements: wall, opening, slab, column, beam, stair, room and grid → document entities. */

import type {
  ArcEntity,
  BoxEntity,
  CadDocument,
  CircleEntity,
  CylinderEntity,
  Entity,
  ExtrusionEntity,
  LineEntity,
  PolylineEntity,
  TextEntity,
  Vec2,
  Vec3,
} from '@core/model/types';
import type {
  BeamElement,
  BuildingLevel,
  BuildingModel,
  ColumnElement,
  CurvedWallElement,
  GridElement,
  OpeningElement,
  RoomElement,
  SlabElement,
  StairElement,
  WallElement,
} from '@aec/building/types';
import { polygonCentroid, toCounterClockwise } from '@lib/polygon';
import { fromMm } from '@core/model/units';
import { planAreaM2 } from '../../shared/planArea';
import { prismMesh } from '../../shared/mesh';
import { add3, cross3, scale3 } from '@lib/vec3';
import { base, CATEGORY_LAYER, colorForMaterial, meshEntity, orientedBox } from './entities';
import { curvedBandBetween } from '../geometry/curvedWallGeometry';
import { gridBubbleCenters } from '../geometry/gridGeometry';
import { doorSwing, openingsOf, pointAlong, wallExtent, wallFrame, wallPieces } from '../geometry/wallGeometry';
import type { WallExtent } from '../geometry/wallExtent';
import { flightProfile, stairFlights, stairLanding, stairPoint } from '../geometry/stairGeometry';

export type EvaluationContext = { readonly doc: CadDocument; readonly building: BuildingModel };

/** A wall and the level it stands on. */
export type WallHost = { readonly wall: WallElement; readonly level: BuildingLevel };

/** Plan frame of the wall and the elevation of its base. */
function wallPlacement({ wall, level }: WallHost): { frame: ReturnType<typeof wallFrame>; baseZ: number } {
  return { frame: wallFrame(wall), baseZ: level.elevation + wall.baseOffset };
}

/** The body of a wall on an inclined sketch plane: the plane rectangle (length x slant height) extruded the thickness normal to the plane. */
function evaluateTiltedWall({ wall, level }: WallHost, color: string): Entity[] {
  const frame = wallFrame(wall);
  if (wall.tilt === undefined) return [];
  const radians = (wall.tilt * Math.PI) / 180;
  const left: Vec3 = [frame.normal[0], frame.normal[1], 0];
  const up: Vec3 = [left[0] * Math.sin(radians), left[1] * Math.sin(radians), Math.cos(radians)];
  const direction: Vec3 = [frame.direction[0], frame.direction[1], 0];
  const outward = cross3(direction, up);
  const origin: Vec3 = [wall.start[0], wall.start[1], level.elevation + wall.baseOffset];
  const mesh = prismMesh(
    [
      [0, 0],
      [frame.length, 0],
      [frame.length, wall.height],
      [0, wall.height],
    ],
    [],
    ([s, h], side) =>
      add3(add3(add3(origin, scale3(direction, s)), scale3(up, h)), scale3(outward, (side === 0 ? -1 : 1) * (wall.thickness / 2))),
  );
  return mesh === null ? [] : [meshEntity(wall, { part: 'body-0', label: `Wall ${wall.mark}` }, mesh, color)];
}

export function evaluateWall(context: EvaluationContext, host: WallHost): Entity[] {
  const { wall } = host;
  const { frame, baseZ } = wallPlacement(host);
  const color = colorForMaterial(wall.material, '#c9c4b8');
  if (wall.tilt !== undefined) return evaluateTiltedWall(host, color);
  const pieces = wallPieces(wall, openingsOf(context.building, wall.id), wallExtent(context.building, wall));
  return pieces.map((piece, index) => {
    const [x, y] = pointAlong(wall, frame, (piece.s0 + piece.s1) / 2);
    return orientedBox(
      wall,
      { part: `body-${index}`, label: `Wall ${wall.mark}` },
      [x, y, baseZ + (piece.z0 + piece.z1) / 2],
      frame.angle,
      [piece.s1 - piece.s0, wall.thickness, piece.z1 - piece.z0],
      color,
    );
  });
}

export function evaluateOpening(context: EvaluationContext, opening: OpeningElement, host: WallHost): Entity[] {
  const { wall, level } = host;
  const { frame, baseZ } = wallPlacement(host);
  const [cx, cy] = pointAlong(wall, frame, opening.offset);
  const centerZ = baseZ + opening.sillHeight + opening.height / 2;
  if (opening.category === 'window') {
    const glassThickness = Math.min(fromMm(context.doc, 24), wall.thickness / 2);
    return [
      orientedBox(
        opening,
        { part: 'glass', label: `Window ${opening.mark}` },
        [cx, cy, centerZ],
        frame.angle,
        [opening.width, glassThickness, opening.height],
        colorForMaterial(opening.material, '#8ec9e8'),
      ),
    ];
  }
  const leafThickness = Math.min(fromMm(context.doc, 40), wall.thickness);
  const planZ = level.elevation + fromMm(context.doc, 10);
  const { hinge, leafEnd, startAngle, endAngle } = doorSwing(wall, opening);
  const leaf: BoxEntity = orientedBox(
    opening,
    { part: 'leaf', label: `Door ${opening.mark}` },
    [cx, cy, centerZ],
    frame.angle,
    [opening.width, leafThickness, opening.height],
    colorForMaterial(opening.material, '#8b5a2b'),
  );
  const swingArc: ArcEntity = {
    ...base(opening, { part: 'swing', label: `Door ${opening.mark} swing` }, [0, 0, planZ], [0, 0, 0], '#8b5a2b'),
    kind: 'arc',
    center: hinge,
    radius: opening.width,
    startAngle,
    endAngle,
  };
  const swingLeaf: LineEntity = {
    ...base(opening, { part: 'swing-leaf', label: `Door ${opening.mark} leaf (plan)` }, [0, 0, planZ], [0, 0, 0], '#8b5a2b'),
    kind: 'line',
    start: hinge,
    end: leafEnd,
  };
  return [leaf, swingArc, swingLeaf];
}

export function evaluateSlab(slab: SlabElement, level: BuildingLevel): Entity[] {
  const bottom = level.elevation + slab.offset - slab.thickness;
  const stub = { part: 'body', label: `${slab.role === 'roof' ? 'Roof' : 'Slab'} ${slab.mark}` };
  const color = colorForMaterial(slab.material, '#b4b2aa');
  const openings = slab.openings ?? [];
  const mesh =
    openings.length > 0
      ? prismMesh(slab.boundary, openings, ([x, y], side) => [x, y, side === 1 ? bottom + slab.thickness : bottom])
      : null;
  if (mesh) return [meshEntity(slab, stub, mesh, color)];
  const extrusion: ExtrusionEntity = {
    ...base(slab, stub, [0, 0, bottom], [0, 0, 0], color),
    kind: 'extrusion',
    profile: toCounterClockwise(slab.boundary),
    depth: slab.thickness,
  };
  return [extrusion];
}

export function evaluateColumn(column: ColumnElement, level: BuildingLevel): Entity[] {
  const center: Vec3 = [column.location[0], column.location[1], level.elevation + column.height / 2];
  const stub = { part: 'body', label: `Column ${column.mark}` };
  const color = colorForMaterial(column.material, '#9a9a90');
  if (column.shape === 'circular') {
    const cylinder: CylinderEntity = {
      ...base(column, stub, center, [0, 0, 0], color),
      kind: 'cylinder',
      radius: column.width / 2,
      height: column.height,
    };
    return [cylinder];
  }
  return [orientedBox(column, stub, center, 0, [column.width, column.depth, column.height], color)];
}

export function evaluateBeam(beam: BeamElement, level: BuildingLevel): Entity[] {
  const frame = wallFrame(beam);
  const top = level.elevation + level.height + beam.topOffset;
  return [
    orientedBox(
      beam,
      { part: 'body', label: `Beam ${beam.mark}` },
      [(beam.start[0] + beam.end[0]) / 2, (beam.start[1] + beam.end[1]) / 2, top - beam.depth / 2],
      frame.angle,
      [frame.length, beam.width, beam.depth],
      colorForMaterial(beam.material, '#7d8a96'),
    ),
  ];
}

export function evaluateStair(stair: StairElement, level: BuildingLevel): Entity[] {
  const color = colorForMaterial(stair.material, '#b4b2aa');
  const flights = stairFlights(stair);
  const entities = flights.flatMap((flight, index): Entity[] => {
    const [cos, sin] = [Math.cos(stair.angle + flight.heading), Math.sin(stair.angle + flight.heading)];
    const [x0, y0] = stairPoint(stair, flight.origin[0], flight.origin[1]);
    const mesh = prismMesh(flightProfile(stair, flight), [], ([along, height], side) => {
      const across = side === 0 ? stair.width / 2 : -stair.width / 2;
      return [x0 + cos * along - sin * across, y0 + sin * along + cos * across, level.elevation + flight.baseZ + height];
    });
    const part = flights.length === 1 ? 'flight' : `flight-${index + 1}`;
    return mesh
      ? [meshEntity(stair, { part, label: `Stair ${stair.mark}${flights.length === 1 ? '' : ` flight ${index + 1}`}` }, mesh, color)]
      : [];
  });
  const landing = stairLanding(stair);
  if (!landing) return entities;
  const slab: ExtrusionEntity = {
    ...base(stair, { part: 'landing', label: `Stair ${stair.mark} landing` }, [0, 0, level.elevation + landing.zBottom], [0, 0, 0], color),
    kind: 'extrusion',
    profile: toCounterClockwise(landing.plan.map(([along, across]): Vec2 => stairPoint(stair, along, across))),
    depth: landing.zTop - landing.zBottom,
  };
  return [...entities, slab];
}

export function evaluateRoom(context: EvaluationContext, room: RoomElement, level: BuildingLevel): Entity[] {
  const planZ = level.elevation + fromMm(context.doc, 5);
  const color = CATEGORY_LAYER.room.color;
  const [cx, cy] = polygonCentroid(room.boundary);
  const textHeight = fromMm(context.doc, 250);
  const areaSquareMetres = planAreaM2(context.doc, room.boundary);
  const outline: PolylineEntity = {
    ...base(room, { part: 'outline', label: `Room ${room.mark} ${room.name}` }, [0, 0, planZ], [0, 0, 0], color),
    kind: 'polyline',
    points: room.boundary,
    closed: true,
  };
  const nameTag: TextEntity = {
    ...base(room, { part: 'tag-name', label: `Room ${room.mark} name` }, [cx, cy + textHeight * 0.8, planZ], [0, 0, 0], color),
    kind: 'text',
    content: `${room.name} ${room.mark}`,
    height: textHeight,
    anchor: 'center',
  };
  const areaTag: TextEntity = {
    ...base(room, { part: 'tag-area', label: `Room ${room.mark} area` }, [cx, cy - textHeight * 0.8, planZ], [0, 0, 0], color),
    kind: 'text',
    content: `${areaSquareMetres.toFixed(2)} m²`,
    height: textHeight * 0.8,
    anchor: 'center',
  };
  return [outline, nameTag, areaTag];
}

export function evaluateGrid(context: EvaluationContext, grid: GridElement): Entity[] {
  const color = CATEGORY_LAYER.grid.color;
  const bubbleRadius = fromMm(context.doc, 400);
  const [startCenter, endCenter] = gridBubbleCenters(grid, bubbleRadius);
  const axis: LineEntity = {
    ...base(grid, { part: 'axis', label: `Grid ${grid.mark}` }, [0, 0, 0], [0, 0, 0], color),
    kind: 'line',
    start: grid.start,
    end: grid.end,
  };
  const entities: Entity[] = [axis];
  for (const [part, center] of [
    ['start', startCenter],
    ['end', endCenter],
  ] as const) {
    const bubble: CircleEntity = {
      ...base(grid, { part: `bubble-${part}`, label: `Grid ${grid.mark} bubble` }, [0, 0, 0], [0, 0, 0], color),
      kind: 'circle',
      center,
      radius: bubbleRadius,
    };
    const label: TextEntity = {
      ...base(
        grid,
        { part: `label-${part}`, label: `Grid ${grid.mark} label` },
        [center[0], center[1] - bubbleRadius * 0.4, 0],
        [0, 0, 0],
        color,
      ),
      kind: 'text',
      content: grid.mark,
      height: bubbleRadius * 0.9,
      anchor: 'center',
    };
    entities.push(bubble, label);
  }
  return entities;
}

export function evaluateCurvedWall(
  wall: CurvedWallElement,
  level: BuildingLevel,
  openings: ReadonlyArray<OpeningElement>,
  extent: WallExtent,
): Entity[] {
  const bottom = level.elevation + wall.baseOffset;
  const color = colorForMaterial(wall.material, '#c9c4b8');
  const pieces = wallPieces(wall, openings, extent);
  return pieces.flatMap((piece, index): Entity[] => {
    const band = curvedBandBetween(wall, piece.s0, piece.s1);
    const mesh = band ? prismMesh(band, [], ([x, y], side) => [x, y, bottom + (side ? piece.z1 : piece.z0)]) : null;
    if (!mesh) return [];
    const part = pieces.length === 1 ? 'body' : `body-${index}`;
    return [meshEntity(wall, { part, label: `Wall ${wall.mark}` }, mesh, color)];
  });
}
