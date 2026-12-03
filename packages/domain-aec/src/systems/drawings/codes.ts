/** Stable refusal codes of the drawing commands (TR-S3P-15) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  DRW_UNITS_UNSUPPORTED: 'Drawings work in a mm document: set_units mm.',
  DRW_LABEL_UNKNOWN_FIELD: 'Use only the fields list_view_styles names under labelFields, written {field}.',
  DRW_LABEL_SYNTAX: 'A template is literal text with {field} placeholders, 1 to 120 characters, no stray or nested braces.',
  DRW_LABEL_RULE_UNKNOWN: 'Name a label rule made by define_label_rule, or write an inline template with {field} placeholders.',
  DRW_STYLE_UNKNOWN: 'Name a style made by define_view_style or a delivered one (list_view_styles).',
  DRW_STYLE_INVALID: 'A rule needs filter.kinds (at least one object kind) and a graphic that does not mix single with outline.',
  DRW_VOLUME_UNKNOWN: 'Pass the id or name of a space of kind drawing_volume (define_space).',
  DRW_VOLUME_HOST_MISSING: 'The volume is attached to an object that no longer exists: delete_space it or attach_space it elsewhere.',
  DRW_VIEW_INVALID: 'A detail view needs window { min [x, y], max [x, y] } with min < max; other views take no window.',
  DRW_QUERY_EMPTY:
    'No object of that kind matches: check the kind and properties (object kinds: pipe_run, equipment, duct_run, tray_run, support, member ...).',
  DRW_DRAWING_UNKNOWN: 'Pass the id or name of a drawing made by create_volume_drawings / create_drawings_by_query.',
  DRW_DRAWING_EXISTS: 'Drawing names are unique: update_drawings refreshes the existing one, or delete it first / give other views.',
  DRW_DRAWING_OUT_OF_DATE: 'update_drawings first: an edit of the layout must not hide a model change.',
  DRW_WORK_PACKAGE_UNKNOWN: 'Pass the id of a work package made by define_work_package.',
  DRW_NO_DRAWINGS: 'Create drawings first (create_volume_drawings).',
  DRW_SOURCE_MISSING: 'The volume or object this drawing was made for is gone: delete the drawing or recreate its source.',
  DRW_PAPER_INVALID: 'Give paper A0..A4 and a scale of 1 or more (the scale denominator).',
};

export const refuseDrawings = tableRejection(REMEDIATION);
