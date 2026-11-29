/** DXF DIMENSION entities as llull dimensions: free (dissociated) dimensions at the file's definition points, styles mapped by name. */

import type { CadDocument, Entity, Vec3 } from '../../model/types';
import type { DimensionAnchor } from '../../model/dimensionRef';
import type { DimensionStyle, DimensionStyleSettings } from '../../model/dimensionStyle';
import { MAX_DIMENSION_AFFIX_LENGTH } from '../../model/dimensionStyle';
import type { DxfDimensionShape } from '../../lib/dxfDimensionRead';
import type { DxfDimStyle } from '../../lib/dxfDimensionRead';
import { nextId } from '../../lib/id';
import { DEFAULT_DIMENSION_OFFSET } from '../../geometry/dimensionAnnotation';
import { MAX_DISPLAY_PRECISION } from '../limits';
import { newEntity } from '../entity/newEntity';

const TWO_PI = Math.PI * 2;
const EPSILON = 1e-9;

const sub = (a: Vec3, b: Vec3): [number, number] => [a[0] - b[0], a[1] - b[1]];
const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const point = (at: Vec3): DimensionAnchor => ({ shape: 'point', at });
const segment = (from: Vec3, to: Vec3): DimensionAnchor => ({ shape: 'segment', from, to });

/** Intersection of the infinite lines (a, b) and (c, d), or null when parallel. */
function intersection(a: Vec3, b: Vec3, c: Vec3, d: Vec3): Vec3 | null {
  const [r, s] = [sub(b, a), sub(d, c)];
  const cross = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(cross) <= EPSILON * Math.hypot(r[0], r[1]) * Math.hypot(s[0], s[1])) return null;
  const q = sub(c, a);
  const t = (q[0] * s[1] - q[1] * s[0]) / cross;
  return [a[0] + t * r[0], a[1] + t * r[1], a[2]];
}

/** Anchors and offset of the dimension in llull terms (`offset` = distance of the dimension line / arc radius / leader angle). */
function geometryOf(shape: DxfDimensionShape): { anchors: DimensionAnchor[]; offset: number } | null {
  const { points, through } = shape;
  const [p0, p1, p2, p3] = points;
  if (p0 === undefined || p1 === undefined) return null;
  switch (shape.dimensionKind) {
    case 'linear': {
      if (through === null) return null;
      const offset = shape.vertical ? through[0] - Math.max(p0[0], p1[0]) : through[1] - Math.max(p0[1], p1[1]);
      return { anchors: [point(p0), point(p1)], offset };
    }
    case 'aligned': {
      if (through === null) return null;
      const [dx, dy] = sub(p1, p0);
      const length = Math.hypot(dx, dy);
      const [tx, ty] = sub(through, p0);
      return { anchors: [point(p0), point(p1)], offset: (tx * -dy + ty * dx) / length };
    }
    case 'radial':
    case 'diameter': {
      const diameter = shape.dimensionKind === 'diameter';
      const center: Vec3 = diameter ? [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2] : p0;
      const [dx, dy] = sub(p1, center);
      const angle = (Math.atan2(dy, dx) + TWO_PI) % TWO_PI;
      return { anchors: [{ shape: 'circle', center, radius: Math.hypot(dx, dy) }], offset: angle > 0 ? angle : EPSILON };
    }
    case 'angular': {
      if (through === null) return null;
      const lines = p3 !== undefined && p2 !== undefined;
      const vertex = lines ? intersection(p0, p1, p2, p3) : p0;
      if (vertex === null) return null;
      const radius = distance(through, vertex);
      const anchors = lines ? [segment(p0, p1), segment(p2, p3)] : [point(p0), point(p1), ...(p2 === undefined ? [] : [point(p2)])];
      return { anchors, offset: radius === DEFAULT_DIMENSION_OFFSET ? radius + EPSILON : radius };
    }
  }
}

