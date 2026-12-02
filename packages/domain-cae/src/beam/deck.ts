/** CalculiX `*BEAM SECTION` of a beam part (05 §13.x): section kind, its dimensions and the direction of the section's local 1-axis. */

import { commentText, linesText, row } from '../decks/format';
import type { DeckContext, DeckSections } from '../decks/context';
import { beamFrameOf } from './geometry';
import { sectionCard, sectionText } from './section';

/**
 * Section cards of `entityId` when it is a beam part, else null.
 * @invariant RECT writes `width, height` (width along the 1-axis line), CIRC the diameter, PIPE the outer radius and the wall (CalculiX 2.21, see `sectionCard`); dimensions in the analysis length unit
 */
export function beamSectionCards(ctx: DeckContext, entityId: string): DeckSections | null {
  const idealization = ctx.analysis.parts[entityId];
  if (idealization?.kind !== 'beam') return null;
  const entity = Object.hasOwn(ctx.doc.entities, entityId) ? ctx.doc.entities[entityId] : undefined;
  const frame = entity === undefined ? null : beamFrameOf(entity, idealization);
  if (frame === null || 'code' in frame)
    return {
      code: frame === null ? 'FEA_PART_INVALID' : frame.code,
      message: frame === null ? `beam part '${entityId}' has no entity` : frame.message,
      ids: [entityId],
    };
  const card = sectionCard(frame.section, ctx.lengthToAnalysis);
  return {
    text: linesText([
      `** beam '${commentText(entityId, 80)}': ${sectionText(frame.section)} (document units); data lines: dimensions, local 1-axis direction`,
      `*BEAM SECTION, ELSET=${ctx.elset(entityId)}, MATERIAL=${ctx.materialName(entityId)}, SECTION=${card.name}`,
      row(...card.values),
      row(...frame.orientation),
    ]),
  };
}
