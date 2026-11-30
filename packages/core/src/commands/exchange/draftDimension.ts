/** A `dimension` entity evaluated for the drafting exports: its drawing, definition points, text and the style it is written with. */

import type { CadDocument, DimensionEntity, Vec2 } from '../../model/types';
import type { DimensionArrowStyle } from '../../model/dimensionStyle';
import {
  DEFAULT_ARROW_SIZE,
  DEFAULT_DIMENSION_OFFSET,
  dimensionDrawing,
  dimensionStyleOf,
  dimensionText,
} from '../../geometry/dimensionAnnotation';
import { type DimensionDefinition, dimensionDefinition } from '../../geometry/dimensionDefinition';
import { resolveDimensionTargets } from '../../geometry/dimensionRefs';
import type { DxfDimStyleDef } from '../../lib/dxfDimension';

/** Dimension text height, drawing units (the viewport's default; the same as `export_building_dxf`). */
const DIMENSION_TEXT_HEIGHT = 0.6;

/** The style name of a dimension that names none (or a missing one): renderer defaults. */
const UNSTYLED_NAME = 'Standard';

export interface DraftDimension {
  /** Null when the targets have a drawing but no DXF definition (coincident linear points): such a dimension is exported as lines + text. */
  readonly definition: DimensionDefinition | null;
  readonly segments: ReadonlyArray<readonly [Vec2, Vec2]>;
  readonly textAt: Vec2;
  readonly value: number;
  /** The text as llull draws it (label, value, tolerance). */
  readonly text: string;
  /** DXF group 1: set when AutoCAD's own formatting of the value would differ from `text` (label, tolerance, radius prefix, own precision). */
  readonly override: string | null;
  readonly height: number;
  readonly arrowStyle: DimensionArrowStyle;
  readonly arrowSize: number;
  readonly dimensionKind: DimensionEntity['dimensionKind'];
  /** The llull style id ('' = none), its name and the DIMSTYLE fields it becomes. */
  readonly styleKey: string;
  readonly styleName: string;
  readonly styleDef: DxfDimStyleDef;
}

/** The text AutoCAD would not reproduce from the style alone, as DXF group 1 (`<>` = the measurement); null when the style is enough. */
function textOverride(dimension: DimensionEntity, text: string, decimals: number): string | null {
  if (dimension.label !== undefined && dimension.label !== '') return dimension.label;
  if (dimension.dimensionKind === 'radial' || (dimension.precision !== undefined && dimension.precision !== decimals)) return text;
  return dimension.tolerance ? `<> ${dimension.tolerance}` : null;
}

/**
 * The evaluated dimension: targets from its references (anchors when broken), drawing, definition points, text and style.
 * @failure references that make no drawing -> null (EXPORT2D_DIMENSION_DANGLING)
 */
export function evaluateDimension(doc: CadDocument, dimension: DimensionEntity): DraftDimension | null {
  const targets = resolveDimensionTargets(
    dimension.entityIds.map((refId) => doc.entities[refId]),
    dimension,
  );
  const settings = dimensionStyleOf(doc, dimension);
  const offset = dimension.offset ?? DEFAULT_DIMENSION_OFFSET;
  const arrowSize = settings.arrowSize ?? DEFAULT_ARROW_SIZE;
  const drawing = dimensionDrawing(dimension.dimensionKind, targets, offset, arrowSize, settings);
  if (!drawing) return null;
  const height = settings.textHeight ?? DIMENSION_TEXT_HEIGHT;
  const decimals = settings.precision ?? doc.displayPrecision;
  const text = dimensionText(dimension, drawing.value, doc.displayPrecision, settings);
  const styleKey = dimension.styleId ?? '';
  const named =
    styleKey !== '' && doc.dimensionStyles !== undefined && Object.hasOwn(doc.dimensionStyles, styleKey)
      ? doc.dimensionStyles[styleKey]
      : undefined;
  const arrowStyle = settings.arrowStyle ?? 'open';
  return {
    definition: dimensionDefinition(dimension.dimensionKind, targets, offset),
    segments: drawing.segments,
    textAt: drawing.textAt,
    value: drawing.value,
    text,
    override: textOverride(dimension, text, decimals),
    height,
    arrowStyle,
    arrowSize,
    dimensionKind: dimension.dimensionKind,
    styleKey: named === undefined ? '' : styleKey,
    styleName: named?.name ?? UNSTYLED_NAME,
    styleDef: {
      textHeight: height,
      arrowSize,
      arrowStyle,
      extensionGap: settings.extensionGap ?? 0,
      extensionBeyond: settings.extensionBeyond ?? 0,
      decimals,
      angularDecimals: settings.angularPrecision ?? 1,
      separator: settings.decimalSeparator ?? '.',
      post: settings.prefix || settings.suffix ? `${settings.prefix ?? ''}<>${settings.suffix ?? ''}` : '',
    },
  };
}
