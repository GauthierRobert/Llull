import { AUTO_EXPLODED_VIEW_ID, MAX_EXPLODE_SCALE, type ExplodedView } from '../../model/joints';
import type { CadDocument, Vec3 } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { axisVector } from '../../lib/axis';
import { unitAxisOrNull } from '../../lib/axisRotation';
import { explodeLayout, MAX_EXPLODE_BODIES, type ExplodeLayoutFailure } from '../../geometry/explodeLayout';
import { changed, codedRejection } from '../noop';
import { MAX_BATCH_IDS } from '../limits';

const COMMAND = 'auto_explode';

const FAILURES: Record<ExplodeLayoutFailure, { message: (ids: readonly string[]) => string; remediation: string }> = {
  EXP_NOT_A_BODY: {
    message: (ids) => `${ids.map((id) => `'${id}'`).join(', ')} ${ids.length === 1 ? 'is' : 'are'} not a body of this document`,
    remediation: 'Pass ids of solids, meshes, instances or sheets (llull run list_entities), or omit "ids" to explode every body.',
  },
  EXP_TOO_FEW_BODIES: {
    message: (ids) => `an exploded view needs at least 2 bodies, found ${ids.length}`,
    remediation:
      'An exploded view moves bodies apart, it never cuts one: add bodies, or use the section plane to look inside a single body.',
  },
  EXP_TOO_MANY_BODIES: {
    message: () => `more than ${MAX_EXPLODE_BODIES} bodies`,
    remediation: `Pass "ids" with at most ${MAX_EXPLODE_BODIES} bodies to explode.`,
  },
  EXP_NOTHING_MOVES: {
    message: () => 'every body centre coincides with the model centre in that direction, so nothing would move',
    remediation:
      'Pass "axis" along the direction the bodies are stacked, or use create_exploded_view with explicit offsets (concentric parts do not separate radially).',
  },
};

/**
 * @affects replaces doc.explodedViews['explode-auto']; sets doc.activeExplodedView to it unless activate is false; real placements never change
 * @invariant no id is minted (fixed view id), so a replay gives the same view; the scale of an already shown auto view is kept
 * @failure fewer than 2 bodies / unknown or non-body id / more than MAX_EXPLODE_BODIES / nothing would move / zero axis -> EXP_* refusal, affected:[]
 */
export const autoExplode = defineCommand({
  name: COMMAND,
  annotations: { idempotent: true },
  description:
    'Exploded mode in one call: compute an exploded view of the bodies (solids, meshes, instances, sheets on visible layers) and show it. Each body moves by ' +
    'factor × (its bounding-box centre − the model centre): radially by default, or only along "axis". Display-only: the real positions are NOT changed ' +
    '(the viewport and render_view draw the offsets). The result is stored as the single view "explode-auto", replaced on every call; switch it off with ' +
    'set_active_exploded_view {} and change the separation with set_active_exploded_view { id: "explode-auto", scale }. Needs at least 2 bodies that are not concentric. ' +
    'Returns data { viewId, bodies, moved, center, maxDistance, layout }.',
  params: z.object({
    factor: z
      .number()
      .positive()
      .max(MAX_EXPLODE_SCALE)
      .optional()
      .describe('Separation: 1 (default) doubles the distance of every body from the model centre, 0.5 adds half of it.'),
    axis: z
      .union([z.enum(['x', 'y', 'z']), z.array(z.number()).length(3)])
      .optional()
      .describe('Explode only along this direction: "x"|"y"|"z" or [x,y,z]. Omit for a radial explosion from the model centre.'),
    ids: z
      .array(z.string())
      .max(MAX_BATCH_IDS)
      .optional()
      .describe('Bodies to explode. Default: every body on a visible layer (hidden linked documents excluded).'),
    activate: z.boolean().optional().describe('Show the view at once (default true). false only stores it.'),
  }),
  run: (doc, { factor = 1, axis, ids, activate = true }): CommandResult => {
    const unitAxis: Vec3 | null | undefined =
      axis === undefined ? undefined : unitAxisOrNull(typeof axis === 'string' ? axisVector(axis) : axis);
    if (unitAxis === null)
      return codedRejection(
        doc,
        COMMAND,
        'EXP_INVALID_AXIS',
        'the axis has no direction',
        'Pass "x", "y", "z" or a non-zero finite [x,y,z].',
      );
    const layout = explodeLayout(doc, { factor, unitAxis, ids });
    if (!layout.ok) {
      const failure = FAILURES[layout.code];
      const named = layout.code === 'EXP_NOT_A_BODY' ? layout.ids : [];
      return codedRejection(doc, COMMAND, layout.code, failure.message(layout.ids), failure.remediation, named);
    }
    const view: ExplodedView = {
      id: AUTO_EXPLODED_VIEW_ID,
      name: 'Auto',
      offsets: layout.offsets,
      auto: { factor, ...(unitAxis === undefined ? {} : { axis: unitAxis }) },
    };
    const shown = doc.activeExplodedView;
    const keptScale = shown?.id === AUTO_EXPLODED_VIEW_ID && shown.scale !== undefined ? { scale: shown.scale } : {};
    const next: CadDocument = {
      ...doc,
      explodedViews: { ...doc.explodedViews, [AUTO_EXPLODED_VIEW_ID]: view },
      ...(activate ? { activeExplodedView: { id: AUTO_EXPLODED_VIEW_ID, ...keptScale } } : {}),
    };
    const layoutKind = unitAxis === undefined ? 'radial' : 'axis';
    return {
      ...changed(
        next,
        `${COMMAND}: ${layoutKind} exploded view of ${layout.offsets.length} of ${layout.bodies} bodies (factor ${factor})${activate ? ', shown' : ', stored'}; placements unchanged.`,
        [AUTO_EXPLODED_VIEW_ID],
      ),
      data: {
        viewId: AUTO_EXPLODED_VIEW_ID,
        bodies: layout.bodies,
        moved: layout.offsets.length,
        center: layout.center,
        maxDistance: layout.maxDistance,
        layout: layoutKind,
      },
    };
  },
});
