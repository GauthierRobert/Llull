import type { CadDocument, Vec2, Vec3 } from '@core/model/types';
import type {
  EquipmentElement,
  FootingElement,
  PanelElement,
  PipeElement,
  CableTrayElement,
  BasePlateElement,
  MomentConnectionElement,
  SteelMemberElement,
  BuildingLevel,
  BuildingModel,
  MemberRole,
} from '@aec/building/types';
import { sweepFrame } from '../../shared/mesh';
import { panelFrame, trayOutline } from '../../industrial/evaluate';
import { connectionBoltsSeed, connectionPartSeed, plateBoltsSeed } from './ifcSeeds';
import { buildingConnectionSolids, plateLayout, type ConnectionSolid } from '../../industrial/connections/evaluateConnections';
import { type SteelProfile, findProfile } from '../../steel/profiles';
import { CARDINAL_CENTRE, memberCentreScaled } from '../../steel/cardinal';
import { footingFeet } from '../../industrial/foundations/footingGroup';
import {
  type Context,
  addPropertySet,
  circleProfile,
  direction,
  extrusion,
  framePlacement,
  ifcReal,
  ifcString,
  placement,
  placementAt,
  point2,
  point3,
  polygonProfile,
  scaledPolygonProfile,
  rectangleProfile,
  shape,
  taperedExtrusion,
} from './ifcStep';
import type { Exported } from './ifcElementExport';
import { dot3 } from '@lib/vec3';
import { vesselSolid } from './ifcVesselExport';
import { shapeOf } from '../../industrial/equipment/equipmentShape';
import type { ProductClass } from './ifcPlant';

/** IFC parametric profile definition of a catalogue section (dimensions in mm). */
export function steelProfileDef(context: Context, profile: SteelProfile): string {
  const position = context.writer.add(`IFCAXIS2PLACEMENT2D(${point2(context, [0, 0])},$)`);
  const name = ifcString(profile.name);
  const r = ifcReal;
  switch (profile.shape) {
    case 'I':
      return context.writer.add(
        `IFCISHAPEPROFILEDEF(.AREA.,${name},${position},${r(profile.b)},${r(profile.h)},${r(profile.tw)},${r(profile.tf)},$,$,$)`,
      );
    case 'U':
      return context.writer.add(
        `IFCUSHAPEPROFILEDEF(.AREA.,${name},${position},${r(profile.h)},${r(profile.b)},${r(profile.tw)},${r(profile.tf)},$,$,$)`,
      );
    case 'C':
      return context.writer.add(
        `IFCCSHAPEPROFILEDEF(.AREA.,${name},${position},${r(profile.h)},${r(profile.b)},${r(profile.tw)},${r(profile.lip)},$)`,
      );
    case 'L':
      return context.writer.add(`IFCLSHAPEPROFILEDEF(.AREA.,${name},${position},${r(profile.h)},${r(profile.b)},${r(profile.tw)},$,$,$)`);
    case 'SHS':
    case 'RHS':
      return context.writer.add(
        `IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,${name},${position},${r(profile.b)},${r(profile.h)},${r(profile.tw)},$,$)`,
      );
    case 'CHS':
      return context.writer.add(`IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,${name},${position},${r(profile.h / 2)},${r(profile.tw)})`);
    case 'FL':
      return context.writer.add(`IFCRECTANGLEPROFILEDEF(.AREA.,${name},${position},${r(profile.b)},${r(profile.h)})`);
    case 'RD':
      return context.writer.add(`IFCCIRCLEPROFILEDEF(.AREA.,${name},${position},${r(profile.h / 2)})`);
  }
}

// prettier-ignore
const MEMBER_CLASS: Readonly<Record<MemberRole, { entity: string; type: string }>> = {
  column: { entity: 'IFCCOLUMN', type: '.COLUMN.' }, rafter: { entity: 'IFCBEAM', type: '.BEAM.' },
  beam: { entity: 'IFCBEAM', type: '.BEAM.' }, crane: { entity: 'IFCBEAM', type: '.BEAM.' },
  brace: { entity: 'IFCMEMBER', type: '.BRACE.' }, purlin: { entity: 'IFCMEMBER', type: '.PURLIN.' },
  rail: { entity: 'IFCMEMBER', type: '.MEMBER.' }, bracket: { entity: 'IFCMEMBER', type: '.MEMBER.' },
};

