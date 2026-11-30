/** Drafting shapes as R2000 DXF entities (the mapping behind `export_dxf`). */

import type { Dxf2000Writer, DxfStyle } from '../../lib/dxf2000';
import { loopDepths } from '../../geometry/region';
import type { DxfHatchLoop } from '../../lib/dxfHatchPath';
import type { DraftItem, DraftShape } from './draftExport';
import { writeDimension } from './draftDxfDimension';
import { hatchEdges } from './dxfHatchEdges';
import { dxfLinetype, dxfLineweight, entityDxfStyle } from './dxfLineStyle';

type Spline = Extract<DraftShape, { kind: 'spline' }>;
type Region = Extract<DraftShape, { kind: 'region' }>;

/** Knots of the piecewise-Bézier degree-3 B-spline through `count` Bézier segments (interior knots of multiplicity 3, clamped ends). */
const bezierKnots = (count: number): number[] => [
  0,
  0,
  0,
  0,
  ...Array.from({ length: count - 1 }, (_, i) => [i + 1, i + 1, i + 1]).flat(),
  count,
  count,
  count,
  count,
];

function writeSpline(writer: Dxf2000Writer, style: DxfStyle, shape: Spline, z: number): void {
  const [first] = shape.beziers;
  if (first === undefined) return;
  const controls = [first[0], ...shape.beziers.flatMap(([, c1, c2, end]) => [c1, c2, end])];
  const points = shape.points.map(([x, y]): readonly [number, number, number] => [x, y, z]);
  writer.spline(style, bezierKnots(shape.beziers.length), controls, shape.closed, z, {
    tag: 'spline',
    ints: [shape.closed ? 1 : 0],
    points,
  });
}

/** The boundary loops of a region: an edge chain for a loop with exact curved segments, the outline polygon otherwise. */
function hatchLoops(shape: Region): DxfHatchLoop[] {
  const depths = loopDepths(shape.loops);
  return shape.loops.map((points, index): DxfHatchLoop => {
    const outer = depths[index] === 0;
    const chain = shape.curves?.[index];
    const edges = chain === undefined ? null : hatchEdges(chain);
    return edges === null ? { outer, points } : { outer, edges };
  });
}

/** Writes one item; an entity colour equal to its layer's (case-insensitive hex) is left by layer. */
export function writeDraftItem(writer: Dxf2000Writer, item: DraftItem, mmPerUnit: number): void {
  const layer = writer.declareLayer(item.layerName, {
    color: item.layerColor,
    visible: item.visible,
    locked: item.locked,
    ...(item.layerLinetype === null ? {} : { linetype: dxfLinetype(writer, item.layerLinetype, mmPerUnit) }),
    ...(item.layerLineweight === null ? {} : { lineweight: dxfLineweight(item.layerLineweight) }),
    ...(item.plot ? {} : { plot: false }),
  });
  const byLayer = item.layerColor !== null && item.layerColor.toLowerCase() === item.color.toLowerCase();
  const style: DxfStyle = {
    layer,
    color: byLayer ? null : item.color,
    ...entityDxfStyle(writer, item, { linetype: item.layerLinetype, linetypeScale: item.layerLinetypeScale }, mmPerUnit),
  };
  const { shape, z } = item;
  switch (shape.kind) {
    case 'line':
      return writer.line(style, shape.a, shape.b, z);
    case 'polyline':
      return writer.polyline(style, shape.points, shape.closed, z, shape.rectangle ? { tag: 'rectangle' } : undefined);
    case 'arc':
      return writer.arc(style, shape.center, shape.radius, shape.start, shape.end, z);
    case 'circle':
      return writer.circle(style, shape.center, shape.radius, z);
    case 'ellipse':
      return writer.ellipse(style, shape.center, shape.major, shape.ratio, z);
    case 'spline':
      return writeSpline(writer, style, shape, z);
    case 'point':
      return writer.point(style, shape.at, z);
    case 'text':
      if (/[\r\n]/.test(shape.content)) return writer.mtext(style, shape.at, shape.height, shape.content, shape.anchor, shape.rotation, z);
      return writer.text(style, shape.at, shape.height, shape.content, shape.anchor, shape.rotation, z);
    case 'region':
      if (shape.hatch !== null) {
        const { pattern, angle, spacing } = shape.hatch;
        const fill =
          pattern === 'solid' ? ({ kind: 'solid' } as const) : ({ kind: 'lines', angle, spacing, cross: pattern === 'cross' } as const);
        return writer.hatch(style, hatchLoops(shape), fill, z);
      }
      for (const loop of shape.loops) writer.polyline(style, loop, true, z, { tag: 'region', ints: [shape.ordinal] });
      return;
    case 'dimension': {
      const { definition } = shape;
      if (definition !== null) writeDimension(writer, style, { ...shape, definition }, z);
      return;
    }
  }
}