/** The dimension entity of a DXF dimension (positions already in document units); null when it does not make a valid llull dimension. */
export function dimensionEntity(shape: DxfDimensionShape, layerId: string, color: string): Entity | null {
  const geometry = geometryOf(shape);
  if (geometry === null || !Number.isFinite(geometry.offset)) return null;
  if (geometry.anchors.some((anchor) => anchor.shape === 'circle' && !(anchor.radius > 0))) return null;
  return newEntity(
    'dimension',
    nextId('dimension'),
    {
      dimensionKind: shape.dimensionKind,
      entityIds: [],
      anchors: geometry.anchors,
      offset: geometry.offset,
      ...(shape.text === null ? {} : { label: shape.text }),
    },
    [0, 0, 0],
    color,
    { layerId },
  );
}

/** DIMSTYLE records turned into styles by one import at most (a file can list any number of them). */
export const MAX_IMPORTED_DIMENSION_STYLES = 200;

/** Maps DXF DIMSTYLE names to llull dimension styles: an existing style of that name, else one created from the record (lengths in document units). */
export class DimensionStyleMapper {
  private readonly styles: Record<string, DimensionStyle>;
  private readonly byName = new Map<string, string>();
  private created = 0;

  constructor(
    doc: Pick<CadDocument, 'dimensionStyles'>,
    private readonly records: ReadonlyMap<string, DxfDimStyle>,
    private readonly factor: number,
  ) {
    this.styles = { ...doc.dimensionStyles };
    for (const style of Object.values(this.styles)) this.byName.set(style.name.toLowerCase(), style.id);
  }

  /** The document's styles plus the ones this import created. */
  get all(): Record<string, DimensionStyle> {
    return this.styles;
  }

  get createdCount(): number {
    return this.created;
  }

  /** Style id for DXF style `name`; undefined when the file has no such DIMSTYLE (or the import hit its cap) and the document no such style. */
  idFor(name: string): string | undefined {
    const wanted = name.toLowerCase();
    const known = this.byName.get(wanted);
    if (known !== undefined) return known;
    const record = this.records.get(wanted);
    if (record === undefined || this.created >= MAX_IMPORTED_DIMENSION_STYLES) return undefined;
    const style: DimensionStyle = { id: nextId('dimstyle'), name: record.name.slice(0, 200) || 'DXF', ...this.settings(record) };
    this.styles[style.id] = style;
    this.byName.set(wanted, style.id);
    this.created += 1;
    return style.id;
  }

  private settings(record: DxfDimStyle): DimensionStyleSettings {
    const length = (value: number | undefined): number | undefined => (value === undefined ? undefined : value * this.factor);
    const [textHeight, arrowSize] = [length(record.textHeight), length(record.arrowSize)];
    const [extensionGap, extensionBeyond] = [length(record.extensionGap), length(record.extensionBeyond)];
    const { decimals, angularDecimals } = record;
    const digits = (value: number | undefined): value is number => value !== undefined && value <= MAX_DISPLAY_PRECISION;
    return {
      ...(textHeight !== undefined && textHeight > 0 && Number.isFinite(textHeight) ? { textHeight } : {}),
      ...(arrowSize !== undefined && arrowSize > 0 && Number.isFinite(arrowSize) ? { arrowSize } : {}),
      arrowStyle: record.arrowStyle,
      ...(extensionGap !== undefined && Number.isFinite(extensionGap) ? { extensionGap } : {}),
      ...(extensionBeyond !== undefined && Number.isFinite(extensionBeyond) ? { extensionBeyond } : {}),
      ...(digits(decimals) ? { precision: decimals } : {}),
      ...(digits(angularDecimals) ? { angularPrecision: angularDecimals } : {}),
      ...(record.separator === ',' ? { decimalSeparator: ',' as const } : {}),
      ...(record.prefix !== '' && record.prefix.length <= MAX_DIMENSION_AFFIX_LENGTH ? { prefix: record.prefix } : {}),
      ...(record.suffix !== '' && record.suffix.length <= MAX_DIMENSION_AFFIX_LENGTH ? { suffix: record.suffix } : {}),
    };
  }
}