/** One extruded-area solid per non-degenerate segment of a polyline, the profile swept along it. */
export function sweptSolids(context: Context, profileRef: string, points: ReadonlyArray<Vec3>): string[] {
  const solids: string[] = [];
  for (let index = 0; index + 1 < points.length; index++) {
    const start = points[index] as Vec3;
    const frame = sweepFrame(start, points[index + 1] as Vec3);
    if (!frame) continue;
    const axes = context.writer.add(
      `IFCAXIS2PLACEMENT3D(${point3(context, start[0], start[1], start[2])},${direction(context, frame.d)},${direction(context, frame.u)})`,
    );
    solids.push(context.writer.add(`IFCEXTRUDEDAREASOLID(${profileRef},${axes},${context.zAxis},${ifcReal(frame.length)})`));
  }
  return solids;
}

/** Plant data of an equipment or legacy pipe: the `Tag` attribute and, in IFC4X3_ADD2, the mapped product class of the equipment. */
export interface ProductPlant {
  readonly tag: string;
  readonly product: ProductClass | null;
  /** Body solids of a parametric plant equipment (placed in the frame of the product placement at the level): replace the footprint solid. */
  readonly body?: readonly string[];
  /** Extra `Pset_llullEquipment` properties (STEP records already written). */
  readonly properties?: readonly string[];
}

/** A pad footing: the pad and, per carried column foot, its plinth and grout bed as further swept solids of the same product. */
function exportFooting(context: Context, element: FootingElement, storeyPlacement: string): Exported {
  const { mm, writer } = context;
  const local = placementAt(context, storeyPlacement, element.location, mm(element.topOffset - element.thickness));
  const profile = rectangleProfile(context, [0, 0], mm(element.width), mm(element.length));
  const solids = [extrusion(context, profile, mm(element.thickness))];
  const { plinth, grout } = element;
  if (plinth !== undefined) {
    const plan = rectangleProfile(context, [0, 0], mm(plinth.width), mm(plinth.length));
    for (const foot of footingFeet(element)) {
      const [dx, dy] = [mm(foot[0] - element.location[0]), mm(foot[1] - element.location[1])];
      if (plinth.height > 0) solids.push(extrusion(context, plan, mm(plinth.height), dx, dy, mm(element.thickness)));
      if (grout !== undefined && grout > 0) solids.push(extrusion(context, plan, mm(grout), dx, dy, mm(element.thickness + plinth.height)));
    }
  }
  const ref = writer.add(
    `IFCFOOTING('${context.guid(element.id)}',$,${ifcString(element.mark)},$,$,${local},${shape(context, solids)},${ifcString(element.id)},.PAD_FOOTING.)`,
  );
  return { ref, material: element.material };
}

