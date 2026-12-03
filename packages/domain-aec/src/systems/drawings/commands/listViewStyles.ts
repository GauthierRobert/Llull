/** `list_view_styles`: delivered and defined view styles, label rules and the fields / kinds a style can use. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { LABEL_FIELDS } from '../fields';
import { getDrawings, DIRECTIONS, VIEW_KINDS } from '../model';
import { DELIVERED_STYLE_IDS, resolveStyle } from '../styles';

const OBJECT_KINDS = [
  'pipe_run',
  'duct_run',
  'tray_run',
  'support',
  'equipment',
  'member',
  'beam',
  'column',
  'wall',
  'curvedWall',
  'slab',
  'plate',
  'footing',
  'panel',
  'door',
  'window',
  'connection',
  'stair',
  'pipe',
  'tray',
  'pipeSupport',
  'grating',
  'railing',
  'ladder',
  'steelStair',
  'radialStair',
  'assembly',
] as const;

/**
 * @invariant pure query; delivered styles first (FR-S3P-39), then the styles of the document in definition order
 * @failure none
 */
export const listViewStyles = defineCommand({
  name: 'list_view_styles',
  description:
    'List the view styles a drawing can use: the delivered ones (piping_plan, equipment_plan, structural_framing_plan, hvac_plan, cable_tray_plan, support_side, support_end) and those made by define_view_style, ' +
    'the label rules, the label fields and the usual object kinds. data = { delivered: [{ id, rules, defaultViews }], defined: [...], labelRules: [{ id, template }], labelFields, objectKinds, viewKinds, directions }.',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc): CommandResult => {
    const slice = getDrawings(doc);
    const delivered = DELIVERED_STYLE_IDS.flatMap((id) => resolveStyle({ ...slice, viewStyles: {} }, id) ?? []);
    const defined = slice.styleOrder.flatMap((id) => slice.viewStyles[id] ?? []);
    return {
      document: doc,
      summary: `${delivered.length} delivered and ${defined.length} defined view style(s), ${slice.labelRuleOrder.length} label rule(s).`,
      affected: [],
      data: {
        delivered,
        defined,
        labelRules: slice.labelRuleOrder.flatMap((id) => slice.labelRules[id] ?? []),
        labelFields: LABEL_FIELDS,
        objectKinds: OBJECT_KINDS,
        viewKinds: VIEW_KINDS,
        directions: DIRECTIONS,
      },
    };
  },
});
