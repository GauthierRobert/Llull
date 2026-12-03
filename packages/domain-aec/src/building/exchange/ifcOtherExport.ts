import type { BuildingElement, BuildingLevel, SlabElement } from '@aec/building/types';
import { wallFrame } from '../geometry/wallGeometry';
import { exportStair } from './ifcStairExport';
import {
  type Context,
  extrusion,
  ifcReal,
  ifcString,
  placement,
  placementAt,
  circleProfile,
  scaledPolygonProfile,
  rectangleProfile,
  shape,
} from './ifcStep';
import type { Exported } from './ifcElementExport';
import { slabVoidSeed } from './ifcSeeds';

const SLAB_TYPE: Readonly<Record<SlabElement['role'], string>> = { floor: '.FLOOR.', roof: '.ROOF.', foundation: '.BASESLAB.' };

/** IfcMaterialLayerSet of a layered slab: layers stack upward from the placement (the underside), so the build-up (listed from the top face down) is written in reverse. */
function exportSlabLayers(context: Context, slab: SlabElement, slabRef: string): void {
  const { mm, writer } = context;
  const layers = [...(slab.layers ?? [])].reverse().map((layer) => {
    const material = writer.add(`IFCMATERIAL(${ifcString(layer.material)},$,$)`);
    return writer.add(
      `IFCMATERIALLAYER(${material},${ifcReal(mm(layer.thickness))},$,${ifcString(layer.material)},$,${ifcString(layer.function)},$)`,
    );
  });
  const set = writer.add(`IFCMATERIALLAYERSET((${layers.join(',')}),${ifcString(slab.slabType ?? `${slab.mark} build-up`)},$)`);
  const usage = writer.add(`IFCMATERIALLAYERSETUSAGE(${set},.AXIS3.,.POSITIVE.,0.,$)`);
  writer.add(`IFCRELASSOCIATESMATERIAL('${context.guid(`rel:layers:${slab.id}`)}',$,$,$,(${slabRef}),${usage})`);
}

export function exportOther(
  context: Context,
  element: Extract<BuildingElement, { category: 'slab' | 'column' | 'beam' | 'stair' | 'room' }>,
  level: BuildingLevel,
  storeyPlacement: string,
): Exported {
  const { mm, writer } = context;
  const guid = context.guid(element.id);
  switch (element.category) {
    case 'slab': {
      const local = placement(context, storeyPlacement, 0, 0, mm(element.offset - element.thickness));
      const profile = scaledPolygonProfile(context, element.boundary);
      const ref = writer.add(
        `IFCSLAB('${guid}',$,${ifcString(element.mark)},$,$,${local},${shape(context, [extrusion(context, profile, mm(element.thickness))])},${ifcString(element.id)},${SLAB_TYPE[element.role]})`,
      );
      (element.openings ?? []).forEach((opening, index) => {
        const voidProfile = scaledPolygonProfile(context, opening);
        const voidRef = writer.add(
          `IFCOPENINGELEMENT('${context.guid(slabVoidSeed(element.id, index))}',$,${ifcString(`${element.mark} opening ${index + 1}`)},$,$,${placement(context, local, 0, 0, 0)},${shape(context, [extrusion(context, voidProfile, mm(element.thickness) + 20, 0, 0, -10)])},$,.OPENING.)`,
        );
        writer.add(`IFCRELVOIDSELEMENT('${context.guid(`${element.id}:voids-${index}`)}',$,$,$,${ref},${voidRef})`);
      });
      if (element.layers !== undefined) exportSlabLayers(context, element, ref);
      return { ref, material: element.layers === undefined ? element.material : null };
    }
    case 'column': {
      const local = placementAt(context, storeyPlacement, element.location, 0);
      const profile =
        element.shape === 'circular'
          ? circleProfile(context, mm(element.width) / 2)
          : rectangleProfile(context, [0, 0], mm(element.width), mm(element.depth));
      const ref = writer.add(
        `IFCCOLUMN('${guid}',$,${ifcString(element.mark)},$,$,${local},${shape(context, [extrusion(context, profile, mm(element.height))])},${ifcString(element.id)},.COLUMN.)`,
      );
      return { ref, material: element.material };
    }
    case 'beam': {
      const frame = wallFrame(element);
      const top = level.height + element.topOffset;
      const local = placement(context, storeyPlacement, mm(element.start[0]), mm(element.start[1]), mm(top - element.depth), frame.angle);
      const profile = rectangleProfile(context, [mm(frame.length) / 2, 0], mm(frame.length), mm(element.width));
      const ref = writer.add(
        `IFCBEAM('${guid}',$,${ifcString(element.mark)},$,$,${local},${shape(context, [extrusion(context, profile, mm(element.depth))])},${ifcString(element.id)},.BEAM.)`,
      );
      return { ref, material: element.material };
    }
    case 'stair':
      return exportStair(
        context,
        element,
        placement(context, storeyPlacement, mm(element.start[0]), mm(element.start[1]), 0, element.angle),
      );
    case 'room': {
      const local = placement(context, storeyPlacement, 0, 0, 0);
      const profile = scaledPolygonProfile(context, element.boundary);
      const ref = writer.add(
        `IFCSPACE('${guid}',$,${ifcString(element.mark)},$,$,${local},${shape(context, [extrusion(context, profile, mm(level.height))])},${ifcString(element.name)},.ELEMENT.,.INTERNAL.,$)`,
      );
      return { ref, material: null };
    }
  }
}