export function exportIndustrial(
  context: Context,
  element: SteelMemberElement | FootingElement | PanelElement | EquipmentElement | PipeElement | CableTrayElement,
  storeyPlacement: string,
  plant?: ProductPlant,
  strut = false,
): Exported | null {
  const { mm, writer } = context;
  const guid = context.guid(element.id);
  const mm3 = ([x, y, z]: Vec3): Vec3 => [mm(x), mm(y), mm(z)];
  switch (element.category) {
    case 'member': {
      const profile = findProfile(element.profile);
      const centre = memberCentreScaled(1 / mm(1), element);
      const frame = sweepFrame(centre.start, centre.end, element.roll);
      if (!profile || !frame) return null;
      const local = framePlacement(context, storeyPlacement, mm3(centre.start), frame.d, frame.u);
      const mirrored = element.mirror === true;
      const section = (of: SteelProfile): string => {
        const parent = steelProfileDef(context, of);
        return mirrored ? context.writer.add(`IFCMIRROREDPROFILEDEF(.AREA.,$,${parent},*,$)`) : parent;
      };
      const solid =
        profile.taper === undefined
          ? extrusion(context, section(profile), mm(frame.length))
          : taperedExtrusion(context, section(profile.taper.start), section(profile.taper.end), mm(frame.length));
      const { entity, type } = strut ? { entity: 'IFCMEMBER', type: '.STRUT.' } : MEMBER_CLASS[element.role];
      const ref = writer.add(
        `${entity}('${guid}',$,${ifcString(element.mark)},${ifcString(element.note ?? '')},${ifcString(profile.name)},${local},${shape(context, [solid])},${ifcString(element.id)},${type})`,
      );
      if (centre.offset || mirrored) {
        const text = (point: Vec3): string => ifcString(point.map((value) => String(Math.round(mm(value) * 1000) / 1000)).join(' '));
        addPropertySet(context, { id: `${element.id}:placement`, ref }, 'Pset_llullMemberPlacement', [
          `IFCPROPERTYSINGLEVALUE('CardinalPoint','Smart 3D cardinal point 1-15 of the section on the axis',IFCINTEGER(${element.cardinalPoint ?? CARDINAL_CENTRE}),$)`,
          `IFCPROPERTYSINGLEVALUE('Mirror','Section reflected about its vertical axis',IFCBOOLEAN(${mirrored ? '.T.' : '.F.'}),$)`,
          `IFCPROPERTYSINGLEVALUE('AxisStartMm','Cardinal-point axis start, storey coordinates, mm',IFCTEXT(${text(element.start)}),$)`,
          `IFCPROPERTYSINGLEVALUE('AxisEndMm','Cardinal-point axis end, storey coordinates, mm',IFCTEXT(${text(element.end)}),$)`,
        ]);
      }
      return { ref, material: element.material };
    }
    case 'footing':
      return exportFooting(context, element, storeyPlacement);
    case 'panel': {
      const frame = panelFrame(element.corners.map(mm3));
      if (!frame) return null;
      const outline = element.corners.map(mm3).map((corner): Vec2 => {
        const offset: Vec3 = [corner[0] - frame.origin[0], corner[1] - frame.origin[1], corner[2] - frame.origin[2]];
        return [dot3(offset, frame.e1), dot3(offset, frame.e2)];
      });
      const local = framePlacement(context, storeyPlacement, frame.origin, frame.normal, frame.e1);
      const solid = extrusion(context, polygonProfile(context, outline), mm(element.thickness));
      const ref = writer.add(
        `IFCCOVERING('${guid}',$,${ifcString(element.mark)},$,$,${local},${shape(context, [solid])},${ifcString(element.id)},${element.role === 'roof' ? '.ROOFING.' : '.CLADDING.'})`,
      );
      return { ref, material: element.material };
    }
    case 'equipment': {
      const [length, width, height] = element.size;
      const equipmentShape = shapeOf(element);
      const local = placementAt(
        context,
        storeyPlacement,
        element.location,
        equipmentShape === 'horizontal_vessel' && plant?.body === undefined ? mm(width) / 2 : 0,
        element.angle,
      );
      const solids = plant?.body ?? [
        vesselSolid(context, element) ?? extrusion(context, rectangleProfile(context, [0, 0], mm(length), mm(width)), mm(height)),
      ];
      const tag = ifcString(plant?.tag ?? element.id);
      const product = plant?.product;
      const ref = writer.add(
        product
          ? `${product.entity}('${guid}',$,${ifcString(product.name)},${ifcString(product.description)},${product.objectType === null ? '$' : ifcString(product.objectType)},${local},${shape(context, solids)},${tag},.${product.predefined}.)`
          : `IFCBUILDINGELEMENTPROXY('${guid}',$,${ifcString(element.mark)},$,${ifcString(element.name)},${local},${shape(context, solids)},${tag},.ELEMENT.)`,
      );
      addPropertySet(context, { id: element.id, ref }, 'Pset_llullEquipment', [
        `IFCPROPERTYSINGLEVALUE('OperatingWeight','Operating weight in kg',IFCMASSMEASURE(${ifcReal(element.weight)}),$)`,
        `IFCPROPERTYSINGLEVALUE('Shape','box, vertical_vessel or horizontal_vessel',IFCLABEL(${ifcString(equipmentShape)}),$)`,
        `IFCPROPERTYSINGLEVALUE('MaintenanceClearance','Free space around the footprint, mm',IFCLENGTHMEASURE(${ifcReal(mm(element.clearance))}),$)`,
        ...(plant?.properties ?? []),
      ]);
      return { ref, material: null };
    }
    case 'pipe': {
      const local = placement(context, storeyPlacement, 0, 0, 0);
      const circle = circleProfile(context, mm(element.diameter) / 2);
      const solids = sweptSolids(context, circle, element.points.map(mm3));
      if (solids.length === 0) return null;
      const description = [element.line, element.service].filter(Boolean).join(' ');
      const ref = writer.add(
        `IFCPIPESEGMENT('${guid}',$,${ifcString(element.mark)},${ifcString(description)},$,${local},${shape(context, solids)},${ifcString(plant?.tag ?? element.id)},.RIGIDSEGMENT.)`,
      );
      return { ref, material: element.material };
    }
    case 'tray': {
      const local = placement(context, storeyPlacement, 0, 0, 0);
      const profile = polygonProfile(context, trayOutline(mm(element.width), mm(element.height), 2));
      const solids = sweptSolids(context, profile, element.points.map(mm3));
      if (solids.length === 0) return null;
      const ref = writer.add(
        `IFCCABLECARRIERSEGMENT('${guid}',$,${ifcString(element.mark)},${ifcString(element.system)},$,${local},${shape(context, solids)},${ifcString(element.id)},.CABLETRAYSEGMENT.)`,
      );
      return { ref, material: 'galvanized steel' };
    }
  }
}

