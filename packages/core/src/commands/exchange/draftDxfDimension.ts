/** A dimension as a DXF DIMENSION entity: its type and definition points, and the anonymous block `*D<n>` with the evaluated drawing. */

import type { Dxf2000Writer, DxfStyle } from '../../lib/dxf2000';
import { type DxfDimensionSpec, type DxfDimensionType } from '../../lib/dxfDimension';
import { dxfText } from '../../lib/dxfWriter';
import { encodeTextLiterals } from '../../lib/dxfRecord';
import type { DimensionDefinition } from '../../geometry/dimensionDefinition';
import type { DraftDimension } from './draftDimension';

type DimensionShape = DraftDimension & { readonly definition: DimensionDefinition };

/** Strokes of the dimension (extension lines, dimension line) before its arrowheads: linear / aligned 3, radius / diameter 1, angular all. */
const strokeCount = (shape: DimensionShape): number => {
  switch (shape.definition.type) {
    case 'linear':
    case 'aligned':
      return 3;
    case 'radial':
    case 'diameter':
      return 1;
    case 'angular':
      return shape.segments.length;
  }
};

/** Arrowheads of the dimension: one at each end of a linear, aligned or diameter dimension line, one on a radius. */
const arrowCount = (definition: DimensionDefinition): number => {
  switch (definition.type) {
    case 'linear':
    case 'aligned':
    case 'diameter':
      return 2;
    case 'radial':
      return 1;
    case 'angular':
      return 0;
  }
};

/** DXF type, definition points and measurement of the dimension (angular: two lines, or three points). */
function dimensionSpec(shape: DimensionShape, styleName: string): DxfDimensionSpec {
  const { definition } = shape;
  const measurement = definition.type === 'angular' ? (shape.value * Math.PI) / 180 : shape.value;
  const base = { styleName, measurement, textAt: shape.textAt };
  const text = shape.override === null ? null : dxfText(encodeTextLiterals(shape.override));
  const make = (type: DxfDimensionType, points: DxfDimensionSpec['points'], angle?: number): DxfDimensionSpec => ({
    ...base,
    type,
    text,
    points,
    ...(angle === undefined ? {} : { angle }),
  });
  switch (definition.type) {
    case 'linear':
      return make(0, { p10: definition.lineEnd, p13: definition.origin1, p14: definition.origin2 }, definition.angle);
    case 'aligned':
      return make(1, { p10: definition.lineEnd, p13: definition.origin1, p14: definition.origin2 });
    case 'radial':
      return make(4, { p10: definition.center, p15: definition.rim });
    case 'diameter':
      return make(3, { p10: definition.far, p15: definition.rim });
    case 'angular':
      return definition.threePoint
        ? make(5, { p10: definition.arc, p13: definition.first, p14: definition.second, p15: definition.vertex })
        : make(2, { p10: definition.second, p13: definition.vertex, p14: definition.first, p15: definition.vertex, p16: definition.arc });
  }
}

/** Writes the block content: strokes as LINEs, closed arrowheads as filled SOLIDs, the text as a centred MTEXT. */
function drawBlock(writer: Dxf2000Writer, style: DxfStyle, shape: DimensionShape, z: number): void {
  const strokes = strokeCount(shape);
  for (const [a, b] of shape.segments.slice(0, strokes)) writer.line(style, a, b, z);
  const arrows = shape.segments.slice(strokes);
  const heads = arrowCount(shape.definition);
  const per = heads === 0 ? 0 : arrows.length / heads;
  if (shape.arrowStyle === 'closed' && per === 3) {
    for (let head = 0; head < heads; head++) {
      const [wing, other] = [arrows[head * per], arrows[head * per + 1]];
      if (wing !== undefined && other !== undefined) writer.solid(style, wing[0], wing[1], other[1], z);
    }
  } else for (const [a, b] of arrows) writer.line(style, a, b, z);
  writer.centredMtext(style, shape.textAt, shape.height, shape.text, z);
}

/** Writes a DIMENSION entity (model space) and its anonymous block. */
export function writeDimension(writer: Dxf2000Writer, style: DxfStyle, shape: DimensionShape, z: number): void {
  const styleName = writer.declareDimStyle(shape.styleKey, shape.styleName, shape.styleDef);
  writer.dimension(style, dimensionSpec(shape, styleName), z, () => drawBlock(writer, style, shape, z));
}