/** A moment connection: end plate(s) (IfcPlate), haunch (IfcMember), bolt group (fastener). */
export function exportConnection(
  context: Context,
  units: Pick<CadDocument, 'units'>,
  connection: MomentConnectionElement,
  building: BuildingModel,
  level: BuildingLevel,
  storeyPlacement: string,
): Exported[] {
  const { mm, writer } = context;
  const solids = buildingConnectionSolids(units, building, connection);
  if (!solids) return [];
  const solidOf = (solid: ConnectionSolid): { placement: string; body: string } => ({
    placement: framePlacement(
      context,
      storeyPlacement,
      [mm(solid.origin[0]), mm(solid.origin[1]), mm(solid.origin[2] - level.elevation)],
      solid.along,
      solid.x,
    ),
    body: extrusion(context, scaledPolygonProfile(context, solid.outline), mm(solid.depth)),
  });
  const exported: Exported[] = [];
  for (const solid of solids.filter((candidate) => !candidate.part.startsWith('bolt'))) {
    const { placement: local, body } = solidOf(solid);
    const haunch = solid.part.startsWith('haunch');
    const ref = writer.add(
      haunch
        ? `IFCMEMBER('${context.guid(connectionPartSeed(connection.id, solid.part))}',$,${ifcString(`${connection.mark} haunch`)},$,'HAUNCH',${local},${shape(context, [body])},${ifcString(connection.id)},.USERDEFINED.)`
        : `IFCPLATE('${context.guid(connectionPartSeed(connection.id, solid.part))}',$,${ifcString(`${connection.mark} end plate`)},$,'END_PLATE',${local},${shape(context, [body])},${ifcString(connection.id)},.USERDEFINED.)`,
    );
    exported.push({ ref, material: connection.material });
  }
  // Bolts: one fastener product, each bolt its own extrusion in its own frame.
  const bolts = solids.filter((solid) => solid.part.startsWith('bolt'));
  if (bolts.length > 0) {
    const items = bolts.map((bolt) => {
      const axes = writer.add(
        `IFCAXIS2PLACEMENT3D(${point3(context, mm(bolt.origin[0]), mm(bolt.origin[1]), mm(bolt.origin[2] - level.elevation))},${direction(context, bolt.along)},${direction(context, bolt.x)})`,
      );
      const profile = scaledPolygonProfile(context, bolt.outline);
      return writer.add(`IFCEXTRUDEDAREASOLID(${profile},${axes},${context.zAxis},${ifcReal(mm(bolt.depth))})`);
    });
    const ref = writer.add(
      `IFCMECHANICALFASTENER('${context.guid(connectionBoltsSeed(connection.id))}',$,${ifcString(`${connection.mark} bolts`)},$,$,${placement(context, storeyPlacement, 0, 0, 0)},${shape(context, items)},$,${ifcReal(mm(connection.boltDiameter))},${ifcReal(mm(bolts[0]?.depth ?? 0))},.BOLT.)`,
    );
    exported.push({ ref, material: connection.material });
  }
  return exported;
}

/** A base plate (IfcPlate) and its anchor bolts (IfcMechanicalFastener). */
export function exportPlate(
  context: Context,
  units: Pick<CadDocument, 'units'>,
  plate: BasePlateElement,
  member: SteelMemberElement,
  level: BuildingLevel,
  storeyPlacement: string,
): Exported[] {
  const { mm, writer } = context;
  const layout = plateLayout(units, plate, member, level);
  if (!layout) return [];
  const [cx, cy, cz] = layout.center;
  const bottom = cz - level.elevation - plate.thickness / 2;
  const local = placement(context, storeyPlacement, mm(cx), mm(cy), mm(bottom), layout.angle);
  const body = extrusion(context, rectangleProfile(context, [0, 0], mm(plate.length), mm(plate.width)), mm(plate.thickness));
  const plateRef = writer.add(
    `IFCPLATE('${context.guid(plate.id)}',$,${ifcString(plate.mark)},$,'BASE_PLATE',${local},${shape(context, [body])},${ifcString(plate.id)},.USERDEFINED.)`,
  );
  const circle = circleProfile(context, mm(plate.boltDiameter) / 2);
  const boltLength = layout.boltBelow + plate.thickness + layout.boltAbove;
  const boltBottom = bottom - layout.boltBelow;
  const bolts = layout.bolts.map(([x, y]) => extrusion(context, circle, mm(boltLength), mm(x), mm(y), mm(boltBottom)));
  const fastenerRef = writer.add(
    `IFCMECHANICALFASTENER('${context.guid(plateBoltsSeed(plate.id))}',$,${ifcString(`${plate.mark} anchors`)},$,$,${placement(context, storeyPlacement, 0, 0, 0)},${shape(context, bolts)},$,${ifcReal(mm(plate.boltDiameter))},${ifcReal(mm(boltLength))},.ANCHORBOLT.)`,
  );
  return [
    { ref: plateRef, material: plate.material },
    { ref: fastenerRef, material: plate.material },
  ];
}
